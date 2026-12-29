"""Offline tests of TurtleBot Studio's "practice with no robot" (simulated robot started from a disconnected Studio).

No robot, no network, no ROS. Studio runs here WITHOUT --fake, as on a real computer with a robot saved, against the real
robot_bridge.py; ssh is never started (subprocess.run and Popen are watched). Planning runs the repository's delivery
tools (PyYAML needed). Run `python bundle.py` in tools/studio first.
Usage: python test_studio_practice.py
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

sys.dont_write_bytecode = True
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
os.environ.pop('STUDIO_BRIDGE_HOME', None)
HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(HERE, '..', '..', 'tools', 'studio'))
sys.path.insert(0, STUDIO_DIR)
import studio as st  # noqa: E402

OUT = tempfile.mkdtemp(prefix='tb4_studio_practice_')
CFG = os.path.join(OUT, 'cfg')
os.makedirs(CFG)
ROBOT = '10.1.2.3'
fails = 0


def check(name, cond, info=''):
    global fails
    print((('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else '')).encode('ascii', 'replace').decode(),
          flush=True)
    if not cond:
        fails += 1


def read(path):
    with open(path, 'rb') as f:
        return f.read()


with open(os.path.join(CFG, 'settings.json'), 'w', encoding='utf-8') as f:
    json.dump({'last_host': ROBOT, 'last_via': 'wifi', 'setup_done': True, 'update_check': False}, f)

# every command this process starts
started = []
_Popen = st.subprocess.Popen


class Watched(_Popen):
    def __init__(self, argv, *a, **k):
        started.append(list(argv))
        super().__init__(argv, *a, **k)


st.subprocess.Popen = Watched


def ssh_runs():
    return [a for a in started if os.path.basename(str(a[0])).lower().split('.')[0] in ('ssh', 'scp', 'ssh-keyscan')]


app = st.Studio(st.parse_args(['--config-dir', CFG]))
app.save_settings()                       # as written by a Studio that has run before
srv = st.serve(app, 0)
threading.Thread(target=srv.serve_forever, daemon=True).start()
SETTINGS, KNOWN = read(os.path.join(CFG, 'settings.json')), read(app.known_hosts)


def call(method, path, body=None):
    req = urllib.request.Request('http://127.0.0.1:%d%s' % (app.port, path), method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={'X-Studio-Token': app.token, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=200) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return dict(json.loads(e.read().decode() or '{}'), http=e.code)


def bridge(cmd, **kw):
    return call('POST', '/api/bridge', dict(cmd=cmd, **kw))


def wait(cond, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end and not cond():
        time.sleep(0.05)
    return cond()


try:
    # ---------------------------------------------------------------- availability
    s = call('GET', '/api/settings')
    check('settings say practice can be offered when run from source', s.get('practice_unavailable') is None,
          str(s.get('practice_unavailable')))
    sys.frozen = True
    try:
        why = app.practice_blocker()
        r = call('POST', '/api/practice', {})
    finally:
        del sys.frozen
    check('the installed app does not offer practice, and says why', 'source' in (why or '') and r.get('ok') is False
          and not app.bridge.alive(), '%s %s' % (why, r))
    for state in ('discovering', 'connecting', 'reconnecting', 'connected'):
        app.conn(state, ROBOT, 'wifi')
        r = call('POST', '/api/practice', {})
        check('refused while ' + state, r.get('ok') is False and 'Disconnect first' in r.get('error', '')
              and not app.bridge.alive(), str(r))
    app.conn('disconnected', ROBOT, 'wifi')

    # ---------------------------------------------------------------- start
    app.bridge.host, app.bridge.via = ROBOT, 'wifi'       # as after an earlier connection
    r = call('POST', '/api/practice', {})
    check('practice starts the simulated robot', r.get('ok') is True and r['hello']['fake'] is True, str(r))
    check('the connection says practice', app.bus.last_conn.get('practice') is True
          and app.bus.last_conn.get('state') == 'connected', str(app.bus.last_conn))
    home = os.path.join(CFG, 'practice_home')
    check('its own folder inside the Studio config folder', os.path.normcase(r['hello']['home']) == os.path.normcase(home),
          r['hello']['home'])
    time.sleep(2.5)                                       # a few status reports
    check('a second practice is refused', call('POST', '/api/practice', {}).get('ok') is False)
    check('simulated values are not recorded as history', app.history.query(15).get('t') in ([], None),
          str(app.history.query(15))[:120])

    # ---------------------------------------------------------------- refused at the practice bridge
    marker = os.path.join(OUT, 'ran.txt')
    os.makedirs(os.path.join(home, 'robot_code'), exist_ok=True)
    with open(os.path.join(home, 'robot_code', 'x.py'), 'w', encoding='utf-8') as f:
        f.write('open(%r, "w").write("ran")\n' % marker)
    for cmd, kw in (('run', {'path': 'x.py', 'dir': '~/robot_code', 'motion': False}),
                    ('write_file', {'path': '~/robot_code/y.py', 'content': 'print(1)'}),
                    ('read_file', {'path': '~/robot_code/x.py'}), ('ls', {'dir': '~'}), ('describe', {}),
                    ('dock', {'confirmed': True}), ('undock', {'confirmed': True}), ('trip_start', {'confirm': True}),
                    ('teleop_arm', {'on': True}), ('teleop', {'seq': 1, 'vx': 0.1, 'wz': 0}), ('mapping_start', {}),
                    ('mapping_save', {'name': 'a'}), ('map_delete', {'name': 'demo_room', 'confirm': True}),
                    ('map_rename', {'name': 'demo_room', 'new': 'b'}), ('menu_get', {}), ('menu_put', {}),
                    ('wifi_info', {}), ('wifi_secret_put', {}), ('lidar', {'on': False}), ('journal', {}),
                    ('fake_trip', {'running': True})):
        r = bridge(cmd, **kw)
        # Studio itself refuses driving that was never armed, before the bridge is asked
        why = 'not armed' if cmd == 'teleop' else 'practice'
        check('practice refuses the command ' + cmd, r.get('ok') is False and why in str(r.get('error', '')), str(r)[:160])
    check('nothing was run', not os.path.exists(marker))
    check('nothing was written', not os.path.exists(os.path.join(home, 'robot_code', 'y.py')))

    # ---------------------------------------------------------------- refused at Studio
    for path, body in (('/api/connect', {}), ('/api/discover', {}), ('/api/deep_discover', {}),
                       ('/api/sync', {'direction': 'up', 'local_dir': OUT}), ('/api/routes/upload', {'name': 'a'}),
                       ('/api/open_terminal', {}), ('/api/setup_key', {}), ('/api/create_key', {}),
                       ('/api/scan_host_key', {'host': ROBOT}), ('/api/trust_host_key', {}),
                       ('/api/untrust_host_key', {}), ('/api/test_login', {}), ('/api/open_vscode', {}),
                       ('/api/local_files', {}), ('/api/browse_folder', {}), ('/api/robot_wifi_status', {}),
                       ('/api/robot_wifi_add', {}), ('/api/robot_wifi_remove', {}), ('/api/join_hotspot', {}),
                       ('/api/laptop_wifi_settings', {}), ('/api/teleop_limits', {'linear': 0.1}),
                       ('/api/settings', {'last_host': 'other'}), ('/api/settings', {'builtin_host_key': False})):
        r = call('POST', path, body)
        check('practice refuses POST %s %s' % (path, list(body)), r.get('ok') is False
              and r.get('error') == st.PRACTICE_REFUSAL, str(r)[:160])
    r = call('GET', '/api/maps/download?name=demo_room')
    check('practice refuses the map download', r.get('http') == 409 and r.get('error') == st.PRACTICE_REFUSAL, str(r))

    # ---------------------------------------------------------------- what practice is for
    r = bridge('maps_list')
    check('a sample map is there', r.get('ok') and any(m['name'] == 'demo_room' for m in r['maps']), str(r)[:200])
    r = bridge('route_plan', name='practice_run', map='demo_room', dock_pose={'x': 0.0, 'y': 0.0, 'yaw': 180.0},
               outbound=[{'x': -1.8, 'y': 0.0, 'yaw': 180.0}])
    check('a route can be planned', r.get('ok') is True, str(r)[:300])
    r = bridge('route_rehearse', name='practice_run')
    check('and rehearsed', r.get('ok') is True, str(r)[:200])
    r = bridge('route_plan_save', name='practice_run', confirm=True)
    check('and saved in the practice folder', r.get('ok') is True
          and os.path.isdir(os.path.join(home, 'robot_code', 'routes', 'practice_run')), str(r)[:200])
    r = call('POST', '/api/estop')
    check('e-stop works on the simulated robot', r.get('ok') is True, str(r)[:200])
    check('settings.json and known_hosts are unchanged', read(os.path.join(CFG, 'settings.json')) == SETTINGS
          and read(app.known_hosts) == KNOWN)
    check('no ssh was started in practice', not ssh_runs(), str(ssh_runs()))

    # ---------------------------------------------------------------- leaving
    r = call('POST', '/api/disconnect', {})
    check('leaving practice disconnects', r.get('ok') and app.bus.last_conn.get('state') == 'disconnected'
          and not app.bus.last_conn.get('practice') and not app.bridge.practice and not app.bridge.alive(),
          str(app.bus.last_conn))
    check('the robot address is the robot again', (app.bridge.host, app.bridge.via) == (ROBOT, 'wifi'),
          '%s %s' % (app.bridge.host, app.bridge.via))

    # ---------------------------------------------------------------- a practice robot that dies
    check('practice can be started again', call('POST', '/api/practice', {}).get('ok') is True)
    check('the saved practice route is still there',
          any(x['name'] == 'practice_run' for x in bridge('routes_list').get('routes', [])))
    app.bridge.proc.kill()
    check('it ends as an error', wait(lambda: app.bus.last_conn.get('state') == 'error'), str(app.bus.last_conn))
    time.sleep(0.5)
    check('and is not reconnected: no search for a real robot', app.reconn is None and not app.bridge.practice
          and app.bus.last_conn.get('state') == 'error')
    check('the robot address is kept', app.bridge.host == ROBOT, str(app.bridge.host))

    # the e-stop fallback after practice goes to the robot, never to the practice "address"
    ran = []
    real_run, real_find = st.subprocess.run, st.find_exe
    st.find_exe = lambda name: 'ssh' if name == 'ssh' else real_find(name)
    st.subprocess.run = lambda argv, *a, **k: ran.append(argv) or subprocess.CompletedProcess(argv, 255, '', '')
    try:
        app.bridge.host = None
        app.estop()
    finally:
        st.subprocess.run, st.find_exe = real_run, real_find
    check('after practice the ssh e-stop goes to the saved robot', any('ubuntu@' + ROBOT in a for a in ran), str(ran)[:200])

    check('a real connection is not marked as practice', not app.bridge.practice)

    # ---------------------------------------------------------------- the bridge alone
    p = _Popen([sys.executable, '-u', os.path.join(STUDIO_DIR, 'robot_bridge.py'), '--practice'], stdin=subprocess.PIPE,
               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out, _ = p.communicate(b'{"id":1,"cmd":"run","path":"x.py"}\n', timeout=30)
    replies = [json.loads(x) for x in out.decode().splitlines() if x.strip()]
    hello = next(e for e in replies if e.get('ev') == 'hello')
    rep = next((e for e in replies if e.get('ev') == 'reply' and e.get('id') == 1), {})
    check('robot_bridge.py --practice alone is simulated, not in the real home, and runs nothing',
          hello['fake'] is True and os.path.normcase(hello['home']) != os.path.normcase(os.path.expanduser('~'))
          and rep.get('ok') is False and str(rep.get('error')).startswith('not started:'), str(rep))
finally:
    app.shutdown()
    srv.shutdown()

print(f'\n{fails} failure(s); generated files are in {OUT}')
sys.exit(1 if fails else 0)
