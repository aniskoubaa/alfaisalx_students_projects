#!/usr/bin/env python3
"""Rehearse the delivery mission against a simulated robot ("what does it do when ...?"). No robot, no ROS.

    python rehearse.py                          # every scenario on the example route
    python rehearse.py --route ROUTE_FOLDER     # the same, with the legs timed from the length of YOUR route
    python rehearse.py --scenario blocked_long -v   # one scenario, with the event timeline and display texts
    python rehearse.py --list
    python rehearse.py --route ROUTE_FOLDER --json   # the results as JSON (TurtleBot Studio reads this)

The real DeliveryMission (delivery_core.py) runs against SimRobot, a robot on a virtual clock: a run of several
minutes takes well under a second. Each scenario sets up one situation (low battery, a blocked path, a closed door,
lost odometry, a failing dock, a press of Stop ...) and states what the mission must do: exit code, outcome, reason
and the events that must (or must not) appear. The table printed at the end is PASS when the mission behaved as the
scenario says. Exit code 0 = every scenario passed, 1 = at least one failed, 2 = the route could not be read.

What this proves: the mission's decisions (stop, hold, retry, alarm, refuse) for YOUR route's timings. What it does
not prove: that the real robot, floor, lidar or Wi-Fi produce those situations the way they are simulated here.
"""
import argparse
import json
import os
import sys
from collections import namedtuple

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
DELIVERY = os.path.dirname(HERE)
sys.path.insert(0, DELIVERY)
sys.path.insert(0, HERE)
import delivery_core as core  # noqa: E402
import route_check  # noqa: E402

FAIL_AFTER_S = 5.0        # a navigation goal that fails does so this long after it started
MIN_LEG_S = 30.0          # a first leg shorter than this is over before most scenarios happen
STEADY_AFTER_S = 25.0     # the virtual base is steady this long after the start (settle 20 s + 5 s steady)


class SimRobot(core.Robot):
    """A robot on a virtual clock. All times in `opts` are absolute virtual seconds (see `Scenario.setup`)."""

    def __init__(self, route, **opts):
        self.route = route
        self.opts = opts
        self.t = 1000.0
        self.start = self.t
        self._docked = opts.get('docked', True)
        self.pos = (route.dock_pose.x, route.dock_pose.y)
        self.speed = route_check.SPEED_FACTOR * route.settings.max_speed
        self.nav_results = list(opts.get('nav_results', ()))
        self.dock_results = list(opts.get('dock_results', ()))
        self.armed = False
        self.latched = False
        self.last_stale = -1e9
        self.nav_end = self.nav_fail = self.nav_idx = self.nav_pose = self.nav_result = None
        self.nav_count = self.dock_count = 0
        self.undock_end = self.dock_end = None
        self.cur_dock_ok = True
        self.battery_value = opts.get('battery', route.settings.min_battery_start + 0.3)
        self.arrive_times = []
        self.shows, self.chimes, self.calls, self.go_poses = [], [], [], []

    # ---- clock and sensors
    def now(self):
        return self.t

    def _in(self, key):
        window = self.opts.get(key)
        return bool(window) and window[0] <= self.t < window[0] + window[1]

    def sleep(self, seconds):
        if self.nav_end is not None and self._in('blocked'):
            self.nav_end += seconds          # Nav2 makes no progress while the path is blocked
        self.t += seconds

    def battery(self):
        drop = self.opts.get('battery_drop')   # (absolute time, value)
        if drop and self.t >= drop[0]:
            return drop[1]
        if self.opts.get('battery_drop_at_dock') and self.dock_count:
            return self.opts['battery_drop_at_dock']
        return self.battery_value

    def is_docked(self):
        return self._docked

    def buttons(self):
        state = [False] * 4
        wanted = []
        if self.opts.get('food', True):
            wanted.append((1, 3.0, self.route.settings.button_placed))
        if self.opts.get('received', True):
            wanted.append((2, 2.0, self.route.settings.button_received))
        for n, offset, button in wanted:
            if len(self.arrive_times) >= n and self.arrive_times[n - 1] + offset <= self.t < \
                    self.arrive_times[n - 1] + offset + 0.5:
                state[button - 1] = True
        return state

    def odom_steady(self):
        return self.t - self.start >= STEADY_AFTER_S and self.t - self.last_stale >= 5.0

    def stale_sensor(self):
        if self._in('stale'):
            self.last_stale = self.t
            return self.opts['stale'][2]
        return None

    def safety_problem(self):
        hazard = self.opts.get('hazard')       # (absolute time, text)
        return hazard[1] if hazard and self.t >= hazard[0] else None

    def nav_alive(self):
        down = self.opts.get('nav_down_at')
        return False if down is not None and self.t >= down and self.nav_end is not None else None

    def blocked(self):
        return self.nav_end is not None and self._in('blocked')

    def poses_remaining(self):
        return len(self.go_poses[-1])

    def stop_requested(self):
        at = self.opts.get('stop_at')
        if self.armed and at is not None and self.t >= at:
            self.latched = True
        return core.STOP_BUTTON_REASON if self.latched else None

    def set_stop_button(self, armed):
        self.armed = armed
        self.latched = False

    def position(self):
        return self.pos

    # ---- outputs
    def show(self, text):
        self.shows.append(text)

    def chime(self, kind):
        self.chimes.append(kind)
        if kind == 'arrive':
            self.arrive_times.append(self.t)

    def set_initial_pose(self, pose):
        self.calls.append('set_initial_pose')

    def wait_nav_ready(self, timeout):
        self.t += 3.0
        return True

    def clear_costmaps(self):
        self.calls.append('clear_costmaps')

    # ---- actions
    def undock_start(self):
        self.undock_end = self.t + 5.0

    def undock_done(self):
        if self.t < self.undock_end:
            return None
        ok = not self.opts.get('undock_fails')
        if ok:
            self._docked = False
        return ok

    def go_through(self, poses):
        self.go_poses.append(list(poses))
        self.nav_idx = self.nav_count
        self.nav_count += 1
        self.nav_pose = poses[-1]
        here = core.Pose(self.pos[0], self.pos[1], 0.0)
        result = self.nav_results[self.nav_idx] if self.nav_idx < len(self.nav_results) else 'succeeded'
        drive = max(1.0, route_check.path_length([here] + list(poses)) / self.speed)
        if self.opts.get('nav_hangs'):
            drive = 1e9                       # never arrives (wandering, stuck in a loop)
        self.nav_fail = result != 'succeeded'
        self.nav_result = result
        self.nav_end = self.t + (min(drive, FAIL_AFTER_S) if self.nav_fail else drive)

    def nav_done(self):
        if self.nav_end is None or self.t < self.nav_end:
            return None
        if not self.nav_fail:
            self.pos = (self.nav_pose.x, self.nav_pose.y)
        return self.nav_result

    def cancel_nav(self):
        self.nav_end = None
        return True

    def dock_start(self):
        self.dock_end = self.t + 10.0
        self.cur_dock_ok = self.dock_results[self.dock_count] if self.dock_count < len(self.dock_results) else True
        self.dock_count += 1

    def dock_done(self):
        if self.t < self.dock_end:
            return None
        if self.cur_dock_ok:
            self._docked = True
            self.pos = (self.route.dock_pose.x, self.route.dock_pose.y)
        return self.cur_dock_ok

    def stop_motion(self):
        self.calls.append('stop_motion')


# ---------------------------------------------------------------- scenarios
# setup(route, first_leg_s) -> SimRobot options. first_leg_s is the estimated time of the first outbound leg and
# the leg's start is about 32 virtual seconds in, so _at(leg, 0.4) is 40 % of the way through that leg.
Scenario = namedtuple('Scenario', 'name description setup code outcome reason events absent')


def _at(first_leg_s, share):
    return 1032.0 + share * first_leg_s   # the first leg starts about 32 virtual seconds in (settling, undock)


def S(name, description, setup, code, outcome, reason='', events=(), absent=()):
    return Scenario(name, description, setup, code, outcome, reason, tuple(events), tuple(absent))


SCENARIOS = [
    S('happy', 'Food placed and received: the delivery works', lambda r, leg: {},
      core.EXIT_DELIVERED, 'delivered', events=('undocked', 'button', 'docked'), absent=('alarm', 'retry', 'hold')),
    S('no_food', 'Nobody places food before the pickup timeout: the robot drives home empty',
      lambda r, leg: {'food': False}, core.EXIT_NO_FOOD, 'no_food', events=('no_food', 'docked'), absent=('alarm',)),
    S('handoff_timeout', 'Food placed, nobody presses "received": the robot docks anyway',
      lambda r, leg: {'received': False}, core.EXIT_DELIVERED, 'not_collected', events=('handoff_timeout', 'docked')),
    S('low_battery_start', 'Battery below min_battery_start: the mission refuses to start',
      lambda r, leg: {'battery': r.settings.min_battery_start - 0.05}, core.EXIT_REFUSED, 'refused', 'battery',
      absent=('undock_start', 'leg_start')),
    S('low_battery_midroute', 'Battery falls below the alarm level on the way out: stop and ask for help',
      lambda r, leg: {'battery_drop': (_at(leg, 0.5), core.LOW_BATTERY - 0.05)}, core.EXIT_ALARM, 'alarm',
      'battery low', events=('leg_start', 'alarm'), absent=('docked',)),
    S('low_battery_while_docking', 'Battery falls below the alarm level during the final dock: the dock goes on',
      lambda r, leg: {'battery_drop_at_dock': core.LOW_BATTERY - 0.05}, core.EXIT_DELIVERED, 'delivered',
      events=('dock_start', 'docked'), absent=('alarm',)),
    S('blocked_brief', 'People stand in the way for 20 s: the robot asks them to step aside and goes on',
      lambda r, leg: {'blocked': (_at(leg, 0.4), 20.0)}, core.EXIT_DELIVERED, 'delivered',
      events=('blocked', 'unblocked', 'docked'), absent=('alarm',)),
    S('blocked_long', 'The path stays blocked (closed door, parked cart): alarm after the blocked limit',
      lambda r, leg: {'blocked': (_at(leg, 0.4), 400.0)}, core.EXIT_ALARM, 'alarm', 'blocked',
      events=('blocked', 'alarm'), absent=('docked',)),
    S('door_closed', 'Navigation fails twice (a door that does not open, no path): one retry, then alarm',
      lambda r, leg: {'nav_results': ['failed', 'failed']}, core.EXIT_ALARM, 'alarm', 'navigation failed',
      events=('retry', 'alarm'), absent=('wait_button',)),
    S('door_opens_on_retry', 'Navigation fails once, then works (a door opened meanwhile): one retry, delivered',
      lambda r, leg: {'nav_results': ['failed', 'succeeded']}, core.EXIT_DELIVERED, 'delivered',
      events=('retry', 'docked'), absent=('alarm',)),
    S('leg_never_ends', 'A leg runs far beyond leg_timeout_s (lost, circling): alarm "Leg timeout"',
      lambda r, leg: {'nav_hangs': True}, core.EXIT_ALARM, 'alarm', 'leg timeout', events=('alarm',)),
    S('odometry_glitch', 'Odometry stops for 8 s (TB-25): hold, then resume and deliver',
      lambda r, leg: {'stale': (_at(leg, 0.3), 8.0, 'odom')}, core.EXIT_DELIVERED, 'delivered',
      events=('hold', 'hold_end', 'docked'), absent=('alarm',)),
    S('odometry_lost', 'Odometry stays away for 90 s: alarm "Odometry lost"',
      lambda r, leg: {'stale': (_at(leg, 0.3), 90.0, 'odom')}, core.EXIT_ALARM, 'alarm', 'odometry lost',
      events=('hold', 'alarm')),
    S('lidar_lost', 'The lidar is silent for 45 s: alarm "Lidar lost"',
      lambda r, leg: {'stale': (_at(leg, 0.3), 45.0, 'scan')}, core.EXIT_ALARM, 'alarm', 'lidar lost',
      events=('hold', 'alarm')),
    S('nav2_down', 'Navigation stops answering during a leg: alarm "Nav2 stopped"',
      lambda r, leg: {'nav_down_at': _at(leg, 0.3)}, core.EXIT_ALARM, 'alarm', 'nav2 stopped', events=('alarm',)),
    S('bump', 'The base reports a bump during a leg: alarm', lambda r, leg: {'hazard': (_at(leg, 0.3), 'Bump')},
      core.EXIT_ALARM, 'alarm', 'bump', events=('alarm',), absent=('docked',)),
    S('stop_midroute', 'A person presses button 2 (Stop) during the first leg',
      lambda r, leg: {'stop_at': _at(leg, 0.3)}, core.EXIT_STOPPED, 'stopped', 'button 2', events=('stopped',),
      absent=('docked',)),
    S('dock_retry', 'The first dock fails: drive closer and dock once more',
      lambda r, leg: {'dock_results': [False, True]}, core.EXIT_DELIVERED, 'delivered',
      events=('dock_retry', 'docked'), absent=('alarm',)),
    S('dock_fails', 'Both dock tries fail: alarm "Dock failed"', lambda r, leg: {'dock_results': [False, False]},
      core.EXIT_ALARM, 'alarm', 'dock failed', events=('dock_retry', 'alarm')),
    S('undock_fails', 'The undock fails: alarm, the robot never leaves the dock area',
      lambda r, leg: {'undock_fails': True}, core.EXIT_ALARM, 'alarm', 'undock failed', absent=('leg_start',)),
]
BY_NAME = {s.name: s for s in SCENARIOS}

ScenarioResult = namedtuple('ScenarioResult', 'name ok problems result robot')


def first_leg_seconds(route):
    out_m, _ = route_check.route_length(route)
    return max(1.0, route_check.leg_seconds(out_m, route.settings.max_speed))


def judge(sc, result):
    """What differs between what the scenario demands and what the mission did (empty list = as demanded)."""
    problems = []
    if result.code != sc.code:
        problems.append(f'exit code {result.code}, wanted {sc.code}')
    if result.outcome != sc.outcome:
        problems.append(f'outcome {result.outcome!r}, wanted {sc.outcome!r}')
    if sc.reason and sc.reason.lower() not in result.reason.lower():
        problems.append(f'reason {result.reason!r} does not contain {sc.reason!r}')
    names = [e[1] for e in result.events]
    it = iter(names)
    missing = [w for w in sc.events if not any(w == x for x in it)]
    if missing:
        problems.append(f'missing events (in this order): {", ".join(missing)}')
    seen = [a for a in sc.absent if a in names]
    if seen:
        problems.append(f'events that must not happen: {", ".join(seen)}')
    return problems


def run_scenario(route, scenario):
    """Run one scenario (a name from SCENARIOS or a Scenario) on a route and judge it. Returns a ScenarioResult."""
    sc = BY_NAME[scenario] if isinstance(scenario, str) else scenario
    robot = SimRobot(route, **sc.setup(route, first_leg_seconds(route)))
    result = core.DeliveryMission(robot, route).run()
    problems = judge(sc, result)
    safety_ok = bool(robot.calls) and robot.calls[-1] == 'stop_motion'   # the last thing the mission does is stop
    if not safety_ok:
        problems.append('the mission did not end with a stop of the base')
    return ScenarioResult(sc.name, not problems, problems, result, robot)


def load_default_route():
    return core.load_route(os.path.join(DELIVERY, 'route.example.yaml'))


def print_timeline(sr, out=print):
    t0 = sr.result.events[0][0] if sr.result.events else 0.0
    out('    timeline (seconds from the start):')
    for t, event, detail in sr.result.events:
        out(f'      {t - t0:7.1f}  {event}  {detail}'.rstrip())
    out('    display texts, in order (one line each, "|" = new line):')
    last = None
    for text in sr.robot.shows:
        if text != last:
            out('      ' + text.replace('\n', ' | '))
        last = text


def report_json(route, names, findings):
    """Run the scenarios `names` and return the results as plain JSON data."""
    out_m, in_m = route_check.route_length(route)
    errors = sum(1 for f in findings if f.level == 'error')
    rows = []
    for name in names:
        sr = run_scenario(route, name)
        r = sr.result
        rows.append({'name': name, 'description': BY_NAME[name].description, 'ok': sr.ok, 'code': r.code,
                     'outcome': r.outcome, 'duration_s': round(r.duration_s, 1), 'reason': r.reason,
                     'problems': sr.problems})
    failed = sum(1 for row in rows if not row['ok'])
    return {'ok': not failed, 'passed': len(rows) - failed, 'failed': failed, 'outbound_m': round(out_m, 2),
            'inbound_m': round(in_m, 2), 'check_errors': errors, 'check_warnings': len(findings) - errors,
            'short_route': first_leg_seconds(route) < MIN_LEG_S, 'scenarios': rows}


def main(argv=None):
    ap = argparse.ArgumentParser(description='Rehearse the delivery mission against a simulated robot.')
    ap.add_argument('--route', help='route folder or route.yaml (default: the example route next to the mission)')
    ap.add_argument('--scenario', default='all', help='a scenario name or "all"')
    ap.add_argument('--list', action='store_true', help='list the scenarios and exit')
    ap.add_argument('-v', '--verbose', action='store_true', help='print the event timeline and display texts')
    ap.add_argument('--json', action='store_true', help='print the results as JSON instead of the table')
    args = ap.parse_args(argv)
    if args.list:
        for sc in SCENARIOS:
            print(f'{sc.name:26} {sc.description}')
        return 0
    if args.scenario != 'all' and args.scenario not in BY_NAME:
        print(f'unknown scenario {args.scenario!r}; use --list', file=sys.stderr)
        return 2
    try:
        route = core.load_route(route_check.find_route_file(args.route)) if args.route else load_default_route()
    except core.RouteError as e:
        print(f'cannot use the route: {e}', file=sys.stderr)
        return 2
    findings = route_check.check_route(route)
    names = [s.name for s in SCENARIOS] if args.scenario == 'all' else [args.scenario]
    if args.json:
        data = report_json(route, names, findings)
        print(json.dumps(data))
        return 0 if data['ok'] else 1
    errors = sum(1 for f in findings if f.level == 'error')
    out_m, in_m = route_check.route_length(route)
    print(f'route: outbound {out_m:.1f} m, inbound {in_m:.1f} m; route check: {errors} errors, '
          f'{len(findings) - errors} warnings (run route_check.py for the list)')
    if first_leg_seconds(route) < MIN_LEG_S:
        print(f'note: the first leg takes under {MIN_LEG_S:g} s: scenarios that need a leg in progress (nav2_down, '
              'stop, blocked, stale sensors) may not apply to a route this short')
    failed = 0
    for name in names:
        sr = run_scenario(route, name)
        r = sr.result
        print(f'{"PASS" if sr.ok else "FAIL"} {name:26} exit {r.code:3} {r.outcome:9} {r.duration_s:6.0f} s  '
              f'{r.reason}'.rstrip())
        for p in sr.problems:
            print(f'     - {p}')
        if args.verbose or not sr.ok:
            print_timeline(sr)
        failed += 0 if sr.ok else 1
    print(f'{len(names) - failed} of {len(names)} scenarios behaved as expected')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
