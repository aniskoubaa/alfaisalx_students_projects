"""End-to-end test of the TurtleBot Studio 3.0 interface (/v3/) in a real browser (Playwright, installed Edge or Chrome,
else Chromium).

It starts `studio.py --fake --no-browser --stay-open` with a NEW temporary STUDIO_CONFIG_DIR, HOME and fake robot home
(STUDIO_BRIDGE_HOME), then: finds the setup wizard open on this first run, walks its six steps, connects, stops by Space, Escape and the button (also with a dialog open), releases with a
confirmation, draws a route on the fake robot's saved map, plans, rehearses and saves it, makes it the current route, starts and stops
a simulated delivery trip, takes the lessons, drives by keys and stick, docks and undocks, and runs programs (small stand-ins in the fake robot home: one that works, one
that fails, one that "moves" and writes a heartbeat file until it is stopped), edits, saves and runs a file in the code
editor, copies files between a temporary folder and the fake robot, changes the robot menu, builds, saves, renames and
deletes a map, adds a (simulated) Wi-Fi network, opens the logs, settings, help, topics and charts, reads the status and
Drive readouts, starts the lidar motor, reads the alerts, and checks narrow windows. Planning runs the
repository's delivery tools (PyYAML needed). No robot, no ROS, nothing outside
the temporary folder is touched.

Usage: python test_studio_e2e_v3.py        (prints PASS/FAIL/SKIP, exit code = number of failures)
Environment: STUDIO_E2E_SHOTS=<folder> saves screenshots; STUDIO_E2E_HEADED=1 shows the browser.
axe-core is read from TurtleBot/tools/studio/ui/node_modules/axe-core/axe.min.js; without it the scan is skipped.
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

sys.dont_write_bytecode = True
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(HERE, '..', '..', 'tools', 'studio'))
AXE_JS = os.path.join(STUDIO_DIR, 'ui', 'node_modules', 'axe-core', 'axe.min.js')

try:
    from playwright.sync_api import Error as PlaywrightError, sync_playwright, expect
except Exception as e:  # not installed: nothing to test
    print('SKIP end-to-end test: Playwright is not importable (%s)' % e)
    sys.exit(0)

fails = 0
T_START = time.time()
# How long one step may take. Generous on purpose, as in the other browser tests: a passing run never waits this long.
WAIT_S = 20
# Planning and rehearsing run real tools: longer on a slow computer.
TOOL_WAIT_MS = 120_000
expect.set_options(timeout=WAIT_S * 1000)


def check(name, cond, info=''):
    global fails
    print((('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else '')).encode('ascii', 'replace').decode(), flush=True)
    if not cond:
        fails += 1


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


# ================================================================ the studio process
TMP = tempfile.mkdtemp(prefix='tb4_studio_e2e_v3_')
CFG = os.path.join(TMP, 'cfg')
HOME = os.path.join(TMP, 'home')
ROBOT = os.path.join(TMP, 'robot')
for d in (HOME, os.path.join(ROBOT, 'robot_code')):
    os.makedirs(d)

# Stand-ins for programs on the robot. The catalog entry of the same name applies to each.
SPIN_STUB = '''import os, signal, sys, time
stop = []
for name in ('SIGINT', 'SIGTERM', 'SIGBREAK'):
    if hasattr(signal, name):
        signal.signal(getattr(signal, name), lambda *a: stop.append(1))
print('args: ' + ' '.join(sys.argv[1:]), flush=True)
if '--dry-run' in sys.argv:
    print('dry run: all checks done', flush=True)
    sys.exit(0)
beat = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'spin.beat')
for n in range(600):
    if stop:
        break
    with open(beat, 'w') as f:
        f.write(str(n))
    time.sleep(0.1)
print('STOPPED' if stop else 'done', flush=True)
sys.exit(130 if stop else 0)
'''
STUBS = {
    'sensor_report.py': "print('Sensor report, stand-in', flush=True)\n",
    'lidar_snapshot.py': "print('starting', flush=True)\nimport no_such_module_for_the_studio_test\n",
    'drive_test.py': "print('stand-in: done', flush=True)\n",
    'shape_spin.py': SPIN_STUB,
    'motion_shapes.py': "print('stand-in')\n",
    'more_shapes.py': "print('stand-in')\n",
    'motion_common.py': "# stand-in\n",
}
for name, text in STUBS.items():
    with open(os.path.join(ROBOT, 'robot_code', name), 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)
BEAT = os.path.join(ROBOT, 'robot_code', 'spin.beat')

PORT = free_port()
env = dict(os.environ, HOME=HOME, USERPROFILE=HOME, APPDATA=os.path.join(HOME, 'AppData'), STUDIO_CONFIG_DIR=CFG,
           STUDIO_BRIDGE_HOME=ROBOT, STUDIO_FAKE_MAP_SCALE='0.3', PYTHONDONTWRITEBYTECODE='1', PYTHONIOENCODING='utf-8')
env.pop('STUDIO_ROUTE_CHECKER', None)
# The planner imports PyYAML from the normal places, which a changed HOME would hide on some systems.
env['PYTHONPATH'] = os.pathsep.join([p for p in sys.path if p and 'site-packages' in p]
                                    + [p for p in [os.environ.get('PYTHONPATH')] if p])
proc = subprocess.Popen([sys.executable, '-u', os.path.join(STUDIO_DIR, 'studio.py'), '--fake', '--no-browser', '--stay-open',
                         '--port', str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
TOKEN = None
for _ in range(200):
    try:
        with open(os.path.join(CFG, 'instance.json'), encoding='utf-8') as f:
            inst = json.load(f)
        TOKEN, PORT = inst['token'], inst['port']
        break
    except (OSError, ValueError, KeyError):
        time.sleep(0.1)
check('studio.py --fake starts and writes instance.json', TOKEN is not None)
BASE = 'http://127.0.0.1:%d' % PORT


def api(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={'X-Studio-Token': TOKEN, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return {'ok': False, 'http': e.code}


def bridge(cmd, **kw):
    return api('POST', '/api/bridge', dict(cmd=cmd, **kw))


SHOTS = os.environ.get('STUDIO_E2E_SHOTS')
if SHOTS:
    os.makedirs(SHOTS, exist_ok=True)
AXE = open(AXE_JS, encoding='utf-8').read() if os.path.isfile(AXE_JS) else None
if AXE is None:
    print('SKIP accessibility scan: %s not found (run npm ci in tools/studio/ui)' % AXE_JS)

errors = []          # console errors, page errors, failed requests, HTTP >= 400 (since the last check)
calls = []           # every POST the page sent: (path, body)


class section:
    """Run one part of the test; an exception is reported as a FAIL and the next part still runs."""
    page = None

    def __init__(self, name):
        self.name = name

    def __enter__(self):
        print('--- %s (%d s into the run)' % (self.name, time.time() - T_START), flush=True)
        return self

    def __exit__(self, et, ev, tb):
        if ev is None or not isinstance(ev, Exception):
            return False
        import traceback
        mine = [f for f in traceback.extract_tb(tb) if f.filename == __file__]
        line = mine[-1].lineno if mine else 0
        msg = str(ev).strip().splitlines()
        why = [s.strip(' -') for s in msg[1:] if s.strip().startswith('-')][-3:]
        check('section completed: ' + self.name, False, ('line %d: ' % line) + msg[0][:160]
              + ((' (' + ' | '.join(why)[:300] + ')') if why else ''))
        try:
            if section.page is not None and SHOTS:
                section.page.screenshot(path=os.path.join(SHOTS, 'FAILED-%s.png' % re.sub(r'\W+', '-', self.name)))
        except Exception:
            pass
        try:       # close what is open (never press Escape: that is the E-STOP)
            for _ in range(4):
                dlg = section.page.get_by_role('dialog')
                if dlg.count() == 0:
                    break
                dlg.get_by_role('button', name='Close', exact=True).first.click(timeout=2000)
        except Exception:
            pass
        return True


def run():
    with sync_playwright() as pw:
        browser = None
        for kind in ('msedge', 'chrome', None):
            try:
                kw = {'headless': not os.environ.get('STUDIO_E2E_HEADED')}
                if kind:
                    kw['channel'] = kind
                browser = pw.chromium.launch(**kw)
                print('browser: %s' % (kind or 'bundled chromium'))
                break
            except Exception as e:
                print('browser %s not available: %s' % (kind or 'bundled chromium', str(e).splitlines()[0][:100]))
        if browser is None:
            print('SKIP end-to-end test: no browser could be started')
            return
        ctx = browser.new_context(viewport={'width': 1366, 'height': 860})
        page = ctx.new_page()
        page.set_default_timeout(WAIT_S * 1000)
        steps(page)
        browser.close()


def steps(page):
    section.page = page
    page.on('console', lambda m: errors.append('console: ' + m.text[:200]) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)[:200]))
    page.on('requestfailed', lambda r: errors.append('failed: %s %s' % (r.url[:100], r.failure))
            if '/api/events' not in r.url else None)
    page.on('response', lambda r: errors.append('http %d %s' % (r.status, r.url.split('?')[0][-40:]))
            if r.status >= 400 else None)

    def on_request(r):
        if r.method == 'POST':
            try:
                body = json.loads(r.post_data or '{}')
            except ValueError:
                body = {}
            calls.append((r.url.split('?')[0].replace(BASE, ''), body))

    page.on('request', on_request)

    def stops():
        return sum(1 for p, _ in calls if p == '/api/estop')

    def sent(cmd):
        return [b for p, b in calls if p == '/api/bridge' and b.get('cmd') == cmd]

    def clean(label):
        time.sleep(0.2)
        bad = list(errors)
        del errors[:]
        check('no console errors or failed requests: ' + label, not bad, '; '.join(bad[:3]))

    def axe(label):
        if AXE is None:
            return
        for theme in ('light', 'dark'):
            page.evaluate("t => document.documentElement.setAttribute('data-theme', t)", theme)
            page.wait_for_timeout(200)
            if not page.evaluate('typeof window.axe !== "undefined"'):
                page.evaluate(AXE)
            res = page.evaluate("""() => axe.run(document, {resultTypes: ['violations']}).then(r => r.violations.map(v => ({
                id: v.id, impact: v.impact, n: v.nodes.length, t: v.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ')})))""")
            bad = [v for v in res if v['impact'] in ('serious', 'critical')]
            check('axe (%s) %s: no serious or critical violations' % (theme, label), not bad,
                  '; '.join('%s x%d %s' % (v['id'], v['n'], v['t'][:80]) for v in bad[:4]))

    def shot(name):
        if SHOTS:
            page.screenshot(path=os.path.join(SHOTS, name + '.png'))

    def dialog(name=None):
        return page.get_by_role('dialog', name=name) if name else page.get_by_role('dialog')

    def button(name, exact=True):
        return page.get_by_role('button', name=name, exact=exact)

    def estop_button():
        return page.get_by_role('button', name=re.compile('emergency stop', re.I))

    def field(name):
        return page.get_by_role('textbox', name=name, exact=True)

    def uncovered(label):
        """The E-stop is inside the window and nothing lies on top of it."""
        ok = page.evaluate("""() => { const b = document.querySelector('.estop'); if (!b) return 'no button';
            const r = b.getBoundingClientRect();
            if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return 'outside ' + JSON.stringify(r);
            for (const [x, y] of [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3],
                                  [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3]]) {
              const hit = document.elementFromPoint(x, y);
              if (!hit || !b.contains(hit)) return 'covered by ' + (hit ? hit.tagName + '.' + hit.className : 'nothing');
            }
            return ''; }""")
        check('E-stop visible and uncovered: ' + label, ok == '', ok)

    def no_overflow(label):
        wide = page.evaluate("""() => ['html', '.workspace', '.panel', '.dialog'].flatMap(s => {
            const e = document.querySelector(s);
            return e && e.scrollWidth > e.clientWidth + 1 ? [s + ' ' + e.scrollWidth + '>' + e.clientWidth] : []; })""")
        check('no sideways scrolling: ' + label, not wide, '; '.join(wide))

    def close_estop_result():
        d = dialog('E-stop sent')
        expect(d).to_be_visible()
        d.get_by_role('button', name='Close', exact=True).first.click()
        expect(d).to_have_count(0)

    def release():
        page.locator('.banners').get_by_role('button', name='Release e-stop').click()
        d = dialog('Release the e-stop?')
        expect(d).to_be_visible()
        d.get_by_role('button', name='Release e-stop').click()
        expect(page.locator('.banners').get_by_role('button', name='Release e-stop')).to_have_count(0)

    def on_page():
        """Put the focus on the page itself, so that Space is not pressing a button."""
        page.evaluate('document.activeElement && document.activeElement.blur()')

    def stops_by(label, action):
        before = stops()
        # A result of an earlier press may still be open. It is replaced only when this answer has been read, which
        # is later than the answer's arrival, so wait for a dialog that was not there before.
        page.evaluate("document.querySelectorAll('.dialog').forEach(d => d.dataset.earlier = '1')")
        action()
        expect(page.locator('.dialog:not([data-earlier]) .dialog-title')).to_have_text('E-stop sent')
        check('E-stop by ' + label, stops() == before + 1, '%d requests' % (stops() - before))

    def stop_with_question_open(how, open_question, title, forbidden):
        """With a question open, the E-stop still works and the question is answered no."""
        open_question()
        d = dialog(title)
        expect(d).to_be_visible()
        uncovered('%s open (%s)' % (title, how))
        before, done = stops(), len(sent(forbidden))
        if how == 'Space':
            d.locator('.dialog-body').click()      # off the dialog's buttons, where Space would press them
            page.keyboard.press('Space')
        elif how == 'Escape':
            page.keyboard.press('Escape')
        else:
            estop_button().click()
        expect(dialog('E-stop sent')).to_be_visible()
        expect(d).to_have_count(0)
        check('E-stop by %s with "%s" open: stops, and the question counts as no' % (how, title),
              stops() == before + 1 and len(sent(forbidden)) == done)
        close_estop_result()

    # ---------------------------------------------------------------- the first run
    def step_word(n):
        return page.get_by_test_id('step-%d' % n)

    with section('first run: the setup wizard opens by itself'):
        page.set_viewport_size({'width': 390, 'height': 780})
        page.goto('%s/v3/?token=%s#/deliver' % (BASE, TOKEN))
        expect(page).to_have_url(re.compile(r'#/robot/setup$'))
        expect(step_word(1)).to_have_text('Done')
        check('the wizard opened by itself on the first run', True)
        expect(page.get_by_role('button', name='Skip setup')).to_be_in_viewport()
        check('in a narrow window the wizard is scrolled into view', True)
        no_overflow('wizard, narrow')
        uncovered('wizard on the first run, narrow')
        shot('narrow-wizard')
        page.set_viewport_size({'width': 1366, 'height': 860})
        page.wait_for_timeout(300)
        uncovered('wizard on the first run')
        shot('wizard')
        axe('setup wizard')
        clean('wizard opened')
        before = stops()
        on_page()
        with page.expect_response('**/api/estop'):
            page.keyboard.press('Escape')
        check('E-stop by Escape with the wizard open, before any connection', stops() == before + 1)
        dialog().get_by_role('button', name='Close', exact=True).first.click()
        del errors[:]
        button('Discover').click()
        expect(page.locator('#setup-address')).to_have_value('fake')
        check('test login is off before the steps before it', button('Test login').is_disabled())
        button('Use this address').click()
        expect(step_word(2)).to_have_text('Done')
        button('Check robot identity').click()
        expect(step_word(3)).to_have_text('Waiting for you')
        check('trusting needs the box ticked', button('Trust this robot').is_disabled())
        page.get_by_role('checkbox', name='I compared them and they are the same').check()
        button('Trust this robot').click()
        expect(step_word(3)).to_have_text('Done')
        if step_word(4).inner_text() != 'Done':
            button('Create key').click()
        expect(step_word(4)).to_have_text('Done')
        button('Open terminal').click()
        expect(step_word(5)).to_have_text('Waiting for you')
        button('Test login').click()
        expect(step_word(6)).to_have_text('Done')
        check('a passed login is saved as setup done', api('GET', '/api/settings').get('setup_done') is True)
        button('Connect').click()
        expect(page.get_by_test_id('robot-name')).to_contain_text('(simulated)')
        check('the wizard connects and closes', page.url.endswith('#/robot'), page.url)
        clean('wizard')

    # ---------------------------------------------------------------- open and connect
    with section('open /v3/ and connect'):
        page.goto('%s/v3/?token=%s#/robot' % (BASE, TOKEN))
        expect(page.get_by_role('heading', name='Robot', exact=True)).to_be_visible()
        check('the token is removed from the address bar', 'token=' not in page.url, page.url)
        # After a reload the button can show for a moment before the page learns it is already connected, so
        # click it only until the robot's name appears instead of waiting on a button that goes away.
        robot = page.get_by_test_id('robot-name')
        connect = button('Connect')
        for _ in range(40):
            if robot.count() and '(simulated)' in robot.inner_text():
                break
            try:
                if connect.count() and connect.is_enabled():
                    connect.click(timeout=1000)
            except PlaywrightError:
                pass
            page.wait_for_timeout(500)
        expect(robot).to_contain_text('(simulated)')
        expect(button('Disconnect')).to_be_visible()
        check('connected to the simulated robot', True)
        check('the wizard does not open again', page.url.endswith('#/robot'), page.url)
        uncovered('connected')
        clean('connect')

    # ---------------------------------------------------------------- E-stop
    with section('E-stop: Space, Escape, button, release'):
        on_page()
        stops_by('Space', lambda: page.keyboard.press('Space'))
        close_estop_result()
        stops_by('Escape', lambda: page.keyboard.press('Escape'))
        stops_by('Escape with its own result open', lambda: page.keyboard.press('Escape'))
        close_estop_result()
        stops_by('the button', lambda: estop_button().click())
        close_estop_result()

        def ask_release():
            try:
                page.locator('.banners').get_by_role('button', name='Release e-stop').click()
            except Exception:
                check('nothing was open over Release e-stop', False, str(page.locator('.dialog-title').all_inner_texts()))
                raise

        for how in ('Space', 'Escape', 'button'):
            stop_with_question_open(how, ask_release, 'Release the e-stop?', 'estop_release')
        release()
        check('release asks first and sends one request after the confirmation', len(sent('estop_release')) == 1,
              str(len(sent('estop_release'))))
        clean('E-stop')

    # ---------------------------------------------------------------- choose the map, click on it
    with section('Maps and routes: choose the map and click on it'):
        page.get_by_role('link', name='Maps and routes').click()
        expect(page.get_by_test_id('route-current')).to_contain_text('home')
        axe('Maps and routes, map list')
        button('demo_room').click()
        expect(page.get_by_role('heading', name='Where is the dock?')).to_be_visible()
        canvas = page.get_by_test_id('map-canvas')
        expect(page.locator('.map-box .map-notes')).to_have_count(0)
        expect(page.locator('.panel')).not_to_contain_text('Loading the map picture')
        page.wait_for_timeout(500)
        box = canvas.bounding_box()
        # demo_room's picture is 8 m x 6 m around (0, 0) (the room and 1 m around it), fitted with a 24 px margin.
        scale = min((box['width'] - 48) / 8.0, (box['height'] - 48) / 6.0)
        cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        page.mouse.click(cx + scale, cy - scale)          # the point (1, 1)
        x, y = float(field('Dock x').input_value()), float(field('Dock y').input_value())
        check('a click on the saved map gives its place in metres', abs(x - 1) < 0.06 and abs(y - 1) < 0.06, '%s %s' % (x, y))
        page.mouse.click(cx + scale, cy + scale)          # below the dock: facing down
        check('the second click sets the facing direction', field('Dock facing in degrees').input_value() == '-90',
              field('Dock facing in degrees').input_value())
        stops_by('Space after clicking the map', lambda: page.keyboard.press('Space'))
        close_estop_result()
        release()
        button('Undo').click()
        check('Undo takes back the facing direction', field('Dock facing in degrees').input_value() == '')
        button('Undo').click()
        check('Undo takes back the dock position', field('Dock x').input_value() == '')
        shot('dock')
        clean('map')

    # ---------------------------------------------------------------- draw by keyboard
    with section('Maps and routes: draw a route'):
        def fill(name, value):
            field(name).fill(value)

        fill('Dock x', '-2')
        fill('Dock y', '-1.2')
        fill('Dock facing in degrees', '180')
        field('Dock x').click()
        before = stops()
        page.keyboard.press('Control+Shift+E')
        expect(dialog('E-stop sent')).to_be_visible()
        check('Ctrl+Shift+E stops while typing', stops() == before + 1)
        close_estop_result()
        release()
        button('Next: the way to the pickup').click()
        for px, py in (('2', '-1.2'), ('2', '1')):
            fill('New way out x', px)
            fill('New way out y', py)
            field('New way out y').press('Enter')
        expect(field('Pickup of the way out, x')).to_have_value('2')
        check('points can be typed and added with Enter', field('Point 1 of the way out, y').input_value() == '-1.2')
        fill('New way out x', '0')
        fill('New way out y', '0')
        button('Add point').click()
        button('Remove Pickup of the way out').click()
        check('a point can be removed', field('Pickup of the way out, y').input_value() == '1')
        axe('way out')
        button('Next: the way back').click()
        button('Next: same way back').click()
        fill('New keepout line, from x', '0')
        fill('New keepout line, from y', '-2.5')
        fill('New keepout line, to x', '0')
        fill('New keepout line, to y', '2.5')
        button('Add line').click()
        shot('areas')
        axe('keepouts and slow zones')
        button('Next: name and plan').click()
        fill('Route name', 'home')
        expect(button('Plan route')).to_be_disabled()
        expect(page.locator('.panel')).to_contain_text('A route named home already exists')
        fill('Route name', 'lab_run')
        clean('drawing')

    # ---------------------------------------------------------------- refusals
    with section('Maps and routes: refusals in words'):
        button('Plan route').click()
        expect(page.locator('.panel')).to_contain_text('The path is blocked', timeout=TOOL_WAIT_MS)
        check('a blocked path is said in words, with nothing to save', button('Save route').count() == 0)
        shot('blocked')
        button('5. Keepouts').click()
        button('Remove keepout line 1').click()
        button('Next: name and plan').click()
        check('fake trip on', bridge('fake_trip', running=True).get('ok') is True)
        button('Plan route').click()
        expect(page.locator('.panel')).to_contain_text('A trip is running', timeout=TOOL_WAIT_MS)
        check('a running trip is said in words', True)
        check('fake trip off', bridge('fake_trip', running=False).get('ok') is True)
        clean('refusals')

    # ---------------------------------------------------------------- plan, out of date, rehearse
    with section('Maps and routes: plan and rehearse'):
        def stop_while_working(label, start, key):
            """Press a button that starts a long job, then the key at once: the button is disabled with the focus on it."""
            before = stops()
            start.click()
            with page.expect_response('**/api/estop'):
                page.keyboard.press(key)
            check('E-stop by %s straight after "%s"' % (key, label), stops() == before + 1, '%d requests' % (stops() - before))

        stop_while_working('Plan route', button('Plan route'), 'Escape')
        expect(page.get_by_role('region', name='Plan of the route lab_run')).to_be_visible(timeout=TOOL_WAIT_MS)
        close_estop_result()
        release()
        button('Discard plan').click()
        expect(page.locator('.panel')).to_contain_text('was discarded')
        stop_while_working('Plan route', button('Plan route'), 'Space')
        expect(page.get_by_role('region', name='Plan of the route lab_run')).to_be_visible(timeout=TOOL_WAIT_MS)
        check('the plan still arrives', True)
        close_estop_result()
        release()
        result = page.get_by_role('region', name='Plan of the route lab_run')
        expect(result).to_be_visible(timeout=TOOL_WAIT_MS)
        expect(result).to_contain_text('Way out')
        expect(result).to_contain_text('route check')
        check('the plan shows lengths and the route check', True)
        expect(button('Save route')).to_be_enabled()
        check('a plan is not saved by itself', 'lab_run' not in [r['name'] for r in bridge('routes_list').get('routes', [])])
        shot('planned')
        axe('plan result')

        button('3. Way out').click()
        field('Pickup of the way out, y').fill('0.8')
        button('6. Plan').click()
        expect(page.locator('.panel')).to_contain_text('The plan is out of date.')
        expect(button('Save route')).to_be_disabled()
        check('a changed point marks the plan out of date and disables Save', True)
        button('Undo').click()
        expect(button('Save route')).to_be_enabled()

        button('Rehearse').click()
        expect(page.locator('.panel')).to_contain_text('Rehearsal passed', timeout=TOOL_WAIT_MS)
        rows = page.locator('table.scenarios tbody tr').count()
        check('the rehearsal lists its scenarios as Pass or Fail', rows >= 20 and page.locator('table.scenarios td.tone-ok').count() == rows,
              '%d rows' % rows)
        shot('rehearsed')
        axe('rehearsal')
        clean('plan and rehearse')

    # ---------------------------------------------------------------- save and use
    with section('Maps and routes: save and use the route'):
        ask = lambda: button('Save route').click()
        for how in ('Space', 'Escape', 'button'):
            stop_with_question_open(how, ask, 'Save the route lab_run?', 'route_plan_save')
            release()
        ask()
        d = dialog('Save the route lab_run?')
        expect(d).to_contain_text('The rehearsal passed')
        uncovered('save question')
        shot('save-question')
        axe('save question')
        d.get_by_role('button', name='Save route').click()
        expect(page.locator('.panel')).to_contain_text('The route lab_run is saved on the robot.')
        check('Save sends confirm:true', [b.get('confirm') for b in sent('route_plan_save')] == [True])
        check('the robot has the route and the current one is unchanged',
              'lab_run' in [r['name'] for r in bridge('routes_list').get('routes', [])]
              and bridge('routes_list').get('current') == 'home')

        button('Use the route lab_run').click()
        d = dialog('Use the route lab_run?')
        expect(d).to_contain_text('home')
        uncovered('use question')
        d.get_by_role('button', name='Cancel').click()
        check('Cancel changes nothing', sent('route_set_current') == [] and bridge('routes_list').get('current') == 'home')
        button('Use the route lab_run').click()
        dialog('Use the route lab_run?').get_by_role('button', name='Use this route').click()
        expect(page.get_by_test_id('route-current')).to_have_text('lab_run')
        check('after the confirmation the robot uses the new route', bridge('routes_list').get('current') == 'lab_run')
        clean('save and use')

    # ---------------------------------------------------------------- deliver: start, watch and stop a trip
    with section('Deliver: start and stop a trip'):
        page.get_by_role('link', name='Deliver').click()
        panel = page.locator('.panel')
        start = panel.get_by_role('button', name='Start trip', exact=True)
        stop = panel.get_by_role('button', name='Stop trip', exact=True)
        state = panel.locator('.trip-state')
        title = 'Start the trip to the food court and back?'
        expect(state).to_have_text('No trip is running.')
        expect(start).to_be_enabled()
        expect(stop).to_have_count(0)
        expect(panel).to_contain_text('not yet been tried on a real robot')
        check('the go / no-go list is all OK on the dock', panel.locator('.checks li').count() >= 7
              and panel.locator('.checks .tone-ok').count() == panel.locator('.checks li').count())
        page.get_by_role('radio', name='Back to the lab').check()
        expect(start).to_be_disabled()
        check('the way home is not offered on the dock', True)
        page.get_by_role('radio', name='To the food court and back').check()
        axe('Deliver, ready')

        for how in ('Space', 'Escape', 'button'):
            expect(start).to_be_enabled()
            stop_with_question_open(how, lambda: start.click(), title, 'trip_start')
            release()

        expect(start).to_be_enabled()
        start.click()
        d = dialog(title)
        yes = d.get_by_role('button', name='Start trip', exact=True)
        expect(yes).to_be_disabled()
        check('the start needs the box ticked', sent('trip_start') == [])
        uncovered('start question')
        axe('start question')
        shot('start-question')
        d.get_by_role('checkbox', name='I am next to the robot').check()
        yes.click()
        expect(state).to_have_text('A trip is running.')
        check('one start was sent, with confirm:true', [b.get('confirm') for b in sent('trip_start')] == [True])
        expect(panel.locator('.events')).to_contain_text('The trip started.')
        expect(start).to_have_count(0)
        words = panel.locator('.trip-map-words')
        expect(words).to_contain_text('the way out')
        expect(words).to_contain_text('no reported position')
        expect(page.locator('.map-notes')).to_have_count(0)
        check('the map shows the route on its saved map and names the leg', panel.locator('.stale').count() == 0)
        uncovered('trip running')
        axe('Deliver, running')
        shot('running')
        stop.click()
        expect(state).to_have_text('No trip is running.')
        expect(panel).to_contain_text('The trip was stopped.')
        check('Stop trip ends the trip, with no question', len(sent('trip_stop')) == 1
              and bridge('trip_state').get('mission') == 'stopped')
        past = panel.locator('.history > li')
        expect(past.first).to_contain_text('Stopped')
        check('the ended trip heads the list of past trips', past.count() >= 4)

        stops_by('the button before a start', lambda: estop_button().click())
        close_estop_result()
        expect(panel.locator('.checks')).to_contain_text('The drive motors are off')
        expect(start).to_be_disabled()
        r = bridge('trip_start', trip='full', confirm=True)
        check('after the e-stop the screen offers no start and the robot refuses one', r.get('ok') is False
              and ('e-stop' in r.get('error', '') or 'STOP' in r.get('error', '')), str(r)[:200])
        release()
        expect(start).to_be_enabled()

        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        no_overflow('Deliver')
        uncovered('Deliver, narrow')
        start.click()
        expect(dialog(title)).to_be_visible()
        uncovered('Deliver, narrow, start question')
        no_overflow('Deliver, narrow, start question')
        dialog(title).get_by_role('button', name='Cancel').click()
        page.set_viewport_size({'width': 1366, 'height': 860})

        page.get_by_role('link', name='Maps and routes').click()
        page.wait_for_timeout(500)
        asked = len(sent('trip_state'))
        page.wait_for_timeout(7000)
        check('the trip is not asked about once the screen is left', len(sent('trip_state')) == asked,
              '%d more' % (len(sent('trip_state')) - asked))
        clean('deliver')

    # ---------------------------------------------------------------- learn: lessons, beginner mode, runs
    def beating():
        """True while the stand-in "moving" program still writes its heartbeat."""
        def read():
            try:
                with open(BEAT) as f:
                    return f.read()
            except OSError:
                return None
        first = read()
        page.wait_for_timeout(600)
        return read() != first

    def wait_beat():
        end = time.time() + WAIT_S
        while not os.path.exists(BEAT) and time.time() < end:
            page.wait_for_timeout(100)
        return os.path.exists(BEAT)

    def region(name):
        return page.get_by_role('region', name=name, exact=True)

    def runs_of(name):
        return [b for b in sent('run') if b.get('path') == name]

    def answer_question(title, label):
        d = dialog(title)
        expect(d).to_be_visible()
        uncovered(title)
        tick = d.get_by_role('checkbox')
        if tick.count():
            tick.check()
        d.get_by_role('button', name=label, exact=True).click()

    spin_title = 'Run shape_spin.py? The robot will move'
    with section('Learn: connect, sensors and beginner mode on the dock'):
        page.get_by_role('navigation', name='Tasks').get_by_role('link', name='Learn').click()
        expect(region('1. Connect')).to_contain_text('Done')
        sensors, spin = region('2. Read the sensors'), region('4. First spin')
        expect(sensors.get_by_role('button', name='Run', exact=True)).to_be_enabled()
        expect(sensors).to_contain_text('Not done yet')
        box = page.get_by_role('switch', name='Beginner mode')
        expect(box).not_to_be_checked()
        box.check()
        expect(page.locator('.panel')).to_contain_text('does not follow beginner mode')
        end = time.time() + WAIT_S
        while api('GET', '/api/settings').get('beginner') is not True and time.time() < end:
            time.sleep(0.1)
        check('beginner mode is saved in Studio', api('GET', '/api/settings').get('beginner') is True)
        sensors.get_by_role('button', name='Run', exact=True).click()
        expect(sensors).to_contain_text('Finished.')
        expect(sensors.locator('.lesson-state')).to_have_text('Done')
        expect(sensors.locator('pre')).to_contain_text('Sensor report, stand-in')
        check('a program that does not move runs with no question', dialog().count() == 0
              and runs_of('sensor_report.py')[0].get('motion') is False)
        spin.get_by_role('button', name='Run', exact=True).click()
        expect(spin.get_by_role('alert')).to_contain_text('on the dock')
        check('beginner mode starts nothing that moves on the dock', runs_of('shape_spin.py') == [] and dialog().count() == 0)
        axe('Learn')
        uncovered('Learn')
        clean('lessons on the dock')

    with section('Learn: undock and first spin'):
        undock_step, spin = region('3. Undock'), region('4. First spin')
        button('Undock').click()
        check('undock asks first', sent('undock') == [])
        answer_question('Undock? The robot will move', 'Undock')
        expect(undock_step.locator('.lesson-state')).to_have_text('Done')
        check('one confirmed undock was sent', [b.get('confirmed') for b in sent('undock')] == [True])

        spin.get_by_role('button', name='Dry run first').click()
        d = dialog('Dry run of shape_spin.py: the robot should not move')
        expect(d).to_be_visible()
        d.get_by_role('button', name='Dry run', exact=True).click()
        expect(spin).to_contain_text('Dry run finished')
        expect(spin.locator('.lesson-state')).to_have_text('Not done yet')
        check('a dry run is sent without --yes and does not tick the spin', runs_of('shape_spin.py')[-1]['args'] == ['--dry-run'])

        # Space straight after the yes, without waiting for anything.
        spin.get_by_role('button', name='Run', exact=True).click()
        d = dialog(spin_title)
        d.get_by_role('checkbox').check()
        before = stops()
        with page.expect_response('**/api/estop'):
            d.get_by_role('button', name='Run', exact=True).click()
            page.keyboard.press('Space')
        check('E-stop by Space immediately after the yes of a moving start', stops() == before + 1, '%d requests' % (stops() - before))
        close_estop_result()
        page.wait_for_timeout(1500)
        check('nothing is left moving after it', not beating())
        release()

        # Space while it runs, with the focus where Studio put it.
        if os.path.exists(BEAT):
            os.remove(BEAT)
        n = len(runs_of('shape_spin.py'))
        spin.get_by_role('button', name='Run', exact=True).click()
        answer_question(spin_title, 'Run')
        check('the moving stand-in runs', wait_beat() and beating())
        check('a confirmed real run adds --yes', len(runs_of('shape_spin.py')) == n + 1
              and runs_of('shape_spin.py')[-1]['args'] == ['--yes'] and runs_of('shape_spin.py')[-1]['confirmed'] is True)
        focused = page.evaluate('document.activeElement && document.activeElement.className')
        check('the focus is on the run, not on a button', focused == 'run-panel', str(focused))
        uncovered('a run under way')
        axe('Learn, running')
        shot('spin-running')
        stops_by('Space during a run', lambda: page.keyboard.press('Space'))
        close_estop_result()
        page.wait_for_timeout(1500)
        check('the E-stop ends the running program', not beating())
        expect(spin).to_contain_text('Stopped')
        expect(spin.locator('.lesson-state')).to_have_text('Not done yet')
        release()
        clean('undock and spin')

    with section('Programs and code: a failure, a moving run, a narrow window'):
        page.get_by_role('link', name='Programs and code').click()
        listed = page.get_by_role('list', name='Programs on the robot')
        expect(listed).to_be_visible()
        expect(page.get_by_test_id('hidden-count')).to_contain_text('3 advanced program(s)')
        check('beginner mode hides advanced programs and the shared code', listed.get_by_role('button', name=re.compile(
            r'drive_test\.py,|motion_shapes\.py,|more_shapes\.py,|motion_common\.py,')).count() == 0)
        listed.get_by_role('button', name=re.compile(r'lidar_snapshot\.py,')).click()
        opened = region('lidar_snapshot.py')
        opened.get_by_role('button', name='Run', exact=True).click()
        expect(opened.locator('.run-state')).to_contain_text('A file or package it needs is not on the robot')
        expect(opened.locator('pre')).to_contain_text('no_such_module_for_the_studio_test')
        check('a failure is one sentence with the full output under it', True)
        axe('Programs, a failed run')

        page.get_by_role('navigation', name='Tasks').get_by_role('link', name='Learn').click()
        box = page.get_by_role('switch', name='Beginner mode')
        box.click()      # off shows only once Studio has saved it
        expect(box).not_to_be_checked()
        page.get_by_role('link', name='Programs and code').click()
        listed.get_by_role('button', name=re.compile(r'drive_test\.py,')).click()
        opened = region('drive_test.py')
        check('no dry run is offered where the list has none', opened.get_by_role('button', name='Dry run first').count() == 0)
        opened.get_by_role('button', name='Run', exact=True).click()
        check('a moving program asks before anything is sent', runs_of('drive_test.py') == [])
        answer_question('Run drive_test.py? The robot will move', 'Run')
        expect(opened.locator('.run-state')).to_have_text('Finished.')
        check('it was sent once, confirmed, with no argument added', [(b['args'], b['motion'], b['confirmed'])
              for b in runs_of('drive_test.py')] == [([], True, True)])

        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        no_overflow('Programs, narrow')
        uncovered('Programs, narrow')
        listed.get_by_role('button', name=re.compile(r'shape_spin\.py,')).click()
        if os.path.exists(BEAT):
            os.remove(BEAT)
        opened = region('shape_spin.py')
        opened.get_by_role('button', name='Run', exact=True).click()
        answer_question(spin_title, 'Run')
        check('the moving stand-in runs (narrow)', wait_beat())
        uncovered('narrow, focus moved to the run')
        stop_box = opened.get_by_role('button', name='Stop shape_spin.py').bounding_box()
        check('the Stop button of the run is in view', stop_box is not None and stop_box['y'] >= 0
              and stop_box['y'] + stop_box['height'] <= 780, str(stop_box))
        no_overflow('Programs, narrow, running')
        shot('programs-narrow-running')
        page.get_by_role('button', name='Stop all programs').click()
        expect(opened.locator('.run-state')).to_have_text('Stopped: you asked it to stop.')
        page.wait_for_timeout(600)
        check('Stop all ends it', not beating())
        page.set_viewport_size({'width': 1366, 'height': 860})
        clean('programs')

    arm_title = 'Arm driving? The robot will move when you use the keys or the stick'

    def moves():
        return sent('teleop')

    def offs():
        return [b for b in sent('teleop_arm') if b.get('on') is False]

    def wait_for(label, cond):
        end = time.time() + WAIT_S
        while not cond() and time.time() < end:
            page.wait_for_timeout(50)
        check(label, cond())

    def arm():
        button('Arm driving').click()
        answer_question(arm_title, 'Arm driving')
        expect(page.locator('.drive-state')).to_contain_text('Driving is armed')

    def speed(b):
        return (b.get('vx'), b.get('wz'))

    with section('Drive: arm, keys, E-stop, leaving the screen'):
        page.get_by_role('navigation', name='Tasks').get_by_role('link', name='Drive').click()
        expect(button('Arm driving')).to_be_enabled()
        page.keyboard.down('ArrowUp')
        page.wait_for_timeout(300)
        page.keyboard.up('ArrowUp')
        check('nothing is sent before driving is armed', moves() == [] and sent('teleop_arm') == [])
        arm()
        focused = page.evaluate('document.activeElement && document.activeElement.className')
        check('the focus is on the drive pad, where Space stops', focused == 'drive-pad', str(focused))
        uncovered('Drive, armed')
        axe('Drive, armed')
        shot('drive-armed')

        page.keyboard.down('ArrowUp')
        wait_for('a held key sends the speed again and again', lambda: len(moves()) >= 3)
        check('at the saved speed, forward only', speed(moves()[0]) == (0.15, 0), str(moves()[0]))
        expect(page.get_by_test_id('drive-echo')).to_contain_text('0.15 m/s')
        page.keyboard.up('ArrowUp')
        wait_for('letting go sends zero at once', lambda: speed(moves()[-1]) == (0, 0))
        n = len(moves())
        page.wait_for_timeout(500)
        check('and nothing after it', len(moves()) == n, '%d more' % (len(moves()) - n))

        page.keyboard.down('ArrowLeft')
        wait_for('turning', lambda: speed(moves()[-1]) == (0, 0.6))
        done = len(offs())
        stops_by('Space while an arrow key is held', lambda: page.keyboard.press('Space'))
        expect(page.locator('.drive-state')).to_have_text('Driving is off.')
        wait_for('the E-stop disarms', lambda: len(offs()) > done)
        n = len(moves())
        page.wait_for_timeout(500)
        check('a key still held sends nothing after the stop', len(moves()) == n)
        page.keyboard.up('ArrowLeft')
        check('the bridge is disarmed', 'not armed' in str(bridge('teleop', vx=0.1, wz=0.0).get('error', '')))
        close_estop_result()
        release()

        arm()
        theme = button(re.compile('theme'), exact=False)
        before = theme.get_attribute('aria-label')
        theme.focus()
        stops_by('Space with the focus on a button while armed', lambda: page.keyboard.press('Space'))
        check('and the button was not pressed', theme.get_attribute('aria-label') == before)
        close_estop_result()
        release()

        arm()
        done = len(offs())
        page.keyboard.down('w')
        wait_for('driving by W', lambda: speed(moves()[-1]) == (0.15, 0))
        page.get_by_role('navigation', name='Tasks').get_by_role('link', name='Maps and routes').click()
        wait_for('leaving the screen disarms', lambda: len(offs()) > done)
        n = len(moves())
        page.wait_for_timeout(500)
        page.keyboard.up('w')
        check('nothing is sent after leaving', len(moves()) == n)
        check('the bridge is disarmed after leaving', 'not armed' in str(bridge('teleop', vx=0.1, wz=0.0).get('error', '')))
        clean('drive')

    with section('Drive: dock and undock, narrow window, the stick'):
        page.get_by_role('navigation', name='Tasks').get_by_role('link', name='Drive').click()
        arm()
        done = len(offs())
        button('Dock').click()
        check('dock asks first and switches driving off', sent('dock') == [] and len(offs()) > done)
        answer_question('Dock? The robot will move', 'Dock')
        expect(page.locator('.drive')).to_contain_text('The robot is on the dock.')
        check('one confirmed dock was sent', [b.get('confirmed') for b in sent('dock')] == [True])
        expect(button('Arm driving')).to_be_disabled()
        button('Undock').click()
        answer_question('Undock? The robot will move', 'Undock')
        expect(button('Arm driving')).to_be_enabled()

        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        no_overflow('Drive, narrow')
        uncovered('Drive, narrow')
        arm()
        stick = page.get_by_role('group', name='Drive stick')
        page.wait_for_timeout(300)
        box = stick.bounding_box()
        check('after arming the whole stick is in view, at least 180 px wide',
              box is not None and box['y'] >= 0 and box['y'] + box['height'] <= 780 and box['width'] >= 180, str(box))
        uncovered('Drive, narrow, armed')
        no_overflow('Drive, narrow, armed')
        n = len(moves())
        page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        page.mouse.down()
        page.mouse.move(box['x'] + box['width'] / 2, box['y'] - 20, steps=5)
        wait_for('the stick drives forward', lambda: len(moves()) > n and speed(moves()[-1]) == (0.15, 0))
        shot('drive-narrow')
        page.mouse.up()
        wait_for('letting the stick go sends zero', lambda: speed(moves()[-1]) == (0, 0))
        n = len(moves())
        page.wait_for_timeout(500)
        check('and nothing after it (stick)', len(moves()) == n)
        button('Disarm driving').click()
        page.set_viewport_size({'width': 1366, 'height': 860})
        clean('drive narrow')

    # ---------------------------------------------------------------- narrow window
    with section('narrow window'):
        page.get_by_role('link', name='Maps and routes').click()
        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        no_overflow('plan step')
        uncovered('narrow')
        for name in ('1. Map', '2. Dock', '3. Way out', '4. Way back', '5. Keepouts', '6. Plan'):
            button(name).click()
            no_overflow(name)
        button('6. Plan').scroll_into_view_if_needed()
        uncovered('narrow, scrolled')
        shot('narrow')
        axe('narrow')
        button('Use the route home').click()
        expect(dialog('Use the route home?')).to_be_visible()
        uncovered('narrow, use question')
        no_overflow('narrow, use question')
        shot('narrow-question')
        dialog('Use the route home?').get_by_role('button', name='Cancel').click()
        stop_with_question_open('button', lambda: button('Use the route home').click(), 'Use the route home?', 'route_set_current')
        release()
        stop_with_question_open('Space', lambda: button('Use the route home').click(), 'Use the route home?', 'route_set_current')
        release()
        stop_with_question_open('Escape', lambda: button('Use the route home').click(), 'Use the route home?', 'route_set_current')
        release()
        clean('narrow')


    # ---------------------------------------------------------------- code, files and the robot menu
    code_dir = os.path.join(ROBOT, 'robot_code')
    local_dir = os.path.join(TMP, 'local')
    demo = os.path.join(code_dir, 'my_demo.py')

    def disk(path):
        try:
            with open(path, encoding='utf-8') as f:
                return f.read()
        except OSError:
            return None

    def write(path, text):
        with open(path, 'w', encoding='utf-8', newline='\n') as f:
            f.write(text)

    def tasks():
        return page.get_by_role('navigation', name='Tasks')

    def tab(name):
        return page.locator('.panel .step-tabs').get_by_role('link', name=name, exact=True)

    def editor(name):
        return page.get_by_role('textbox', name='Code of ' + name)

    def type_code(name, text):
        editor(name).click()
        page.keyboard.press('Control+a')
        page.keyboard.insert_text(text)

    write(demo, "print('first', flush=True)\n")
    with section('Code: open, edit, save and the overwrite question'):
        page.set_viewport_size({'width': 1366, 'height': 860})
        check('beginner mode off for the editor', api('POST', '/api/settings', {'beginner': False}).get('ok') is True)
        tasks().get_by_role('link', name='Programs and code').click()
        tab('Code').click()
        page.locator('.file-list').get_by_role('button', name='my_demo.py', exact=True).click()
        expect(editor('my_demo.py')).to_contain_text('first')
        type_code('my_demo.py', "print('second', flush=True)\n")
        expect(page.locator('.editor-head')).to_contain_text('Unsaved changes')
        check('an edit is not on the robot until saved', 'first' in disk(demo))
        page.keyboard.press('Control+s')
        expect(page.locator('.editor-head')).to_contain_text('Saved to the robot at')
        check('Ctrl+S saves to the robot and keeps the old file', 'second' in disk(demo) and 'first' in (disk(demo + '.bak') or ''))
        write(demo, "print('changed by someone else', flush=True)\n")
        type_code('my_demo.py', "print('third', flush=True)\n")
        button('Save to robot').click()
        d = dialog('This file changed on the robot')
        expect(d).to_be_visible()
        uncovered('overwrite question')
        axe('overwrite question')
        d.get_by_role('button', name='Cancel').click()
        expect(page.locator('.editor-head')).to_contain_text('Not saved')
        check('Cancel writes nothing over the other change', 'someone else' in disk(demo))
        button('Save to robot').click()
        dialog('This file changed on the robot').get_by_role('button', name='Save anyway').click()
        expect(page.locator('.editor-head')).to_contain_text('Saved to the robot at')
        check('Save anyway writes it and keeps the newer copy as .bak',
              'third' in disk(demo) and 'someone else' in (disk(demo + '.bak') or ''))
        shot('code')
        axe('code editor')
        uncovered('code editor')
        clean('code save')

    with section('Code: keys in the editor and leaving with unsaved changes'):
        editor('my_demo.py').click()
        page.keyboard.press('Control+End')
        before = stops()
        page.keyboard.press('Space')
        page.keyboard.press('Escape')
        page.wait_for_timeout(300)
        check('Space and Escape in the editor do not stop', stops() == before)
        stops_by('Ctrl+Shift+E inside the editor', lambda: page.keyboard.press('Control+Shift+E'))
        close_estop_result()
        release()
        tasks().get_by_role('link', name='Drive').click()
        d = dialog('Leave without saving?')
        expect(d).to_contain_text('my_demo.py')
        uncovered('leave question')
        d.get_by_role('button', name='Cancel').click()
        expect(editor('my_demo.py')).to_be_visible()
        expect(page).to_have_url(re.compile('#/code/edit$'))
        check('Cancel stays in the editor', True)
        stop_with_question_open('button', lambda: tab('Files').click(), 'Leave without saving?', 'write_file')
        release()
        expect(editor('my_demo.py')).to_be_visible()
        check('after the e-stop the editor is still there with the text', 'third' in editor('my_demo.py').inner_text())
        button('Revert').click()
        dialog('Throw away your changes?').get_by_role('button', name='Revert').click()
        expect(page.locator('.editor-head')).not_to_contain_text('Unsaved changes')
        clean('code keys')

    with section('Code: run from the editor'):
        type_code('my_demo.py', "print('run from the editor', flush=True)\n")
        button('Save and run').click()
        out = page.get_by_role('region', name='Output')
        expect(out.locator('pre')).to_contain_text('run from the editor')
        expect(out).to_contain_text('Finished.')
        check('Save and run saves first, then runs', 'run from the editor' in disk(demo))
        if os.path.exists(BEAT):
            os.remove(BEAT)
        page.locator('.file-list').get_by_role('button', name='shape_spin.py', exact=True).click()
        expect(editor('shape_spin.py')).to_be_visible()
        done = len(runs_of('shape_spin.py'))
        button('Save and run').click()
        answer_question(spin_title, 'Run')
        check('the moving program starts after the question', wait_beat() and len(runs_of('shape_spin.py')) == done + 1)
        focused = page.evaluate('document.activeElement && document.activeElement.className')
        check('the focus is on the output, where Space stops', focused == 'run-panel', str(focused))
        stops_by('Space after a start from the editor', lambda: page.keyboard.press('Space'))
        check('and the program stopped', not beating())
        close_estop_result()
        release()
        clean('code run')

    with section('Files: compare, upload and the delete question'):
        os.makedirs(local_dir, exist_ok=True)
        write(os.path.join(local_dir, 'up_me.py'), "print('uploaded')\n")
        tab('Files').click()
        field('Folder on this computer').fill(local_dir)
        button('Use these folders').click()
        table = page.get_by_role('table', name='Files on this computer and on the robot')

        def compared(name):
            return table.locator('tbody tr').filter(
                has=page.get_by_role('radio', name='Select %s for Sync and run' % name, exact=True))
        expect(compared('up_me.py')).to_contain_text('New (only here)')
        expect(compared('my_demo.py')).to_contain_text('Robot only')
        button('Preview upload (dry run)').click()
        last = page.get_by_role('region', name='Last transfer')
        expect(last).to_contain_text('Preview, nothing changed')
        check('a preview copies nothing', not os.path.exists(os.path.join(code_dir, 'up_me.py')))
        box = page.get_by_role('checkbox', name=re.compile('also delete files'))
        box.check()
        button('Upload changes').click()
        d = dialog(re.compile(r'Delete \d+ files on the robot\?'))
        expect(d).to_contain_text('my_demo.py')
        uncovered('delete question')
        axe('delete question')
        d.get_by_role('button', name='Cancel').click()
        check('Cancel copies and deletes nothing', os.path.exists(demo) and not os.path.exists(os.path.join(code_dir, 'up_me.py')))
        box.uncheck()
        button('Upload changes').click()
        expect(last).to_contain_text('Done')
        check('the file is on the robot and nothing was deleted',
              'uploaded' in (disk(os.path.join(code_dir, 'up_me.py')) or '') and os.path.exists(demo))
        expect(compared('up_me.py')).to_contain_text('Same')
        shot('files')
        axe('files')
        clean('files')

    menu_file = os.path.join(code_dir, 'menu', 'menu.yaml')
    with section('Robot menu: change, save and leave'):
        tasks().get_by_role('link', name='Robot', exact=True).click()
        tab('Robot menu').click()
        expect(page.locator('.panel')).to_contain_text('The robot shows the standard menu.')
        page.get_by_role('switch', name='Show Help on the robot').uncheck()
        expect(page.locator('.panel')).to_contain_text('Not saved yet')
        tasks().get_by_role('link', name='Deliver').click()
        dialog('Leave without saving?').get_by_role('button', name='Cancel').click()
        expect(page).to_have_url(re.compile('#/robot/menu$'))
        button('Save to the robot').click()
        d = dialog('Save the menu to the robot?')
        expect(d).to_contain_text('menu.yaml.bak')
        uncovered('menu save question')
        check('nothing is written before the yes', not os.path.exists(menu_file))
        d.get_by_role('button', name='Save to the robot').click()
        expect(page.locator('.banners')).to_contain_text('The menu is saved on the robot.')
        check('the robot has the changed menu', 'hide: [help]' in (disk(menu_file) or ''))
        check('the save sent confirm:true', [b.get('confirm') for b in sent('menu_put')] == [True])
        shot('menu')
        axe('robot menu')
        uncovered('robot menu')
        clean('robot menu')

    with section('Code, files and menu: narrow window'):
        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        no_overflow('menu')
        uncovered('menu, narrow')
        page.get_by_role('button', name='Add entry').click()
        no_overflow('menu entry form')
        page.get_by_role('button', name='Cancel', exact=True).click()
        tasks().get_by_role('link', name='Programs and code').click()
        tab('Code').click()
        page.locator('.file-list').get_by_role('button', name='my_demo.py', exact=True).click()
        expect(editor('my_demo.py')).to_be_visible()
        no_overflow('code')
        button('Save to robot').scroll_into_view_if_needed()
        uncovered('code, narrow')
        shot('code-narrow')
        write(demo, "print('newer', flush=True)\n")
        type_code('my_demo.py', "print('mine', flush=True)\n")
        button('Save to robot').click()
        expect(dialog('This file changed on the robot')).to_be_visible()
        uncovered('code, narrow, overwrite question')
        no_overflow('code, narrow, overwrite question')
        dialog('This file changed on the robot').get_by_role('button', name='Save anyway').click()
        expect(page.locator('.editor-head')).to_contain_text('Saved to the robot at')
        tab('Files').click()
        expect(page.get_by_role('table', name='Files on this computer and on the robot')).to_be_visible()
        no_overflow('files')
        uncovered('files, narrow')
        shot('files-narrow')
        page.set_viewport_size({'width': 1366, 'height': 860})
        clean('new screens, narrow')

    with section('Build a map: start, save, rename and delete'):
        page.set_viewport_size({'width': 1366, 'height': 860})
        tasks().get_by_role('link', name='Maps and routes').click()
        tab('Build and save maps').click()
        state = page.get_by_test_id('mapping-state')
        expect(state).to_have_text('Not mapping')
        uncovered('build a map')
        button('Start mapping').click()
        expect(state).to_have_text('Mapping')
        button('Save map').click()
        field('Map name').fill('e2e_map')
        button('Save under this name').click()
        expect(page.get_by_test_id('mapping-saved')).to_contain_text('e2e_map')
        row = page.get_by_test_id('map-row-e2e_map')
        expect(row).to_be_visible()
        button('Save map').click()
        field('Map name').fill('e2e_map')
        button('Save under this name').click()
        d = dialog('Replace the map?')
        expect(d).to_be_visible()
        uncovered('replace map question')
        d.get_by_role('button', name='Cancel').click()
        button('Cancel').click()
        shot('build-map')
        axe('build a map')
        button('Stop mapping').click()
        dialog('Stop mapping?').get_by_role('button', name='Stop mapping').click()
        expect(state).to_have_text('Not mapping')
        button('Show the preview of e2e_map').click()
        expect(page.get_by_role('img', name='Preview of the map e2e_map')).to_be_visible()
        button('Rename e2e_map').click()
        field('New name for e2e_map').fill('e2e_hall')
        button('Rename map').click()
        expect(page.get_by_test_id('map-row-e2e_hall')).to_be_visible()
        with page.expect_download() as got:
            button('Download e2e_hall').click()
        check('the map is downloaded as a zip', got.value.suggested_filename == 'e2e_hall.zip', got.value.suggested_filename)
        button('Delete e2e_hall').click()
        dialog('Delete e2e_hall?').get_by_role('button', name='Cancel').click()
        check('Cancel deletes nothing', not sent('map_delete'))
        button('Delete e2e_hall').click()
        dialog('Delete e2e_hall?').get_by_role('button', name='Delete map').click()
        expect(page.get_by_test_id('map-row-e2e_hall')).to_have_count(0)
        clean('build a map')

    def robot_tab(name):
        tasks().get_by_role('link', name='Robot', exact=True).click()
        tab(name).click()

    with section('Wi-Fi: ask first, add a network, keep no password'):
        robot_tab('Wi-Fi')
        saved = page.get_by_role('list', name='Saved networks on the robot')
        expect(saved).to_be_visible()
        uncovered('wi-fi')
        page.get_by_role('button', name=re.compile(r'^Join Turtlebot4$')).click()
        d = dialog(re.compile('Join Turtlebot4'))
        expect(d).to_be_visible()
        uncovered('join hotspot question')
        d.get_by_role('button', name='Cancel').click()
        page.get_by_role('combobox', name='Network name (SSID)').or_(field('Network name (SSID)')).first.fill('e2e-net')
        pw = page.get_by_label(re.compile('^Wi-Fi password'))
        pw.fill('not-a-real-password')
        add = page.get_by_role('button', name=re.compile('^Add .e2e-net. to the robot$'))
        add.click()
        d = dialog(re.compile('to the robot'))
        expect(d).to_be_visible()
        axe('add network question')
        d.get_by_role('button', name='Open terminal').click()
        progress = page.get_by_role('region', name='Adding a network')
        expect(progress).to_be_visible()
        expect(progress).to_contain_text('saved on the robot', timeout=40_000)
        check('the password box is empty afterwards', pw.input_value() == '')
        stored = page.evaluate('JSON.stringify(sessionStorage) + JSON.stringify(localStorage)')
        check('the password is not stored in the window', 'not-a-real-password' not in stored)
        shot('wifi')
        axe('wi-fi')
        clean('wi-fi')

    with section('Logs, settings, help, topics and charts'):
        robot_tab('Logs')
        button('Fetch log').click()
        expect(page.locator('.logbox .logline').first).to_be_visible()
        axe('logs')
        uncovered('logs')

        robot_tab('Settings')
        user = field('Robot user')
        expect(user).to_be_visible()
        was = user.input_value()
        user.fill(was + 'x')
        tasks().get_by_role('link', name='Deliver').click()
        d = dialog('Leave without saving?')
        expect(d).to_be_visible()
        d.get_by_role('button', name='Cancel').click()
        button('Save settings').click()
        expect(page.locator('.banners')).to_contain_text('Settings saved.')
        check('Studio has the new setting', api('GET', '/api/settings').get('robot_user') == was + 'x')
        user.fill(was)
        button('Save settings').click()
        expect(page.locator('.panel')).to_contain_text('No changes to save.')
        axe('settings')
        uncovered('settings')

        robot_tab('Help and tools')
        button('Show diagnostics').click()
        expect(page.get_by_role('textbox', name='Diagnostics text')).not_to_have_value('')
        button('Quit Studio').click()
        dialog('Quit Studio?').get_by_role('button', name='Cancel').click()
        axe('help and tools')
        uncovered('help and tools')

        robot_tab('Topics')
        first = page.get_by_role('button', name=re.compile('^Watch .')).first
        expect(first).to_be_visible()
        topic = first.get_attribute('aria-label')[len('Watch '):]
        first.click()
        latest = page.get_by_label('Latest message of ' + topic)
        expect(latest).not_to_contain_text('waiting for the first message')
        axe('topics')
        uncovered('topics')
        button('Stop watching ' + topic).click()
        expect(latest).to_have_count(0)

        robot_tab('Charts')
        expect(page.locator('.chart .uplot').first).to_be_visible()
        button('5 min').click()
        shot('charts')
        axe('charts')
        uncovered('charts')
        stops_by('Space on the charts', lambda: (on_page(), page.keyboard.press('Space')))
        close_estop_result()
        release()
        clean('logs, settings, help, topics and charts')

    with section('Status, readouts, setup and alerts'):
        robot_tab('Setup')
        expect(step_word(1)).to_have_text('Done')
        for how, press in (('Space', lambda: (on_page(), page.keyboard.press('Space'))),
                           ('Escape', lambda: page.keyboard.press('Escape')),
                           ('the button', lambda: estop_button().click())):
            uncovered('wizard open')
            stops_by(how + ' with the wizard open', press)
            close_estop_result()
        release()

        robot_tab('Status')
        charge = page.get_by_label('Battery').locator('dd').first
        expect(charge).to_contain_text('%')
        button('Run health check').click()
        expect(page.get_by_role('list', name='Health check results')).to_be_visible()
        check('lidar off from the test', bridge('lidar', on=False).get('ok') is True)
        dock_state = page.get_by_label('Dock and E-stop').locator('dd').first
        expect(dock_state).to_have_text(re.compile('^(docked|not docked)$'))
        if dock_state.inner_text() == 'docked':
            button('Undock').click()
            dialog().get_by_role('button', name='Undock').click()
            expect(dock_state).to_have_text('not docked', timeout=30_000)
        start = button('Start lidar motor')
        expect(start).to_be_visible(timeout=30_000)
        shot('status')
        axe('status')
        start.click()
        expect(start).to_have_count(0, timeout=30_000)
        check('Start lidar motor brings the scans back', len(sent('lidar')) == 1, str(sent('lidar')))
        uncovered('status')

        tasks().get_by_role('link', name='Drive', exact=True).click()
        readout = lambda name: page.locator('.panel dl[aria-label="Readouts"] div', has_text=name).locator('dd')
        expect(readout('Nearest obstacle')).to_contain_text(' m')
        expect(readout('Lidar')).to_contain_text('points')
        expect(readout('Position')).to_contain_text(' m')
        expect(readout('Heading')).to_contain_text('\u00b0')
        expect(readout('Speed')).to_contain_text('m/s')
        check('the Drive readouts show the lidar and the wheels', True)
        button('Clear trail').click()
        expect(readout('Path')).to_have_text(re.compile('^(0 points|1 point)$'))
        shot('readouts')
        axe('drive readouts')
        uncovered('drive readouts')

        count = page.get_by_test_id('alerts')
        expect(count).to_have_text(re.compile('new'))
        count.get_by_role('link').click()
        expect(page.get_by_role('list', name='Alerts, newest first')).to_be_visible()
        expect(count).to_have_text('none new')
        check('showing the alerts clears the unread count', True)
        axe('alerts')
        uncovered('alerts')
        clean('status, readouts, setup and alerts')

    with section('Remaining screens: narrow window'):
        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        for name in ('Connection', 'Status', 'Setup', 'Alerts', 'Wi-Fi', 'Logs', 'Settings', 'Help and tools', 'Topics', 'Charts'):
            robot_tab(name)
            page.wait_for_timeout(500)
            no_overflow(name)
            uncovered(name + ', narrow')
            shot('narrow-' + re.sub(r'\W+', '-', name))
        tasks().get_by_role('link', name='Drive', exact=True).click()
        no_overflow('Drive readouts')
        uncovered('Drive readouts, narrow')
        shot('narrow-readouts')
        tasks().get_by_role('link', name='Maps and routes').click()
        tab('Build and save maps').click()
        expect(page.get_by_test_id('mapping-state')).to_be_visible()
        no_overflow('build a map')
        uncovered('build a map, narrow')
        shot('narrow-build-map')
        page.set_viewport_size({'width': 1366, 'height': 860})
        clean('remaining screens, narrow')

    with section('Ghost drive: the path on the map, nothing sent'):
        square = os.path.join(code_dir, 'shape_square.py')
        write(square, "print('stand-in')\n")
        tasks().get_by_role('link', name='Programs and code').click()
        button('Refresh the list').click()
        listed = page.get_by_role('list', name='Programs on the robot')
        note = page.locator('.map-notes')
        before = len(calls)
        listed.get_by_role('button', name=re.compile(r'shape_square\.py,')).click()
        expect(note).to_contain_text('Approximate path of shape_square.py')
        canvas = page.get_by_test_id('map-canvas')
        shot('ghost-square')
        first = canvas.screenshot()
        region('shape_square.py').get_by_role('textbox', name='Side (m)').fill('1')
        page.wait_for_timeout(600)
        check('the drawn path follows the form', canvas.screenshot() != first)
        check('drawing it sends no command', not [c for c in calls[before:] if c[0] == '/api/bridge'
                                                  and c[1].get('cmd') in ('run', 'teleop', 'dock', 'undock')],
              str(calls[before:])[:200])
        check('it never says the way is clear', 'is clear' not in page.locator('body').inner_text())
        uncovered('ghost drive')
        axe('ghost drive')
        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        no_overflow('ghost drive, narrow')
        uncovered('ghost drive, narrow')
        shot('narrow-ghost')
        page.set_viewport_size({'width': 1366, 'height': 860})
        listed.get_by_role('button', name=re.compile(r'shape_spin\.py,')).click()
        expect(note).to_contain_text('Approximate path of shape_spin.py')
        shot('ghost-spin')
        tasks().get_by_role('link', name='Robot').click()
        expect(page.get_by_text('Approximate path of')).to_have_count(0)
        os.remove(square)
        clean('ghost drive')

    with section('Practice with no robot'):
        def saved():
            with open(os.path.join(CFG, 'settings.json'), 'rb') as f:
                return f.read()

        robot_tab('Connection')
        check('not offered while connected', button('Practise with no robot').count() == 0)
        button('Disconnect').click()
        expect(button('Practise with no robot')).to_be_visible()
        shot('practice-offer')
        axe('practice offered')
        settings_before = saved()
        button('Practise with no robot').click()
        label = page.get_by_test_id('practice')
        expect(label).to_contain_text('Practice: simulated robot')
        expect(page.get_by_test_id('robot-name')).to_contain_text('(simulated)')     # connected, not still starting
        check('practice has its own folder', os.path.isdir(os.path.join(CFG, 'practice_home', 'robot_code', 'maps')))
        check('a run is refused in practice', bridge('run', path='sensor_report.py').get('ok') is False)
        check('copying is refused in practice', api('POST', '/api/sync', {'direction': 'up', 'local_dir': TMP})
              .get('ok') is False)
        uncovered('practice')
        shot('practice')
        axe('practice')
        for how, press in (('Space', lambda: (on_page(), page.keyboard.press('Space'))),
                           ('Escape', lambda: page.keyboard.press('Escape')),
                           ('the button', lambda: estop_button().click())):
            stops_by(how + ' in practice', press)
            close_estop_result()
        release()
        tasks().get_by_role('link', name='Maps and routes').click()
        expect(page.get_by_role('button', name=re.compile('demo_room'))).to_be_visible()
        expect(label).to_be_visible()
        r = bridge('route_plan', name='practice_run', map='demo_room', dock_pose={'x': 0.0, 'y': 0.0, 'yaw': 180.0},
                   outbound=[{'x': -1.8, 'y': 0.0, 'yaw': 180.0}])
        check('a route plans on the sample map', r.get('ok') is True, str(r)[:200])
        tasks().get_by_role('link', name='Learn').click()
        expect(page.get_by_text('Practice with a simulated robot does not tick any step.')).to_be_visible()
        check('no lesson is ticked in practice', page.locator('.lesson-state.tone-ok').count() == 0)
        page.set_viewport_size({'width': 390, 'height': 780})
        page.wait_for_timeout(300)
        no_overflow('practice, narrow')
        uncovered('practice, narrow')
        expect(label).to_be_in_viewport()
        shot('narrow-practice')
        stops_by('the button in practice, narrow', lambda: estop_button().click())
        close_estop_result()
        label.get_by_role('button', name='Leave practice').click()
        expect(label).to_have_count(0)
        expect(page.locator('.banners').get_by_role('button', name='Release e-stop')).to_have_count(0)
        page.set_viewport_size({'width': 1366, 'height': 860})
        check('the saved settings are as before', saved() == settings_before)
        robot_tab('Connection')
        button('Connect').click()
        expect(page.get_by_test_id('robot-name')).to_contain_text('(simulated)')
        expect(label).to_have_count(0)
        clean('practice')


try:
    if TOKEN is not None:
        run()
finally:
    try:
        api('POST', '/api/quit', {})
    except Exception:
        pass
    try:
        proc.wait(8)
    except subprocess.TimeoutExpired:
        proc.kill()
    check('studio.py stopped', proc.poll() is not None)
    shutil.rmtree(TMP, ignore_errors=True)

print('\ntime: %d s in total' % (time.time() - T_START))
print('\n%d failure(s)' % fails)
sys.exit(fails)
