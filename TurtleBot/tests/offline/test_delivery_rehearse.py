"""Offline tests of tools/rehearse.py: the real DeliveryMission against the simulated robot, one scenario per
situation (low battery, blocked path, closed door, lost odometry, failing dock, Stop ...). No robot and no ROS.
Usage (from the repo root or from this folder): python test_delivery_rehearse.py
"""
import contextlib
import copy
import io
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
DELIVERY = os.path.normpath(os.path.join(HERE, '..', '..', 'delivery'))
sys.path.insert(0, DELIVERY)
sys.path.insert(0, os.path.join(DELIVERY, 'tools'))
import delivery_core as core  # noqa: E402
import rehearse as rh  # noqa: E402
import route_check as rc  # noqa: E402

fails = 0
count = 0


def check(name, cond, info=''):
    global fails, count
    count += 1
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else ''))
    if not cond:
        fails += 1


def quiet(fn, *a):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
        code = fn(*a)
    return code, buf.getvalue()


ROUTE = rh.load_default_route()

# ---------------------------------------------------------------- every scenario, on the example route
results = {sc.name: rh.run_scenario(ROUTE, sc.name) for sc in rh.SCENARIOS}
for name, sr in results.items():
    check(f'scenario {name}: the mission did what the scenario says', sr.ok, '; '.join(sr.problems))
check('there are scenarios for the failures the plan names: battery, blocked path, door, lost sensors, dock, stop',
      {'low_battery_start', 'low_battery_midroute', 'blocked_brief', 'blocked_long', 'door_closed', 'odometry_lost',
       'lidar_lost', 'dock_fails', 'stop_midroute', 'nav2_down', 'bump'} <= set(rh.BY_NAME))
check('scenario names are unique', len({s.name for s in rh.SCENARIOS}) == len(rh.SCENARIOS))
check('every alarm scenario ends with the alarm text on the display',
      all(sr.robot.shows[-1].startswith('NEED HELP') for n, sr in results.items() if sr.result.code == core.EXIT_ALARM))
check('every scenario ends with the base told to stop', all(sr.robot.calls[-1] == 'stop_motion' for sr in results.values()))
check('a refused start never undocks', 'undock_start' not in [e[1] for e in results['low_battery_start'].result.events])
check('after an alarm in a leg the robot never docks',
      all('docked' not in [e[1] for e in results[n].result.events]
          for n in ('low_battery_midroute', 'blocked_long', 'bump', 'nav2_down', 'odometry_lost', 'door_closed')))
check('the glitch scenario counts one hold and the door scenario one retry',
      results['odometry_glitch'].result.holds == 1 and results['door_opens_on_retry'].result.retries == 1,
      f"{results['odometry_glitch'].result.holds} {results['door_opens_on_retry'].result.retries}")
check('the blocked scenario reports its blocked seconds',
      results['blocked_brief'].result.blocked_s > 10, str(results['blocked_brief'].result.blocked_s))
check('the rehearsal is deterministic: the same events and times twice',
      [e[:2] for e in rh.run_scenario(ROUTE, 'blocked_brief').result.events]
      == [e[:2] for e in results['blocked_brief'].result.events])

# ---------------------------------------------------------------- controls: a changed mission must fail the scenario
orig = core.LOW_BATTERY
core.LOW_BATTERY = 0.05
try:
    sr = rh.run_scenario(ROUTE, rh.BY_NAME['low_battery_midroute']._replace(
        setup=lambda r, leg: {'battery_drop': (rh._at(leg, 0.5), 0.10)}))   # 10 percent: above the changed level
finally:
    core.LOW_BATTERY = orig
check('control: with no low-battery alarm the low_battery_midroute scenario FAILS', not sr.ok, str(sr.problems))
orig = core.BLOCK_ALARM
core.BLOCK_ALARM = 1e9
try:
    sr = rh.run_scenario(ROUTE, 'blocked_long')
finally:
    core.BLOCK_ALARM = orig
check('control: with no blocked alarm the blocked_long scenario FAILS', not sr.ok, str(sr.problems))
orig = core.MAX_HOLDS
core.MAX_HOLDS = 0
try:
    sr = rh.run_scenario(ROUTE, 'odometry_glitch')
finally:
    core.MAX_HOLDS = orig
check('control: with no holds allowed the odometry_glitch scenario FAILS', not sr.ok, str(sr.problems))
wrong = rh.Scenario('x', '', None, core.EXIT_DELIVERED, 'delivered', 'nothing', ('no_such_event',), ('dock_start',))
problems = rh.judge(wrong, results['dock_fails'].result)
check('judge names every difference: code, outcome, reason, missing event, forbidden event', len(problems) == 5,
      str(problems))
check('judge is silent when everything matches', rh.judge(rh.BY_NAME['happy'], results['happy'].result) == [])

# ---------------------------------------------------------------- the route's own numbers
check('the first leg time follows the route length', abs(rh.first_leg_seconds(ROUTE) - rc.leg_seconds(
    rc.route_length(ROUTE)[0], ROUTE.settings.max_speed)) < 1e-6)
d = {'version': 1, 'frame_id': 'map', 'map': 'm.yaml', 'dock_pose': {'x': 0.0, 'y': 0.0, 'yaw': 0.0},
     'outbound': [{'x': 10.0, 'y': 0.0, 'yaw': 0.0}, {'x': 30.0, 'y': 0.0, 'yaw': 0.0}],
     'inbound': [{'x': 20.0, 'y': 0.0, 'yaw': 180.0}, {'x': 0.8, 'y': 0.0, 'yaw': 180.0}],
     'settings': {'max_speed': 0.2, 'pickup_timeout_s': 120, 'handoff_timeout_s': 120, 'hands_clear_s': 2,
                  'min_battery_start': 0.4, 'leg_timeout_s': 400, 'button_placed': 3, 'button_received': 4}}
mid = core.parse_route(d)
check('every scenario also passes on a 30 m route with other buttons and timeouts',
      all(rh.run_scenario(mid, s.name).ok for s in rh.SCENARIOS))
swapped = copy.deepcopy(d)
swapped['settings'].update(button_placed=4, button_received=3)
check('the simulated people press the buttons the route names',
      rh.run_scenario(core.parse_route(swapped), 'happy').ok)
tight = copy.deepcopy(d)
tight['settings']['leg_timeout_s'] = 100       # 30 m needs about 190 s
tight_route = core.parse_route(tight)
check('a leg that cannot fit leg_timeout_s fails the happy scenario ("Leg timeout")...',
      not rh.run_scenario(tight_route, 'happy').ok)
check('... and route_check calls the same route an error before any robot moves',
      'leg-timeout' in [f.code for f in rc.check_route(tight_route) if f.level == 'error'])

# ---------------------------------------------------------------- command line
code, out = quiet(rh.main, [])
check('main: all scenarios on the example route exit 0 and say so', code == 0 and 'scenarios behaved as expected' in out
      and 'FAIL' not in out, out[-200:])
code, out = quiet(rh.main, ['--list'])
check('main --list names every scenario', code == 0 and all(s.name in out for s in rh.SCENARIOS))
code, out = quiet(rh.main, ['--scenario', 'blocked_long', '-v'])
check('main -v prints the timeline and the display text', code == 0 and 'timeline' in out and 'NEED HELP' in out
      and 'Please step' in out, out[-300:])
code, out = quiet(rh.main, ['--scenario', 'nonsense'])
check('main: an unknown scenario exits 2', code == 2)
code, out = quiet(rh.main, ['--route', os.path.join(HERE, 'no_such_route_folder')])
check('main: an unreadable route exits 2', code == 2, out)
code, out = quiet(rh.main, ['--route', os.path.join(DELIVERY, 'route.example.yaml'), '--scenario', 'happy'])
check('main --route takes a route.yaml path', code == 0 and 'PASS happy' in out, out)

print(f'\n{count - fails} of {count} checks passed')
sys.exit(1 if fails else 0)
