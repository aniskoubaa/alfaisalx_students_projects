"""Offline tests of starting, stopping and watching a delivery trip from TurtleBot Studio (bridge commands trip_state,
trip_start, trip_stop; safety rules in tools/studio/docs/DESIGN-3.0.md section 8).

No robot and no ROS. Part A checks the pure rules, part B drives the bridge in --fake mode, part C drives the real
start and stop code with made-up process lists and signals.
Usage: python test_studio_trip.py     (prints PASS/FAIL, exit code = number of failures)
"""
import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(HERE, '..', '..', 'tools', 'studio'))
BRIDGE = os.path.join(STUDIO_DIR, 'robot_bridge.py')
OUT = tempfile.mkdtemp(prefix='tb4_studio_trip_')
fails = 0


def check(name, cond, info=''):
    global fails
    print((('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else '')).encode('ascii', 'replace').decode(), flush=True)
    if not cond:
        fails += 1


def load():
    spec = importlib.util.spec_from_file_location('trip_bridge', BRIDGE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


mod = load()

# ---------------------------------------------------------------- A. pure rules
check('a mission that can drive is recognised', mod.trip_is_mission('python3 /home/u/delivery_mission.py --route r --yes'))
check('a dry run is not a mission', not mod.trip_is_mission('python3 delivery_mission.py --route r --dry-run'))
check('an editor with the file open is not a mission', not mod.trip_is_mission('nano delivery_mission.py'))
check('the waiting shell is not a mission', not mod.trip_is_mission(
    'bash -c script studio-trip-launcher /x/start_stack.sh /r /x/delivery_mission.py stack'))
check('battery minimum read from the route', mod.trip_min_battery('settings:\n  min_battery_start: 0.45\n') == 0.45)
check('battery minimum: a missing or silly value gives the default',
      mod.trip_min_battery('x: 1') == 0.3 and mod.trip_min_battery('min_battery_start: 45') == 0.3
      and mod.trip_min_battery('min_battery_start: ...') == 0.3)

GOOD = {'mission': False, 'pending': False, 'stack': True, 'mapping': False, 'docked': True, 'wheels': True,
        'battery': 80.0, 'stop_file': False, 'route': 'home', 'route_ok': True, 'min_battery': 0.3}


def states(kind, **change):
    return {c['id']: c['state'] for c in mod.trip_checks(kind, dict(GOOD, **change))}


check('everything good: a full trip is a go', set(states('full').values()) == {'ok'}, str(states('full')))
check('away from the dock with navigation running: the way home is a go', set(states('home', docked=False).values()) == {'ok'})
for key, ident in (('mission', 'mission'), ('pending', 'pending'), ('mapping', 'mapping'), ('stop_file', 'stopfile'),
                   ('wheels', 'estop'), ('docked', 'dock'), ('battery', 'battery')):
    check('%s not known: shown as unknown, never ok' % key, states('full', **{key: None})[ident] == 'unknown')
for key, value, ident in (('mission', True, 'mission'), ('pending', True, 'pending'), ('mapping', True, 'mapping'),
                          ('stop_file', True, 'stopfile'), ('wheels', False, 'estop'), ('docked', False, 'dock'),
                          ('route_ok', False, 'route'), ('battery', 20.0, 'battery')):
    check('%s = %r blocks a full trip' % (key, value), states('full', **{key: value})[ident] == 'no')
check('the way home needs the navigation stack already running',
      states('home', docked=False, stack=False)['stack'] == 'no')
check('the way home is refused on the dock', states('home')['dock'] == 'no')


# ---------------------------------------------------------------- B. the fake robot
class Proc:
    def __init__(self):
        self.home = tempfile.mkdtemp(prefix='home_', dir=OUT)
        env = dict(os.environ, STUDIO_BRIDGE_FAKE='1', STUDIO_BRIDGE_HOME=self.home, PYTHONDONTWRITEBYTECODE='1')
        self.p = subprocess.Popen([sys.executable, '-u', BRIDGE, '--fake'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, env=env)
        self.events, self.next_id, self.lock = [], 0, threading.Lock()
        threading.Thread(target=self._rd, daemon=True).start()

    def _rd(self):
        for line in self.p.stdout:
            try:
                ev = json.loads(line.decode('utf-8'))
            except ValueError:
                continue
            with self.lock:
                self.events.append(ev)

    def send(self, cmd, timeout=60.0, **kw):
        self.next_id += 1
        i = self.next_id
        self.p.stdin.write((json.dumps(dict(kw, id=i, cmd=cmd)) + '\n').encode())
        self.p.stdin.flush()
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            with self.lock:
                got = next((e for e in self.events if e.get('ev') == 'reply' and e.get('id') == i), None)
            if got:
                return got
            time.sleep(0.02)
        return {'ok': False, 'error': 'no reply (timeout)'}

    def close(self):
        try:
            self.p.stdin.close()
            self.p.wait(3)
        except Exception:
            self.p.kill()


def part_b():
    b = Proc()
    try:
        s = b.send('trip_state')
        check('fake: state says no trip is running', s.get('ok') and s['mission'] == 'stopped' and s['pending'] is False, str(s)[:200])
        check('fake: a full trip is a go on the dock', all(c['state'] == 'ok' for c in s['checks']['full']), str(s['checks']['full'])[:300])
        check('fake: the way home is not a go on the dock', any(c['state'] != 'ok' for c in s['checks']['home']))
        r = b.send('trip_start', trip='full')
        check('start without confirm is refused', not r['ok'] and 'confirm' in r['error'], str(r))
        r = b.send('trip_start', trip='full', confirm='yes')
        check('confirm must be the value true', not r['ok'])
        r = b.send('trip_start', trip='sideways', confirm=True)
        check('an unknown kind of trip is refused', not r['ok'] and 'full or home' in r['error'])
        r = b.send('trip_start', trip='home', confirm=True)
        check('the way home on the dock is refused and says why', not r['ok'] and 'dock' in r['error'] and r.get('checks'), str(r)[:300])
        r = b.send('trip_start', trip='full', confirm=True)
        check('a confirmed full trip starts', r.get('ok') and r['started'] is True, str(r))
        s = b.send('trip_state')
        check('while it runs the state says so, with the events', s['mission'] == 'running' and s['events'][0]['event'] == 'start')
        r = b.send('trip_start', trip='full', confirm=True)
        check('a second start is refused while one runs', not r['ok'] and 'running' in r['error'], str(r)[:200])
        r = b.send('trip_stop')
        check('stop ends it and says so', r.get('ok') and r['confirmed'] is True, str(r))
        check('after the stop nothing runs', b.send('trip_state')['mission'] == 'stopped')
        r = b.send('trip_stop')
        check('stop with no trip is not an error', r.get('ok') and r['confirmed'] is True and 'No trip' in r['message'])
        b.send('estop', timeout=30)
        r = b.send('trip_start', trip='full', confirm=True)
        check('after the e-stop a start is refused', not r['ok'] and ('e-stop' in r['error'] or 'STOP' in r['error']), str(r)[:300])
        b.send('estop_release', timeout=30)
        time.sleep(0.3)
        b.send('fake_battery', percent=5)
        time.sleep(0.3)
        r = b.send('trip_start', trip='full', confirm=True)
        check('a low battery refuses the start', not r['ok'] and 'battery' in r['error'].lower(), str(r)[:300])
    finally:
        b.close()


# ---------------------------------------------------------------- C. the real start and stop code, processes made up
class Ros:
    available = True

    def __init__(self):
        self.docked, self.cancelled, self.cancel_works = True, 0, True

    def snapshot(self):
        return {'dock': {'is_docked': self.docked}, 'wheels_enabled': True, 'battery': {'percent': 80.0}}

    def cancel_nav_goals(self):
        self.cancelled += 1
        return self.cancel_works


class World:
    """What pgrep would see, and what the signals do to it."""

    def __init__(self):
        self.procs = {}             # pid -> command line
        self.blind = False          # pgrep cannot be run
        self.stubborn = False       # signals do nothing
        self.signals = []           # (how, pid, signal)

    def processes(self, pattern):
        if self.blind:
            return None
        return [(p, c) for p, c in self.procs.items() if pattern in c]

    def kill(self, how):
        def send(pid, sig):
            self.signals.append((how, pid, sig))
            if not self.stubborn:
                self.procs.pop(pid, None)
        return send


def real_service(world):
    home = tempfile.mkdtemp(prefix='real_', dir=OUT)
    routes_dir = os.path.join(home, 'robot_code', 'routes')
    folder = os.path.join(routes_dir, 'home')
    os.makedirs(folder)
    for name in ('route.yaml', 'map.yaml', 'map.pgm', 'keepout_mask.yaml', 'speed_mask.yaml'):
        with open(os.path.join(folder, name), 'w', encoding='ascii') as f:
            f.write('image: map.pgm\nsettings:\n  min_battery_start: 0.3\n')
    mod.write_current(routes_dir, 'home', True)

    class Routes:
        dir = routes_dir

    delivery = os.path.join(home, 'robot_code', 'delivery')
    os.makedirs(os.path.join(delivery, 'robot'))
    for name in ('delivery_mission.py', os.path.join('robot', 'start_stack.sh')):
        open(os.path.join(delivery, name), 'w').close()
    ros = Ros()
    svc = mod.TripService(ros, home, False, Routes(), None, os.path.join(home, 'STOP'))
    svc.processes = world.processes
    return svc, ros, home


def part_c():
    mission = 'python3 /home/u/robot_code/delivery/delivery_mission.py --route r --yes'
    launcher = 'bash -c x studio-trip-launcher /d/start_stack.sh /r /d/delivery_mission.py stack'
    saved = (mod.os.kill, getattr(mod.os, 'killpg', None), mod.TRIP_STOP_WAIT, mod.TRIP_CANCEL_WAIT, mod.subprocess.Popen)
    mod.TRIP_STOP_WAIT = mod.TRIP_CANCEL_WAIT = 0.6
    try:
        w = World()
        svc, ros, _ = real_service(w)
        mod.os.kill, mod.os.killpg = w.kill('kill'), w.kill('killpg')

        w.blind = True
        s = svc.state()
        check('processes cannot be listed: mission and stack are unknown', s['mission'] == 'unknown' and s['stack'] == 'unknown', str(s)[:200])
        try:
            svc.start('full', True)
            refused = ''
        except mod.ServiceError as e:
            refused = str(e)
        check('unknown refuses the start', 'does not know' in refused, refused)
        r = svc.stop()
        check('unknown: stop is not claimed', r['confirmed'] is False and 'E-stop' in r['message'], str(r))
        w.blind = False

        w.procs = {101: mission}
        r = svc.stop()
        check('stop sends the mission one SIGINT and confirms it ended', r['confirmed'] is True
              and w.signals == [('kill', 101, signal.SIGINT)], str((r, w.signals)))
        check('stop then cancels the navigation goals', ros.cancelled == 1)

        w.procs, w.signals, w.stubborn = {102: mission}, [], True
        r = svc.stop()
        check('a mission that does not end is reported, not claimed stopped', r['confirmed'] is False and 'E-stop' in r['message'], str(r))
        check('and it is not signalled again and again', w.signals == [('kill', 102, signal.SIGINT)], str(w.signals))
        check('goals are not cancelled under a running mission', ros.cancelled == 1)

        w.procs, w.signals, w.stubborn = {201: launcher}, [], False
        check('a waiting start counts as pending', svc.state()['pending'] is True)
        r = svc.stop()
        check('stop cancels a start that waits for navigation', r['confirmed'] is True and 'before the robot moved' in r['message']
              and w.signals == [('killpg', 201, signal.SIGTERM)], str((r, w.signals)))

        w.procs, w.signals = {202: launcher}, []
        check('the e-stop path cancels a waiting start', svc.abort_pending() is True and not w.procs)
        w.procs, w.blind = {}, True
        check('abort_pending says when it cannot look', svc.abort_pending() is False)
        w.blind = False

        w.procs, w.signals = {110: mission, 210: launcher}, []
        r = svc.stop()
        check('a waiting start is cancelled too while another trip runs', r['confirmed'] is True and not w.procs
              and ('killpg', 210, signal.SIGTERM) in w.signals and ('kill', 110, signal.SIGINT) in w.signals, str((r, w.signals)))
        w.procs, ros.available = {111: mission}, False
        r = svc.stop()
        check('without ROS the goal cancel is not claimed', r['confirmed'] is False and 'E-stop' in r['message'], str(r))
        w.procs, ros.available, ros.cancel_works = {112: mission}, True, False
        r = svc.stop()
        check('a cancel that fails is not claimed', r['confirmed'] is False and 'E-stop' in r['message'], str(r))
        ros.cancel_works = True
        try:
            svc.start('full', False)
            refused = ''
        except mod.ServiceError as e:
            refused = str(e)
        check('every refusal says it did not start', refused.startswith('Not started.'), refused)

        started = []

        class FakePopen:
            def __init__(self, argv, **kw):
                started.append((argv, kw))

        mod.subprocess.Popen = FakePopen
        r = svc.start('full', True)
        argv, kw = started[-1]
        check('no navigation running and docked: the start brings it up first', r['stack_started'] is True and argv[7] == 'stack'
              and argv[3] == 'studio-trip-launcher', str(argv[3:]))
        check('the trip runs in its own session and without DELIVERY_PAUSE',
              kw['start_new_session'] is True and 'DELIVERY_PAUSE' not in kw['env'])
        check('a full trip passes no extra options', len(argv) == 8)
        w.procs = {301: 'ros2 launch /x/delivery_stack.launch.py'}
        ros.docked = False
        r = svc.start('home', True)
        argv = started[-1][0]
        check('the way home: navigation is not restarted and the robot may be undocked',
              r['stack_started'] is False and argv[7] == 'nostack' and argv[8:] == ['--trip', 'home', '--allow-undocked'], str(argv[7:]))
        w.procs = {}
        n = len(started)
        try:
            svc.start('home', True)
            refused = ''
        except mod.ServiceError as e:
            refused = str(e)
        check('away from the dock without navigation nothing is started', refused and len(started) == n, refused)
    finally:
        mod.os.kill, mod.TRIP_STOP_WAIT, mod.TRIP_CANCEL_WAIT, mod.subprocess.Popen = saved[0], saved[2], saved[3], saved[4]
        if saved[1] is None:
            if hasattr(mod.os, 'killpg'):
                del mod.os.killpg
        else:
            mod.os.killpg = saved[1]


def part_d():
    """The waiting shell itself, run for real (Linux only: on Windows `bash` may be another system's shell)."""
    if os.name != 'posix':
        print('SKIP the waiting shell: needs Linux')
        return
    home = tempfile.mkdtemp(prefix='sh_', dir=OUT)
    mark = os.path.join(home, 'ran')
    stack, mission = os.path.join(home, 'start_stack.sh'), os.path.join(home, 'delivery_mission.py')
    with open(stack, 'w', newline='\n') as f:
        f.write('test ! -e "$HOME/FAIL"\n')
    with open(mission, 'w', newline='\n') as f:
        f.write('import sys\nopen(%r, "w").write(" ".join(sys.argv[1:]))\n' % mark)

    def run(with_stack, *extra):
        if os.path.exists(mark):
            os.remove(mark)
        r = subprocess.run(['bash', '-c', mod.TRIP_SCRIPT, mod.TRIP_LAUNCHER, stack, home, mission, with_stack, *extra],
                           env=dict(os.environ, HOME=home), stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
        return r.returncode, open(mark).read() if os.path.exists(mark) else None

    code, got = run('stack')
    check('shell: stack then mission with --yes', code == 0 and got == '--route %s/route.yaml --yes' % home, str((code, got)))
    code, got = run('nostack', '--trip', 'home', '--allow-undocked')
    check('shell: options are passed on', code == 0 and got.endswith('--yes --trip home --allow-undocked'), str(got))
    open(os.path.join(home, 'FAIL'), 'w').close()
    code, got = run('stack')
    check('shell: navigation that fails to start means no mission', code != 0 and got is None)
    os.remove(os.path.join(home, 'FAIL'))
    other = os.path.join(home, 'elsewhere')       # a mission somebody else started meanwhile
    os.makedirs(other)
    with open(os.path.join(other, 'delivery_mission.py'), 'w') as f:
        f.write('import time\ntime.sleep(30)\n')
    p = subprocess.Popen(['python3', os.path.join(other, 'delivery_mission.py')])
    try:
        time.sleep(0.5)
        code, got = run('nostack')
        check('shell: another mission already running means no second one', code != 0 and got is None, str((code, got)))
    finally:
        p.kill()
        p.wait()
    open(os.path.join(home, 'STOP'), 'w').close()
    code, got = run('stack')
    check('shell: a STOP file that appeared meanwhile means no mission', code != 0 and got is None)


try:
    part_b()
    part_c()
    part_d()
finally:
    shutil.rmtree(OUT, ignore_errors=True)
print('\n%d failure(s)' % fails)
sys.exit(fails)
