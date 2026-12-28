"""End-to-end test of the TurtleBot Studio 3.0 interface (/v3/) in a real browser (Playwright, installed Edge or Chrome,
else Chromium).

It starts `studio.py --fake --no-browser --stay-open` with a NEW temporary STUDIO_CONFIG_DIR, HOME and fake robot home
(STUDIO_BRIDGE_HOME), then: connects, stops by Space, Escape and the button (also with a dialog open), releases with a
confirmation, draws a route on the fake robot's saved map, plans, rehearses and saves it, makes it the current route, starts and stops
a simulated delivery trip, and checks a narrow window. Planning runs the repository's delivery tools (PyYAML needed). No robot, no ROS, nothing outside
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
    from playwright.sync_api import sync_playwright, expect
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

    # ---------------------------------------------------------------- open and connect
    with section('open /v3/ and connect'):
        page.goto('%s/v3/?token=%s#/robot' % (BASE, TOKEN))
        expect(page.get_by_role('heading', name='Robot', exact=True)).to_be_visible()
        check('the token is removed from the address bar', 'token=' not in page.url, page.url)
        connect = button('Connect')
        if connect.count():
            expect(connect).to_be_enabled()
            connect.click()
        expect(page.get_by_test_id('robot-name')).to_contain_text('(simulated)')
        expect(button('Disconnect')).to_be_visible()
        check('connected to the simulated robot', True)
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

    # ---------------------------------------------------------------- narrow window
    with section('narrow window'):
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
