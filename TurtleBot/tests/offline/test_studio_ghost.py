"""Ghost drive (TurtleBot Studio 3.0) against the programs it draws.

ui/v3/src/logic/ghost.ts redoes the programs' plans in TypeScript. ghostCases.json next to it holds, for a list of
argument lists, what the Python programs themselves plan: this test checks the file against the programs, and
ghost.test.ts checks the TypeScript against the file. No robot and no ROS.
Usage: python test_studio_ghost.py          (--write rewrites ghostCases.json after a program changed)
"""
import contextlib
import importlib.util
import io
import json
import math
import os
import re
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TB = os.path.normpath(os.path.join(HERE, '..', '..'))
EXAMPLES = os.path.join(TB, 'examples')
TEMPLATES = os.path.join(TB, 'tools', 'studio', 'templates')
CASES = os.path.join(TB, 'tools', 'studio', 'ui', 'v3', 'src', 'logic', 'ghostCases.json')
sys.path.insert(0, HERE)
sys.path.insert(0, EXAMPLES)
import sim  # noqa: E402,F401  (installs the ROS stubs)
import motion_shapes as ms  # noqa: E402
import more_shapes as more  # noqa: E402

fails = 0


def check(name, cond, info=''):
    global fails
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else ''))
    if not cond:
        fails += 1


def load(folder, name):
    spec = importlib.util.spec_from_file_location('ghost_' + name[:-3], os.path.join(folder, name))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _Planned(Exception):
    pass


def template_plan_line(name, argv):
    """The program's own "plan:" line: main() is stopped where it would start ROS."""
    mod = load(TEMPLATES, name)

    def stop(*a, **k):
        raise _Planned()

    class NoRos:
        init = staticmethod(stop)

    mod.rclpy = NoRos
    real, out = sys.argv, io.StringIO()
    sys.argv = [name] + argv + ['--dry-run']
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            mod.main()
    except _Planned:
        pass
    finally:
        sys.argv = real
    return next(x for x in out.getvalue().splitlines() if 'plan:' in x)


def segments_of(program, argv):
    """What the program itself plans for these arguments, as the segments of motion_shapes."""
    if program == 'motion_shapes.py':
        return ms.build_plan(ms.parse_args(argv))[0]
    if program == 'more_shapes.py':
        return more.build_plan(more.parse_args(argv))[1]
    if program.startswith('shape_'):
        return load(EXAMPLES, program).plan(argv)
    if program == 'drive_test.py':
        mod = load(EXAMPLES, program)
        return [{'kind': 'straight', 'distance': mod.SPEED * mod.DRIVE_TIME}]
    line = template_plan_line(program, argv)
    if program == 'spin_in_place.py':
        side, turns = re.search(r'turn (left|right) ([\d.]+) turn', line).groups()
        return [{'kind': 'turn', 'angle': (1 if side == 'left' else -1) * float(turns) * 2 * math.pi}]
    if program == 'drive_circle.py':
        laps, side, radius = re.search(r'([\d.]+) lap\(s\) (left|right), radius ([\d.]+) m', line).groups()
        return [{'kind': 'arc', 'angle': (1 if side == 'left' else -1) * float(laps) * 2 * math.pi,
                 'radius': float(radius)}]
    d = float(re.search(r'forward ([\d.]+) m', line).group(1))
    return [{'kind': 'straight', 'distance': d}, {'kind': 'turn', 'angle': math.pi}] * 2


ARGS = [
    ('motion_shapes.py', [['square'], ['square', '--side', '0.6'], ['rectangle'], ['rectangle', '--side', '0.5', '--width', '0.2'],
                          ['triangle', '--side', '3'], ['rotate'], ['back_and_forth', '--side', '0.01'],
                          ['figure_eight', '--speed', '0.05']]),
    ('more_shapes.py', [['polygon'], ['polygon', '--sides', '8', '--side', '0.2'], ['star'], ['star', '--side', '0.5'],
                        ['circle'], ['circle', '--radius', '0.9'], ['square_spiral'],
                        ['square_spiral', '--step', '0.15', '--max-leg', '0.1'], ['zigzag'],
                        ['zigzag', '--legs', '5', '--side', '0.4'], ['repeatability'],
                        ['repeatability', '--shape', 'figure_eight', '--loops', '2'],
                        ['repeatability', '--shape', 'rectangle'], ['polygon', '--sides', '12', '--side', '0.6']]),
    ('shape_square.py', [[], ['--side', '0.3']]),
    ('shape_rectangle.py', [[], ['--length', '0.7', '--width', '0.3', '--no-lidar']]),
    ('shape_triangle.py', [[], ['--side', '0.5']]),
    ('shape_figure_eight.py', [[]]),
    ('shape_spin.py', [[], ['--turn-speed', '1']]),
    ('shape_hexagon.py', [[], ['--side', '0.2']]),
    ('shape_star.py', [[], ['--side', '0.2']]),
    ('shape_circle.py', [[], ['--radius', '0.4']]),
    ('shape_spiral.py', [[], ['--step', '0.2', '--max-leg', '0.4']]),
    ('shape_zigzag.py', [[], ['--legs', '3', '--side', '0.3']]),
    ('spin_in_place.py', [[], ['--turns', '-2'], ['--turns', '9']]),
    ('drive_circle.py', [[], ['--radius', '0.2', '--laps', '-0.5'], ['--radius', '2']]),
    ('drive_forward_and_back.py', [[], ['--distance', '0.8']]),
    ('drive_test.py', [[]]),
]


def cases():
    out = []
    for program, lists in ARGS:
        for argv in lists:
            segs = segments_of(program, argv)
            short = []
            for s in segs:
                values = [s['distance']] if s['kind'] == 'straight' else [s['angle']]
                if s['kind'] == 'arc':
                    values.append(s['radius'])
                short.append([s['kind']] + [round(v, 6) for v in values])
            x, y, _heading, far = more.simulate_plan(segs)
            out.append({'program': program, 'args': argv, 'segments': short, 'end': [round(x, 4), round(y, 4)],
                        'far': round(far, 4)})
    return out


now = cases()
if '--write' in sys.argv:
    with open(CASES, 'w', encoding='utf-8', newline='\n') as f:
        f.write('[\n' + ',\n'.join('  ' + json.dumps(c) for c in now) + '\n]\n')
    print('wrote', CASES, len(now))
with open(CASES, encoding='utf-8') as f:
    saved = json.load(f)
check('ghostCases.json has one case for every argument list', len(saved) == len(now), f'{len(saved)} != {len(now)}')
for a, b in zip(saved, now):
    check(f"{b['program']} {' '.join(b['args'])}".strip(), a == b, '' if a == b else 'the program plans something else: --write')

catalog = json.load(open(os.path.join(TB, 'tools', 'studio', 'programs.json'), encoding='utf-8'))['programs']
drawn = {p for p, _ in ARGS}
with open(os.path.join(os.path.dirname(CASES), 'ghost.ts'), encoding='utf-8') as f:
    undrawable = set(re.findall(r"^  '([\w.]+)':", f.read().split('CANNOT_DRAW')[1].split('};')[0], re.M))
moving = {n for n, e in catalog.items() if e['moves']}
check('every moving program of the list is drawn, or says why not', moving <= drawn | undrawable,
      str(sorted(moving - drawn - undrawable)))

print(f'\n{fails} failure(s)')
sys.exit(1 if fails else 0)
