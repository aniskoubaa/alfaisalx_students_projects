"""Offline tests of tools/route_check.py (what a delivery route MEANS: hand-off against the dock, leg times, battery,
map cells, the `current` route folder). No robot and no ROS; PyYAML is needed (like the planner).
Usage (from the repo root or from this folder): python test_delivery_route_check.py
"""
import contextlib
import copy
import io
import json
import os
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
DELIVERY = os.path.normpath(os.path.join(HERE, '..', '..', 'delivery'))
sys.path.insert(0, DELIVERY)
sys.path.insert(0, os.path.join(DELIVERY, 'tools'))
import delivery_core as core  # noqa: E402
import plan_route  # noqa: E402
import route_check as rc  # noqa: E402
import yaml  # noqa: E402

fails = 0
count = 0


def check(name, cond, info=''):
    global fails, count
    count += 1
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else ''))
    if not cond:
        fails += 1


BASE = {
    'version': 1, 'frame_id': 'map', 'map': 'm.yaml',
    'dock_pose': {'x': 0.0, 'y': 0.0, 'yaw': 0.0},
    'outbound': [{'x': 2.0, 'y': 0.5, 'yaw': 0.0}, {'x': 8.0, 'y': 0.5, 'yaw': 0.0}, {'x': 14.0, 'y': 0.5, 'yaw': 0.0}],
    'inbound': [{'x': 12.0, 'y': 0.5, 'yaw': 180.0}, {'x': 6.0, 'y': 0.5, 'yaw': 180.0},
                {'x': 0.8, 'y': 0.0, 'yaw': 180.0}],
    'settings': {'max_speed': 0.2, 'pickup_timeout_s': 600, 'handoff_timeout_s': 900, 'hands_clear_s': 5,
                 'min_battery_start': 0.4, 'leg_timeout_s': 600, 'button_placed': 3, 'button_received': 4},
}


def route(handoff=None, **settings):
    d = copy.deepcopy(BASE)
    d['settings'].update(settings)
    if handoff:
        d['inbound'][-1] = handoff
    return core.parse_route(d)


def codes(findings, level=None):
    return [f.code for f in findings if level is None or f.level == level]


def write_map(folder, cells=None, width=40, height=10, name='m'):
    """A free map (x -1 to 19 m, y -1 to 4 m at 0.5 m per pixel) with chosen pixel values {(col, row): value}."""
    data = bytearray([254] * (width * height))
    for (c, r), v in (cells or {}).items():
        data[r * width + c] = v
    with open(os.path.join(folder, name + '.pgm'), 'wb') as f:
        f.write(b'P5\n%d %d\n255\n' % (width, height) + bytes(data))
    with open(os.path.join(folder, name + '.yaml'), 'w', encoding='utf-8') as f:
        yaml.safe_dump({'image': name + '.pgm', 'resolution': 0.5, 'origin': [-1.0, -1.0, 0.0], 'negate': 0,
                        'occupied_thresh': 0.65, 'free_thresh': 0.25}, f)
    return os.path.join(folder, name + '.yaml')


def write_route(folder, data=None):
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, 'route.yaml'), 'w', encoding='utf-8') as f:
        yaml.safe_dump(data or BASE, f)
    for name in ('map.yaml', 'keepout_mask.yaml', 'speed_mask.yaml'):   # a route folder holds these too (no image line)
        if not os.path.exists(os.path.join(folder, name)):
            with open(os.path.join(folder, name), 'w', encoding='utf-8') as f:
                f.write('resolution: 0.5\n')
    return folder


# ---------------------------------------------------------------- the base route and the shipped example
check('the base route has no finding at all', rc.check_route(route()) == [], str(rc.check_route(route())))
ex = rc.check_route_path(os.path.join(DELIVERY, 'route.example.yaml'))
check('the shipped example route has no error (made-up long legs only warn)', 'error' not in [f.level for f in ex],
      str(ex))

# ---------------------------------------------------------------- hand-off against the dock
check('hand-off 0.8 m from the dock, facing it: fine', 'handoff-far' not in codes(rc.check_route(route())))
f = rc.check_route(route({'x': 1.4, 'y': 0.0, 'yaw': 180.0}))
check('hand-off 1.4 m from the dock is an error (1.4 + 0.25 m goal tolerance is over the 1.55 m range)',
      'handoff-far' in codes(f, 'error'), str(f))
f = rc.check_route(route({'x': 1.2, 'y': 0.0, 'yaw': 180.0}))
check('hand-off 1.2 m from the dock is a warning, not an error', 'handoff-far' in codes(f, 'warning')
      and 'handoff-far' not in codes(f, 'error'), str(f))
check('hand-off 1.0 m from the dock is not reported', 'handoff-far' not in codes(rc.check_route(
    route({'x': 1.0, 'y': 0.0, 'yaw': 180.0}))))
check('hand-off 0.3 m from the dock warns', 'handoff-close' in codes(rc.check_route(
    route({'x': 0.3, 'y': 0.0, 'yaw': 180.0}))))
check('hand-off pointing away from the dock is an error', 'handoff-facing' in codes(rc.check_route(
    route({'x': 0.8, 'y': 0.0, 'yaw': 0.0})), 'error'))
check('hand-off pointing 45 degrees off the dock warns', 'handoff-facing' in codes(rc.check_route(
    route({'x': 0.8, 'y': 0.0, 'yaw': 135.0})), 'warning'))
check('yaw -170 and 190 are the same direction (angle wrap)', codes(rc.check_route(
    route({'x': 0.8, 'y': 0.0, 'yaw': -170.0}))) == codes(rc.check_route(route({'x': 0.8, 'y': 0.0, 'yaw': 190.0}))))
check('angle_diff wraps around 180', abs(rc.angle_diff(179.0, -179.0) - 2.0) < 1e-9)

# ---------------------------------------------------------------- spacing
dup = copy.deepcopy(BASE)
dup['outbound'][1] = dict(dup['outbound'][0])
check('two outbound poses at the same spot warn', 'duplicate-pose' in codes(rc.check_route(core.parse_route(dup))))
long_ = copy.deepcopy(BASE)
long_['outbound'][1]['x'] = 30.0
long_['settings']['leg_timeout_s'] = 6000
check('a 28 m gap between two poses warns', 'long-segment' in codes(rc.check_route(core.parse_route(long_)), 'warning'))
far_first = copy.deepcopy(BASE)
far_first['outbound'][0]['x'] = 5.0
check('a first outbound pose 5 m from the dock warns', 'dock-to-first' in codes(rc.check_route(
    core.parse_route(far_first))))
jump = copy.deepcopy(BASE)
jump['inbound'][0]['x'] = 3.0
check('an inbound start 11 m from the pickup pose warns', 'pickup-jump' in codes(rc.check_route(core.parse_route(jump))))

# ---------------------------------------------------------------- time, length, settings
out_m, in_m = rc.route_length(route())
check('route length: dock to 14 m out, and 12 m to 0.8 m back', abs(out_m - 14.0) < 0.1 and abs(in_m - 11.2) < 0.3,
      f'{out_m:.2f} {in_m:.2f}')
check('leg time = length / (0.8 x speed)', abs(rc.leg_seconds(16.0, 0.2) - 100.0) < 1e-9)
check('a 14 m leg at 0.2 m/s fits 600 s', 'leg-timeout' not in codes(rc.check_route(route())))
check('leg_timeout_s 60 for a 14 m leg is an error (needs about 88 s)', 'leg-timeout' in codes(
    rc.check_route(route(leg_timeout_s=60)), 'error'))
check('leg_timeout_s 100 (88 s needed, over 70 percent) warns', 'leg-timeout' in codes(
    rc.check_route(route(leg_timeout_s=100)), 'warning'))
check('a route under --min-length is an error', 'route-short' in codes(rc.check_route(route(), min_length=40.0), 'error'))
check('a route over --min-length is fine', 'route-short' not in codes(rc.check_route(route(), min_length=20.0)))
check('min_battery_start at the alarm level (0.15) is an error', 'battery-start' in codes(
    rc.check_route(route(min_battery_start=core.LOW_BATTERY)), 'error'))
check('min_battery_start 0.25 warns', 'battery-start' in codes(rc.check_route(route(min_battery_start=0.25)), 'warning'))
check('min_battery_start 0.40 is not reported', 'battery-start' not in codes(rc.check_route(route())))
check('a pickup timeout of 30 s warns', 'pickup_timeout_s' in codes(rc.check_route(route(pickup_timeout_s=30))))
check('hands_clear_s 45 warns', 'hands-clear' in codes(rc.check_route(route(hands_clear_s=45))))
check('max_speed 0.5 warns (cap is 0.20)', 'max-speed' in codes(rc.check_route(route(max_speed=0.5))))

# ---------------------------------------------------------------- map cells
with tempfile.TemporaryDirectory() as tmp:
    good = write_map(tmp)
    gm = plan_route.load_map(good)
    check('every pose of the base route is on a free cell of a free map', rc.check_route(route(), gm, good) == [],
          str(rc.check_route(route(), gm, good)))
    # pixel of (8.0, 0.5): col (8+1)/0.5 = 18, row = H - (0.5+1)/0.5 = 7
    wall = write_map(tmp, {(18, 7): 0}, name='wall')
    f = rc.check_route(route(), plan_route.load_map(wall), wall)
    check('a pose on an occupied cell is an error', 'pose-occupied' in codes(f, 'error'), str(f))
    unk = write_map(tmp, {(18, 7): 128}, name='unk')
    f = rc.check_route(route(), plan_route.load_map(unk), unk)
    check('a pose on an unknown cell warns', 'pose-unknown' in codes(f, 'warning') and 'pose-occupied' not in codes(f), str(f))
    small = write_map(tmp, width=20, name='small')   # x only up to 9 m: the 14 m pose is outside
    f = rc.check_route(route(), plan_route.load_map(small), small)
    check('a pose outside the map is an error', 'pose-outside-map' in codes(f, 'error'), str(f))
    other = write_map(tmp, name='other')
    f = rc.check_route(route(), plan_route.load_map(other), other)
    check('a route that names another map warns', 'map-name' in codes(f, 'warning'), str(f))

    # ---------------------------------------------------------------- files and folders
    rdir = write_route(os.path.join(tmp, 'campus'))
    check('check_route_path accepts the folder', rc.check_route_path(rdir) == [], str(rc.check_route_path(rdir)))
    check('check_route_path accepts route.yaml itself', rc.check_route_path(os.path.join(rdir, 'route.yaml')) == [])
    f = rc.check_route_path(os.path.join(tmp, 'nothing_here'))
    check('a missing route file is one unreadable error', codes(f) == ['unreadable'], str(f))
    bad = copy.deepcopy(BASE)
    bad['settings']['button_placed'] = 2
    f = rc.check_route_path(write_route(os.path.join(tmp, 'bad'), bad))
    check('a route that parse_route refuses is one unreadable error', codes(f) == ['unreadable'], str(f))
    f = rc.check_route_path(rdir, os.path.join(tmp, 'no_map.yaml'))
    check('an unreadable map is one map-unreadable error', codes(f) == ['map-unreadable'], str(f))

    # an image named by a map or mask yaml that is not in the folder (a half-copied route looks complete by its yaml files)
    half = write_route(os.path.join(tmp, 'half'))
    for name, image in (('map.yaml', 'map.pgm'), ('keepout_mask.yaml', 'keepout_mask.pgm'), ('speed_mask.yaml', 'speed_mask.pgm')):
        with open(os.path.join(half, name), 'w', encoding='utf-8') as fh:
            fh.write('image: %s\nmode: scale\n' % image)
    f = rc.check_route_path(half)
    check('a folder without the images its yaml files name: one missing-image error for each',
          codes(f) == ['missing-image'] * 3 and 'map.pgm' in f[0].message and 'keepout_mask.pgm' in f[1].message, str(f))
    for name in ('map.pgm', 'keepout_mask.pgm', 'speed_mask.pgm'):
        with open(os.path.join(half, name), 'wb') as fh:
            fh.write(b'P5\n1 1\n255\n\x00')
    check('the same folder with the images is fine', rc.check_route_path(half) == [], str(rc.check_route_path(half)))
    os.remove(os.path.join(half, 'keepout_mask.yaml'))
    f = rc.check_route_path(half)
    check('a folder without a mask yaml is an error (start_stack.sh would refuse it)',
          codes(f) == ['missing-file'] and 'keepout_mask.yaml' in f[0].message, str(f))
    with open(os.path.join(half, 'keepout_mask.yaml'), 'w', encoding='utf-8') as fh:
        fh.write('image: keepout_mask.pgm\n')
    with open(os.path.join(half, 'map.yaml'), 'w', encoding='utf-8') as fh:
        fh.write('image: ""\n')
    with open(os.path.join(half, 'speed_mask.yaml'), 'w', encoding='utf-8') as fh:
        fh.write("image: './elsewhere/speed.pgm'\n")
    check('an empty image name and an image in another folder are not this check\'s business',
          rc.check_route_path(half) == [], str(rc.check_route_path(half)))
    check('yaml_image reads plain, quoted, ./ and commented names',
          [rc.yaml_image(t) for t in ('image: a.pgm\n', 'image: "b c.pgm"\n', "image: 'd.pgm' # x\n", 'image: ./e.pgm  # y\n', 'mode: x\n')]
          == ['a.pgm', 'b c.pgm', 'd.pgm', 'e.pgm', None])
    cur_routes = os.path.join(tmp, 'routes_images')
    cur = write_route(os.path.join(cur_routes, 'current'))
    with open(os.path.join(cur, 'map.yaml'), 'w', encoding='utf-8') as fh:
        fh.write('image: map.pgm\n')
    check('the `current` folder is checked for images too',
          'missing-image' in codes(rc.check_routes_dir(cur_routes)), str(rc.check_routes_dir(cur_routes)))

    routes = os.path.join(tmp, 'routes')
    os.makedirs(routes)
    f = rc.check_routes_dir(routes)
    check('a routes folder without `current` is an error', codes(f) == ['no-current'], str(f))
    home = write_route(os.path.join(routes, 'home'))
    write_map(home)
    linked = True
    try:
        os.symlink('home', os.path.join(routes, 'current'), target_is_directory=True)
    except (OSError, NotImplementedError, AttributeError):
        linked = False
        os.makedirs(os.path.join(routes, 'current'))
        write_route(os.path.join(routes, 'current'))
        write_map(os.path.join(routes, 'current'))
    f = rc.check_routes_dir(routes)
    check('a `current` that leads to a valid route is fine', f == [], str(f))
    if linked:
        f = rc.check_routes_dir(routes, expect='campus')
        check('`current` pointing at home when campus is expected is an error naming the fix',
              'wrong-current' in codes(f, 'error') and 'ln -sfn campus current' in f[0].message, str(f))
        f = rc.check_routes_dir(routes, expect='home')
        check('`current` pointing at the expected route is fine', f == [], str(f))
        os.remove(os.path.join(routes, 'current'))
        os.symlink('does_not_exist', os.path.join(routes, 'current'), target_is_directory=True)
        f = rc.check_routes_dir(routes)
        check('a broken `current` link is an error', codes(f) == ['current-broken'], str(f))
    else:
        print('SKIP symlink checks: this system cannot create a directory link')
    os.remove(os.path.join(rdir, 'route.yaml'))
    empty_current = os.path.join(tmp, 'routes2')
    os.makedirs(os.path.join(empty_current, 'current'))
    f = rc.check_routes_dir(empty_current)
    check('a `current` folder without route.yaml is an error', 'no-route-file' in codes(f, 'error'), str(f))
    nomap = os.path.join(tmp, 'routes3')
    write_route(os.path.join(nomap, 'current'))
    f = rc.check_routes_dir(nomap)
    check('a route whose map file is missing from the folder is an error', 'map-missing' in codes(f, 'error'), str(f))

    # ---------------------------------------------------------------- command line
    good_dir = write_route(os.path.join(tmp, 'good'))
    check('main: a good route exits 0', rc.main([good_dir]) == 0)
    check('main: a route with an error exits 1', rc.main([write_route(os.path.join(tmp, 'short'), BASE), '--min-length',
                                                          '999']) == 1)
    check('main: a path that does not exist exits 2', rc.main([os.path.join(tmp, 'nope')]) == 2)
    check('main: --routes-dir without a `current` exits 1', rc.main(['--routes-dir', os.path.join(tmp, 'routes_empty')]) == 1)
    try:
        rc.main([])
        raised = False
    except SystemExit as e:
        raised = e.code == 2
    check('main: no arguments is a usage error', raised)

# ---------------------------------------------------------------- battery budget and JSON
# the base route is 25.3 m: at 1.0 of the battery per 100 m a trip uses about 25 percent
check('without a measured figure there is no battery budget finding', 'battery-budget' not in codes(
    rc.check_route(route(min_battery_start=0.4))))
check('a trip ending above 20 percent is not reported', 'battery-budget' not in codes(
    rc.check_route(route(min_battery_start=0.5), battery_per_100m=1.0)))
check('a trip ending between the alarm level and 20 percent warns', 'battery-budget' in codes(
    rc.check_route(route(min_battery_start=0.43), battery_per_100m=1.0), 'warning'))
check('a trip that would end below the alarm level is an error', 'battery-budget' in codes(
    rc.check_route(route(min_battery_start=0.35), battery_per_100m=1.0), 'error'))
with tempfile.TemporaryDirectory() as tmp:
    for label, extra, want_code, want_ok in (('a good route', [], 0, True), ('a short route', ['--min-length', '999'],
                                                                             1, False)):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = rc.main([write_route(os.path.join(tmp, 'r')), '--json'] + extra)
        data = json.loads(buf.getvalue())
        check(f'--json for {label}: exit {want_code}, ok {want_ok}, findings as objects',
              code == want_code and data['ok'] is want_ok and data['errors'] == len([f for f in data['findings']
                                                                                    if f['level'] == 'error']),
              buf.getvalue())
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = rc.main([os.path.join(tmp, 'r'), '--json', '--battery-per-100m', '5'])
    check('--battery-per-100m reaches the check from the command line',
          code == 1 and 'battery-budget' in buf.getvalue(), buf.getvalue())

text = rc.format_findings([rc.Finding('error', 'x', 'bad thing'), rc.Finding('warning', 'y', 'odd thing')], 'title')
check('format_findings counts errors and warnings', 'NOT OK (1 errors, 1 warnings)' in text and 'bad thing' in text, text)

print(f'\n{count - fails} of {count} checks passed')
sys.exit(1 if fails else 0)
