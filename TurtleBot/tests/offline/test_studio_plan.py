"""Offline tests of planning and rehearsing a route from TurtleBot Studio (bridge commands route_plan, route_plan_save,
route_rehearse; design in tools/studio/docs/DESIGN-3.0.md), and of the --json options and return_via that they use in
delivery/tools.

No robot and no ROS: the bridge runs in --fake mode as a subprocess with a temporary robot home, and plans with the
repository's delivery tools on a synthetic hall map.
Usage: python test_studio_plan.py     (prints PASS/FAIL, exit code = number of failures)
"""
import importlib.util
import json
import math
import os
import shutil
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
TOOLS = os.path.normpath(os.path.join(HERE, '..', '..', 'delivery', 'tools'))
OUT = tempfile.mkdtemp(prefix='tb4_studio_plan_')
fails = 0


def check(name, cond, info=''):
    global fails
    print((('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else '')).encode('ascii', 'replace').decode(), flush=True)
    if not cond:
        fails += 1


def wait_for(fn, timeout, step=0.05):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        v = fn()
        if v:
            return v
        time.sleep(step)
    return fn()


class Proc:
    """The fake bridge as a subprocess, commands on stdin, events on stdout."""

    def __init__(self):
        self.home = tempfile.mkdtemp(prefix='home_', dir=OUT)
        env = dict(os.environ, STUDIO_BRIDGE_FAKE='1', STUDIO_BRIDGE_HOME=self.home, PYTHONDONTWRITEBYTECODE='1')
        env.pop('STUDIO_ROUTE_CHECKER', None)
        self.p = subprocess.Popen([sys.executable, '-u', BRIDGE, '--fake'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, env=env)
        self.events = []
        self.next_id = 0
        self.lock = threading.Lock()
        threading.Thread(target=self._rd, daemon=True).start()
        threading.Thread(target=lambda: [None for _ in self.p.stderr], daemon=True).start()

    def _rd(self):
        for line in self.p.stdout:
            try:
                ev = json.loads(line.decode('utf-8'))
            except ValueError:
                continue
            with self.lock:
                self.events.append(ev)

    def post(self, cmd, **kw):
        self.next_id += 1
        self.p.stdin.write((json.dumps(dict(kw, id=self.next_id, cmd=cmd)) + '\n').encode())
        self.p.stdin.flush()
        return self.next_id

    def reply(self, i, timeout=120.0):
        def find():
            with self.lock:
                return next((e for e in self.events if e.get('ev') == 'reply' and e.get('id') == i), None)
        return wait_for(find, timeout, 0.02) or {'ok': False, 'error': 'no reply (timeout)'}

    def send(self, cmd, timeout=120.0, **kw):
        return self.reply(self.post(cmd, **kw), timeout)

    def close(self):
        try:
            self.p.stdin.close()
            self.p.wait(3)
        except Exception:
            self.p.kill()


# ---------------------------------------------------------------- synthetic hall
def write_hall(maps_dir, name, res=0.05, length=20.0, width=4.0, wall_at=None):
    """A walled hall with its bottom-left corner at (0, 0); wall_at = x of a wall that closes it."""
    W, H = int(round(length / res)), int(round(width / res))
    rows = []
    for r in range(H):
        y = (H - r - 0.5) * res
        row = bytearray([0]) * W
        for c in range(W):
            x = (c + 0.5) * res
            closed = wall_at is not None and abs(x - wall_at) < 0.15
            if 0.2 <= x <= length - 0.2 and 0.2 <= y <= width - 0.2 and not closed:
                row[c] = 254
        rows.append(bytes(row))
    os.makedirs(maps_dir, exist_ok=True)
    with open(os.path.join(maps_dir, name + '.pgm'), 'wb') as f:
        f.write(f'P5\n{W} {H}\n255\n'.encode() + b''.join(rows))
    with open(os.path.join(maps_dir, name + '.yaml'), 'w') as f:
        f.write(f'image: {name}.pgm\nresolution: {res}\norigin: [0.0, 0.0, 0.0]\nnegate: 0\n'
                'occupied_thresh: 0.65\nfree_thresh: 0.25\n')


DOCK = {'x': 1.0, 'y': 0.7, 'yaw': 180.0}          # the robot faces the dock: the lane starts at x = 1.7
GOOD = {'map': 'hall', 'dock_pose': DOCK, 'outbound': [{'x': 9.0, 'y': 0.7}, {'x': 18.0, 'y': 0.7, 'yaw': 0.0}]}


def with_(**kw):
    return dict(GOOD, **kw)


def snapshot(folder):
    """Every file under folder with its content, to see that nothing changed."""
    out = {}
    for d, _, files in os.walk(folder):
        for n in files:
            p = os.path.join(d, n)
            with open(p, 'rb') as f:
                out[os.path.relpath(p, folder)] = f.read()
    return out


b = Proc()
try:
    check('fake bridge says hello', wait_for(lambda: any(e.get('ev') == 'hello' for e in list(b.events)), 15))
    code_dir = os.path.join(b.home, 'robot_code')
    maps_dir, routes = os.path.join(code_dir, 'maps'), os.path.join(code_dir, 'routes')
    write_hall(maps_dir, 'hall')
    write_hall(maps_dir, 'walled', wall_at=10.0)

    def hidden():
        return sorted(d for d in os.listdir(routes) if d.startswith('.upload-'))

    check('the fake home has no delivery tools (the repository ones are used)',
          not os.path.exists(os.path.join(code_dir, 'delivery')))
    seeded = snapshot(routes)

    # ---------------------------------------------------- a good plan
    r = b.send('route_plan', name='lab_run', **GOOD)
    check('route_plan: a good route plans', r.get('ok') is True and r.get('name') == 'lab_run' and r.get('map') == 'hall',
          str(r)[:300])
    c = r.get('check') or {}
    check('route_plan: the route check passes', c.get('ok') is True and c.get('errors') == 0
          and isinstance(c.get('findings'), list), str(c)[:300])
    path, wp = r.get('path') or {}, r.get('waypoints') or {}
    out, back = path.get('outbound') or [], path.get('inbound') or []
    check('route_plan: both paths are lists of at most 500 [x, y]', 2 <= len(out) <= 500 and 2 <= len(back) <= 500
          and all(len(p) == 2 for p in out + back), f'{len(out)} {len(back)}')
    check('route_plan: the path runs from 0.7 m in front of the dock to the pickup and back',
          bool(out) and math.dist(out[0], (1.7, 0.7)) < 0.01 and math.dist(out[-1], (18.0, 0.7)) < 0.01
          and math.dist(back[0], out[-1]) < 0.01 and math.dist(back[-1], out[0]) < 0.01)
    check('route_plan: waypoints are {x, y, yaw}, the pickup keeps its yaw, the hand-off faces the dock',
          bool(wp.get('outbound')) and set(wp['outbound'][0]) == {'x', 'y', 'yaw'} and wp['outbound'][-1]['yaw'] == 0.0
          and abs(abs(wp['inbound'][-1]['yaw']) - 180.0) < 0.1, str(wp)[:300])
    check('route_plan: lengths and notes', 15.0 < r['length_m']['outbound'] < 20.0 and r['length_m']['inbound'] > 15.0
          and isinstance(r.get('notes'), list), str(r.get('length_m')))
    planned = os.path.join(routes, '.upload-lab_run')
    check('route_plan: the hidden folder holds a complete route',
          all(os.path.isfile(os.path.join(planned, n)) for n in ('route.yaml', 'map.yaml', 'map.pgm', 'keepout_mask.yaml',
              'keepout_mask.pgm', 'speed_mask.yaml', 'speed_mask.pgm', 'route_spec.yaml', 'studio_plan.json')),
          str(os.listdir(planned)))
    check('route_plan: the route is not published', not os.path.exists(os.path.join(routes, 'lab_run'))
          and 'lab_run' not in [x['name'] for x in b.send('routes_list').get('routes', [])])

    # ---------------------------------------------------- rehearse a planned route
    r = b.send('route_rehearse', name='lab_run')
    h = r.get('rehearsal') or {}
    check('route_rehearse: a planned route passes every scenario', r.get('ok') is True and r.get('planned') is True
          and h.get('ok') is True and h.get('failed') == 0 and h.get('passed') == len(h.get('scenarios') or [])
          and h.get('passed') >= 20, str(r)[:400])
    row = (h.get('scenarios') or [{}])[0]
    check('route_rehearse: a scenario row', set(row) == {'name', 'description', 'ok', 'code', 'outcome', 'duration_s',
          'reason', 'problems'} and h.get('short_route') is False, str(row))

    # ---------------------------------------------------- planning again replaces a plan, also a cut-off leftover
    with open(os.path.join(planned, 'junk.txt'), 'w') as f:
        f.write('left over')
    os.remove(os.path.join(planned, 'studio_plan.json'))
    r = b.send('route_plan_save', name='lab_run', confirm=True)
    check('route_plan_save: a cut-off folder (no finished plan) is not published', r.get('ok') is False
          and 'plan it again' in r.get('error', '') and not os.path.exists(os.path.join(routes, 'lab_run')), str(r))
    r = b.send('route_rehearse', name='lab_run')
    check('route_rehearse: a cut-off folder is not a route', r.get('ok') is False and 'no route folder' in r.get('error', ''),
          str(r))
    r = b.send('route_plan', name='lab_run', **GOOD)
    check('route_plan: a cut-off leftover is removed and planned afresh', r.get('ok') is True
          and not os.path.exists(os.path.join(planned, 'junk.txt')), str(r)[:200])

    # ---------------------------------------------------- save
    r = b.send('route_plan_save', name='lab_run')
    check('route_plan_save without confirm is refused', r.get('ok') is False and 'confirm' in r.get('error', ''), str(r))
    b.send('route_plan', name='cut', **GOOD)
    os.remove(os.path.join(routes, '.upload-cut', 'speed_mask.pgm'))
    r = b.send('route_plan_save', name='cut', confirm=True)
    check('route_plan_save: a planned folder that lost a file is refused and names it', r.get('ok') is False
          and 'speed_mask.pgm' in r.get('error', ''), str(r))
    r = b.send('route_upload_cleanup', name='cut')
    check('route_upload_cleanup discards a plan', r.get('ok') is True and '.upload-cut' not in hidden(), str(hidden()))
    r = b.send('route_plan_save', name='lab_run', confirm=True)
    check('route_plan_save publishes the plan', r.get('ok') is True and r.get('route', {}).get('name') == 'lab_run'
          and r['route'].get('valid') is True and hidden() == [], str(r)[:300])
    check('route_plan_save does not change the current route', b.send('routes_list').get('current') == 'home')
    saved = snapshot(os.path.join(routes, 'lab_run'))
    r = b.send('route_plan', name='lab_run', **GOOD)
    check('route_plan: an existing name is refused with exists', r.get('ok') is False and r.get('exists') is True, str(r))
    r = b.send('route_plan_save', name='lab_run', confirm=True)
    check('route_plan_save: an existing name is refused with exists', r.get('ok') is False and r.get('exists') is True, str(r))
    r = b.send('route_plan', name='home', **GOOD)
    check('route_plan never touches an existing route', r.get('exists') is True and hidden() == []
          and snapshot(os.path.join(routes, 'lab_run')) == saved
          and {k: v for k, v in snapshot(routes).items() if not k.startswith('lab_run')} == seeded)
    r = b.send('route_rehearse', name='lab_run')
    check('route_rehearse: a saved route', r.get('ok') is True and r.get('planned') is False
          and r.get('rehearsal', {}).get('ok') is True, str(r)[:200])
    check('route_rehearse changes nothing', snapshot(os.path.join(routes, 'lab_run')) == saved)

    # ---------------------------------------------------- rehearsal that fails
    r = b.send('route_plan', name='short', **with_(outbound=[{'x': 3.0, 'y': 0.7}]))
    check('route_plan: one outbound point is enough', r.get('ok') is True, str(r)[:300])
    short_route = os.path.join(routes, '.upload-short', 'route.yaml')
    with open(short_route) as f:
        text = f.read()
    with open(short_route, 'w') as f:      # a leg can never finish in 1 s
        f.write(text.replace('leg_timeout_s: 600', 'leg_timeout_s: 1'))
    r = b.send('route_rehearse', name='short')
    h = r.get('rehearsal') or {}
    bad = [s for s in h.get('scenarios') or [] if not s['ok']]
    check('route_rehearse: failing scenarios are a result, not an error', r.get('ok') is True and h.get('ok') is False
          and h.get('failed') == len(bad) > 0 and bool(bad[0]['problems']) and h.get('short_route') is True, str(h)[:300])
    with open(os.path.join(routes, '.upload-short', 'route.yaml'), 'w') as f:
        f.write('version: 1\n')
    r = b.send('route_rehearse', name='short')
    check('route_rehearse: a route that cannot be read is an error', r.get('ok') is False
          and 'cannot use the route' in r.get('error', ''), str(r))
    r = b.send('route_plan_save', name='short', confirm=True)
    check('route_plan_save re-checks: a route with errors is not published', r.get('ok') is False
          and r.get('check', {}).get('ok') is False and not os.path.exists(os.path.join(routes, 'short')), str(r)[:300])
    b.send('route_upload_cleanup', name='short')
    for name in ('nope', '../home', '.upload-x', 'current', 7, None):
        r = b.send('route_rehearse', name=name)
        check('route_rehearse refuses %r' % (name,), r.get('ok') is False and 'internal' not in r.get('error', ''), str(r))

    # ---------------------------------------------------- the check finds errors
    r = b.send('route_plan', name='walldock', **with_(dock_pose={'x': 0.1, 'y': 0.7, 'yaw': 180.0}))
    check('route_plan: a dock inside a wall plans but the check is not ok', r.get('ok') is True
          and r.get('check', {}).get('ok') is False
          and 'pose-occupied' in [f['code'] for f in r['check']['findings']], str(r)[:300])
    r = b.send('route_plan_save', name='walldock', confirm=True)
    check('route_plan_save refuses a plan with errors', r.get('ok') is False and 'not saved' in r.get('error', ''),
          str(r)[:200])
    b.send('route_upload_cleanup', name='walldock')

    # ---------------------------------------------------- blocked and impossible paths
    r = b.send('route_plan', name='blocked', **with_(map='walled'))
    check('route_plan: a wall across the hall is no_path', r.get('ok') is False and r.get('no_path') is True
          and 'no path' in r.get('error', ''), str(r))
    r = b.send('route_plan', name='blocked', **with_(keepout_lines=[{'from': {'x': 10, 'y': 0}, 'to': {'x': 10, 'y': 4},
                                                                     'name': 'door'}]))
    check('route_plan: a keepout across the hall is no_path', r.get('ok') is False and r.get('no_path') is True, str(r))
    r = b.send('route_plan', name='blocked', **with_(outbound=[{'x': 30.0, 'y': 0.7}, {'x': 18, 'y': 0.7}]))
    check('route_plan: a point outside the map is named as the drawn point', r.get('ok') is False
          and 'outbound[0]' in r.get('error', '') and 'outside the map' in r.get('error', ''), str(r))
    r = b.send('route_plan', name='blocked', **with_(inbound=[{'x': 9.0, 'y': 9.0}]))
    check('route_plan: an inbound point outside the map is named', 'inbound[0]' in r.get('error', ''), str(r))
    check('route_plan: a failed plan leaves no folder', hidden() == [] and not os.path.exists(os.path.join(routes, 'blocked')),
          str(hidden()))

    # ---------------------------------------------------- inbound and areas
    r = b.send('route_plan', name='loop', **with_(
        inbound=[{'x': 10.0, 'y': 3.3}],
        keepout_polygons=[{'name': 'cables', 'points': [{'x': 12, 'y': 1.8}, {'x': 13, 'y': 1.8}, {'x': 13, 'y': 2.2}]}],
        slow_zones=[{'speed_percent': 50, 'center': {'x': 1.0, 'y': 0.7}, 'radius_m': 1.5},
                    {'name': 'ramp', 'speed_percent': 40,
                     'points': [{'x': 5, 'y': 0.2}, {'x': 6, 'y': 0.2}, {'x': 6, 'y': 2}]}]))
    back = (r.get('path') or {}).get('inbound') or []
    check('route_plan: inbound points shape the way back', r.get('ok') is True and r.get('check', {}).get('ok') is True
          and max(p[1] for p in back) > 3.0 and max(p[1] for p in r['path']['outbound']) < 2.0
          and r['length_m']['inbound'] > r['length_m']['outbound'], str(r)[:300])
    with open(os.path.join(routes, '.upload-loop', 'route_spec.yaml')) as f:
        spec = json.load(f)
    check('route_plan: the areas reach the spec under plan_route names', len(spec.get('keepout_polygons', [])) == 1
          and len(spec.get('slow_zones', [])) == 2 and spec.get('return_via') == [{'x': 10.0, 'y': 3.3}], str(spec)[:300])
    b.send('route_upload_cleanup', name='loop')

    # ---------------------------------------------------- every rejected input
    pt = {'x': 2.0, 'y': 0.7}
    tri = [{'x': 5, 'y': 1}, {'x': 6, 'y': 1}, {'x': 6, 'y': 2}]
    bad_inputs = [
        ('no name', dict(GOOD, name=None)), ('name with a path', dict(GOOD, name='a/b')),
        ('name ..', dict(GOOD, name='..')), ('name current', dict(GOOD, name='current')),
        ('name too long', dict(GOOD, name='a' * 49)), ('name not text', dict(GOOD, name=3)),
        ('no map', with_(map=None)), ('map with a path', with_(map='../hall')), ('unknown map', with_(map='nothing')),
        ('no dock_pose', with_(dock_pose=None)), ('dock without yaw', with_(dock_pose=pt)),
        ('dock x text', with_(dock_pose=dict(DOCK, x='1'))), ('dock x true', with_(dock_pose=dict(DOCK, x=True))),
        ('dock x NaN', with_(dock_pose=dict(DOCK, x=float('nan')))),
        ('dock y infinite', with_(dock_pose=dict(DOCK, y=float('inf')))),
        ('dock x huge', with_(dock_pose=dict(DOCK, x=10 ** 400))),
        ('dock yaw 999', with_(dock_pose=dict(DOCK, yaw=999))),
        ('dock extra key', with_(dock_pose=dict(DOCK, px=1))),
        ('no outbound', with_(outbound=None)), ('outbound empty', with_(outbound=[])),
        ('outbound not a list', with_(outbound=pt)), ('outbound 51 points', with_(outbound=[pt] * 51)),
        ('outbound point not an object', with_(outbound=[[2, 1]])), ('outbound point without y', with_(outbound=[{'x': 1}])),
        ('outbound pixel point', with_(outbound=[dict(pt, px=1, py=1)])),
        ('outbound x out of range', with_(outbound=[{'x': 1e6, 'y': 0}])),
        ('outbound yaw text', with_(outbound=[dict(pt, yaw='n')])),
        ('inbound not a list', with_(inbound='x')), ('inbound 51 points', with_(inbound=[pt] * 51)),
        ('inbound point NaN', with_(inbound=[{'x': float('nan'), 'y': 0}])),
        ('unknown command key', with_(keepouts=[])),
        ('keepout line without to', with_(keepout_lines=[{'from': pt}])),
        ('keepout line too wide', with_(keepout_lines=[{'from': pt, 'to': pt, 'width_m': 50}])),
        ('keepout line bad name', with_(keepout_lines=[{'from': pt, 'to': pt, 'name': '<b>'}])),
        ('21 keepout lines', with_(keepout_lines=[{'from': pt, 'to': pt}] * 21)),
        ('polygon of 2', with_(keepout_polygons=[{'points': tri[:2]}])),
        ('polygon of 31', with_(keepout_polygons=[{'points': tri * 11}])),
        ('11 polygons', with_(keepout_polygons=[{'points': tri}] * 11)),
        ('zone without speed', with_(slow_zones=[{'points': tri}])),
        ('zone speed 5', with_(slow_zones=[{'speed_percent': 5, 'points': tri}])),
        ('zone without shape', with_(slow_zones=[{'speed_percent': 50}])),
        ('zone with both shapes', with_(slow_zones=[{'speed_percent': 50, 'points': tri, 'center': pt, 'radius_m': 1}])),
        ('zone radius 0', with_(slow_zones=[{'speed_percent': 50, 'center': pt, 'radius_m': 0}])),
        ('11 zones', with_(slow_zones=[{'speed_percent': 50, 'points': tri}] * 11)),
    ]
    for label, kw in bad_inputs:
        kw = dict({'name': 'bad'}, **kw)
        r = b.send('route_plan', timeout=20, **kw)
        check('route_plan refuses: ' + label, r.get('ok') is False and r.get('error')
              and not r['error'].startswith('internal error') and r['error'] != 'no reply (timeout)', str(r.get('error'))[:120])
    check('route_plan: refused inputs write nothing', hidden() == [] and not os.path.exists(os.path.join(routes, 'bad')),
          str(hidden()))
    for bad_map, text in (('outside', 'image: ../hall.pgm'), ('noimage', 'image: gone.pgm'), ('noyaml', 'nothing: 1')):
        with open(os.path.join(maps_dir, bad_map + '.yaml'), 'w') as f:
            f.write(text + '\nresolution: 0.05\norigin: [0, 0, 0]\n')
        r = b.send('route_plan', name='bad', **with_(map=bad_map))
        check('route_plan refuses a map with ' + text, r.get('ok') is False and 'cannot be read' in r.get('error', ''), str(r))
    with open(os.path.join(maps_dir, 'huge.pgm'), 'wb') as f:
        f.write(b'P5\n3000 3000\n255\n')
    with open(os.path.join(maps_dir, 'huge.yaml'), 'w') as f:
        f.write('image: huge.pgm\nresolution: 0.05\norigin: [0, 0, 0]\n')
    r = b.send('route_plan', name='bad', **with_(map='huge'))
    check('route_plan refuses a map that is too large', r.get('ok') is False and 'too large' in r.get('error', ''), str(r))

    # ---------------------------------------------------- one plan at a time, and no work during a trip
    first = b.post('route_plan', name='busy', **GOOD)
    wait_for(lambda: os.path.isdir(os.path.join(routes, '.upload-busy')), 20, 0.01)     # the first plan has started
    second = b.send('route_plan', name='busy2', **GOOD)
    mine = b.send('route_upload_cleanup', name='busy')
    theirs = b.send('route_upload_finish', name='busy')
    r = b.reply(first)
    check('route_plan: a second plan is refused while one runs', second.get('ok') is False
          and 'being planned' in second.get('error', ''), str(second)[:200])
    check('the folder being planned cannot be removed or published', mine.get('ok') is False
          and theirs.get('ok') is False and r.get('ok') is True, str((mine, theirs, r))[:300])
    b.send('route_upload_cleanup', name='busy')
    b.send('fake_trip', running=True)
    r = b.send('route_plan', name='trip', **GOOD)
    check('route_plan is refused while a trip runs', r.get('ok') is False and 'trip' in r.get('error', '').lower(), str(r))
    r = b.send('route_rehearse', name='lab_run')
    check('route_rehearse is refused while a trip runs', r.get('ok') is False and 'trip' in r.get('error', '').lower(), str(r))
    b.send('fake_trip', running=False)

    # ---------------------------------------------------- the map a fresh fake robot has (6 m x 4 m, centred on 0, 0)
    demo = dict(map='demo_room', dock_pose={'x': -2.0, 'y': -1.2, 'yaw': 180.0},
                outbound=[{'x': 2.0, 'y': -1.2}, {'x': 2.0, 'y': 1.0}])
    r = b.send('route_plan', name='demo', **demo)
    check('route_plan on demo_room', r.get('ok') is True and r.get('check', {}).get('ok') is True, str(r)[:300])
    r = b.send('route_rehearse', name='demo')
    check('route_rehearse on demo_room', r.get('ok') is True and r.get('rehearsal', {}).get('ok') is True, str(r)[:300])
    r = b.send('route_plan_save', name='demo', confirm=True)
    check('route_plan_save on demo_room', r.get('ok') is True and r.get('route', {}).get('valid') is True, str(r)[:300])

    # ---------------------------------------------------- an old delivery package on the robot
    tools = os.path.join(code_dir, 'delivery', 'tools')
    os.makedirs(tools)
    with open(os.path.join(tools, 'plan_route.py'), 'w') as f:
        f.write('import argparse\nap = argparse.ArgumentParser()\nap.add_argument("--map")\nap.add_argument("--spec")\n'
                'ap.add_argument("--out")\nap.parse_args()\n')
    r = b.send('route_plan', name='old', **GOOD)
    check('route_plan: an old planner says to deploy again', r.get('ok') is False and 'too old' in r.get('error', ''), str(r))
    check('route_plan: and leaves nothing', hidden() == [], str(hidden()))
finally:
    b.close()

# ================================================================ a bridge that ends takes its planner with it
b = Proc()
try:
    wait_for(lambda: any(e.get('ev') == 'hello' for e in list(b.events)), 15)
    write_hall(os.path.join(b.home, 'robot_code', 'maps'), 'hall')
    tools = os.path.join(b.home, 'robot_code', 'delivery', 'tools')
    os.makedirs(tools)
    started, late = os.path.join(b.home, 'started'), os.path.join(b.home, 'late')
    with open(os.path.join(tools, 'plan_route.py'), 'w') as f:
        f.write(f'import time\nopen({started!r}, "w").close()\ntime.sleep(3)\nopen({late!r}, "w").close()\n')
    b.post('route_plan', name='orphan', **GOOD)
    check('a slow planner starts', wait_for(lambda: os.path.exists(started), 20))
finally:
    b.close()
check('the bridge ends while the planner runs', b.p.poll() is not None)
time.sleep(4.5)
check('the planner is killed with the bridge and writes nothing later', not os.path.exists(late))

# ================================================================ unit: time limit, no tools on a real robot, thinning
spec = importlib.util.spec_from_file_location('robot_bridge_mod', BRIDGE)
rb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rb)

check('thin_points keeps short lists, and first and last of long ones', rb.thin_points([1, 2, 3], 5) == [1, 2, 3]
      and len(rb.thin_points(list(range(9999)))) == 500 and rb.thin_points(list(range(9999)))[::499] == [0, 9998])

home = tempfile.mkdtemp(prefix='unit_', dir=OUT)
write_hall(os.path.join(home, 'robot_code', 'maps'), 'hall')
routes_lib = rb.RouteLibrary(home, False, rb.FakeTripProbe())
routes_lib.probe.running = lambda pattern: False
planner = rb.RoutePlanner(home, False, routes_lib, rb.MapLibrary(os.path.join(home, 'robot_code', 'maps')))


def refusal(fn, *a):
    try:
        fn(*a)
    except rb.ServiceError as e:
        return str(e)
    return ''


err = refusal(planner.plan, dict(GOOD, name='x'))
check('a real robot without the delivery package never uses the repository tools', 'route planner not found' in err
      and 'deploy' in err, err)
tools = os.path.join(home, 'robot_code', 'delivery', 'tools')
os.makedirs(tools)
for n in ('plan_route.py', 'route_check.py'):
    with open(os.path.join(tools, n), 'w') as f:
        f.write('import time\ntime.sleep(30)\n')
rb.PLAN_TIMEOUT = 1.0
t0 = time.monotonic()
err = refusal(planner.plan, dict(GOOD, name='x'))
check('route_plan: the planner is stopped at its time limit', 'timed out' in err and time.monotonic() - t0 < 15, err)
check('route_plan: nothing is left after the time limit, and the next plan may start',
      not os.path.exists(os.path.join(home, 'robot_code', 'routes', '.upload-x')) and planner.planning is None)

# ================================================================ desktop: time limits
sys.path.insert(0, STUDIO_DIR)
import studio as st  # noqa: E402


class StubBridge:
    def __init__(self):
        self.calls = {}

    def request(self, cmd, timeout=15):
        self.calls[cmd['cmd']] = timeout
        return {'ok': True}


app = st.Studio(st.parse_args(['--fake', '--no-browser', '--config-dir', os.path.join(OUT, 'cfg'),
                               '--fake-home', os.path.join(OUT, 'studio_home')]))
app.bridge = StubBridge()
for name in ('route_plan', 'route_plan_save', 'route_rehearse', 'routes_list'):
    app.forward({'cmd': name})
t = app.bridge.calls
check('forward: the slow commands wait longer than the robot limits', t['route_plan'] > 240 + 20
      and t['route_plan_save'] > 20 and t['route_rehearse'] > 60 and t['routes_list'] == 15, str(t))

# ================================================================ the delivery tools themselves
work = os.path.join(OUT, 'cli')
write_hall(work, 'hall')
with open(os.path.join(work, 'spec.yaml'), 'w') as f:
    json.dump({'dock_pose': DOCK, 'goal': {'x': 18.0, 'y': 0.7}, 'via': [{'x': 9.0, 'y': 0.7}]}, f)


def run(tool, *args):
    return subprocess.run([sys.executable, os.path.join(TOOLS, tool)] + list(args), capture_output=True, text=True,
                          timeout=60, env=dict(os.environ, PYTHONDONTWRITEBYTECODE='1'))


plan_args = ('--map', os.path.join(work, 'hall.yaml'), '--spec', os.path.join(work, 'spec.yaml'), '--out')
r = run('plan_route.py', *plan_args, os.path.join(work, 'out'), '--json')
try:
    d = json.loads(r.stdout)
except ValueError:
    d = {}
check('plan_route --json: one JSON object on stdout, the log on stderr', r.returncode == 0
      and {'outbound_path', 'inbound_path', 'outbound', 'inbound', 'length_m', 'return_length_m', 'warnings'} <= set(d)
      and 'path length' in r.stderr, r.stderr[-200:])
check('plan_route without return_via: the way back is the way out reversed',
      d.get('inbound_path') == d.get('outbound_path', [])[::-1] and d.get('length_m') == d.get('return_length_m'))
r = run('plan_route.py', *plan_args, os.path.join(work, 'out2'))
check('plan_route without --json still prints its report', r.returncode == 0 and 'path length' in r.stdout
      and 'way back' not in r.stdout, r.stderr[-200:])

with open(os.path.join(work, 'spec.yaml'), 'w') as f:
    json.dump({'dock_pose': DOCK, 'goal': {'x': 18.0, 'y': 0.7}, 'return_via': [{'x': 10.0, 'y': 3.3}]}, f)
r = run('plan_route.py', *plan_args, os.path.join(work, 'out3'))
sys.path.insert(0, TOOLS)
import plan_route as pr  # noqa: E402

gm = pr.load_map(os.path.join(work, 'out3', 'map.yaml'))
mw, mh, mask = pr.read_pgm(os.path.join(work, 'out3', 'keepout_mask.pgm'))


def lane_at(x, y):
    c, row = gm.cell_of(x, y)
    return mask[row * mw + c]


check('plan_route return_via: both ways are lanes in the keepout mask (mask value 0 = pixel 255)', r.returncode == 0
      and lane_at(10.0, 3.3) == 255 and lane_at(10.0, 0.7) == 255 and 'way back' in r.stdout, r.stderr[-200:])

r = run('rehearse.py', '--route', os.path.join(work, 'out'), '--json')
try:
    d = json.loads(r.stdout)
except ValueError:
    d = {}
check('rehearse --json: every scenario, exit 0', r.returncode == 0 and d.get('ok') is True
      and len(d.get('scenarios', [])) == d.get('passed'), r.stdout[:200])
r = run('rehearse.py', '--route', os.path.join(work, 'nothing'), '--json')
check('rehearse --json: a route that cannot be read is exit 2', r.returncode == 2 and 'cannot use the route' in r.stderr)

shutil.rmtree(OUT, ignore_errors=True)
print('\n%d failure(s)' % fails)
sys.exit(fails)
