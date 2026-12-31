"""Offline tests of the "where is my food" phone page of TurtleBot Studio (tools/studio/desktop/phone_page.py, read
from the built studio.py): read only, off by default, on its own port behind a secret link, and never able to send
anything to the robot.

No robot, no network, no ROS. Studio runs in this process with --fake (the phone page then binds 127.0.0.1 only; these
tests never bind 0.0.0.0). Part A checks the pure functions, part B the running server and poller.
Usage: python test_studio_phone.py     (prints PASS/FAIL, exit code = number of failures)
"""
import http.client
import importlib.util
import json
import os
import socket
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(HERE, '..', '..', 'tools', 'studio'))
OUT = tempfile.mkdtemp(prefix='tb4_studio_phone_')
fails = 0


def check(name, cond, info=''):
    global fails
    print((('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else '')).encode('ascii', 'replace').decode(), flush=True)
    if not cond:
        fails += 1


def load():
    spec = importlib.util.spec_from_file_location('phone_studio', os.path.join(STUDIO_DIR, 'studio.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load()


# ---------------------------------------------------------------- A. pure functions
def ev(name, detail='', run='r1'):
    return {'run': run, 'time': '2026-12-31T10:00:00', 'event': name, 'detail': detail}


def state(mission='running', pending=False, leg=None, events=(), ok=True):
    return st.phone_state({'ok': ok, 'mission': mission, 'pending': pending, 'leg': leg, 'events': list(events)})


check('nothing running and no start waiting', state('stopped') == 'none')
check('a start is waiting', state('stopped', pending=True) == 'waiting')
check('not knowing is never "no delivery"',
      [state('stopped', pending=None), state('unknown'), state(None), state('stopped', ok=False), st.phone_state(None),
       st.phone_state({'ok': True})] == ['unknown'] * 6)
check('the leg being driven decides', [state(leg=x) for x in ('outbound', 'inbound', 'dock_retry')] == ['out', 'back', 'back'])
check('a mission that has not opened its log yet is waiting to start', state() == 'waiting')

# the events of one full trip in the order delivery_core writes them; leg is None between the legs
trip = [ev('start'), ev('stop_button', 'armed'), ev('preflight_ok'), ev('nav_ready'), ev('show', 'Going')]
check('before undocking: waiting to start', state(events=trip) == 'waiting')
trip += [ev('chime', 'start'), ev('undock_start'), ev('undocked')]
check('undocking: on its way out', state(events=trip) == 'out')
trip += [ev('leg_start', 'outbound: 2 of 2 poses'), ev('leg_end', 'outbound: succeeded'), ev('wait_button', 'button 4/1')]
check('the wait at the food court is not "at the door"', state(events=trip) == 'out')
trip += [ev('button', '1'), ev('show', 'Thank you!')]
check('food placed, not yet driving: still not coming back', state(events=trip) == 'out')
trip += [ev('leg_start', 'inbound: 2 of 2 poses'), ev('leg_end', 'inbound: failed'), ev('retry', 'inbound: again')]
check('between two tries of the way back: coming back', state(events=trip) == 'back')
trip += [ev('leg_start', 'inbound: 1 of 2 poses'), ev('leg_end', 'inbound: succeeded'), ev('chime', 'arrive'),
         ev('wait_button', 'button 4/1'), ev('other_button', '2')]
check('back and waiting for the food to be taken: at the door', state(events=trip) == 'door')
check('food taken: coming back (docking)', state(events=trip + [ev('button', '1'), ev('dock_start')]) == 'back')
check('nobody took it: docking', state(events=trip + [ev('handoff_timeout')]) == 'door'
      and state(events=trip + [ev('button_timeout', '4/1'), ev('dock_start')]) == 'back')
for name in ('end', 'summary', 'alarm', 'stopped', 'refused'):
    check('after "%s" nothing is claimed' % name, state(events=trip + [ev(name)]) == 'unknown')
check('only the newest run is read', state(events=trip + [ev('start', run='r2')]) == 'waiting')
check('events that say nothing give unknown', state(events=[ev('wait_button'), ev('chime')]) == 'unknown'
      and st.phone_state({'ok': True, 'mission': 'running', 'events': 'x'}) == 'unknown')

page = st.phone_html('out', 4.2).decode()
check('the page: plain words, age, refresh, mobile, no script',
      'On its way out' in page and 'Information from 4 seconds ago.' in page and 'http-equiv="refresh" content="5"' in page
      and 'width=device-width' in page and 'prefers-color-scheme:dark' in page and '<script' not in page.lower())
check('an unexpected word becomes Unknown, never markup', '>Unknown<' in st.phone_html('<b>x</b>', None).decode()
      and '<b>' not in st.phone_html('<b>x</b>', None).decode())
check('LAN addresses: no loopback, link-local or unspecified, each once',
      st.phone_lan_filter(['192.168.1.5', '127.0.1.1', '169.254.3.3', '0.0.0.0', 'x', '10.42.0.2', '192.168.1.5'])
      == ['192.168.1.5', '10.42.0.2'])
real = st.phone_physical_addresses
st.phone_physical_addresses = lambda: ['203.0.113.7', '127.0.0.1']
check('LAN addresses: only those of real network hardware', st.phone_lan_addresses() == ['203.0.113.7'],
      str(st.phone_lan_addresses()))
st.phone_physical_addresses = lambda: []
check('LAN addresses: all usable ones when the hardware cannot be told',
      st.phone_lan_addresses() == st.phone_lan_filter(st.phone_lan_addresses()))
st.phone_physical_addresses = real
board = st.PhoneBoard(stale=30)
check('an empty board is unknown', board.read() == ('unknown', None))
board.put('none', time.monotonic() - 31, time.time() - 31)
check('data older than 30 s is unknown, not "no delivery"', board.read()[0] == 'unknown' and board.read()[1] >= 31)
board.put('none', time.monotonic(), time.time() - 100)
check('old by the wall clock (the computer slept) is unknown too', board.read()[0] == 'unknown')


# ---------------------------------------------------------------- B. the running page
def http_call(port, method, path, body=None, headers=None):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
    try:
        c.request(method, path, body=body, headers=headers or {})
        r = c.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read().decode('utf-8', 'replace')
    finally:
        c.close()


def wait_for(cond, seconds=15.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.03)
    return False


def closed(port):
    try:
        socket.create_connection(('127.0.0.1', port), timeout=1).close()
        return False
    except OSError:
        return True


app = st.Studio(st.parse_args(['--fake', '--no-browser', '--config-dir', os.path.join(OUT, 'cfg')]))
srv = st.serve(app, 0)
threading.Thread(target=srv.serve_forever, kwargs={'poll_interval': 0.1}, daemon=True).start()
app.phone.tick = 0.05

# every command that goes to the robot, at the wire; and the answers to trip_state can be replaced
sent = []
real_send, real_request = app.bridge._send, app.bridge.request
override = {}
trips = {'now': 0, 'most': 0}
trips_lock = threading.Lock()


def spy_send(obj, wait=None):
    sent.append(obj.get('cmd'))
    return real_send(obj, wait)


def spy_request(cmd, timeout=15.0):
    if cmd.get('cmd') != 'trip_state':
        return real_request(cmd, timeout)
    with trips_lock:
        trips['now'] += 1
        trips['most'] = max(trips['most'], trips['now'])
    try:
        return override['trip']() if 'trip' in override else real_request(cmd, timeout)
    finally:
        with trips_lock:
            trips['now'] -= 1


app.bridge._send, app.bridge.request = spy_send, spy_request


def api(body, token=None, path='/api/phone'):
    headers = {'Content-Type': 'application/json', 'X-Studio-Token': app.token if token is None else token}
    code, _, text = http_call(app.port, 'POST', path, json.dumps(body), headers)
    return code, json.loads(text)


def switch_on():
    _, r = api({'on': True})
    url = r['urls'][0]
    return int(url.split(':')[2].split('/')[0]), '/p/' + url.rsplit('/', 1)[1]


def shown(port, path):
    text = http_call(port, 'GET', path)[2]
    return text.split('<p class="state">')[-1].split('</p>')[0]


def part_b():
    check('off at start', app.phone.server is None and api({}) == (200, {'ok': True, 'on': False, 'urls': []}))
    check('the switch needs the Studio token', api({'on': True}, token='wrong')[0] == 403 and app.phone.server is None)
    check('"on" must be true or false', api({'on': 'yes'})[1]['ok'] is False and app.phone.server is None)

    port, path = switch_on()
    check('switched on: one link, on 127.0.0.1 only in --fake mode, on its own port',
          app.phone.server.server_address[0] == '127.0.0.1' and port != app.port and len(path) >= len('/p/') + 20)
    check('switching on again keeps the link', switch_on() == (port, path))
    _, r = api({})
    check('asking gives the status', r['on'] is True and r['urls'] == ['http://127.0.0.1:%d%s' % (port, path)], str(r['on']))
    check('not connected: unknown, never "no delivery"', shown(port, path) == 'Unknown')

    r = app.connect()
    check('fake robot connected', r.get('ok') and app.bridge.connected, str(r)[:200])
    app.phone.period = 0.2
    check('connected and nothing running', wait_for(lambda: shown(port, path) == 'No delivery running'), shown(port, path))
    code, headers, text = http_call(port, 'GET', path)
    check('headers: no store, no referrer, nosniff, default-src none',
          code == 200 and headers.get('cache-control') == 'no-store' and headers.get('referrer-policy') == 'no-referrer'
          and headers.get('x-content-type-options') == 'nosniff'
          and headers.get('content-security-policy', '').startswith("default-src 'none'; style-src 'unsafe-inline'")
          and headers.get('content-type', '').startswith('text/html'), str(headers))
    check('the page holds nothing but the words: no token, route name or event text',
          app.token not in text and 'demo_room' not in text and 'home' not in text and 'simulated' not in text)
    code, headers, text = http_call(port, 'HEAD', path)
    check('HEAD works and sends no body', code == 200 and text == '' and headers.get('cache-control') == 'no-store')

    r = app.forward({'cmd': 'trip_start', 'trip': 'full', 'confirm': True})
    check('a fake trip is shown on its way out', r.get('ok') and wait_for(lambda: shown(port, path) == 'On its way out'),
          shown(port, path))
    app.forward({'cmd': 'trip_stop'})
    check('and gone once it stops', wait_for(lambda: shown(port, path) == 'No delivery running'), shown(port, path))

    # phone requests cause nothing on the robot
    app.phone.period = 1000.0
    time.sleep(0.8)     # the poller has taken the long period
    before = list(sent)
    for _ in range(20):
        shown(port, path)
    for method in ('POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'):
        code, headers, _ = http_call(port, method, path)
        check('%s is refused' % method, code in (405, 501) and headers.get('cache-control') == 'no-store', code)
    for bad in ('/p/wrong', '/p/', '/', path + '/', path + '?a=1', path[:-1], '/p/%C3%A9'):
        check('404 for %s' % bad.replace(path, '<path>').replace(path[:-1], '<short>'), http_call(port, 'GET', bad)[0] == 404)
    for main_path in ('/api/settings', '/api/events', '/api/estop', '/api/bridge', '/api/phone', '/index.html', '/v3/'):
        code = http_call(port, 'GET', main_path + '?token=' + app.token)[0]
        code2 = http_call(port, 'GET', main_path, headers={'X-Studio-Token': app.token})[0]
        check('the phone port has no %s, token or not' % main_path, code == code2 == 404, (code, code2))
    check('the Studio token is not the secret', http_call(port, 'GET', '/p/' + app.token)[0] == 404)
    check('none of that sent anything to the robot', sent == before, str(sent[len(before):]))
    check('phones are not Studio clients', app.bus.count() == 0)

    # a failed or old answer
    app.phone.period = 0.2
    app.phone.close()
    port, path = switch_on()
    check('known again', wait_for(lambda: shown(port, path) == 'No delivery running'), shown(port, path))

    def failing():
        raise st.BridgeError('timeout')

    override['trip'] = failing
    check('a failed poll shows unknown', wait_for(lambda: shown(port, path) == 'Unknown'), shown(port, path))

    asked = []

    def stuck():
        asked.append(time.monotonic())
        time.sleep(0.8)     # longer than the period, like a timeout
        raise st.BridgeError('timeout')

    app.phone.period = 0.5
    override['trip'] = stuck
    wait_for(lambda: len(asked) >= 3, 8)
    check('after a failure the next question waits a full period',
          len(asked) >= 3 and min(b - a for a, b in zip(asked, asked[1:])) >= 1.2,
          str([round(b - a, 2) for a, b in zip(asked, asked[1:])]))
    app.phone.period = 0.2
    override['trip'] = lambda: {'ev': 'reply', 'ok': True, 'mission': '<script>', 'pending': False}
    time.sleep(0.5)
    check('a strange answer shows unknown', shown(port, path) == 'Unknown')
    del override['trip']
    app.phone.close()
    app.phone.period, app.phone.stale = 1000.0, 1.0
    port, path = switch_on()
    check('fresh', wait_for(lambda: shown(port, path) == 'No delivery running'), shown(port, path))
    check('stale data shows unknown', wait_for(lambda: shown(port, path) == 'Unknown', 5), shown(port, path))
    app.phone.stale = 30.0

    # off and on while a question is still waiting: never two at once
    app.phone.close()
    app.phone.period = 0.1
    gate = threading.Event()

    def slow():
        gate.wait(10)
        return {'ok': True, 'mission': 'stopped', 'pending': False}

    override['trip'] = slow
    trips['most'] = 0
    port, path = switch_on()
    wait_for(lambda: trips['now'] == 1, 5)
    api({'on': False})
    port, path = switch_on()
    time.sleep(0.6)
    check('never two questions at once', trips['most'] == 1 and trips['now'] == 1, str(trips))
    gate.set()
    check('the new page gets its own answer', wait_for(lambda: shown(port, path) == 'No delivery running'), shown(port, path))
    del override['trip']

    # practice must not look like a delivery, and the connection can drop between two polls
    app.phone.period = 1000.0
    app.phone.close()
    port, path = switch_on()
    check('known before the drop', wait_for(lambda: shown(port, path) == 'No delivery running'), shown(port, path))
    app.bridge.practice = True
    check('the practice robot shows unknown', wait_for(lambda: shown(port, path) == 'Unknown', 3), shown(port, path))
    app.bridge.practice = False
    check('a real one is asked again at once', wait_for(lambda: shown(port, path) == 'No delivery running'), shown(port, path))
    app.disconnect()
    check('disconnected shows unknown at once', wait_for(lambda: shown(port, path) == 'Unknown', 3), shown(port, path))
    before = len(sent)
    time.sleep(0.5)
    check('nothing is asked while disconnected', len(sent) == before)

    # switching off, a new secret, limits
    _, r = api({'on': False})
    check('switching off closes the port', r == {'ok': True, 'on': False, 'urls': []} and closed(port))
    app.phone.timeout = 1
    port2, path2 = switch_on()
    check('a new secret every time it is switched on', path2 != path)
    check('the old link is dead', http_call(port2, 'GET', path)[0] == 404)
    idle = [socket.create_connection(('127.0.0.1', port2), timeout=5) for _ in range(st.PHONE_MAX_REQUESTS)]
    time.sleep(0.3)
    extra = socket.create_connection(('127.0.0.1', port2), timeout=5)
    start = time.monotonic()
    try:
        got = extra.recv(100)
    except ConnectionError:
        got = b''
    check('one connection too many is closed at once', got == b'' and time.monotonic() - start < 0.9)
    try:
        got = idle[0].recv(100)
    except ConnectionError:
        got = b''
    check('a silent phone is dropped after the timeout', got == b'')
    for s in idle + [extra]:
        s.close()
    check('and the page answers again', wait_for(lambda: http_call(port2, 'GET', path2)[0] == 200, 5))

    # practice refuses the switch, starting it switches the page off; quitting stops it
    r = app.start_practice()
    check('starting practice switches the page off', r.get('ok') and app.phone.server is None and closed(port2), str(r)[:200])
    check('refused in practice', api({'on': True})[1].get('ok') is False and app.phone.server is None)
    app.disconnect()
    port, path = switch_on()
    app.quit()
    check('Quit stops the page', app.phone.server is None and closed(port))
    port, path = switch_on()
    app.shutdown()
    check('shutdown stops it too', app.phone.server is None and closed(port))
    check('and it cannot be switched on while quitting', app.phone.request({'on': True})['ok'] is False)
    again = st.Studio(st.parse_args(['--fake', '--config-dir', os.path.join(OUT, 'cfg')]))
    check('never saved: off in the next Studio', again.phone.server is None and 'phone' not in json.dumps(again.settings))
    again.args.fake = False
    again.fake = False
    real = st.PhonePage(again)
    check('a real Studio listens for the network', real.bind == '0.0.0.0')
    # the links of a real Studio, without binding anything: a stand-in server and made-up addresses
    real.server, real.secret = type('S', (), {'server_address': ('0.0.0.0', 4321)})(), 'abc'
    real.hosts = ['192.168.1.5', '10.42.0.2']
    check('one link per address', real.status()['urls'] == ['http://192.168.1.5:4321/p/abc', 'http://10.42.0.2:4321/p/abc'])


try:
    part_b()
finally:
    app.shutdown()
    srv.shutdown()
    srv.server_close()

print('%d failure(s)' % fails)
sys.exit(fails)
