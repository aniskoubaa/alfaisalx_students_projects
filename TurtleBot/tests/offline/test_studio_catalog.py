"""Offline test: the structured argument fields in tools/studio/programs.json (type, default, min, max, choices, unit,
shapes) against what the programs themselves accept. Studio builds its forms from these fields, so a wrong one would
show a person a limit the program does not have.

Each program is imported with stand-in ROS modules, its real argparse parser is captured, and its limits are read from
its own code (the clamp calls) and checked against what the program's plan does with them. No ROS, no robot, nothing is
run.

It also checks that every program message Studio 3.0 turns into a plain sentence (ui/v3/src/logic/runErrors.json) is
still printed by the program it is listed for.

Usage: python test_studio_catalog.py        (prints PASS/FAIL, exit code = number of failures)
"""
import argparse
import ast
import contextlib
import importlib.util
import io
import json
import os
import re
import sys
import types

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TB = os.path.normpath(os.path.join(HERE, '..', '..'))
STUDIO = os.path.join(TB, 'tools', 'studio')
EXAMPLES = os.path.join(TB, 'examples')
TEMPLATES = os.path.join(STUDIO, 'templates')
RUN_ERRORS = os.path.join(STUDIO, 'ui', 'v3', 'src', 'logic', 'runErrors.json')

fails = 0


def check(name, cond, info=''):
    global fails
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else ''))
    if not cond:
        fails += 1


# ---------------------------------------------------------------- stand-in ROS modules
class _Any:
    def __init__(self, *a, **k):
        pass

    def __call__(self, *a, **k):
        return _Any()

    def __getattr__(self, name):
        return _Any()


class _Module(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith('__'):
            raise AttributeError(name)
        return type(name, (_Any,), {})


for _name in ('rclpy', 'rclpy.node', 'rclpy.qos', 'rclpy.signals', 'rclpy.action', 'rclpy.duration', 'rclpy.time',
              'tf2_ros', 'geometry_msgs', 'geometry_msgs.msg', 'nav_msgs', 'nav_msgs.msg', 'sensor_msgs',
              'sensor_msgs.msg', 'std_msgs', 'std_msgs.msg', 'irobot_create_msgs', 'irobot_create_msgs.msg',
              'irobot_create_msgs.action', 'builtin_interfaces', 'builtin_interfaces.msg', 'rclpy.executors', 'rclpy.utilities',
              'rcl_interfaces', 'rcl_interfaces.msg', 'std_srvs', 'std_srvs.srv', 'action_msgs', 'action_msgs.msg'):
    sys.modules[_name] = _Module(_name)

sys.path.insert(0, EXAMPLES)
import motion_shapes as ms          # noqa: E402
import more_shapes as more          # noqa: E402

catalog = json.load(open(os.path.join(STUDIO, 'programs.json'), encoding='utf-8'))['programs']


def path_of(name):
    return os.path.join(TEMPLATES if catalog[name]['category'] == 'template' else EXAMPLES, name)


def source(name):
    return open(path_of(name), encoding='utf-8').read()


def load(name):
    if name == 'motion_shapes.py':
        return ms
    if name == 'more_shapes.py':
        return more
    spec = importlib.util.spec_from_file_location('cat_' + name[:-3], path_of(name))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _Captured(Exception):
    def __init__(self, parser):
        super().__init__('captured')
        self.parser = parser


def capture_parser(module):
    """The ArgumentParser the program really builds: stop it at parse_args."""
    real = argparse.ArgumentParser.parse_args

    def grab(self, *a, **k):
        raise _Captured(self)

    argparse.ArgumentParser.parse_args = grab
    try:
        entry = getattr(module, 'parse_args', None) or module.main
        entry()
    except _Captured as c:
        return c.parser
    finally:
        argparse.ArgumentParser.parse_args = real
    raise AssertionError('parse_args was never reached')


def kind_of(action):
    if isinstance(action, argparse._StoreTrueAction):
        return 'flag'
    if action.choices is not None:
        return 'choice'
    return {float: 'number', int: 'integer', None: 'text'}[action.type]


# ---------------------------------------------------------------- the fields themselves
bad = []
for f, e in catalog.items():
    if e.get('level') not in ('beginner', 'advanced'):
        bad.append(f'{f}: level')
    for a in e['args']:
        where = f"{f} {a['name']}"
        t = a.get('type')
        if t not in ('flag', 'number', 'integer', 'text', 'choice'):
            bad.append(f'{where}: type {t}')
            continue
        if t == 'flag' and any(k in a for k in ('default', 'min', 'max', 'choices', 'unit')):
            bad.append(f'{where}: a flag has no value fields')
        if t == 'choice' and not (a.get('choices') and a.get('default') in a['choices']):
            bad.append(f'{where}: choices/default')
        if t in ('number', 'integer'):
            values = [a[k] for k in ('default', 'min', 'max') if k in a]
            if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in values):
                bad.append(f'{where}: not numbers')
            if t == 'integer' and not all(float(v).is_integer() for v in values):
                bad.append(f'{where}: not whole numbers')
            lo, d, hi = a.get('min', float('-inf')), a.get('default'), a.get('max', float('inf'))
            if d is not None and not lo <= d <= hi:
                bad.append(f'{where}: default outside min..max')
        if 'shapes' in a:
            shape = next((x for x in e['args'] if x['name'] == 'shape'), None)
            if not shape or not set(a['shapes']) <= set(shape['choices']):
                bad.append(f'{where}: shapes are not the choices of shape')
check('every entry has a level and well-formed argument fields', not bad, '; '.join(bad))

# ---------------------------------------------------------------- against the programs' own parsers
bad, compared = [], 0
for f, e in catalog.items():
    if not f.endswith('.py') or e['category'] == 'helper' or f == 'clearance_check.py':
        continue
    if 'argparse' not in source(f) and 'mc.shape_parser(' not in source(f):
        if e['args']:
            bad.append(f'{f}: arguments listed for a program without a parser')
        continue
    parser = capture_parser(load(f))
    real = {(a.option_strings[0] if a.option_strings else a.dest): a
            for a in parser._actions if not isinstance(a, argparse._HelpAction)}
    fields = {a['name']: a for a in e['args']}
    if set(real) != set(fields):
        bad.append(f'{f}: catalog {sorted(fields)} != parser {sorted(real)}')
        continue
    for name, action in real.items():
        a = fields[name]
        compared += 1
        if a['type'] != kind_of(action):
            bad.append(f'{f} {name}: type {a["type"]} != {kind_of(action)}')
        if action.choices is not None and a.get('choices') != list(action.choices):
            bad.append(f'{f} {name}: choices')
        if a['type'] != 'flag' and action.default is not None and a.get('default') != action.default:
            bad.append(f'{f} {name}: default {a.get("default")} != {action.default}')
        if not action.option_strings and a.get('required', False) != (action.nargs is None):
            bad.append(f'{f} {name}: required')
check('types, choices, defaults and required arguments match every argparse parser', not bad and compared > 90,
      '; '.join(bad[:8]) or str(compared))

m = re.search(r'float\(sys\.argv\[1\]\) if len\(sys\.argv\) > 1 else ([0-9.]+)', source('clearance_check.py'))
check('clearance_check.py: its one optional number and default', bool(m) and catalog['clearance_check.py']['args'] == [
    {**catalog['clearance_check.py']['args'][0], 'name': 'min_metres', 'type': 'number', 'default': float(m.group(1))}])
check('programs without arguments stay without them', all(not catalog[f]['args'] for f in (
    'hello_robot.py', 'scan_test.py', 'drive_test.py', 'motion_test.sh')))
check('campaign.sh: --dry-run and a list file', [a['name'] for a in catalog['campaign.sh']['args']] == ['list_file', '--dry-run']
      and '--dry-run) DRY="--dry-run"' in source('campaign.sh') and '--yes)' not in source('campaign.sh'))


# ---------------------------------------------------------------- limits
def clamps_in(name):
    """{option: (low, high)} from the clamp calls in a program's own code; a bound that is not a constant is None."""
    module = load(name)
    out = {}

    def value(node):
        try:
            return float(eval(compile(ast.Expression(node), name, 'eval'), vars(module)))
        except Exception:
            return None

    def option(node):
        if isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'abs':
            node = node.args[0]
        if isinstance(node, ast.Attribute) and getattr(node.value, 'id', '') == 'args':
            return '--' + node.attr.replace('_', '-')
        return None

    for node in ast.walk(ast.parse(source(name))):
        if not isinstance(node, ast.Call):
            continue
        fn = getattr(node.func, 'attr', getattr(node.func, 'id', ''))
        a = node.args
        if fn == 'clamp_setting' or (fn == 'clamp' and len(a) == 5):      # (name, value, low, high, unit)
            if len(a) >= 4 and isinstance(a[0], ast.Constant):
                out[a[0].value] = (value(a[2]), value(a[3]))
        elif fn == 'clamp' and len(a) == 3 and option(a[0]):              # (value, low, high)
            out[option(a[0])] = (value(a[1]), value(a[2]))
        elif fn == 'max' and len(a) == 2 and isinstance(a[1], ast.Call) and getattr(a[1].func, 'id', '') == 'min':
            inner = a[1].args
            if len(inner) == 2 and option(inner[1]):                      # max(low, min(high, value))
                out[option(inner[1])] = (value(a[0]), value(inner[0]))
    return out


def bounds_match(f, name, low, high):
    a = next((x for x in catalog[f]['args'] if x['name'] == name), None)
    if a is None:
        return f'{f}: {name} is limited but not listed'
    for key, want in (('min', low), ('max', high)):
        if want is not None and a.get(key) != want:
            return f'{f} {name}: {key} {a.get(key)} != {want} in the code'
    return None


# The programs that limit their own arguments: every limit in their code is in the catalog.
OWN = ('motion_shapes.py', 'more_shapes.py', 'wall_approach.py', 'keep_distance.py', 'spin_in_place.py',
       'drive_circle.py', 'drive_forward_and_back.py', 'lidar_snapshot.py', 'lightring_status.py', 'health_check.py')
found = {f: clamps_in(f) for f in OWN}
found['drive_circle.py']['--speed'] = (None, load('drive_circle.py').MAX_SPEED)     # limited inside circle_speeds()
found['more_shapes.py']['--max-leg'] = (0.05, found['more_shapes.py']['--max-leg'][1])      # its low is --step's value
bad = [x for f, limits in found.items() for name, (lo, hi) in limits.items() for x in [bounds_match(f, name, lo, hi)] if x]
# ... and the catalog has no limit the code does not have.
for f, limits in found.items():
    for a in catalog[f]['args']:
        lo, hi = limits.get(a['name'], (None, None))
        if ('min' in a and lo is None) or ('max' in a and hi is None):
            bad.append(f'{f} {a["name"]}: a limit the code does not have')
check('limits match the clamp calls in the programs that have them', not bad and sum(map(len, found.values())) > 25,
      '; '.join(bad[:8]) or str({f: len(v) for f, v in found.items()}))
for f in ('sensor_report.py', 'scan_plot_html.py'):
    check(f'{f}: no limits in the code, none in the catalog',
          not clamps_in(f) and not any('min' in a or 'max' in a for a in catalog[f]['args']))


# The one-program-per-shape wrappers have no limits of their own: a value past the limit must plan like the limit.
def wrapper_plan(module, name, value):
    with contextlib.redirect_stdout(io.StringIO()):
        return module.plan([name, repr(value)])


bad, probed = [], 0
for f in (n for n in catalog if n.startswith('shape_')):
    module = load(f)
    for a in catalog[f]['args']:
        if a['type'] not in ('number', 'integer') or a['name'] in ('--speed', '--turn-speed'):
            continue
        cast = int if a['type'] == 'integer' else float
        step = 1 if cast is int else 0.02
        for key, beyond, inside in (('max', 100, -step), ('min', -100, step)):
            limit = cast(a[key])
            probed += 1
            if a['name'] == '--step' and key == 'max':      # a step past the longest leg gives the same plan anyway
                continue
            if a['name'] == '--max-leg':                    # legs are whole steps: compare a whole step apart
                inside = -0.11 if key == 'max' else 0.11
                if key == 'min':
                    continue
            if wrapper_plan(module, a['name'], cast(beyond)) != wrapper_plan(module, a['name'], limit):
                bad.append(f'{f} {a["name"]}: past {key} {limit} is not planned as {limit}')
            elif wrapper_plan(module, a['name'], cast(limit + inside)) == wrapper_plan(module, a['name'], limit):
                bad.append(f'{f} {a["name"]}: {limit} is not the {key} the program uses')
check('limits of the shape wrappers match what their plan does', not bad and probed > 15, '; '.join(bad[:8]) or str(probed))
speed_limits = (ms.MIN_LINEAR_SPEED, ms.MAX_LINEAR_SPEED), (ms.MIN_ANGULAR_SPEED, ms.MAX_ANGULAR_SPEED)
check('every shape program limits its speeds as motion_shapes does', all(
    (a['min'], a['max'], a['unit']) == speed_limits[a['name'] == '--turn-speed'] + ('rad/s' if a['name'] == '--turn-speed' else 'm/s',)
    for f, e in catalog.items() if f.startswith('shape_') for a in e['args'] if a['name'] in ('--speed', '--turn-speed')))
check('no forward speed above 0.15 m/s and no turn speed above 1.0 rad/s anywhere', all(
    a['max'] <= (0.15 if a['unit'] == 'm/s' else 1.0)
    for e in catalog.values() for a in e['args'] if a.get('unit') in ('m/s', 'rad/s')))


# ---------------------------------------------------------------- "only for these shapes"
def plan_of(module, argv):
    with contextlib.redirect_stdout(io.StringIO()):
        args = module.parse_args(argv)
        if module is ms:
            return ms.build_plan(args)[0]
        shape, segs, loops, _ = more.build_plan(args)
        return [ms.add_timing(segs, 0.1, 0.5), loops]


bad = []
for f, module in (('motion_shapes.py', ms), ('more_shapes.py', more)):
    fields = {a['name']: a for a in catalog[f]['args']}
    shapes = fields['shape']['choices']
    for name, a in fields.items():
        if name in ('shape', '--speed', '--turn-speed') or a['type'] == 'flag':
            continue
        if a['type'] == 'choice':
            values = (['square', 'polygon'])
        elif name == '--max-leg':
            values = [0.2, 0.5]
        else:
            values = [a['min'], a['max']]
        affected = []
        for shape in shapes:
            # repeatability repeats another shape: an option counts when it matters for any of them
            variants = [['--shape', c] for c in fields['--shape']['choices']] if shape == 'repeatability' and name != '--shape' else [[]]
            for extra in variants:
                try:
                    if plan_of(module, [shape, *extra, name, str(values[0])]) != plan_of(module, [shape, *extra, name, str(values[1])]):
                        affected.append(shape)
                        break
                except ValueError:
                    continue
        if sorted(affected) != sorted(a.get('shapes', shapes)):
            bad.append(f'{f} {name}: matters for {affected}, the catalog says {a.get("shapes", "all")}')
check('"only for these shapes" is what the plans show', not bad, '; '.join(bad))

# ---------------------------------------------------------------- the messages Studio turns into sentences
table = json.load(open(RUN_ERRORS, encoding='utf-8'))
bad = []
for row in table['programs']:
    for file in row['sources']:
        folder = TEMPLATES if file in os.listdir(TEMPLATES) else EXAMPLES
        if row['match'] not in open(os.path.join(folder, file), encoding='utf-8').read():
            bad.append(f'{file} no longer prints "{row["match"]}"')
for row in table['answers']:
    for file in row['sources']:
        if row['match'] not in source(file):
            bad.append(f'{file} no longer prints "{row["match"]}"')
check('every program message Studio matches is still in the program', not bad and len(table['programs']) > 15, '; '.join(bad))

# Python's own words, produced here rather than searched for.
err = io.StringIO()
with contextlib.redirect_stderr(err):
    try:
        argparse.ArgumentParser(prog='x.py').parse_args(['--nope'])
    except SystemExit as e:
        code = e.code
try:
    compile('def (', 'x.py', 'exec')
except SyntaxError as e:
    syntax = type(e).__name__ + ':'
try:
    import no_such_module_for_this_test       # noqa: F401
except ImportError as e:
    missing = '%s: %s' % (type(e).__name__, e)
try:
    int('a')
except ValueError:
    import traceback
    trace = traceback.format_exc()
made = {'usage: ': err.getvalue(), ': error: ': err.getvalue(), 'SyntaxError:': syntax,
        'ModuleNotFoundError:': missing, 'Traceback (most recent call last)': trace}
bad = [s for s in table['python'] if s not in made.get(s, '')]
check("Python's own messages that Studio matches", not bad and code == 2 and set(table['python']) == set(made), '; '.join(bad))

print(f'\n{fails} failure(s)')
sys.exit(1 if fails else 0)
