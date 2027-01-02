#!/usr/bin/env python3
"""Go / no-go for the campus delivery, and the pre-flight checklist. No robot, no ROS.

    python campus_gate.py checklist                       # print the pre-flight checklist
    python campus_gate.py gate walk  mission.log ...      # go / no-go for the next stage from recorded runs
    python campus_gate.py gate solo  mission.log --max-duration 900
    python campus_gate.py stages                          # print the stages and their criteria
    python campus_gate.py usage ROUTE mission.log ...     # measured battery use per 100 m, for route_check.py

Every run of delivery_mission.py ends with one line: `SUMMARY run=... exit=... outcome=... duration_s=... holds=...
retries=... blocked_s=... battery_start=... battery_end=...` (delivery_core.format_summary). `gate` reads those lines
from the given files (mission logs, `menu_*.out` files, or a text file where you pasted them), in the order they were
written, and says whether the runs so far allow the next stage of the campus test plan (docs/CAMPUS-TEST-PLAN.md).

A run is CLEAN when its exit code is one the stage accepts, it had at most MAX_HOLDS holds and MAX_RETRIES retries,
was blocked for at most MAX_BLOCKED_S, ended with the battery at or above MIN_BATTERY_END and used at most
MAX_BATTERY_USED of it. A stage needs its number of clean runs IN A ROW at the end of the record: any run that is not
clean (refused, alarm, too many holds ...) after them sets the count back to zero. A run stopped on purpose (exit 130)
is skipped: it neither counts nor breaks the row, but write down why it was stopped.
The limits are a proposal made before any campus run; tune them after the first runs and say so in the plan.
Exit code: 0 = GO, 1 = NO-GO, 2 = no readable runs or bad arguments.
"""
import argparse
import os
import re
import statistics
import sys
from collections import namedtuple

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import delivery_core as core  # noqa: E402
import route_check  # noqa: E402

MAX_HOLDS = 1               # holds (a stale odometry or lidar, TB-25) allowed in one clean run
MAX_RETRIES = 1             # leg retries plus dock retries allowed in one clean run
MAX_BLOCKED_S = 60.0        # s blocked by people or objects allowed in one clean run
MIN_BATTERY_END = route_check.BATTERY_END_WARN   # 0..1, a clean run ends with at least this (0.20)
MAX_BATTERY_USED = 0.15     # 0..1, a clean run uses at most this much charge
STOPPED = core.EXIT_STOPPED
MIN_USAGE_ROUTE_M = 20.0    # m, a shorter route gives a battery figure too coarse to use

Stage = namedtuple('Stage', 'name need accept summary')
STAGES = {
    'walk': Stage('walk', 1, (core.EXIT_DELIVERED, core.EXIT_NO_FOOD),
                  'the whole route once with a person walking next to the robot (food optional)'),
    'solo': Stage('solo', 2, (core.EXIT_DELIVERED,),
                  'the whole route with food, the person following a few metres behind, two in a row'),
    'demo': Stage('demo', 3, (core.EXIT_DELIVERED,),
                  'the whole route with food and the real vendor and student, three in a row'),
}

Run = namedtuple('Run', 'run exit outcome duration_s holds retries blocked_s battery_start battery_end source route',
                 defaults=('',))
Verdict = namedtuple('Verdict', 'go stage need streak reasons')

_RUN_ID = re.compile(r'\d{8}T\d{6}Z-')
_SUMMARY = re.compile(r'\bSUMMARY\b((?:\s+\w+=\S+)+)')


def _number(text):
    try:
        return float(text)
    except ValueError:
        return None   # 'na' (no battery reading) or damaged text


def parse_summary(line, source=''):
    """One SUMMARY line -> Run, or None when the line has none or is missing the exit code."""
    m = _SUMMARY.search(line)
    if not m:
        return None
    kv = dict(pair.split('=', 1) for pair in m.group(1).split())
    code = _number(kv.get('exit', ''))
    if code is None:
        return None
    return Run(kv.get('run', ''), int(code), kv.get('outcome', ''), _number(kv.get('duration_s', '')),
               int(_number(kv.get('holds', '0')) or 0), int(_number(kv.get('retries', '0')) or 0),
               _number(kv.get('blocked_s', '0')) or 0.0, _number(kv.get('battery_start', '')),
               _number(kv.get('battery_end', '')), source, kv.get('route', ''))


def read_runs(paths, unfinished=None):
    """All runs in the files, oldest first, each run once (the same SUMMARY can be in two files). Files without a
    SUMMARY line are added to `unfinished` when a list is given. Raises OSError for an unreadable file."""
    runs, seen = [], set()
    for path in paths:
        found = False
        with open(path, encoding='utf-8', errors='replace') as f:
            for line in f:
                run = parse_summary(line, os.path.basename(path))
                if not run:
                    continue
                found = True
                if _RUN_ID.match(run.run) and run.run in seen:
                    continue
                seen.add(run.run)
                runs.append(run)
        if not found and unfinished is not None:
            unfinished.append(os.path.basename(path))
    if runs and all(_RUN_ID.match(r.run) for r in runs):
        runs.sort(key=lambda r: r.run)     # the run id starts with the UTC time, so files may be given in any order
    return runs


def run_problems(run, stage, max_duration=None):
    """Why a run is not clean for this stage (empty list = clean)."""
    problems = []
    if run.exit not in stage.accept:
        problems.append(f'exit {run.exit} ({run.outcome}); this stage accepts {", ".join(map(str, stage.accept))}')
    if run.holds > MAX_HOLDS:
        problems.append(f'{run.holds} holds (at most {MAX_HOLDS})')
    if run.retries > MAX_RETRIES:
        problems.append(f'{run.retries} retries (at most {MAX_RETRIES})')
    if run.blocked_s > MAX_BLOCKED_S:
        problems.append(f'blocked {run.blocked_s:.0f} s (at most {MAX_BLOCKED_S:.0f})')
    if run.battery_end is None:
        problems.append('no battery reading at the end')
    else:
        if run.battery_end < MIN_BATTERY_END:
            problems.append(f'battery ended at {run.battery_end:.2f} (at least {MIN_BATTERY_END:.2f})')
        if run.battery_start is not None and run.battery_start - run.battery_end > MAX_BATTERY_USED:
            problems.append(f'used {run.battery_start - run.battery_end:.2f} of the battery '
                            f'(at most {MAX_BATTERY_USED:.2f})')
    if max_duration is not None and run.duration_s is not None and run.duration_s > max_duration:
        problems.append(f'took {run.duration_s:.0f} s (at most {max_duration:g})')
    return problems


def evaluate(runs, stage_name, max_duration=None):
    """Go / no-go for one stage from the recorded runs (a list of Run, oldest first)."""
    stage = STAGES[stage_name]
    # not counted and not breaking the row: a run stopped on purpose, a "Back to the lab" trip (it does not drive the
    # whole route) and a run of another route than the newest one
    whole = [r for r in runs if r.exit != STOPPED and not r.outcome.startswith('returned')]
    route = next((r.route for r in reversed(whole) if r.route), '')
    counted = [r for r in whole if not route or r.route in ('', route)]
    streak = 0
    for r in reversed(counted):
        if run_problems(r, stage, max_duration):
            break
        streak += 1
    reasons = []
    if streak < stage.need:
        if not counted:
            reasons.append('no run recorded yet')
        elif streak < len(counted):
            last_bad = counted[-1 - streak]
            reasons.append(f'run {last_bad.run or "?"} ({last_bad.source or "?"}) is not clean: '
                           + '; '.join(run_problems(last_bad, stage, max_duration)))
        reasons.append(f'{streak} clean run(s) in a row, {stage.need} needed')
    return Verdict(streak >= stage.need, stage.name, stage.need, streak, reasons)


# ---------------------------------------------------------------- measured battery use
def battery_per_100m(runs, length_m):
    """Charge used per 100 m (a fraction of the battery) for each run that drove the whole route (delivered,
    not_collected or no_food), with both battery readings and a charge that went down. The end reading is taken after
    docking."""
    return [(r.battery_start - r.battery_end) / length_m * 100.0 for r in runs
            if r.outcome in ('delivered', 'not_collected', 'no_food') and None not in (r.battery_start, r.battery_end)
            and r.battery_start > r.battery_end]


# ---------------------------------------------------------------- pre-flight checklist
Item = namedtuple('Item', 'id who text command')   # who: 'tool' (a command answers it) or 'person' (look and decide)
CHECKLIST = [
    Item('PRE-01', 'tool', 'The offline suite passes on the files that are deployed',
         'python TurtleBot/delivery/tools/verify_all.py'),
    Item('PRE-02', 'tool', 'The campus route passes the route check, with its map, and is longer than the home test '
         'route',
         'python TurtleBot/delivery/tools/route_check.py ROUTE_FOLDER --map MAP.yaml --min-length 20'),
    Item('PRE-03', 'tool', 'The rehearsal passes for the campus route (every scenario behaves as expected)',
         'python TurtleBot/delivery/tools/rehearse.py --route ROUTE_FOLDER'),
    Item('PRE-04', 'person', 'The route was walked at the time of day of the trip: no stairs, elevator, door that '
         'closes or glass edge on it; crowds and cables noted', ''),
    Item('PRE-05', 'tool', 'The release on the robot is the one that was tested',
         'python TurtleBot/delivery/tools/deploy.py status --host ubuntu@ADDRESS'),
    Item('PRE-06', 'tool', 'On the robot, `routes/current` points at the campus route and that route is valid',
         'python3 ~/robot_code/delivery/tools/route_check.py --routes-dir ~/robot_code/routes --expect-current NAME'),
    Item('PRE-07', 'person', 'The robot is on its dock, charged above 40 percent, Ethernet cable out', ''),
    Item('PRE-08', 'person', 'No `~/STOP` file and no other mission or navigation stack running', ''),
    Item('PRE-09', 'tool', 'With the navigation stack running, the dry run passes on the robot (topics, battery, '
         'Nav2, first display text; no motion)',
         'python3 ~/robot_code/delivery/delivery_mission.py --route ~/robot_code/routes/current/route.yaml --dry-run'),
    Item('PRE-10', 'person', 'The operator reaches the robot from the computer in use, at the address on the robot '
         'screen (campus Wi-Fi may isolate devices: check before leaving; if it fails use the front-panel menu '
         'only)', ''),
    Item('PRE-11', 'person', 'A person walks within reach of the emergency stop (controller B or button 2); a second '
         'person waits at the pickup; vendor and student know which button to press and that nobody else presses '
         'one', ''),
    Item('PRE-12', 'person', 'The area is told about the demo; the time is outside the lunch rush', ''),
    Item('PRE-13', 'person', 'Where the SUMMARY lines of the runs are kept is decided, so `campus_gate.py gate` can '
         'read them', ''),
]


def checklist_text():
    lines = ['Pre-flight checklist for a campus trip (tick each one, in order). "tool" items have a command.']
    for it in CHECKLIST:
        lines.append(f'[ ] {it.id} ({it.who}) {it.text}')
        if it.command:
            lines.append(f'      {it.command}')
    return '\n'.join(lines)


def stages_text():
    lines = ['Stages (the next one starts only after GO for the one before):']
    for st in STAGES.values():
        codes = ' or '.join(map(str, st.accept))
        lines.append(f'  {st.name}: {st.summary}; {st.need} clean run(s) in a row, exit {codes}')
    lines.append(f'A clean run: at most {MAX_HOLDS} hold, {MAX_RETRIES} retry, {MAX_BLOCKED_S:.0f} s blocked; ends '
                 f'with at least {MIN_BATTERY_END:.0%} battery; uses at most {MAX_BATTERY_USED:.0%}; no alarm, no '
                 'refusal. A stop (130) is skipped.')
    return '\n'.join(lines)


def usage_report(route_path, runs):
    try:
        route = core.load_route(route_check.find_route_file(route_path))
    except core.RouteError as e:
        print(f'cannot use the route: {e}', file=sys.stderr)
        return 2
    length = sum(route_check.route_length(route))
    values = battery_per_100m(runs, length)
    if not values:
        print('no run with a full trip and two battery readings: nothing to measure', file=sys.stderr)
        return 2
    print(f'route {length:.1f} m, {len(values)} full run(s): median {statistics.median(values):.4f}, '
          f'highest {max(values):.4f} of the battery per 100 m')
    if length < MIN_USAGE_ROUTE_M:
        print(f'note: under {MIN_USAGE_ROUTE_M:g} m the battery reading is too coarse to trust this figure')
    print(f'check the route with: route_check.py {route_path} --battery-per-100m {max(values):.4f}')
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='Go / no-go and checklist for the campus delivery.')
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('checklist', help='print the pre-flight checklist')
    sub.add_parser('stages', help='print the stages and the criteria')
    g = sub.add_parser('gate', help='go / no-go for a stage from the SUMMARY lines in the given files')
    g.add_argument('stage', choices=sorted(STAGES))
    g.add_argument('files', nargs='+')
    g.add_argument('--max-duration', type=float, metavar='S', help='a run longer than S seconds is not clean')
    u = sub.add_parser('usage', help='battery used per 100 m, measured from the runs of one route')
    u.add_argument('route', help='route folder or route.yaml the runs drove')
    u.add_argument('files', nargs='+')
    args = ap.parse_args(argv)
    if args.cmd == 'checklist':
        print(checklist_text())
        return 0
    if args.cmd == 'stages':
        print(stages_text())
        return 0
    unfinished = []
    try:
        runs = read_runs(args.files, unfinished)
    except OSError as e:
        print(f'cannot read {e.filename}: {e.strerror}', file=sys.stderr)
        return 2
    if not runs:
        print('no SUMMARY line found in the given files', file=sys.stderr)
        return 2
    if args.cmd == 'usage':
        return usage_report(args.route, runs)
    v = evaluate(runs, args.stage, args.max_duration)
    if unfinished:
        v = v._replace(go=False, reasons=v.reasons + [
            f'no SUMMARY line in {", ".join(unfinished)}: a run that did not finish? Look, then leave the file out'])
    print(f'{len(runs)} run(s) read, stage {v.stage}: {v.streak} clean in a row, {v.need} needed')
    print('GO' if v.go else 'NO-GO')
    for reason in v.reasons:
        print(f'  - {reason}')
    return 0 if v.go else 1


if __name__ == '__main__':
    sys.exit(main())
