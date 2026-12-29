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
        check('fake: the way out is the current leg, with no position', s['leg'] == 'outbound' and s['position'] is None,
              str((s['leg'], s['position'])))
        route = [r for r in b.send('routes_list')['routes'] if r['name'] == 'home'][0]['drawing']
        check('fake: the route has points and names its saved map',
              route['map'] == 'demo_room' and len(route['outbound']) == 2 and route['dock'], str(route))
        r = b.send('trip_start', trip='full', confirm=True)
        check('a second start is refused while one runs', not r['ok'] and 'running' in r['error'], str(r)[:200])
        r = b.send('trip_stop')
        check('stop ends it and says so', r.get('ok') and r['confirmed'] is True, str(r))
        check('after the stop nothing runs', b.send('trip_state')['mission'] == 'stopped')
        runs = b.send('trip_history')['runs']
        check('fake: past runs, the stopped one first', len(runs) == 4 and runs[0]['outcome'] == 'stopped'
              and [r['outcome'] for r in runs[1:]] == ['delivered', 'alarm', 'unknown'], str(runs)[:300])
        r = b.send('trip_stop')
        check('stop with no trip is not an error', r.get('ok') and r['confirmed'] is True and 'No trip' in r['message'])
        # One thing drives at a time, in both directions.
        os.makedirs(os.path.join(b.home, 'robot_code'), exist_ok=True)
        with open(os.path.join(b.home, 'robot_code', 'mover.py'), 'w') as f:
            f.write('import time\ntime.sleep(30)\n')
        r = b.send('run', path='mover.py', dir='~/robot_code', args=[], motion=True, confirmed=True)
        check('a moving program starts when nothing else drives', r.get('ok'), str(r))
        t = b.send('trip_start', trip='full', confirm=True)
        check('no trip starts while a program moves the robot',
              not t['ok'] and t['error'].startswith('Not started.') and 'mover.py' in t['error'], str(t))
        b.send('stop', run_id=r.get('run_id'), timeout=30)
        r = b.send('undock', confirmed=True)
        t = b.send('trip_start', trip='full', confirm=True)
        check('no trip starts while the robot undocks', r.get('ok') and not t['ok'] and 'undock' in t['error'], str((r, t)))
        b.send('cancel_action', name='undock')
        r = b.send('trip_start', trip='full', confirm=True)
        check('a trip starts once both have ended', r.get('ok'), str(r))
        r = b.send('run', path='mover.py', dir='~/robot_code', args=[], motion=True, confirmed=True)
        check('no moving program starts during a trip', not r['ok'] and 'delivery trip' in r['error'], str(r))
        r = b.send('undock', confirmed=True)
        check('no undock during a trip', not r['ok'] and r['error'].startswith('not started:') and 'trip' in r['error'], str(r))
        r = b.send('dock', confirmed=True)
        check('no dock during a trip', not r['ok'] and 'trip' in r['error'], str(r))
        b.send('trip_stop')
        r = b.send('undock', confirmed=True)
        t = b.send('run', path='mover.py', dir='~/robot_code', args=[], motion=True, confirmed=True)
        check('no moving program starts while the robot undocks', r.get('ok') and not t['ok'] and 'undock' in t['error'], str((r, t)))
        b.send('cancel_action', name='undock')
        r = b.send('run', path='mover.py', dir='~/robot_code', args=[], motion=True, confirmed=True)
        t = b.send('undock', confirmed=True)
        check('no undock while a program drives', r.get('ok') and not t['ok'] and 'mover.py' in t['error'], str((r, t)))
        b.send('stop', run_id=r.get('run_id'), timeout=30)
        b.send('trip_stop')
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


def part_drive():
    """Manual driving is refused, and switched off, while a trip, a dock or an undock can move the robot."""
    b = Proc()

    def arm():
        return b.send('teleop_arm', on=True, client='w1')

    try:
        r = b.send('undock', confirmed=True)
        t = arm()
        check('manual driving is refused while the robot undocks', r.get('ok') and not t['ok'] and 'undock' in t['error'], str((r, t)))
        time.sleep(2.0)
        r = arm()
        check('manual driving arms once the robot is off the dock and nothing runs', r.get('ok') and r['armed'] is True, str(r))
        r = b.send('dock', confirmed=True)
        time.sleep(0.6)
        t = b.send('teleop', vx=0.1, wz=0.0, seq=1, client='w1')
        check('a dock that starts while armed switches driving off', r.get('ok') and not t['ok'] and t.get('armed') is False,
              str((r, t)))
        t = arm()
        check('manual driving is refused while the robot docks', not t['ok'] and 'dock' in t['error'], str(t))
        b.send('cancel_action', name='dock')
        check('it arms again after the dock was cancelled', arm().get('ok'))
        b.send('teleop_arm', on=False)
        # On the dock a full trip can start; the refusal must name the trip, not the dock.
        b.send('dock', confirmed=True)
        time.sleep(2.0)
        r = b.send('trip_start', trip='full', confirm=True)
        t = arm()
        check('manual driving is refused while a trip runs', r.get('ok') and not t['ok'] and 'delivery trip' in t['error'],
              str((r, t)))
        b.send('trip_stop')
        t = arm()
        check('after the trip the dock is what refuses it', not t['ok'] and 'docked' in t['error'], str(t))
    finally:
        b.close()
    # A start still waiting for navigation, and a process list that cannot be read (the simulated robot has neither).
    br = mod.Bridge(mod.FakeRos(), None, tempfile.mkdtemp(prefix='drive_', dir=OUT), True)
    br.trips.launchers = lambda: [(1, 'waiting start')]
    check('a trip that is still starting refuses manual driving', 'starting' in (br.teleop_refusal(deep=True) or ''))
    br.trips.launchers = lambda: None
    check('a trip state that cannot be told refuses manual driving', 'cannot tell' in (br.teleop_refusal(deep=True) or ''))
    br.trips.launchers = lambda: []
    with br.trips.lock:
        check('a start or stop in progress refuses manual driving', 'starting or stopping' in (br.teleop_refusal(deep=True) or ''))


def part_progress():
    """Current leg, reported position and the route's points."""
    now = time.mktime(time.strptime('2026-12-28T10:00:30', '%Y-%m-%dT%H:%M:%S'))

    def line(event, detail='', run='r1', at='10:00:00'):
        return json.dumps({'run': run, 'time': '2026-12-28T' + at, 'event': event, 'detail': detail})

    def progress(*lines):
        return mod.trip_progress(mod.trip_log_events(lines), now)

    leg_start = line('leg_start', 'inbound: 2 of 2 poses, failures 0, holds 0')
    here = line('position', '1.25 -0.50')
    leg, pos = progress(here, leg_start, '{"run": "r1", "ti', '[1]', '')
    check('leg and position from the log, broken lines left out',
          leg == 'inbound' and pos == {'x': 1.25, 'y': -0.5, 'age_s': 30.0}, str((leg, pos)))
    check('an ended leg is not current', progress(leg_start, line('leg_end', 'inbound: succeeded'))[0] is None)
    check('an alarm ends the leg without leg_end', progress(leg_start, line('alarm', 'Blocked'))[0] is None)
    check('a finished run has neither', progress(here, leg_start, line('end', 'x')) == (None, None))
    check('another run gives nothing', progress(here, leg_start, line('start', run='r2')) == (None, None))
    check('a position that cannot be read is not shown',
          progress(here, line('position', 'nan nan'))[1] is None
          and progress(line('position', '1 2', at='later'))[1] is None
          and progress(line('position', '1 2', at='10:05:00'))[1] is None)

    w = World()
    svc, _, home = real_service(w)
    logs = os.path.join(home, 'robot_code', 'logs')       # where the mission writes by default
    os.makedirs(logs)
    stamp = time.strftime('%Y-%m-%dT%H:%M:%S')
    path = os.path.join(logs, 'delivery_20261228_100000.jsonl')
    with open(path, 'w', encoding='utf-8') as f:
        for event, detail in [('leg_start', 'outbound: 1 of 1 poses'), ('position', '1.00 2.00')] + [('chime', 'x' * 200)] * 300:
            f.write(json.dumps({'run': 'r1', 'time': stamp, 'event': event, 'detail': detail}) + '\n')
    s = svc.state()
    check('the log is found where the mission writes it', len(s['events']) == 40, str(len(s['events'])))
    check('no mission: no leg and no position', s['leg'] is None and s['position'] is None)
    w.procs = {101: 'python3 /d/delivery_mission.py --route r --yes'}
    svc.mission_started = lambda: time.time() - 60
    s = svc.state()
    check('leg and position are found behind the last events',
          s['leg'] == 'outbound' and s['position'] and s['position']['x'] == 1.0, str((s['leg'], s['position'])))
    svc.mission_started = lambda: time.time() + 60
    s = svc.state()
    check('a log older than the running mission is not this trip',
          s['leg'] is None and s['position'] is None and s['events'] == [])
    svc.mission_started = lambda: None
    check('a start time that cannot be told shows nothing', svc.state()['leg'] is None)

    text = ('map: "map.yaml"\ndock_pose: {x: 0.05, y: -1.5, yaw: 0}\noutbound:   # last is pickup\n'
            '  - {x: 1, y: 2, yaw: 0}\n  - {x: broken}\ninbound:\n  - {x: -3.5, y: 4, yaw: 0}\nsettings:\n  a: 1\n')
    check('route points', mod.route_points(text) == {'dock': [0.05, -1.5], 'outbound': [[1.0, 2.0]],
                                                     'inbound': [[-3.5, 4.0]]}, str(mod.route_points(text)))
    grid = 'resolution: 0.05\norigin: [-1.000, -2.000, 0.0]\n'
    got = mod.route_map_source('', '# copy of hall.yaml made by plan_route.py\n' + grid)
    check('the saved map is told by the copy line', got == {'map': 'hall', 'resolution': 0.05, 'origin': [-1.0, -2.0]}, str(got))
    check('the plan file of Studio comes first', mod.route_map_source('{"map": "lab"}', '# copy of hall.yaml')['map'] == 'lab')
    check('an unknown or bad map name is not guessed',
          mod.route_map_source('[', grid)['map'] is None and mod.route_map_source('{"map": "../x"}', '')['map'] is None)


def part_history():
    """Past runs read from the logs."""
    w = World()
    svc, _, home = real_service(w)
    logs = os.path.join(home, 'robot_code', 'logs')
    os.makedirs(os.path.join(logs, 'delivery'))

    def write(folder, name, *steps, tail=''):
        path = os.path.join(folder, 'delivery_%s.jsonl' % name)
        with open(path, 'w', encoding='utf-8') as f:
            for event, detail in steps:
                f.write(json.dumps({'run': name, 'time': '2026-12-28T10:00:00', 'event': event, 'detail': detail}) + '\n')
            f.write(tail)
        return path

    check('no logs, no runs', svc.history() == {'runs': []})
    write(logs, '20261220_100000', ('start', ''), ('undock_start', ''), ('retry', 'outbound: again'),
          ('end', 'delivered code 0'),
          ('summary', 'SUMMARY outcome=delivered route=' + 'r' * 48 + ' pad=' + 'x' * 300))
    write(os.path.join(logs, 'delivery'), '20261221_100000', ('home', '1 of 1'), ('alarm', 'Blocked'),
          ('end', 'alarm code 3'))
    write(logs, '20261222_100000', ('start', ''), ('hold', 'odom stale'), tail='{"run": "2026')
    runs = svc.history()['runs']
    check('both folders, newest first', [r['id'][9:17] for r in runs] == ['20261222', '20261221', '20261220'], str(runs)[:300])
    check('a cut log with no end is unknown, never a success',
          runs[0]['outcome'] == 'unknown' and [p['event'] for p in runs[0]['problems']] == ['hold'], str(runs[0]))
    check('a failed trip home says why', runs[1]['outcome'] == 'alarm' and runs[1]['kind'] == 'home'
          and runs[1]['reason'] == 'Blocked', str(runs[1]))
    check('a long summary line still gives the route', runs[2]['outcome'] == 'delivered' and runs[2]['kind'] == 'full'
          and runs[2]['route'] == 'r' * 48, str(runs[2])[:300])
    w.procs = {101: 'python3 /d/delivery_mission.py --route r --yes'}
    svc.mission_started = lambda: time.time() - 60
    check('the running trip is running, not failed', svc.history()['runs'][0]['outcome'] == 'running')
    svc.mission_started = lambda: time.time() + 60
    check('an older log is not called running', svc.history()['runs'][0]['outcome'] == 'unknown')
    for n in range(30):
        write(logs, '20261223_1000%02d' % n, *[('error', str(i)) for i in range(15)])
    runs = svc.history()['runs']
    check('the list and the problems of a run are bounded',
          len(runs) == 20 and len(runs[0]['problems']) == 10 and runs[0]['more'] == 5, str(len(runs)))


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
        w.procs = {301: 'ros2 launch /x/delivery_stack.launch.py'}
        r = svc.stop()
        check('a second press does not say "no trip" while that goal is unconfirmed',
              r['confirmed'] is False and 'E-stop' in r['message'], str(r))
        ros.cancel_works = True
        r = svc.stop()
        check('it cancels the goal again and then says stopped', r['confirmed'] is True and r['message'] == 'The trip was stopped.', str(r))
        r = svc.stop()
        check('after that there is no trip', r['message'] == 'No trip was running.', str(r))
        ros.cancel_works = False
        w.procs = {}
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
    part_drive()
    part_progress()
    part_history()
    part_c()
    part_d()
finally:
    shutil.rmtree(OUT, ignore_errors=True)
print('\n%d failure(s)' % fails)
sys.exit(fails)
