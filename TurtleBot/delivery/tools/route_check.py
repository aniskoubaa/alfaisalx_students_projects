#!/usr/bin/env python3
"""Check a delivery route before it goes to the robot ("is this route sensible?"). No robot, no ROS.

    python route_check.py ROUTE_FOLDER_OR_route.yaml [--map MAP.yaml] [--min-length METRES]
    python route_check.py --routes-dir ~/robot_code/routes [--expect-current NAME]

`delivery_core.parse_route` already refuses a route file that is malformed. This tool looks at what the numbers MEAN
and reports each finding as an ERROR (do not use the route) or a WARNING (look at it before using the route):
  - hand-off pose too far from, or not facing, the dock (the dock action found the dock from about 1.55 m facing it
    on the real robot, and the goal tolerance lets the robot stop up to 0.25 m short of the pose);
  - one leg that cannot finish inside settings.leg_timeout_s at the planned speed, jumps between poses, duplicates;
  - a minimum start battery at or below the mission's alarm level;
  - with --map: poses outside the map or on an occupied or unknown cell, and a route that names another map;
  - with --min-length: a route shorter than the given length (use it to catch the short home test route when a
    campus route is expected);
  - with --battery-per-100m: a trip that would end below the alarm level (error) or below 20 percent (warning), from a
    figure measured on real runs (`campus_gate.py usage`);
  - with --routes-dir: the folder `current` (the route the front-panel menu uses) is missing, broken, not the one
    expected (--expect-current) or does not contain a valid route.
Exit code 0 = no error (warnings may be printed), 1 = at least one error, 2 = the input could not be read.
--json prints the findings of one route as JSON instead (TurtleBot Studio reads this).
"""
import argparse
import json
import math
import os
import re
import sys
from collections import namedtuple

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import delivery_core as core  # noqa: E402

Finding = namedtuple('Finding', 'level code message')   # level: 'error' or 'warning'

DOCK_RANGE_FACING_M = 1.55     # m, the dock action worked from about 1.55 m facing the dock (real robot, 2026-11-06)
DOCK_TOLERANCE_M = 0.25        # m, xy_goal_tolerance in config/nav2_delivery.yaml: the robot may stop this far short
HANDOFF_WARN_M = 1.0           # m from the dock: warn above this
HANDOFF_MIN_M = 0.45           # m from the dock: warn below this (DOCK_RETRY_DISTANCE is the same figure)
FACING_WARN_DEG, FACING_ERROR_DEG = 30.0, 60.0
SEGMENT_WARN_M = 10.0          # m between two poses: warn above this (a hold resumes with the remaining poses)
SAME_SPOT_M = 0.05             # m, two poses closer than this count as the same spot
DOCK_TO_FIRST_WARN_M = 4.0     # m from the dock pose to the first outbound pose
PICKUP_TO_INBOUND_WARN_M = 5.0
SPEED_FACTOR = 0.8             # the robot averages this share of settings.max_speed (slow near goals, in curves)
LEG_WARN_SHARE = 0.7           # warn when the estimated leg time is above this share of leg_timeout_s
BATTERY_WARN = 0.30            # warn when min_battery_start is below this (the demo checklist asks for 40 %)
BATTERY_END_WARN = 0.20        # warn when a trip would end below this (the go / no-go limit of campus_gate.py)
SHORT_TIMEOUT_S = 60.0         # warn when a pickup or hand-off timeout is shorter than this
LONG_HANDS_CLEAR_S = 30.0
NAV_SPEED_CAP = 0.20           # m/s, the cap in config/nav2_delivery.yaml; settings.max_speed is informational


def dist(a, b):
    return math.hypot(a.x - b.x, a.y - b.y)


def path_length(poses):
    return sum(dist(poses[i], poses[i + 1]) for i in range(len(poses) - 1))


def angle_diff(a, b):
    """Smallest absolute difference between two angles in degrees (0..180)."""
    d = (a - b + 180.0) % 360.0 - 180.0
    return abs(d)


def route_length(route):
    """(outbound_m, inbound_m): the legs the robot drives, the outbound one starting at the dock pose."""
    return path_length([route.dock_pose] + route.outbound), path_length(route.inbound)


def leg_seconds(length_m, max_speed):
    """Estimated driving time of a leg: the length at SPEED_FACTOR of the planned speed."""
    return length_m / (SPEED_FACTOR * max_speed)


def _check_map(route, gm, findings, map_arg):
    add = findings.append
    named = os.path.basename(route.map) if route.map else ''
    if named and os.path.basename(map_arg) != named:
        add(Finding('warning', 'map-name',
                    f'the route names the map {named!r} but the map given is {os.path.basename(map_arg)!r}'))
    named_poses = [('dock_pose', route.dock_pose)]
    named_poses += [(f'outbound[{i}]', p) for i, p in enumerate(route.outbound)]
    named_poses += [(f'inbound[{i}]', p) for i, p in enumerate(route.inbound)]
    for name, p in named_poses:
        c, r = gm.cell_of(p.x, p.y)
        if not gm.inside(c, r):
            add(Finding('error', 'pose-outside-map', f'{name} (x {p.x:g}, y {p.y:g}) is outside the map'))
            continue
        cls = gm.cls[r * gm.W + c]
        if cls == 1:
            add(Finding('error', 'pose-occupied', f'{name} (x {p.x:g}, y {p.y:g}) is on an occupied cell of the map'))
        elif cls == 2:
            add(Finding('warning', 'pose-unknown',
                        f'{name} (x {p.x:g}, y {p.y:g}) is on an unknown cell of the map (never seen by the lidar)'))


def check_route(route, gm=None, map_arg='', min_length=0.0, battery_per_100m=None):
    """List of Finding for a parsed Route. gm is a plan_route.GridMap or None."""
    findings = []
    add = findings.append
    s = route.settings

    # hand-off pose against the dock
    handoff, dock = route.inbound[-1], route.dock_pose
    d = dist(handoff, dock)
    if d + DOCK_TOLERANCE_M > DOCK_RANGE_FACING_M:
        add(Finding('error', 'handoff-far',
                    f'the hand-off pose is {d:.2f} m from the dock; the robot may stop {DOCK_TOLERANCE_M:g} m short '
                    f'and the dock action found the dock from about {DOCK_RANGE_FACING_M:g} m at best'))
    elif d > HANDOFF_WARN_M:
        add(Finding('warning', 'handoff-far',
                    f'the hand-off pose is {d:.2f} m from the dock (planned 0.7 to 1.0 m; with the goal tolerance the '
                    'robot may stop up to 0.25 m short)'))
    elif d < HANDOFF_MIN_M:
        add(Finding('warning', 'handoff-close', f'the hand-off pose is only {d:.2f} m from the dock'))
    if d > 0.05:
        bearing = math.degrees(math.atan2(dock.y - handoff.y, dock.x - handoff.x))
        off = angle_diff(handoff.yaw, bearing)
        if off > FACING_ERROR_DEG:
            add(Finding('error', 'handoff-facing',
                        f'the hand-off pose points {off:.0f} degrees away from the dock (it must face the dock)'))
        elif off > FACING_WARN_DEG:
            add(Finding('warning', 'handoff-facing',
                        f'the hand-off pose points {off:.0f} degrees away from the dock'))

    # pose spacing
    chains = (('outbound', ['dock_pose'] + [f'outbound[{i}]' for i in range(len(route.outbound))],
               [route.dock_pose] + route.outbound),
              ('inbound', [f'inbound[{i}]' for i in range(len(route.inbound))], route.inbound))
    for _, labels, chain in chains:
        for i in range(len(chain) - 1):
            gap = dist(chain[i], chain[i + 1])
            label = f'{labels[i]} and {labels[i + 1]}'
            if gap < SAME_SPOT_M:
                add(Finding('warning', 'duplicate-pose', f'{label} are at the same spot'))
            elif gap > SEGMENT_WARN_M:
                add(Finding('warning', 'long-segment', f'{label} are {gap:.1f} m apart (over {SEGMENT_WARN_M:g} m)'))
    first = dist(route.dock_pose, route.outbound[0])
    if first > DOCK_TO_FIRST_WARN_M:
        add(Finding('warning', 'dock-to-first', f'the first outbound pose is {first:.1f} m from the dock pose'))
    jump = dist(route.outbound[-1], route.inbound[0])
    if jump > PICKUP_TO_INBOUND_WARN_M:
        add(Finding('warning', 'pickup-jump',
                    f'the first inbound pose is {jump:.1f} m from the pickup pose: the robot starts the way home '
                    'from the pickup pose'))

    # time and length
    out_m, in_m = route_length(route)
    for name, length in (('outbound', out_m), ('inbound', in_m)):
        est = leg_seconds(length, s.max_speed)
        if est > s.leg_timeout_s:
            add(Finding('error', 'leg-timeout',
                        f'the {name} leg is {length:.1f} m, about {est:.0f} s at {SPEED_FACTOR * s.max_speed:.2f} m/s, '
                        f'more than leg_timeout_s ({s.leg_timeout_s:g} s): the mission would raise "Leg timeout"'))
        elif est > LEG_WARN_SHARE * s.leg_timeout_s:
            add(Finding('warning', 'leg-timeout',
                        f'the {name} leg needs about {est:.0f} s of {s.leg_timeout_s:g} s allowed; a hold or a retry '
                        'may not fit'))
    if min_length and out_m + in_m < min_length:
        add(Finding('error', 'route-short',
                    f'the route is {out_m + in_m:.1f} m long (outbound {out_m:.1f} + inbound {in_m:.1f}), less than '
                    f'the {min_length:g} m asked for: is this the short test route?'))

    # battery budget, only with a measured figure: the worst case starts at the lowest charge the route allows
    if battery_per_100m:
        used = (out_m + in_m) / 100.0 * battery_per_100m
        left = s.min_battery_start - used
        text = (f'a trip of {out_m + in_m:.0f} m uses about {used:.0%} of the battery; starting at min_battery_start '
                f'({s.min_battery_start:.0%}) it ends at about {max(left, 0.0):.0%}')
        if left < core.LOW_BATTERY:
            add(Finding('error', 'battery-budget',
                        f'{text}, below the alarm level {core.LOW_BATTERY:.0%}: raise min_battery_start'))
        elif left < BATTERY_END_WARN:
            add(Finding('warning', 'battery-budget', f'{text}, below {BATTERY_END_WARN:.0%}'))

    # settings
    if s.max_speed > NAV_SPEED_CAP:
        add(Finding('warning', 'max-speed',
                    f'settings.max_speed is {s.max_speed:g} m/s; the navigation cap is {NAV_SPEED_CAP:g} m/s, so the '
                    'time estimates are too short'))
    if s.min_battery_start <= core.LOW_BATTERY:
        add(Finding('error', 'battery-start',
                    f'min_battery_start {s.min_battery_start:g} is not above the alarm level {core.LOW_BATTERY:g}: a '
                    'robot at that charge would start and stop at once'))
    elif s.min_battery_start < BATTERY_WARN:
        add(Finding('warning', 'battery-start',
                    f'min_battery_start {s.min_battery_start:g} is low for a trip with a retry (the demo checklist '
                    'asks for 0.40)'))
    for key in ('pickup_timeout_s', 'handoff_timeout_s'):
        if getattr(s, key) < SHORT_TIMEOUT_S:
            add(Finding('warning', key, f'{key} is {getattr(s, key):g} s: a vendor needs time to place the food'))
    if s.hands_clear_s > LONG_HANDS_CLEAR_S:
        add(Finding('warning', 'hands-clear', f'hands_clear_s is {s.hands_clear_s:g} s'))

    if gm is not None:
        _check_map(route, gm, findings, map_arg)
    return findings


def yaml_image(text):
    """The file name in the `image:` line of a map yaml, or None without one (or when it is a path elsewhere)."""
    m = re.search(r'^image[ \t]*:[ \t]*(?:"([^"\r\n]+)"|\'([^\'\r\n]+)\'|([^#\s"\'][^#\r\n]*))', text, re.M)
    if not m:
        return None
    image = next(g for g in m.groups() if g).strip()
    if image.startswith('./'):
        image = image[2:]
    return None if '/' in image or '\\' in image else image


def check_images(folder):
    """Errors for a route folder without its map and mask yaml files, or whose yaml names an image that is not in the
    folder (Nav2 cannot start without it, and the folder looks complete when only the yaml files are counted)."""
    findings = []
    for name in ('map.yaml', 'keepout_mask.yaml', 'speed_mask.yaml'):
        path = os.path.join(folder, name)
        try:
            with open(path, encoding='utf-8', errors='replace') as f:
                text = f.read(256 * 1024)
        except OSError:
            findings.append(Finding('error', 'missing-file',
                                    f'{name} is not in {folder} (start_stack.sh refuses the route)'))
            continue
        image = yaml_image(text)
        if image and not os.path.isfile(os.path.join(folder, image)):
            findings.append(Finding('error', 'missing-image',
                                    f'{name} names the image {image}, which is not in {folder}'))
    return findings


def find_route_file(path):
    """A route folder or a route.yaml path -> the route.yaml path."""
    return os.path.join(path, 'route.yaml') if os.path.isdir(path) else path


def check_route_path(path, map_path=None, min_length=0.0, battery_per_100m=None):
    """Load and check a route. Returns the findings; a route that cannot be read gives one 'unreadable' error."""
    route_file = find_route_file(path)
    images = check_images(path) if os.path.isdir(path) else []
    try:
        route = core.load_route(route_file)
    except core.RouteError as e:
        return images + [Finding('error', 'unreadable', str(e))]
    gm = None
    if map_path:
        import plan_route   # needs PyYAML, like the planner
        try:
            gm = plan_route.load_map(map_path)
        except plan_route.PlanError as e:
            return images + [Finding('error', 'map-unreadable', str(e))]
    return images + check_route(route, gm, map_path or '', min_length, battery_per_100m)


def check_routes_dir(routes_dir, expect=None, min_length=0.0):
    """Check the `current` entry of a routes folder (the route the front-panel menu uses)."""
    routes_dir = os.path.expanduser(routes_dir)
    current = os.path.join(routes_dir, 'current')
    if not os.path.lexists(current):
        return [Finding('error', 'no-current', f'{current} does not exist: point it at a route folder with '
                        'ln -sfn <route folder> current')]
    if not os.path.isdir(current):
        return [Finding('error', 'current-broken', f'{current} does not lead to a folder (broken link?)')]
    target = os.path.basename(os.path.realpath(current))
    findings = []
    if expect and target != expect:
        findings.append(Finding('error', 'wrong-current',
                                f'current points at {target!r}, expected {expect!r}: repoint it before a trip '
                                f'(ln -sfn {expect} current)'))
    route_file = os.path.join(current, 'route.yaml')
    if not os.path.isfile(route_file):
        findings.append(Finding('error', 'no-route-file', f'{route_file} does not exist'))
        return findings
    try:
        route = core.load_route(route_file)
    except core.RouteError as e:
        findings.append(Finding('error', 'unreadable', str(e)))
        return findings
    if route.map and not os.path.isfile(os.path.join(current, os.path.basename(route.map))):
        findings.append(Finding('error', 'map-missing',
                                f'the route names the map {route.map!r} but it is not in {target!r}'))
    findings.extend(check_images(current))
    findings.extend(check_route(route, None, '', min_length))
    return findings


def format_findings(findings, title):
    lines = [title]
    for f in findings:
        lines.append(f'  {f.level.upper():7} [{f.code}] {f.message}')
    errors = sum(1 for f in findings if f.level == 'error')
    warnings = len(findings) - errors
    lines.append(f'  result: {"NOT OK" if errors else "OK"} ({errors} errors, {warnings} warnings)')
    return '\n'.join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Check the numbers of a delivery route (no robot, no ROS).')
    ap.add_argument('route', nargs='?', help='route folder or route.yaml')
    ap.add_argument('--map', help='map yaml of the route: poses must lie on free cells inside it')
    ap.add_argument('--min-length', type=float, default=0.0, metavar='M',
                    help='error when outbound plus inbound is shorter than M metres')
    ap.add_argument('--battery-per-100m', type=float, metavar='F',
                    help='measured charge used per 100 m, as a fraction (0.03 = 3 percent): check the battery budget')
    ap.add_argument('--json', action='store_true', help='print the findings of the route as JSON')
    ap.add_argument('--routes-dir', help='check the `current` entry of this routes folder (default on the robot: '
                    '~/robot_code/routes)')
    ap.add_argument('--expect-current', metavar='NAME', help='with --routes-dir: error when `current` points elsewhere')
    args = ap.parse_args(argv)
    if not args.route and not args.routes_dir:
        ap.error('give a route or --routes-dir')
    if args.json and (not args.route or args.routes_dir):
        ap.error('--json takes one route and no --routes-dir')
    worst = 0
    if args.route:
        if not os.path.exists(args.route):
            print(f'cannot find {args.route}', file=sys.stderr)
            return 2
        findings = check_route_path(args.route, args.map, args.min_length, args.battery_per_100m)
        errors = sum(1 for f in findings if f.level == 'error')
        if args.json:
            print(json.dumps({'ok': not errors, 'errors': errors, 'warnings': len(findings) - errors,
                              'findings': [f._asdict() for f in findings]}))
            return 1 if errors else 0
        print(format_findings(findings, f'route {args.route}'))
        worst = max(worst, 1 if any(f.level == 'error' for f in findings) else 0)
    if args.routes_dir:
        findings = check_routes_dir(args.routes_dir, args.expect_current, args.min_length)
        print(format_findings(findings, f'routes folder {args.routes_dir}'))
        worst = max(worst, 1 if any(f.level == 'error' for f in findings) else 0)
    return worst


if __name__ == '__main__':
    sys.exit(main())
