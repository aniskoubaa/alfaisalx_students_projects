"""Failure scenarios for TurtleBot Studio that the other offline tests do not reach (found with coverage.py, see
TurtleBot/tools/studio/docs/TESTING.md). Each check asserts what is left behind after a failure: the current-route link,
a map that was being renamed, the menu file, a half uploaded route, a zip of a map.

No robot, no ssh and no ROS (the only subprocess is a local tar, where it is GNU tar): the robot bridge services and the Studio object are used in this process
with temporary folders and small stand-ins for the parts that need a robot.
Usage: python test_studio_gaps.py     (prints PASS/FAIL, exit code = number of failures)
"""
import base64
import io
import os
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import types
import zipfile

sys.dont_write_bytecode = True
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(HERE, '..', '..', 'tools', 'studio'))
sys.path.insert(0, STUDIO_DIR)
import robot_bridge as rb  # noqa: E402
import studio as st  # noqa: E402

OUT = tempfile.mkdtemp(prefix='tb4_studio_gaps_')
fails = 0
ROUTE_FILES = ('route.yaml', 'map.yaml', 'keepout_mask.yaml', 'speed_mask.yaml')


def check(name, cond, info=''):
    global fails
    print((('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else '')).encode('ascii', 'replace').decode(), flush=True)
    if not cond:
        fails += 1


def refuses(fn, *a, exc=rb.ServiceError, **kw):
    """The message of the refusal, or None when fn did not refuse."""
    try:
        fn(*a, **kw)
    except exc as e:
        return str(e)
    return None


def can_link():
    d = tempfile.mkdtemp(dir=OUT)
    try:
        os.symlink('x', os.path.join(d, 'l'))
        return True
    except (OSError, NotImplementedError):
        return False


LINKS = can_link()
if not LINKS:
    print('NOTE symbolic links are not available here (Windows without developer mode): link checks use the fake file only')


class Probe(rb.ProcessProbe):
    def __init__(self):
        self.on = set()

    def running(self, pattern):
        return pattern in self.on


def make_routes(names=('home', 'route1')):
    home = tempfile.mkdtemp(dir=OUT)
    routes = os.path.join(home, 'robot_code', 'routes')
    for n in names:
        os.makedirs(os.path.join(routes, n))
        for f in ROUTE_FILES:
            with open(os.path.join(routes, n, f), 'w') as fh:
                fh.write('x: 1\n')
    return home, routes


# ================================================================ current route link (write_current, read_current)
home, routes = make_routes()
rb.write_current(routes, 'home', True)
check('current: written, then read back as valid', rb.read_current(routes) == ('home', True))
rb.write_current(routes, 'route1', True)
check('current: replaced by another route', rb.read_current(routes) == ('route1', True))

# A real folder named current is never deleted or replaced.
home2, routes2 = make_routes()
os.makedirs(os.path.join(routes2, 'current'))
with open(os.path.join(routes2, 'current', 'keep.txt'), 'w') as f:
    f.write('mine')
msg = refuses(rb.write_current, routes2, 'home', True, exc=ValueError)
check('current: refuses to replace a real folder', msg is not None and 'real folder' in msg, str(msg))
check('current: the real folder and its file are untouched', os.path.isfile(os.path.join(routes2, 'current', 'keep.txt')))

# When links cannot be made: the real robot reports it and keeps the old route; the fake robot uses its name file.
home3, routes3 = make_routes()
rb.write_current(routes3, 'home', True)
real_symlink = os.symlink


def no_symlink(*a, **k):
    raise OSError('links not allowed')


os.symlink = no_symlink
try:
    err = refuses(rb.write_current, routes3, 'route1', False, exc=OSError)
    check('current: without links a real robot raises and keeps the old route', err is not None and rb.read_current(routes3)[0] == 'home', str(err))
    rb.write_current(routes3, 'route1', True)
    check('current: without links the fake robot keeps the name in .current_fake',
          open(os.path.join(routes3, rb.ROUTE_FAKE_CURRENT)).read().strip() == 'route1')
finally:
    os.symlink = real_symlink
check('current: the fake name file replaces a link and is read back', rb.read_current(routes3) == ('route1', True), str(rb.read_current(routes3)))
if LINKS:
    rb.write_current(routes3, 'home', True)
    check('current: a real link replaces the fake name file', rb.read_current(routes3) == ('home', True)
          and not os.path.exists(os.path.join(routes3, rb.ROUTE_FAKE_CURRENT)))

# If the final rename fails the temporary link is removed and the old route stays.
home4, routes4 = make_routes()
rb.write_current(routes4, 'home', True)
real_replace = os.replace


def bad_replace(a, b):
    raise OSError('disk full')


os.replace = bad_replace
try:
    err = refuses(rb.write_current, routes4, 'route1', True, exc=OSError)
finally:
    os.replace = real_replace
check('current: a failed rename raises', err is not None, str(err))
check('current: a failed rename keeps the old route and leaves no temporary link',
      rb.read_current(routes4)[0] == 'home' and not [n for n in os.listdir(routes4) if n.startswith('.current.tmp')], str(os.listdir(routes4)))

# read_current on odd states
home5, routes5 = make_routes(('only',))
check('read_current: nothing set gives (None, False)', rb.read_current(routes5) == (None, False))
with open(os.path.join(routes5, rb.ROUTE_FAKE_CURRENT), 'w') as f:
    f.write('gone\n')
check('read_current: a name whose folder is missing is not ok', rb.read_current(routes5) == ('gone', False))
with open(os.path.join(routes5, rb.ROUTE_FAKE_CURRENT), 'w') as f:
    f.write('../etc\n')
check('read_current: an invalid name is never ok', rb.read_current(routes5) == ('../etc', False))
os.makedirs(os.path.join(routes5, 'current'))
check('read_current: a real folder named current is not a link, so no name', rb.read_current(routes5) == (None, False))

# ================================================================ set_current refusals leave the link alone
home, routes = make_routes()
pr = Probe()
lib = rb.RouteLibrary(home, True, pr)
os.makedirs(os.path.join(routes, 'partial'))
with open(os.path.join(routes, 'partial', 'route.yaml'), 'w') as f:
    f.write('version: 1\n')
lib.set_current('home', True)
cases = [
    ('confirm is the text yes, not True', lambda: lib.set_current('route1', 'yes')),
    ('confirm missing (None)', lambda: lib.set_current('route1', None)),
    ('the name current', lambda: lib.set_current('current', True)),
    ('a hidden name', lambda: lib.set_current('.upload-x', True)),
    ('a path with ..', lambda: lib.set_current('../route1', True)),
    ('a route that does not exist', lambda: lib.set_current('nope', True)),
    ('an incomplete route', lambda: lib.set_current('partial', True)),
]
for label, fn in cases:
    m = refuses(fn)
    check('set_current refuses %s' % label, m is not None and lib.list()['current'] == 'home', str(m))
pr.on = {rb.ROUTE_MISSION_PATTERN}
m = refuses(lib.set_current, 'route1', True)
check('set_current refuses while a trip runs', m is not None and 'trip is running' in m and lib.list()['current'] == 'home', str(m))
pr.on = {rb.ROUTE_STACK_PATTERNS[0]}
m = refuses(lib.set_current, 'route1', True)
check('set_current refuses while the navigation stack runs', m is not None and 'navigation stack' in m and lib.list()['current'] == 'home', str(m))
pr.on = set()
check('set_current works when nothing runs', lib.set_current('route1', True) == {'current': 'route1'} and lib.list()['current'] == 'route1')

# ================================================================ upload finish and cleanup on the robot
home, routes = make_routes(('taken',))
lib = rb.RouteLibrary(home, True, Probe())
os.makedirs(os.path.join(routes, '.upload-taken'))
m = None
try:
    lib.upload_finish('taken')
except rb.ServiceError as e:
    m = e
check('upload_finish: never replaces an existing route (exists flag set)', m is not None and m.extra.get('exists') is True
      and os.path.isdir(os.path.join(routes, 'taken')) and os.path.isfile(os.path.join(routes, 'taken', 'route.yaml')))
check('upload_finish: no upload folder is a refusal', refuses(lib.upload_finish, 'fresh') is not None
      and not os.path.exists(os.path.join(routes, 'fresh')))
os.makedirs(os.path.join(routes, '.upload-fresh'))
for f in ROUTE_FILES:
    open(os.path.join(routes, '.upload-fresh', f), 'w').write('y: 2\n')
r = lib.upload_finish('fresh')
check('upload_finish: the upload folder becomes the route in one rename', r['route']['name'] == 'fresh' and r['route']['valid']
      and not os.path.exists(os.path.join(routes, '.upload-fresh')))
check('upload_finish: reserved and path names are refused', all(refuses(lib.upload_finish, n) for n in ('current', '..', 'a/b', '.hidden')))

with open(os.path.join(routes, '.upload-file'), 'w') as f:
    f.write('not a folder')
m = refuses(lib.upload_cleanup, 'file')
check('upload_cleanup: a plain file is refused and kept', m is not None and os.path.isfile(os.path.join(routes, '.upload-file')), str(m))
if LINKS:
    outside = tempfile.mkdtemp(dir=OUT)
    with open(os.path.join(outside, 'precious.txt'), 'w') as f:
        f.write('keep')
    os.symlink(outside, os.path.join(routes, '.upload-evil'))
    r = lib.upload_cleanup('evil')
    check('upload_cleanup: a link is removed and never followed', not os.path.lexists(os.path.join(routes, '.upload-evil'))
          and os.path.isfile(os.path.join(outside, 'precious.txt')) and r == {'exists': False}, str(r))
    os.symlink(outside, os.path.join(routes, '.upload-linked'))
    m = refuses(lib.upload_finish, 'linked')
    check('upload_finish: an upload folder that is a link is refused', m is not None and not os.path.exists(os.path.join(routes, 'linked')), str(m))

# ================================================================ map rename that fails halfway
mdir = tempfile.mkdtemp(dir=OUT)
for ext in rb.MAP_EXTS:
    with open(os.path.join(mdir, 'old' + ext), 'w') as f:
        f.write('image: old.pgm\nresolution: 0.05\n' if ext == '.yaml' else 'data' + ext)
ml = rb.MapLibrary(mdir)
real_rename = os.rename
calls = {'n': 0}


def flaky_rename(a, b):
    calls['n'] += 1
    if calls['n'] == 3:
        raise OSError('disk error')
    return real_rename(a, b)


os.rename = flaky_rename
try:
    m = refuses(ml.rename, 'old', 'new')
finally:
    os.rename = real_rename
check('rename: a failure on the third file is reported', m is not None and 'Rename failed' in m, str(m))
check('rename: every file is back under the old name', all(os.path.isfile(os.path.join(mdir, 'old' + e)) for e in rb.MAP_EXTS)
      and not any(os.path.exists(os.path.join(mdir, 'new' + e)) for e in rb.MAP_EXTS), str(sorted(os.listdir(mdir))))
check('rename: the old YAML still names the old image', 'image: old.pgm' in open(os.path.join(mdir, 'old.yaml')).read())
check('rename: after the failure the same rename works', ml.rename('old', 'new') == {'name': 'new'}
      and 'image: new.pgm' in open(os.path.join(mdir, 'new.yaml')).read() and not os.path.exists(os.path.join(mdir, 'old.pgm')))
with open(os.path.join(mdir, 'other.yaml'), 'w') as f:
    f.write('image: other.pgm\nresolution: 0.05\n')
m = None
try:
    ml.rename('new', 'other')
except rb.ServiceError as e:
    m = e
check('rename: onto an existing map is refused with the exists flag and changes nothing', m is not None and m.extra.get('exists') is True
      and os.path.isfile(os.path.join(mdir, 'new.pgm')))
busy = rb.MapLibrary(mdir, busy=lambda: 'new')
check('rename: a map that is being saved is refused', refuses(busy.rename, 'new', 'fresh') is not None and os.path.isfile(os.path.join(mdir, 'new.pgm')))

# ================================================================ menu save failures
home = tempfile.mkdtemp(dir=OUT)


class Checker:
    def __init__(self, ok=True):
        self.ok = ok

    def checker_ok(self):
        return True

    def check_file(self, path):
        return {'ok': self.ok, 'errors': [] if self.ok else ['bad entry'], 'warnings': []}


svc = rb.MenuService(home, Checker(True))
mpath = os.path.join(home, 'robot_code', 'menu', 'menu.yaml')
os.makedirs(os.path.dirname(mpath))
with open(mpath, 'w') as f:
    f.write('version: 1\n# original\n')
# A folder where the temporary file must go makes the write fail.
os.makedirs(mpath + '.tmp')
m = refuses(svc.put, 'version: 1\n# new\n', True)
check('menu put: a write failure is reported', m is not None and 'cannot save' in m, str(m))
check('menu put: the old menu file is unchanged after a write failure', open(mpath).read() == 'version: 1\n# original\n')
shutil.rmtree(mpath + '.tmp')
check('menu put: confirm must be True', refuses(rb.MenuService(home, Checker(True)).put, 'version: 1\n', 'true') is not None
      and open(mpath).read() == 'version: 1\n# original\n')
bad = rb.MenuService(home, Checker(False))
m = refuses(bad.put, 'version: 1\n# bad\n', True)
check('menu put: a text the checker rejects is not saved', m is not None and open(mpath).read() == 'version: 1\n# original\n', str(m))
check('menu put: a text over the size limit is refused before the checker', refuses(svc.put, 'x' * (rb.MENU_MAX_CHARS + 1), True) is not None)
check('menu put: good text is saved with a .bak of the old file', svc.put('version: 1\n# new\n', True)['path'] == mpath
      and open(mpath).read() == 'version: 1\n# new\n' and open(mpath + '.bak').read() == 'version: 1\n# original\n')

# the checker program: timeout and missing program
cdir = tempfile.mkdtemp(dir=OUT)
script = os.path.join(cdir, 'slow_checker.py')
with open(script, 'w') as f:
    f.write('import time\ntime.sleep(30)\n')
old_to = rb.MENU_CHECK_TIMEOUT
rb.MENU_CHECK_TIMEOUT = 0.5
try:
    m = refuses(rb.MenuChecker(cdir, script).check_file, os.path.join(cdir, 'x.yaml'))
finally:
    rb.MENU_CHECK_TIMEOUT = old_to
check('menu checker: a checker that never answers is a refusal that names the timeout', m is not None and 'timed out' in m, str(m))
m = refuses(rb.MenuChecker(cdir, os.path.join(cdir, 'missing.py')).check_file, os.path.join(cdir, 'x.yaml'))
check('menu checker: a missing checker program is a refusal that says where it looked', m is not None and 'missing.py' in m, str(m))
with open(script, 'w') as f:
    f.write('import sys\nsys.stderr.write("boom\\n")\nsys.exit(3)\n')
m = refuses(rb.MenuChecker(cdir, script).check_file, os.path.join(cdir, 'x.yaml'))
check('menu checker: an exit code other than 0 or 1 is a failure with its message, not a verdict', m is not None and 'boom' in m, str(m))

# ================================================================ route upload validation (desktop side)


def b64(data=b'x'):
    return base64.b64encode(data).decode()


def good_files():
    return [{'path': n, 'data_b64': b64()} for n in ROUTE_FILES]


ok, info = st.validate_route_upload('trip1', good_files())
check('validate_route_upload: a complete folder is accepted with its bytes', ok and sorted(r for r, _ in info) == sorted(ROUTE_FILES))
bad_cases = [
    ('a name with a space', ('my route', good_files())),
    ('the name current', ('current', good_files())),
    ('a name starting with a dot', ('.x', good_files())),
    ('a name of 49 characters', ('a' * 49, good_files())),
    ('no files', ('trip1', [])),
    ('65 files', ('trip1', good_files() + [{'path': 'f%d.txt' % i, 'data_b64': b64()} for i in range(61)])),
    ('a file without data', ('trip1', good_files() + [{'path': 'extra.txt'}])),
    ('a path with a folder', ('trip1', good_files() + [{'path': 'sub/extra.txt', 'data_b64': b64()}])),
    ('a path with backslash', ('trip1', good_files() + [{'path': 'sub\\extra.txt', 'data_b64': b64()}])),
    ('a path with ..', ('trip1', good_files() + [{'path': '..x', 'data_b64': b64()}])),
    ('a name with .. in the middle', ('trip1', good_files() + [{'path': 'a..b', 'data_b64': b64()}])),
    ('a hidden file', ('trip1', good_files() + [{'path': '.DS_Store', 'data_b64': b64()}])),
    ('a duplicate file', ('trip1', good_files() + [{'path': 'route.yaml', 'data_b64': b64()}])),
    ('base64 with junk characters', ('trip1', good_files() + [{'path': 'extra.txt', 'data_b64': '!!!'}])),
    ('a missing required file', ('trip1', good_files()[:-1])),
]
for label, (n, fl) in bad_cases:
    ok, info = st.validate_route_upload(n, fl)
    check('validate_route_upload refuses %s' % label, ok is False and isinstance(info, str) and info, str(info))
big = good_files()[:3] + [{'path': 'speed_mask.yaml', 'data_b64': b64(b'\0' * (st.ROUTE_UPLOAD_MAX + 1))}]
ok, info = st.validate_route_upload('trip1', big)
check('validate_route_upload refuses a folder over the size limit', ok is False and 'too large' in info, str(info))
ok, info = st.validate_route_upload('trip1', good_files() + [{'path': 'a.pgm', 'data_b64': b64(b'\0' * (st.ROUTE_UPLOAD_MAX // 2))},
                                                             {'path': 'b.pgm', 'data_b64': b64(b'\0' * (st.ROUTE_UPLOAD_MAX // 2 + 10))}])
check('validate_route_upload: the limit is the total, not per file', ok is False and 'too large' in info, str(info))

# ================================================================ Studio.route_upload / map_download_zip with a stand-in bridge
args = st.parse_args(['--fake', '--no-browser', '--config-dir', os.path.join(OUT, 'cfg'), '--fake-home', os.path.join(OUT, 'fh')])
app = st.Studio(args)


class StubBridge:
    """Answers bridge commands from a table; records every command."""

    def __init__(self, table):
        self.table, self.sent = table, []

    def request(self, cmd, timeout=10):
        self.sent.append(cmd['cmd'])
        a = self.table[cmd['cmd']]
        if isinstance(a, Exception):
            raise a
        return a(cmd) if callable(a) else a


uploads = []
app._upload = lambda local, remote, rels: uploads.append((remote, sorted(rels), sorted(os.listdir(local))))
body = {'name': 'trip9', 'files': good_files()}
app.bridge = StubBridge({'route_upload_cleanup': {'ok': True, 'exists': False},
                         'route_upload_finish': {'ok': True, 'route': {'name': 'trip9', 'valid': True}}})
r = app.route_upload(body)
check('route_upload: good upload sends the files to the hidden folder, then finishes', r.get('ok') is True and uploads
      and uploads[0][0].endswith('/.upload-trip9') and uploads[0][1] == sorted(ROUTE_FILES) and app.bridge.sent == ['route_upload_cleanup', 'route_upload_finish'], str(r))
uploads.clear()
app.bridge = StubBridge({'route_upload_cleanup': {'ok': True, 'exists': True}})
r = app.route_upload(body)
check('route_upload: an existing route stops before any file is copied', r.get('ok') is False and r.get('exists') is True and not uploads and app.bridge.sent == ['route_upload_cleanup'], str(r))
app.bridge = StubBridge({'route_upload_cleanup': {'ok': True, 'exists': False},
                         'route_upload_finish': {'ok': False, 'error': 'A route named trip9 already exists.', 'exists': True}})
r = app.route_upload(body)
check('route_upload: a refused finish is passed on with exists and the hidden folder is cleaned',
      r.get('ok') is False and r.get('exists') is True and app.bridge.sent == ['route_upload_cleanup', 'route_upload_finish', 'route_upload_cleanup'], str(r))


def boom(*a):
    raise st.BridgeError('upload failed: link lost')


app._upload = boom
app.bridge = StubBridge({'route_upload_cleanup': {'ok': True, 'exists': False}, 'route_upload_finish': {'ok': True}})
r = app.route_upload(body)
check('route_upload: a copy that fails reports it, never finishes, and cleans the hidden folder',
      r.get('ok') is False and 'link lost' in r.get('error', '') and app.bridge.sent == ['route_upload_cleanup', 'route_upload_cleanup'], str(r))
app.bridge = StubBridge({})
r = app.route_upload({'name': 'bad name', 'files': good_files()})
check('route_upload: an invalid request never reaches the robot', r.get('ok') is False and app.bridge.sent == [], str(r))

# map download
maps_reply = {'ok': True, 'maps': [{'name': 'lab', 'files': {'pgm': 10, 'yaml': 5, 'posegraph': None, 'data': None}},
                                   {'name': 'empty', 'files': {'pgm': None, 'yaml': None}}]}
app.bridge = StubBridge({'maps_list': maps_reply})
check('map zip: a bad name is 400', app.map_download_zip('../x')[0] == 400)
check('map zip: an unknown map is 404', app.map_download_zip('nope')[0] == 404)
check('map zip: a map with no files is 404', app.map_download_zip('empty')[0] == 404)
app.bridge = StubBridge({'maps_list': {'ok': False, 'error': 'robot busy'}})
s, b, ct = app.map_download_zip('lab')
check('map zip: a refusal by the robot is 502 with its message', s == 502 and b['error'] == 'robot busy')
app.bridge = StubBridge({'maps_list': st.BridgeError('not connected')})
check('map zip: no connection is 409', app.map_download_zip('lab')[0] == 409)
app.bridge = StubBridge({'maps_list': maps_reply})
seen_dirs = []


def fail_download(tmp, remote, rels):
    seen_dirs.append(tmp)
    raise st.BridgeError('copy failed')


app._download = fail_download
s, b, ct = app.map_download_zip('lab')
check('map zip: a failed copy is 502 and the temporary folder is removed', s == 502 and 'copy failed' in b['error'] and seen_dirs and not os.path.exists(seen_dirs[0]), str(b))


def part_download(tmp, remote, rels):
    seen_dirs.append(tmp)
    assert remote == st.MAP_REMOTE_DIR and rels == ['lab.pgm', 'lab.yaml'], (remote, rels)
    with open(os.path.join(tmp, 'lab.pgm'), 'wb') as f:
        f.write(b'P5 pgm')
    # lab.yaml did not arrive: the zip holds only what arrived


app._download = part_download
s, b, ct = app.map_download_zip('lab')
names = zipfile.ZipFile(io.BytesIO(b)).namelist() if s == 200 else []
check('map zip: only the files that arrived are zipped, asked for exactly the files the robot listed', s == 200 and ct == 'application/zip'
      and names == ['lab.pgm'] and not os.path.exists(seen_dirs[-1]), str(names))

# map preview with a bad answer
app.bridge = StubBridge({'map_preview': {'ok': True, 'width': 4, 'height': 4, 'encoding': 'gray', 'data': 'not base64 !'}})
s, b, ct = app.map_preview_png('lab', 256)
check('map preview: a corrupt picture from the robot is 502, not a crash', s == 502 and 'bad preview' in b['error'], str(b))
app.bridge = StubBridge({'map_preview': {'ok': False, 'error': 'There is no map named lab.'}})
check('map preview: "no map named" is 404', app.map_preview_png('lab', 256)[0] == 404)
app.bridge = StubBridge({})
check('map preview: a bad name is 400 and the robot is not asked', app.map_preview_png('a b', 256)[0] == 400 and app.bridge.sent == [])


# ================================================================ manual driving: why arming is refused (teleop_refusal)


class StubRos:
    available = True
    error = None

    def __init__(self):
        self.docked = False
        self.percent = 80.0

    def is_docked(self):
        return self.docked

    def active_actions(self):
        return []

    def snapshot(self):
        return {'battery': {'percent': self.percent}}


class Alive:
    def poll(self):
        return None


bhome = tempfile.mkdtemp(dir=OUT)
ros = StubRos()
bridge = rb.Bridge(ros, lambda m: None, bhome, True)
check('teleop: nothing in the way gives no refusal', bridge.teleop_refusal() is None)
open(os.path.join(bhome, 'STOP'), 'w').close()
check('teleop: the STOP file refuses', 'e-stop' in (bridge.teleop_refusal() or ''))
os.remove(os.path.join(bhome, 'STOP'))
bridge.estop_on = True
check('teleop: an active e-stop refuses', 'e-stop' in (bridge.teleop_refusal() or ''))
bridge.estop_on = None
ros.available, ros.error = False, 'no rclpy'
check('teleop: ROS not ready refuses and says why', 'no rclpy' in (bridge.teleop_refusal() or ''))
ros.available, ros.error = True, None
for state in ('starting', 'saving', 'stopping'):
    bridge.mapping = type('M', (), {'state': state})()
    check('teleop: mapping %s refuses' % state, 'Mapping' in (bridge.teleop_refusal() or ''))
bridge.mapping = type('M', (), {'state': 'mapping'})()
check('teleop: plain mapping does not refuse (driving while mapping is allowed)', bridge.teleop_refusal() is None)
bridge.mapping = None
ros.docked = True
check('teleop: docked refuses', 'docked' in (bridge.teleop_refusal() or ''))
ros.docked = None
check('teleop: unknown dock state refuses (never guessed)', 'not known' in (bridge.teleop_refusal() or ''))
ros.docked = False
bridge.runs['r1'] = rb.Run('r1', 'motion_shapes.py', 1, 'log', 'motion_shapes.py', 0.0, True, proc=Alive())
check('teleop: a running motion program refuses', 'motion program' in (bridge.teleop_refusal() or ''))
bridge.runs['r1'].motion = False
check('teleop: a running read-only program does not refuse', bridge.teleop_refusal() is None)
bridge.runs.clear()
ros.percent = 9.0
check('teleop: battery 9 percent refuses arming (deep) but does not stop a running session (not deep)',
      'Battery' in (bridge.teleop_refusal(deep=True) or '') and bridge.teleop_refusal(deep=False) is None)
ros.percent = 7.0
check('teleop: battery 7 percent stops a running session', 'Battery' in (bridge.teleop_refusal(deep=False) or ''))
ros.percent = float('nan')
check('teleop: an unreadable battery value refuses nothing', bridge.teleop_refusal(deep=True) is None)

# ================================================================ writing files on the robot (the code editor): h_write_file / h_read_file


def w(**kw):
    return bridge.h_write_file(dict({'dir': '~/robot_code'}, **kw))


def rejected(**kw):
    return refuses(w, exc=rb.BridgeError, **kw)


rc = os.path.join(bhome, 'robot_code')
r = w(path='programs/new.py', text='print(1)\n')
check('write_file: a new file is created (with its folder)', os.path.isfile(os.path.join(rc, 'programs', 'new.py')) and r['backup'] is None)
check('write_file: an existing file is refused without overwrite and not changed', rejected(path='programs/new.py', text='print(2)\n') is not None
      and open(os.path.join(rc, 'programs', 'new.py')).read() == 'print(1)\n')
old_sha = r['sha1']
m = rejected(path='programs/new.py', text='print(3)\n', overwrite=True, expect_sha1='0' * 40)
check('write_file: a file changed on the robot since it was opened is refused and kept', m is not None and 'changed on the robot' in m
      and open(os.path.join(rc, 'programs', 'new.py')).read() == 'print(1)\n', str(m))
r2 = w(path='programs/new.py', text='print(1)\n', overwrite=True, expect_sha1=old_sha)
check('write_file: the same text is not rewritten and makes no .bak', r2.get('unchanged') is True and not os.path.exists(os.path.join(rc, 'programs', 'new.py.bak')))
r3 = w(path='programs/new.py', text='print(4)\n', overwrite=True, expect_sha1=old_sha)
check('write_file: an overwrite keeps the old text in .bak', open(os.path.join(rc, 'programs', 'new.py')).read() == 'print(4)\n'
      and open(os.path.join(rc, 'programs', 'new.py.bak')).read() == 'print(1)\n' and r3['backup'].endswith('new.py.bak'))
check('write_file: no temporary .studio_ files are left behind', not [n for n in os.listdir(os.path.join(rc, 'programs')) if n.startswith('.studio_')])
for label, kw in (('a path with ..', dict(path='../escape.py', text='x')), ('an absolute path', dict(path='/etc/x', text='x')),
                  ('a double slash', dict(path='a//b.py', text='x')), ('a space in the name', dict(path='a b.py', text='x')),
                  ('text that is not a string', dict(path='programs/n2.py', text=b'x')),
                  ('text over 512 KB', dict(path='programs/n3.py', text='x' * (512 * 1024 + 1)))):
    check('write_file refuses %s' % label, rejected(**kw) is not None)
os.makedirs(os.path.join(rc, 'programs', 'adir'))
check('write_file: a folder with that name is refused', rejected(path='programs/adir', text='x', overwrite=True) is not None)
check('write_file: a directory outside home is refused', refuses(bridge.h_write_file, {'dir': os.path.dirname(bhome), 'path': 'x.py', 'text': 'x'}, exc=rb.BridgeError) is not None
      and not os.path.exists(os.path.join(os.path.dirname(bhome), 'x.py')))
check('write_file: the .ssh folder is refused', refuses(bridge.h_write_file, {'dir': '~/.ssh', 'path': 'authorized_keys', 'text': 'x'}, exc=rb.BridgeError) is not None
      and not os.path.exists(os.path.join(bhome, '.ssh', 'authorized_keys')))
rd = bridge.h_read_file({'dir': '~/robot_code', 'path': 'programs/new.py'})
check('read_file: returns the text and its sha1 for the next conflict check', rd['text'] == 'print(4)\n' and len(rd['sha1']) == 40)
with open(os.path.join(rc, 'programs', 'bin.dat'), 'wb') as f:
    f.write(b'\xff\xfe\x00\x01')
check('read_file: a binary file is refused', refuses(bridge.h_read_file, {'dir': '~/robot_code', 'path': 'programs/bin.dat'}, exc=rb.BridgeError) is not None)
check('read_file: a missing file is refused', refuses(bridge.h_read_file, {'dir': '~/robot_code', 'path': 'programs/none.py'}, exc=rb.BridgeError) is not None)

# ================================================================ which programs count as moving (Studio.motion_for_run)
app.bridge = StubBridge({'describe': st.BridgeError('not connected')})
cmd = {'cmd': 'run', 'path': 'totally_unknown_program.py'}
why = app.motion_for_run(cmd)
check('motion_for_run: a program that cannot be described counts as moving (the safe default)', cmd['motion'] is True and why, str(why))
cmd = {'cmd': 'run', 'path': 'totally_unknown_program.py'}
app.bridge = StubBridge({'describe': {'ok': False, 'error': 'x'}})
app.motion_for_run(cmd)
check('motion_for_run: a failed describe also counts as moving', cmd['motion'] is True)
cmd = {'cmd': 'run', 'path': 'totally_unknown_program.py', 'motion': True}
app.bridge = StubBridge({'describe': {'ok': True, 'programs': [{'name': 'totally_unknown_program.py'}]}})
app.motion_for_run(cmd)
check('motion_for_run: an explicit motion request is never lowered', cmd['motion'] is True)


# ================================================================ E-STOP: stopping motion programs that Studio did not start (_pkill_motion)


class FakeClock:
    """A virtual clock so the escalation waits (3 s, 2 s, 1 s) cost no real time."""

    def __init__(self):
        self.now = 0.0

    def monotonic(self):
        return self.now

    def sleep(self, s):
        self.now += s


class Procs:
    """Stands in for pgrep/pkill: the matching processes die when a signal in dies_on arrives (None: never)."""

    def __init__(self, alive, dies_on):
        self.alive, self.dies_on, self.signals = list(alive), dies_on, []

    def run_cmd(self, args, timeout=3.0):
        if args[0] == 'pgrep':
            return ' '.join(self.alive) + ('\n' if self.alive else '')
        if args[0] == 'pkill':
            sig = args[1].lstrip('-')
            self.signals.append(sig)
            if sig == self.dies_on:
                self.alive = []
            return ''
        return None


def run_pkill(alive, dies_on, fake=False, have_pkill=True):
    procs = Procs(alive, dies_on)
    b = rb.Bridge(StubRos(), lambda m: None, tempfile.mkdtemp(dir=OUT), fake)
    saved = (rb.run_cmd, rb.time, rb.shutil.which)
    rb.run_cmd, rb.time = procs.run_cmd, FakeClock()
    rb.shutil.which = lambda name: ('/usr/bin/' + name) if have_pkill else None
    try:
        return b._pkill_motion(), procs.signals
    finally:
        rb.run_cmd, rb.time, rb.shutil.which = saved


res, sigs = run_pkill([], None)
check('estop pkill: nothing running sends no signal', res == {'ok': True, 'matched': []} and sigs == [], str((res, sigs)))
res, sigs = run_pkill(['101'], 'INT')
check('estop pkill: a program that stops on SIGINT is not killed harder', res['ok'] is True and res['signal'] == 'INT' and sigs == ['INT'], str((res, sigs)))
res, sigs = run_pkill(['101', '102'], 'TERM')
check('estop pkill: escalates INT then TERM when the program ignores INT', res['ok'] is True and res['signal'] == 'TERM' and sigs == ['INT', 'TERM']
      and res['matched'] == ['101', '102'], str((res, sigs)))
res, sigs = run_pkill(['101'], 'KILL')
check('estop pkill: escalates to KILL as the last step', res['ok'] is True and res['signal'] == 'KILL' and sigs == ['INT', 'TERM', 'KILL'], str((res, sigs)))
res, sigs = run_pkill(['101'], None)
check('estop pkill: a program nothing can stop is reported as not stopped (ok False), never as done', res['ok'] is False and sigs == ['INT', 'TERM', 'KILL'], str((res, sigs)))
res, sigs = run_pkill(['101'], 'INT', fake=True)
check('estop pkill: the fake robot sends no signal and says it skipped', res.get('ok') is None and sigs == [], str((res, sigs)))
res, sigs = run_pkill(['101'], 'INT', have_pkill=False)
check('estop pkill: without pkill it says so instead of claiming success', res.get('ok') is None and 'not installed' in res.get('note', '') and sigs == [], str((res, sigs)))

# ================================================================ route upload: the images the yaml files name


def route_files(images):
    """A route folder whose yaml files name the given images; `images` maps yaml file -> image line."""
    return [{'path': n, 'data_b64': b64(images.get(n, 'x: 1').encode())} for n in ROUTE_FILES]


for yaml_name, line, image in (('map.yaml', 'image: map.pgm', 'map.pgm'),
                               ('keepout_mask.yaml', 'image: keepout_mask.pgm', 'keepout_mask.pgm'),
                               ('speed_mask.yaml', "image: './speed_mask.pgm'  # mask", 'speed_mask.pgm'),
                               ('map.yaml', 'image: "floor two.pgm"', 'floor two.pgm')):
    files = route_files({yaml_name: '# c\n%s\nmode: trinary\n' % line})
    ok, info = st.validate_route_upload('trip1', files)
    check('validate_route_upload refuses a folder without the image %s names' % yaml_name,
          ok is False and image in str(info) and yaml_name in str(info), str(info)[:160])
    ok, info = st.validate_route_upload('trip1', files + [{'path': image, 'data_b64': b64(b'P5')}])
    check('validate_route_upload accepts it once %s is there' % image, ok is True, str(info)[:160])
ok, info = st.validate_route_upload('trip1', route_files({'map.yaml': 'image: ""'}))
check('validate_route_upload: an empty image name is not a file to look for', ok is True, str(info)[:160])
ok, info = st.validate_route_upload('trip1', route_files({'map.yaml': 'image: /home/ubuntu/maps/floor.pgm'}))
check('validate_route_upload leaves a full path on the robot alone', ok is True, str(info)[:160])

# ================================================================ robot side: the routes list and "Use this route" look at the images too
img_home = tempfile.mkdtemp(dir=OUT)
img_routes = os.path.join(img_home, 'robot_code', 'routes')
os.makedirs(os.path.join(img_routes, 'half'))
for n, line in (('route.yaml', 'x: 1'), ('map.yaml', 'image: map.pgm'), ('keepout_mask.yaml', 'image: "keepout_mask.pgm"'),
                ('speed_mask.yaml', 'image: ""')):
    with open(os.path.join(img_routes, 'half', n), 'w') as fh:
        fh.write(line + '\n')
img_lib = rb.RouteLibrary(img_home, True, Probe())
entry = img_lib.list()['routes'][0]
check('routes list: a folder without its images is not valid, and the list names them',
      entry['valid'] is False and entry['missing'] == ['map.pgm', 'keepout_mask.pgm'], str(entry))
msg = refuses(img_lib.set_current, 'half', True)
check('Use this route refuses it and names the missing image', msg is not None and 'map.pgm' in msg, str(msg))
for n in ('map.pgm', 'keepout_mask.pgm'):
    with open(os.path.join(img_routes, 'half', n), 'wb') as fh:
        fh.write(b'P5')
entry = img_lib.list()['routes'][0]
check('with the images it is valid and can be chosen', entry['valid'] is True and entry['missing'] == []
      and img_lib.set_current('half', True) == {'current': 'half'}, str(entry))
check('rb.route_missing without a folder only counts names (old behaviour)', rb.route_missing(['route.yaml']) ==
      ['map.yaml', 'keepout_mask.yaml', 'speed_mask.yaml'])

# ================================================================ links on the robot (routes/current, delivery) are not files to sync
check('is_protected_remote: maps, routes, menu and delivery releases, not a program', [st.is_protected_remote(x) for x in (
    'maps/a.pgm', 'routes/home/route.yaml', 'menu/menu.yaml', 'delivery-releases/x/y.py', 'main.py', 'routes_old.py')]
    == [True, True, True, True, False, False])
check('is_protected_remote: the same folders when the folder on the robot is above or inside ~/robot_code, and the trip logs', [
    st.is_protected_remote('robot_code/maps/a.pgm', '~'), st.is_protected_remote('home/route.yaml', '~/robot_code/routes'),
    st.is_protected_remote('logs/delivery/menu.log'), st.is_protected_remote('robot_code/logs/x.out', '/home/ubuntu'),
    st.is_protected_remote('main.py', '~'), st.is_protected_remote('a.py', '~/robot_code/myproj')] == [True, True, True, True, False, False])
check('under_link: the link itself and what is inside it, not a name that only starts the same', [st.under_link(x, ['delivery']) for x in
      ('delivery', 'delivery/a.py', 'delivery_old/a.py', 'main.py')] == [True, True, False, False])
# a local delivery/ folder is not written through the robot's `delivery` link (that would change the live release)
ud = tempfile.mkdtemp(dir=OUT)
os.makedirs(os.path.join(ud, 'delivery'))
for n in ('delivery/delivery_core.py', 'main.py'):
    with open(os.path.join(ud, *n.split('/')), 'w') as fh:
        fh.write('x\n')


class LinkRobot:
    def request(self, msg, timeout):
        return {'ok': True, 'files': [{'name': 'delivery', 'size': 30, 'sha1': None, 'is_dir': False, 'link': True}]}


sent, logged = [], []
fake = type('S', (), {'bridge': LinkRobot(), 'fake_home': OUT, 'log': lambda self, *x: logged.append(x),
                      '_upload': lambda self, d, r, rels: sent.extend(rels)})()
res = st.FileSyncMixin._sync(fake, 'up', ud, '~/robot_code', True, False, False)
check('upload: files under a link on the robot are left out and named; the link is not offered for deletion',
      res['ok'] and sent == ['main.py'] and res['linked'] == ['delivery/delivery_core.py'] and res['would_delete'] == []
      and any('delivery' in x[1] for x in logged), str(res) + str(sent))

if LINKS:
    ld = tempfile.mkdtemp(dir=OUT)
    os.makedirs(os.path.join(ld, 'routes', 'home'))
    with open(os.path.join(ld, 'routes', 'home', 'route.yaml'), 'w') as fh:
        fh.write('x: 1\n')
    os.symlink('home', os.path.join(ld, 'routes', 'current'), target_is_directory=True)
    entries = {f['name']: f for f in rb.list_dir(ld, True)}
    check('ls marks a link, gives it no checksum, and does not walk into it',
          entries['routes/current'].get('link') is True and entries['routes/current']['sha1'] is None
          and not any(n.startswith('routes/current/') for n in entries) and 'link' not in entries['routes/home/route.yaml'], str(entries))
else:
    print('SKIP ls marks a link (no symbolic links here)')

# ================================================================ Browse: the system's folder window
os.environ.pop('STUDIO_FAKE_FOLDER', None)
evil = 'C:\\x\'; calc; "$(y)'
argv, extra = st.folder_dialog_command(evil, 'win') if st.shutil.which('powershell') or st.shutil.which('pwsh') else (None, {})
if argv:
    check('windows folder window: the start folder travels in the environment, not in the script',
          extra == {'TB_BROWSE_START': evil} and not any(evil in a for a in argv) and '-STA' in argv, str(argv)[:200])
argv, extra = st.folder_dialog_command(evil, 'darwin')
check('mac folder window: the start folder is its own argument', argv[0] == 'osascript' and argv[-1] == evil
      and not any(evil in a for a in argv[:-1]) and extra == {}, str(argv)[:200])
real_run, real_command = st.subprocess.run, st.folder_dialog_command
ran = []


def fake_dialog(code, out=b'', err=b'', program='powershell'):
    st.folder_dialog_command = lambda start: ([program], {'TB_BROWSE_START': start})

    def run(argv, **kw):
        ran.append(kw.get('env', {}).get('TB_BROWSE_START'))
        return st.subprocess.CompletedProcess(argv, code, out, err)
    st.subprocess.run = run


try:
    chosen = os.path.join(OUT, 'مجلد الروبوت')
    fake_dialog(0, chosen.encode('utf-8') + b'\r\n')
    r = st.browse_folder({'start': '"' + OUT + '"'})
    check('browse: the chosen folder comes back, Arabic letters included, and the window starts in the typed folder',
          r == {'ok': True, 'path': chosen} and ran[-1] == OUT, str(r) + str(ran[-1:]))
    fake_dialog(0)
    r = st.browse_folder({'start': os.path.join(OUT, 'no such folder')})
    check('browse: closing the window is not an error, and a start folder that is not there is ignored',
          r == {'ok': True, 'cancelled': True} and ran[-1] == '', str(r))
    fake_dialog(1, err=b'0:118: execution error: User canceled. (-128)', program='osascript')
    check('browse: cancel on a Mac', st.browse_folder({}) == {'ok': True, 'cancelled': True})
    fake_dialog(1, program='/usr/bin/zenity')
    check('browse: cancel with zenity', st.browse_folder({'start': 5}) == {'ok': True, 'cancelled': True})
    fake_dialog(1, err=b'Add-Type : broken\nmore')
    r = st.browse_folder({})
    check('browse: a failing window is reported with its first line', r['ok'] is False and 'Add-Type : broken' in r['error'], str(r))
    st.BROWSE_LOCK.acquire()
    try:
        r = st.browse_folder({})
    finally:
        st.BROWSE_LOCK.release()
    check('browse: only one folder window at a time', r['ok'] is False and 'already open' in r['error'], str(r))
    st.folder_dialog_command = lambda start: (None, {})
    r = st.browse_folder({})
    check('browse: a system without a folder window says to type the path', r['ok'] is False and 'type or paste' in r['error'], str(r))
finally:
    st.subprocess.run, st.folder_dialog_command = real_run, real_command

if os.name == 'nt' and st.shutil.which('powershell'):
    # the real script, with only the line that shows the window replaced: it must parse, take the start folder and print it in UTF-8
    arabic = tempfile.mkdtemp(prefix='مجلد_', dir=OUT)
    script = st.BROWSE_PS.replace('if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK)', 'if ($true)')
    r = st.subprocess.run([st.shutil.which('powershell'), '-NoProfile', '-STA', '-Command', script], capture_output=True,
                          timeout=120, env=dict(os.environ, TB_BROWSE_START=arabic))
    check('windows folder window script runs, and prints an Arabic path unchanged', r.returncode == 0 and script != st.BROWSE_PS
          and r.stdout.decode('utf-8') == arabic, r.stderr.decode('utf-8', 'replace')[:200] + repr(r.stdout))
else:
    print('SKIP windows folder window script (not Windows)')

# ================================================================ a pasted path keeps its quotes ("Copy as path")
proj = tempfile.mkdtemp(prefix='proj (quoted) ', dir=OUT)
with open(os.path.join(proj, 'a.py'), 'w') as fh:
    fh.write('print(1)\n')
for label, typed in (('double quotes', '"%s"' % proj), ('single quotes', "'%s'" % proj), ('spaces around the quotes', '  "%s"  ' % proj)):
    r = app.local_files({'dir': typed})
    check('local_files accepts a path pasted with %s' % label, r.get('ok') is True and [f['name'] for f in r['files']] == ['a.py'], str(r)[:200])
    app.bridge = StubBridge({'ls': {'ok': True, 'files': []}})
    r = app.sync({'direction': 'up', 'dry_run': True, 'local_dir': typed})
    check('sync accepts a path pasted with %s' % label, r.get('ok') is True and r.get('would_transfer') == ['a.py'], str(r)[:200])
r = app.post_settings({'local_dir': '"%s"' % proj})
check('the saved local folder has no quotes', r.get('local_dir') == proj, str(r.get('local_dir')))

# ================================================================ download: a robot file whose name starts with "-"
sent = []


def fake_argv(shell_cmd, fake_args):
    sent.append(shell_cmd)
    return []


app = st.Studio(args)
app._remote_exec_argv = fake_argv
app._run_stream = lambda argv, writer, timeout: (1, b'', 'stopped here')
refuses(app._download, proj, '~/robot_code', ['-dash.txt'], exc=st.BridgeError)
check('download: the robot tar reads the file list as names, never as options',
      bool(sent) and ' --verbatim-files-from -T -' in sent[-1], str(sent[-1:]))
gnu_tar = shutil.which('tar') if os.name != 'nt' else None
if gnu_tar and b'GNU tar' in subprocess.run([gnu_tar, '--version'], capture_output=True).stdout:
    src = tempfile.mkdtemp(dir=OUT)
    names = ['-dash.txt', '--also', 'plain.txt', 'with space.txt', 'back\\slash.txt']
    for n in names:
        with open(os.path.join(src, n), 'w') as fh:
            fh.write('x')
    del sent[:]
    refuses(app._download, proj, src, names, exc=st.BridgeError)
    argv = [gnu_tar] + shlex.split(sent[-1])[1:]
    res = subprocess.run(argv, input=('\n'.join(names) + '\n').encode(), capture_output=True)
    got = sorted(tarfile.open(fileobj=io.BytesIO(res.stdout)).getnames()) if res.returncode == 0 else []
    check('download: GNU tar packs files named like options', got == sorted(names), (res.stderr.decode() or str(got))[:200])
else:
    print('SKIP real tar run (needs GNU tar on a POSIX system)')

# ---------------------------------------------------------------- safety: e-stop, release and starts of motion
def new_bridge():
    br = rb.Bridge(rb.FakeRos(), None, tempfile.mkdtemp(dir=OUT), True)
    br.emit = lambda *a, **k: None
    return br


br = new_bridge()
br.h_estop({})
real_service, pressed = br._estop_service, []

# status lists every program that still runs, and Stop all looks for programs started since this bridge did
many = new_bridge()
many.runs['old'] = rb.Run('old', 'motion_shapes.py', 1, 'log', 'motion_shapes.py', 0.0, True, proc=Alive())
for i in range(11):
    many.runs['done%d' % i] = rb.Run('done%d' % i, 'x.py', 1, 'log', 'x.py', 0.0, False)
many.run_alive = lambda r: r.run_id == 'old'
listed = {r['run_id']: r['alive'] for r in many.build_status()['runs']}
check('status lists an older program that still runs', listed.get('old') is True and len(listed) == 11, str(listed))
looked = []
many.rediscover = lambda: looked.append(1)
many.stop_many = lambda targets: {r.run_id: 'int' for r in targets}
res = many.h_stop({'run_id': 'all'})
check('Stop all looks for other programs first', looked and res['stopped'] == ['old'], str(res))


def press_during_release(on):
    if not on and not pressed:
        pressed.append(1)
        br.h_estop({})
    return real_service(on)


br._estop_service = press_during_release
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('release: an e-stop pressed during it wins (STOP stays, motors off, refused)',
      msg is not None and os.path.exists(br.stop_file) and br.ros.wheels_enabled is False and br.estop_on is True, str(msg))
br = new_bridge()
br.h_estop({})
br._estop_service = lambda on: {'success': False, 'message': 'service gone'}
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('release: a failed service call keeps the STOP file and is refused',
      msg is not None and os.path.exists(br.stop_file) and br.estop_on is True, str(msg))

# a trip that the e-stop meets: the mission is interrupted, navigation goals are cancelled, release waits
br = new_bridge()
alive, kills, navs = [(4242, 'python3 delivery_mission.py')], [], []
br.trips.fake = False
br.trips.launchers = lambda: []
br.trips.missions = lambda: list(alive)
br.ros.cancel_nav_goals = lambda timeout=3.0, **kw: navs.append(timeout) or True
br.ros.wheels_enabled = False
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('release is refused while a trip mission is alive', msg is not None and 'trip' in msg
      and br.ros.wheels_enabled is False, str(msg))
br.trips.missions = lambda: None
check('release is refused when the trip cannot be checked', refuses(br.h_estop_release, {}, exc=rb.BridgeError) is not None)
br.trips.missions = lambda: list(alive)
real_kill = os.kill


def fake_kill(pid, sig):
    kills.append((pid, sig))
    del alive[:]


os.kill = fake_kill
try:
    res = br.h_estop({})
finally:
    os.kill = real_kill
check('e-stop sends one SIGINT to the running trip mission', kills == [(4242, rb.signal.SIGINT)]
      and res['steps'].get('trip', {}).get('ok') is True, str(kills) + str(res['steps'].get('trip')))
check('e-stop cancels the navigation goals', len(navs) == 1 and res['steps'].get('nav_goals', {}).get('ok') is True, str(navs))
check('release works once the mission has ended', br.h_estop_release({})['all_ok'] is True)

# the desktop: a bridge that answers is not a robot that stopped
class AnswerBridge:
    practice = False

    def __init__(self, success):
        self.success = success

    def request(self, msg, timeout):
        return {'ok': True, 'steps': {'e_stop_service': {'success': self.success}}, 'all_ok': self.success}


def desktop_estop(success, fallback_ok):
    calls = []
    app = type('S', (st.ForwardingMixin,), {'log': lambda self, *a: None, '_estop_fallback':
                                              lambda self: calls.append(1) or {'ok': fallback_ok}})()
    app.bridge = AnswerBridge(success)
    return app.estop(), calls


res, calls = desktop_estop(False, False)
check('desktop e-stop: a failed /e_stop step runs the ssh fallback and is not ok', res['ok'] is False and calls == [1]
      and res.get('error'), str(res))
res, calls = desktop_estop(False, True)
check('desktop e-stop: ok again when the ssh fallback stops the robot', res['ok'] is True and calls == [1], str(res))
res, calls = desktop_estop(True, False)
check('desktop e-stop: a confirmed stop needs no fallback', res['ok'] is True and calls == [], str(res))

# dock / undock: a goal answered too late, or after a STOP appeared, is cancelled
class LateGoal:
    accepted = True

    def __init__(self):
        self.cancels = 0

    def cancel_goal_async(self):
        self.cancels += 1


class LateFuture:
    def __init__(self, goal):
        self.goal, self.callbacks = goal, []

    def add_done_callback(self, fn):
        self.callbacks.append(fn)

    def result(self):
        return self.goal


goal = LateGoal()
future = LateFuture(goal)
client = type('C', (), {'wait_for_server': lambda self, timeout_sec=0: True,
                        'send_goal_async': lambda self, g, feedback_callback=None: future})()
real = rb.RosReal.__new__(rb.RosReal)
real._client = lambda name: (client, type('Dock', (), {'Goal': staticmethod(lambda: None)}))
real._goals, real.emit = {}, lambda *a, **k: None
msg = refuses(real.start_action, 'undock', 0.05, exc=rb.RosError)
for fn in future.callbacks:
    fn(future)
check('a goal accepted after the 5 s wait is cancelled', msg is not None and goal.cancels == 1, str(msg))

br = new_bridge()
real_start = br.ros.start_action


def stop_while_waiting(name, timeout=5.0):
    r = real_start(name, timeout)
    with open(br.stop_file, 'w'):
        pass
    return r


br.ros.start_action = stop_while_waiting
msg = refuses(br.h_undock, {'confirmed': True}, exc=rb.BridgeError)
check('undock is cancelled when STOP appears while the goal is waiting', msg is not None and br.ros.active_actions() == [], str(msg))

# moving programs: one at a time, and none that slips past an e-stop
def program_bridge():
    br = new_bridge()
    folder = os.path.join(br.home, 'robot_code')
    os.makedirs(folder, exist_ok=True)
    for n in ('drive_test.py', 'shape_square.py'):
        with open(os.path.join(folder, n), 'w') as fh:
            fh.write('import time\ntime.sleep(30)\n')
    return br


def move(name):
    return {'path': name, 'motion': True, 'confirmed': True}


def running(br):
    return [r.name for r in br.runs.values() if br.run_alive(r)]


br = program_bridge()
br.h_run(move('drive_test.py'))
msg = refuses(br.h_run, move('shape_square.py'), exc=rb.BridgeError)
check('a second moving program is refused', msg is not None and 'drive_test.py' in msg and running(br) == ['drive_test.py'], str(msg))
br.h_stop({'run_id': 'all'})

br = program_bridge()
real_popen = rb.subprocess.Popen


def popen_then_stop(*a, **k):
    proc = real_popen(*a, **k)
    with open(br.stop_file, 'w'):
        pass
    return proc


rb.subprocess.Popen = popen_then_stop
try:
    msg = refuses(br.h_run, move('drive_test.py'), exc=rb.BridgeError)
finally:
    rb.subprocess.Popen = real_popen
check('a program is stopped when STOP appears while it starts', msg is not None and running(br) == [], str(msg))
br.h_stop({'run_id': 'all'})

br = program_bridge()
real_start, during = br.ros.start_action, []


def run_during_undock(name, timeout=5.0):
    during.append(refuses(br.h_run, move('drive_test.py'), exc=rb.BridgeError))
    during.append(refuses(br.h_trip_start, {'trip': 'full', 'confirm': True}, exc=rb.BridgeError))
    return real_start(name, timeout)


br.ros.start_action = run_during_undock
br.h_undock({'confirmed': True})
check('no program or trip starts while an undock is being started',
      len(during) == 2 and None not in during and running(br) == [], str(during))
br.h_stop({'run_id': 'all'})
check('the one-program-per-shape scripts count as moving programs',
      bool(rb.re.search(rb.MOTION_REGEX, 'python3 /x/shape_square.py')) and 'shape_square.py' in st.MOTION_FILES
      and bool(rb.re.search(st.MOTION_PKILL_REGEX, 'python3 /x/shape_figure_eight.py')))

# the ssh fallback also reaches a trip mission
sent_cmd = []
real_find, real_run = st.find_exe, st.subprocess.run
real_argv = st.build_ssh_argv
st.find_exe = lambda name: 'ssh'
st.build_ssh_argv = lambda ssh, host, key, hosts, cmd, **kw: sent_cmd.append(cmd) or ['ssh']
st.subprocess.run = lambda *a, **k: type('R', (), {'returncode': 0, 'stdout': 'success=True', 'stderr': ''})()
app = type('S', (st.ForwardingMixin,), {'key_path': lambda self, create=False: 'k', 'user': lambda self: 'ubuntu'})()
app.fake, app.settings, app.known_hosts = False, {}, 'h'
app.bridge = type('B', (), {'host': 'turtlebot4', 'practice': False})()
try:
    res = app._estop_fallback()
finally:
    st.find_exe, st.subprocess.run, st.build_ssh_argv = real_find, real_run, real_argv
check('the ssh fallback interrupts a trip mission too', res['ok'] is True and bool(sent_cmd)
      and "pkill -INT -f '[d]elivery_mission[.]py'" in sent_cmd[0], str(sent_cmd)[:200])

# an e-stop during the release's trip check: the motors are never released
br = new_bridge()
br.h_estop({})
sent, real_service = [], br._estop_service
br._estop_service = lambda on: sent.append(on) or real_service(on)


def press_while_checking(getter, seconds):
    br.h_estop({})
    return True


br.trips._wait_gone = press_while_checking
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('release: an e-stop during its trip check means the motors are never released',
      msg is not None and False not in sent and os.path.exists(br.stop_file) and br.ros.wheels_enabled is False,
      str(msg) + str(sent))


# an e-stop while a trip is starting: the trip is stopped, and only a stop that was seen is called one
def trip_started_under_estop(stopped):
    br = new_bridge()

    def start(kind, confirm):
        br.h_estop({})
        br.trip_probe.mission = True
        return {'started': True}

    br.trips.start = start
    if not stopped:
        real_estop, calls = br.trips.estop, []
        br.trips.estop = lambda *a: real_estop() if not calls.append(1) and len(calls) == 1 else {'ok': False}
    return br, refuses(br.h_trip_start, {'trip': 'full', 'confirm': True}, exc=rb.BridgeError)


br, msg = trip_started_under_estop(True)
check('trip start: a trip that an e-stop overtook is stopped and refused',
      msg is not None and 'trip was stopped' in msg and br.trip_probe.mission is False, str(msg))
br, msg = trip_started_under_estop(False)
check('trip start: without a confirmed stop it says the trip may still be running',
      msg is not None and 'may still be running' in msg, str(msg))

# navigation: an unconfirmed cancel is a failure while the stack runs (or may run), and holds the release back
for running in (True, None):
    br = new_bridge()
    br.trips.stack_running = lambda running=running: running
    br.ros.cancel_nav_goals = lambda timeout=3.0, **kw: False
    res = br.h_estop({})
    msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
    check('navigation running=%s: a failed cancel fails the e-stop step and keeps the stop' % running,
          res['steps']['nav_goals']['ok'] is False and res['all_ok'] is False and msg is not None
          and os.path.exists(br.stop_file) and br.ros.wheels_enabled is False, str(res['steps']['nav_goals']) + str(msg))
br = new_bridge()
br.trips.stack_running = lambda: False
br.ros.cancel_nav_goals = lambda timeout=3.0, nav=True: not nav      # no navigation server, the base answers
res = br.h_estop({})
check('navigation stopped: no cancel answer is no failure', res['steps']['nav_goals']['ok'] is None
      and br.h_estop_release({})['all_ok'] is True, str(res['steps']['nav_goals']))
br.h_estop({})
br.ros.cancel_nav_goals = lambda timeout=3.0, nav=True: False       # the base does not answer either
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('navigation stopped: release still waits for the base goals to be cancelled',
      msg is not None and os.path.exists(br.stop_file) and br.ros.wheels_enabled is False, str(msg))

# a program that cannot be killed: the e-stop says so and the release waits for it
br = program_bridge()
br.h_run(move('drive_test.py'))
real_stop_many = br.stop_many
br.stop_many = lambda runs: {r.run_id: 'SIGKILL_failed' for r in runs}
res = br.h_estop({})
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('a program that survives the e-stop fails its step and blocks the release',
      res['steps']['programs']['ok'] is False and msg is not None and 'pkill' in msg and os.path.exists(br.stop_file),
      str(res['steps']['programs']) + str(msg))
br.stop_many = real_stop_many
br.h_stop({'run_id': 'all'})
check('release works once that program has ended', br.h_estop_release({})['all_ok'] is True)

# a moving program from before the bridge restarted: the new bridge has no e-stop record of it
br = program_bridge()
br.h_run(move('drive_test.py'))
with open(br.stop_file, 'w') as fh:
    fh.write('stop\n')
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('release is refused while a moving program is alive that no e-stop listed',
      msg is not None and 'drive_test.py' in msg and os.path.exists(br.stop_file) and any(br.run_alive(r) for r in br.runs.values()), str(msg))
br.h_stop({'run_id': 'all'})
check('release works after it is stopped', br.h_estop_release({})['all_ok'] is True)

br = new_bridge()
br.fake = False
real_which, real_cmd = rb.shutil.which, rb.run_cmd
br._motion_pids = lambda: None          # pgrep and pkill fail or time out
rb.shutil.which, rb.run_cmd = lambda name: name, lambda *a, **k: None
try:
    res = br._estop_programs()
finally:
    rb.shutil.which, rb.run_cmd = real_which, real_cmd
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('a failed pkill fails the programs step and blocks the release', res['ok'] is False and msg is not None, str(res) + str(msg))

# dock / undock: a cancel the robot does not answer is not a cancel
silent = type('G', (), {'cancel_goal_async': lambda self: type('F', (), {'add_done_callback': lambda s, fn: None})()})()
real = rb.RosReal.__new__(rb.RosReal)
real._goals = {'dock': silent}
check('cancel_action is False when the robot does not answer', real.cancel_action('dock', 0.05) is False)

# a release sent while an e-stop from another window is still running must not win
br = new_bridge()
inside, go = threading.Event(), threading.Event()
real_zero = br._estop_zero


def slow_zero():
    inside.set()
    go.wait(5)
    return real_zero()


br._estop_zero = slow_zero
pressing = threading.Thread(target=br.h_estop, args=({},), daemon=True)
pressing.start()
inside.wait(5)
msg = refuses(br.h_estop_release, {}, exc=rb.BridgeError)
check('release is refused while an e-stop is still being applied', msg is not None and 'still being applied' in msg, str(msg))
go.set()
pressing.join(10)
check('release works once the e-stop has finished', br.h_estop_release({})['all_ok'] is True)


class Answer:
    def __init__(self, code):
        self.code = code

    def add_done_callback(self, fn):
        fn(self)

    def result(self):
        return type('R', (), {'return_code': self.code})()


real._goals = {'dock': type('G', (), {'cancel_goal_async': lambda self: Answer(1)})()}
check('cancel_action is False when the robot refuses', real.cancel_action('dock', 0.05) is False)


# every motion goal is cancelled, not only dock and navigation; a missing required server or a refusal is not success
def goal_cancel(missing=(), refused=(), nav=True):
    asked = []

    class Client:
        def __init__(self, name):
            self.name = name

        def service_is_ready(self):
            return self.name not in missing

        def call_async(self, req):
            asked.append(self.name)
            return Answer(1 if self.name in refused else 0)

    ros = rb.RosReal.__new__(rb.RosReal)
    ros._cancel = {}
    ros.node = type('N', (), {'create_client': lambda self, t, service: Client(service.split('/')[1])})()
    return ros.cancel_nav_goals(0.05, nav=nav), asked


had = {n: sys.modules.get(n) for n in ('action_msgs', 'action_msgs.srv')}
srv = types.ModuleType('action_msgs.srv')
srv.CancelGoal = type('CancelGoal', (), {'Request': object})
sys.modules['action_msgs'], sys.modules['action_msgs.srv'] = types.ModuleType('action_msgs'), srv
try:
    ok, asked = goal_cancel()
    check('release cancels the base motion goals too', ok is True and
          {'dock', 'undock', 'rotate_angle', 'drive_distance', 'drive_arc', 'wall_follow', 'navigate_through_poses'} <= set(asked), str(asked))
    ok, asked = goal_cancel(nav=False)
    check('without navigation only the base goals are asked for', ok is True and 'navigate_through_poses' not in asked
          and 'undock' in asked, str(asked))
    check('a missing undock server is not success', goal_cancel(missing=('undock',))[0] is False)
    check('a motion action the robot does not have is skipped', goal_cancel(missing=('wall_follow',))[0] is True)
    check('a refused cancel is not success', goal_cancel(refused=('rotate_angle',))[0] is False)
    examples = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'examples')
    wrappers = sorted(n for n in os.listdir(examples) if n.startswith('shape_') and n.endswith('.py'))
    unseen = []
    for n in wrappers:
        with open(os.path.join(examples, n), encoding='utf-8') as f:
            if not rb.detect_moves(f.read(), '.py'):
                unseen.append(n)
    check('every shape program is seen as moving the robot', len(wrappers) >= 10 and not unseen, str(unseen))
    ok, asked = goal_cancel()
    check('the waypoint follower is cancelled before the goal it is driving',
          asked.index('follow_waypoints') < asked.index('navigate_to_pose'), str(asked))
    check('a navigation that does not answer for its goal is not success',
          goal_cancel(missing=('navigate_to_pose',))[0] is False)
    check('a robot without the waypoint follower is fine', goal_cancel(missing=('follow_waypoints',))[0] is True)
finally:
    for n, m in had.items():
        if m is None:
            sys.modules.pop(n, None)
        else:
            sys.modules[n] = m
br = new_bridge()
br.ros.active_actions, br.ros.cancel_all_actions = lambda: ['dock'], lambda: []
check('e-stop: a dock goal that is not cancelled fails its step', br._estop_cancel()['ok'] is False)

real_sub = rb.subprocess.run
answers = []
for code in (1, 2):
    rb.subprocess.run = lambda *a, code=code, **k: type('R', (), {'returncode': code, 'stdout': ''})()
    try:
        answers.append(rb.run_cmd(['pgrep', '-f', 'x']))
    finally:
        rb.subprocess.run = real_sub
check('pgrep with no match is an answer, a failed pgrep is not', answers == ['', None], str(answers))

shutil.rmtree(OUT, ignore_errors=True)
print('\n%s' % ('ALL PASSED' if not fails else '%d FAILED' % fails))
sys.exit(fails)
