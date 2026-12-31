"""Offline tests of "set robot position" in TurtleBot Studio (bridge command relocate: AMCL's /initialpose) and of the
refusal of commands that reach the robot late (relocate, estop_release, teleop_arm on).

No robot and no ROS. Part A checks the pure rules, part B drives the bridge in process with a simulated robot, part C
drives the real ROS code with stand-ins for rclpy, part D the late commands on both ends.
Usage: python test_studio_relocate.py     (prints PASS/FAIL, exit code = number of failures)
"""
import importlib.util
import math
import os
import shutil
import sys
import tempfile
import threading
import time
import types

sys.dont_write_bytecode = True
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO_DIR = os.path.normpath(os.path.join(HERE, '..', '..', 'tools', 'studio'))
OUT = tempfile.mkdtemp(prefix='tb4_studio_relocate_')
fails = 0
NOT_SET = 'Position not set: '


def check(name, cond, info=''):
    global fails
    print((('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else '')).encode('ascii', 'replace').decode(), flush=True)
    if not cond:
        fails += 1


def load(module, filename):
    spec = importlib.util.spec_from_file_location(module, os.path.join(STUDIO_DIR, filename))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


mod = load('relocate_bridge', 'robot_bridge.py')


# ---------------------------------------------------------------- A. pure rules
def grid_of(width, height, resolution, origin, free=()):
    cells = bytearray(b'\xff' * (width * height))
    for col, row in free:
        cells[row * width + col] = 0
    return {'seq': 1, 'width': width, 'height': height, 'resolution': resolution, 'origin': origin, 'cells': bytes(cells),
            'age_s': 0.1}


def cell(x, y, g):
    return mod.map_point_cell(x, y, g['width'], g['height'], g['resolution'], g['origin'], g['cells'])


g = grid_of(4, 2, 0.5, (1.0, 2.0, 0.0), free=[(3, 1)])
check('cell: a point in a free cell reads 0', cell(2.75, 2.75, g) == 0, str(cell(2.75, 2.75, g)))
check('cell: an unknown cell is not free', cell(1.25, 2.25, g) == 255)
check('cell: outside the grid is None, just below the origin too (floor, not truncation)',
      cell(0.99, 2.25, g) is None and cell(1.25, 1.99, g) is None and cell(3.01, 2.25, g) is None and cell(1.25, 3.01, g) is None)
turned = grid_of(4, 2, 0.5, (1.0, 2.0, math.pi / 2), free=[(3, 1)])
# turned by +90 deg: the grid's columns run up the map's y axis, its rows toward negative x
check('cell: the origin yaw is respected', cell(0.25, 3.75, turned) == 0, str(cell(0.25, 3.75, turned)))
check('cell: where the unturned grid had it, the turned one is outside', cell(2.75, 2.75, turned) is None)
signed = {'width': 2, 'height': 1, 'resolution': 1.0, 'origin': (0.0, 0.0, 0.0), 'cells': memoryview(bytearray([255, 100])).cast('b')}
check('cell: the signed values of a real /map (-1 unknown, 100 wall) are not free',
      cell(0.5, 0.5, signed) == -1 and cell(1.5, 0.5, signed) == 100)

target = (1.0, 2.0, 3.1)
check('confirm: a later estimate near the point', mod.amcl_confirms((1.2, 2.2, -3.1), 100.0, 100.0, target))
check('confirm: an estimate stamped before the request does not count', not mod.amcl_confirms(target, 90.0, 100.0, target))
check('confirm: an estimate somewhere else does not count', not mod.amcl_confirms((3.0, 2.0, 3.1), 100.0, 100.0, target))
check('confirm: an estimate facing another way does not count', not mod.amcl_confirms((1.0, 2.0, 1.0), 100.0, 100.0, target))


# ---------------------------------------------------------------- B. the bridge with a simulated robot
class Writer:
    def __init__(self):
        self.events = []

    def emit(self, obj, droppable=False, key=None):
        self.events.append(obj)


def new_bridge(mapped=True):
    """A bridge with navigation "running" (the fake always says so) and, mapped, a live /map of the fake room."""
    home = tempfile.mkdtemp(prefix='home_', dir=OUT)
    br = mod.Bridge(mod.FakeRos(), Writer(), home, True)
    br.ros.emit = br.emit
    if mapped:
        br.ros.map_grid.reveal_all()
    br.published = []
    real = br.ros.send_initial_pose

    def send(x, y, yaw):
        br.published.append((x, y, yaw))
        return real(x, y, yaw)

    br.ros.send_initial_pose = send
    return br


def ask(br, cmd='relocate', **kw):
    br.writer.events = []
    br.handle(dict(kw, id=7, cmd=cmd))
    return [e for e in br.writer.events if e.get('ev') == 'reply'][0]


def move(br, **kw):
    return ask(br, **dict({'x': 0.0, 'y': 0.0, 'yaw': 0.0, 'confirm': True}, **kw))


def refused(name, br, has='', **kw):
    r = move(br, **kw)
    check('refused: ' + name, r['ok'] is False and r['error'].startswith(NOT_SET) and has in r['error']
          and br.published == [], str(r)[:200])
    return r


# the two that matter most: a live navigation goal, and a point that is not on free floor
br = new_bridge()
br.ros.cancel_nav_goals = lambda *a, **k: False
refused('a navigation goal that cannot be cancelled', br, 'navigation')
br.trips.nav_unconfirmed = True
refused('... also while a stopped trip left its goal unconfirmed', br)
check('the unconfirmed goal is remembered', br.trips.nav_unconfirmed is True)
order = []
br.ros.cancel_nav_goals = lambda *a, **k: order.append('cancel') or True
send = br.ros.send_initial_pose
br.ros.send_initial_pose = lambda *a: order.append('publish') or send(*a)
r = move(br)
check('goals are cancelled before the position is published', r['ok'] and order == ['cancel', 'publish'], str((r, order)))
check('a confirmed cancel clears the unconfirmed goal', br.trips.nav_unconfirmed is False)

br = new_bridge()
refused('a point inside the box (not free)', br, 'free', x=1.2, y=0.5)
refused('a point on unknown ground', br, 'free', x=-3.8, y=-2.8)
refused('a point outside the map', br, 'free', x=40.0, y=0.0)
br = new_bridge(mapped=False)
refused('no live map', br, 'open the map first')

br = new_bridge()
for name, kw in (('confirm missing', {'confirm': None}), ('confirm is a word', {'confirm': 'yes'}),
                 ('confirm is 1', {'confirm': 1})):
    refused(name, br, 'confirm', **kw)
for name, kw in (('x is a bool', {'x': True}), ('y is text', {'y': '1'}), ('yaw is missing', {'yaw': None}),
                 ('x is not a number', {'x': float('nan')}), ('yaw is infinite', {'yaw': float('inf')}),
                 ('x is too large to be a number', {'x': 10 ** 400})):
    refused(name, br, **kw)

br = new_bridge()
br.ros.available, br.ros.error = False, 'no rclpy'
refused('ROS unavailable', br, 'ROS not available')
br = new_bridge()
br.routes.probe.mission = True
refused('a trip is running', br, 'trip')
br = new_bridge()
br.trips.blockers = lambda: [(9, 'studio-trip-launcher')]
refused('a start is waiting', br, 'trip')
br = new_bridge()
br.trips.blockers = lambda: None
refused('cannot tell whether a trip runs', br, 'tell')
br = new_bridge()
br.ros.goals['undock'] = True
refused('the robot is undocking', br, 'undock')
br = new_bridge()
br.moving_now = lambda: 'drive_test.py'
refused('a motion program is running', br, 'drive_test.py')
br = new_bridge()
br.trips.mapping_running = lambda: True
refused('mapping is running', br, 'apping')
br = new_bridge()
br.trips.mapping_running = lambda: None
refused('cannot tell whether mapping runs', br, 'apping')
br = new_bridge()
br.mapping.state = 'starting'
refused('mapping is starting', br, 'apping')
br = new_bridge()
br.trips.stack_running = lambda: False
refused('navigation is not running', br, 'navigation')
br = new_bridge()
br.trips.stack_running = lambda: None
refused('cannot tell whether navigation runs', br, 'tell')
br = new_bridge()
br.ros.amcl_listening = lambda *a: False
refused('AMCL is not listening', br, 'AMCL')
br = new_bridge()
br.ros.amcl_listening = lambda *a: setattr(br, 'estop_gen', br.estop_gen + 1) or True
refused('the e-stop was pressed while waiting for AMCL', br, 'E-stop')
br = new_bridge()
br.ros.cancel_nav_goals = lambda *a, **k: setattr(br, 'estop_gen', br.estop_gen + 1) or True
refused('the e-stop was pressed while cancelling', br, 'E-stop')
br = new_bridge()
answers = [[], [(9, 'mission')]]            # the front-panel menu starts a trip while the checks run
br.trips.blockers = lambda: answers.pop(0)
refused('a trip appeared while the checks ran', br, 'trip')
br = new_bridge()
answers = [[], None]
br.trips.blockers = lambda: answers.pop(0)
refused('the second look for a trip cannot tell', br, 'tell')
br = new_bridge()
br.motion_lock.acquire()
refused('something else is being started', br, 'being started')
br.motion_lock.release()
br = new_bridge()


def broken():
    raise OSError('boom')


br.ros.map_data = broken
refused('an unexpected failure before the publish', br, 'boom')
br = new_bridge()
br.ros.send_initial_pose = lambda *a: broken()
refused('the publish itself fails', br, 'boom')
br = new_bridge()
br.practice = True
refused('practice mode', br, 'practice')

br = new_bridge()
seen = []
br.ros.send_initial_pose = lambda *a: seen.append(br.motion_lock.locked()) or 'mark'
br.ros.wait_amcl = lambda *a, **k: False
r = move(br)
check('the motion lock is held while publishing and freed after', seen == [True] and not br.motion_lock.locked(), str((seen, r)))
check('not confirmed: sent, confirmed false, and the message says so',
      r['ok'] and r['sent'] is True and r['confirmed'] is False and 'not confirmed' in r['message'], str(r))
br.ros.wait_amcl = lambda *a, **k: broken()
r = move(br)
check('a failure after the publish never says "not set"', r['ok'] and r['sent'] is True and r['confirmed'] is False, str(r))

br = new_bridge()
check('fake: the pose source is slam until a position is set', br.ros.map_pose()['source'] == 'slam')
ask(br, 'teleop_arm', on=True)      # docked: refused, so arm directly
br.tele['armed'] = True
r = move(br, x=-1.0, y=1.0, yaw=1.5)
check('fake: success', r['ok'] and r['sent'] is True and r['confirmed'] is True and isinstance(r['message'], str), str(r))
check('manual driving was disarmed', br.tele['armed'] is False)
p = br.ros.map_pose()
check('fake: the estimate moved, source amcl', p['source'] == 'amcl' and abs(p['x'] + 1.0) < 0.01 and abs(p['y'] - 1.0) < 0.01
      and abs(p['yaw'] - 1.5) < 0.01, str(p))
q = br.ros.pose_data()
check('fake: the simulated robot itself did not move', q['x'] == 0.0 and q['y'] == 0.0)
check('relocating published no motion', all(v == 0.0 and w == 0.0 for _, v, w in br.ros.cmd_log), str(list(br.ros.cmd_log)))
check('fake: no dock or undock goal was started', br.ros.active_actions() == [])
r = move(br, x=-1.0, y=1.0, yaw=7.0)
check('yaw is brought into -pi..pi', r['ok'] and abs(br.published[-1][2] - (7.0 - 2 * math.pi)) < 1e-9, str(br.published[-1]))
br._map_reset()
check('map_reset forgets the estimate', br.ros.map_pose()['source'] == 'slam' and br.ros.map_pose()['x'] == 0.0)


# ---------------------------------------------------------------- C. the real ROS code, with stand-ins
def quat(yaw):
    return types.SimpleNamespace(x=0.0, y=0.0, z=math.sin(yaw / 2), w=math.cos(yaw / 2))


def pose_msg(x, y, yaw, stamp):
    return types.SimpleNamespace(
        header=types.SimpleNamespace(stamp=types.SimpleNamespace(sec=int(stamp), nanosec=int((stamp % 1) * 1e9))),
        pose=types.SimpleNamespace(pose=types.SimpleNamespace(position=types.SimpleNamespace(x=x, y=y), orientation=quat(yaw))))


class Msg:
    """geometry_msgs/PoseWithCovarianceStamped, as far as the bridge fills it."""

    def __init__(self):
        ns = types.SimpleNamespace
        self.header = ns(frame_id='', stamp=None)
        self.pose = ns(pose=ns(position=ns(x=0.0, y=0.0, z=0.0), orientation=ns(x=0.0, y=0.0, z=0.0, w=1.0)), covariance=None)


class Pub:
    def __init__(self, listeners=1):
        self.listeners, self.sent = listeners, []

    def get_subscription_count(self):
        return self.listeners

    def publish(self, m):
        self.sent.append(m)


NOW = 5000.0


def real_ros():
    ros = mod.RosReal()
    ros.available = True
    ros.M = {'PoseWithCovarianceStamped': Msg}
    now = types.SimpleNamespace(to_msg=lambda: types.SimpleNamespace(sec=int(NOW), nanosec=0))
    ros.node = types.SimpleNamespace(get_clock=lambda: types.SimpleNamespace(now=lambda: now))
    ros.pub_initpose = Pub()
    ros._map_subs = True
    ros.odom = {'x': 0.0, 'y': 0.0, 'yaw': 0.0, 'age_s': 0.1}
    ros.pose_data = lambda: dict(ros.odom)
    return ros


ros = real_ros()
ros._cb_amcl_pose(pose_msg(1.0, 2.0, 0.5, NOW - 60))        # the latched sample from long ago
mark = ros.send_initial_pose(1.0, 2.0, 0.5)
check('real: an estimate from before the publish does not confirm', ros.wait_amcl(mark, 1.0, 2.0, 0.5, timeout=0.1) is False)
ros._cb_amcl_pose(pose_msg(1.0, 2.0, 0.5, NOW - 60))        # a latched sample delivered late
check('real: a stale latched sample that arrives after the publish does not confirm either',
      ros.wait_amcl(mark, 1.0, 2.0, 0.5, timeout=0.1) is False)
late = threading.Timer(0.1, ros._cb_amcl_pose, (pose_msg(1.1, 2.0, 0.5, NOW + 0.1),))
late.start()
check('real: a fresh estimate near the point confirms', ros.wait_amcl(mark, 1.0, 2.0, 0.5, timeout=2.0) is True)
late.join()

m = ros.pub_initpose.sent[0]
cov = m.pose.covariance
check('real: /initialpose in the map frame, stamped now, with RViz covariance',
      m.header.frame_id == 'map' and m.header.stamp.sec == int(NOW) and len(cov) == 36
      and (cov[0], cov[7], cov[35]) == (0.25, 0.25, 0.068) and len([v for v in cov if v]) == 3
      and (m.pose.pose.position.x, m.pose.pose.position.y) == (1.0, 2.0)
      and abs(m.pose.pose.orientation.z - math.sin(0.25)) < 1e-9 and abs(m.pose.pose.orientation.w - math.cos(0.25)) < 1e-9,
      str(vars(m.header)))

ros = real_ros()
check('real: a subscriber means AMCL can hear', ros.amcl_listening(0.1) is True)
ros.pub_initpose.listeners = 0
check('real: no subscriber, not listening', ros.amcl_listening(0.1) is False)
ros.pub_initpose.listeners = 1
ros._own_subs['/initialpose'] += 1          # a topic watch of Studio itself
check('real: Studio watching /initialpose does not count as AMCL', ros.amcl_listening(0.1) is False)

ros = real_ros()
ros.odom = {'x': 1.0, 'y': 0.0, 'yaw': 0.0, 'age_s': 0.1}
check('real: odometry alone is labelled odom', ros.map_pose()['source'] == 'odom')
ros._cb_slam_pose(pose_msg(5.0, 5.0, 0.0, NOW))
check('real: the slam pose is used', ros.map_pose()['source'] == 'slam' and ros.map_pose()['x'] == 5.0)
time.sleep(0.05)
ros._cb_amcl_pose(pose_msg(7.0, 7.0, 0.0, NOW))
ros.odom = {'x': 1.5, 'y': 0.0, 'yaw': 0.0, 'age_s': 0.1}
p = ros.map_pose()
check('real: a newer AMCL pose wins and odometry moves it on', p['source'] == 'amcl' and abs(p['x'] - 7.5) < 1e-9, str(p))
time.sleep(0.05)
ros._cb_slam_pose(pose_msg(9.0, 9.0, 0.0, NOW))
check('real: a newer slam pose wins over an older AMCL one', ros.map_pose()['source'] == 'slam' and ros.map_pose()['x'] == 9.0)
time.sleep(0.05)
ros._cb_amcl_pose(pose_msg(3.0, 3.0, 0.0, NOW))
ros.odom['age_s'] = 1.5                      # the base pauses /odom for up to 2 s
time.sleep(0.05)
ros._cb_amcl_pose(pose_msg(4.0, 4.0, 0.0, NOW))
ros.odom['age_s'] = 0.1
check('real: an estimate that arrives during an odometry pause is still drawn', ros.map_pose()['x'] == 4.0, str(ros.map_pose()))
ros.odom['age_s'] = 9.0
ros._cb_amcl_pose(pose_msg(6.0, 6.0, 0.0, NOW))
ros.odom['age_s'] = 0.1
p = ros.map_pose()
check('real: one that arrives without odometry does not turn the drawing into raw odometry',
      p['source'] == 'amcl' and p['x'] == 4.0, str(p))
ros.map_reset()
check('real: map_reset forgets both', ros._slam is None and ros._amcl is None and ros.map_pose()['source'] == 'odom')

# the subscriptions and the publisher that go with the map
made = {'subs': [], 'pubs': []}
ns = types.SimpleNamespace
stubs = {'geometry_msgs': types.ModuleType('geometry_msgs'), 'geometry_msgs.msg': types.ModuleType('geometry_msgs.msg'),
         'nav_msgs': types.ModuleType('nav_msgs'), 'nav_msgs.msg': types.ModuleType('nav_msgs.msg'),
         'rclpy': types.ModuleType('rclpy'), 'rclpy.qos': types.ModuleType('rclpy.qos')}
stubs['geometry_msgs.msg'].PoseWithCovarianceStamped = Msg
stubs['nav_msgs.msg'].OccupancyGrid = object
stubs['rclpy.qos'].QoSProfile = lambda **kw: kw
stubs['rclpy.qos'].DurabilityPolicy = ns(TRANSIENT_LOCAL='transient_local')
stubs['rclpy.qos'].ReliabilityPolicy = ns(RELIABLE='reliable')
stubs['rclpy.qos'].HistoryPolicy = ns(KEEP_LAST='keep_last')
had = {n: sys.modules.get(n) for n in stubs}
sys.modules.update(stubs)
try:
    ros = mod.RosReal()
    ros.available, ros.M = True, {}
    ros.node = ns(create_subscription=lambda cls, topic, cb, qos, raw=False: made['subs'].append((topic, qos)),
                  create_publisher=lambda cls, topic, qos: made['pubs'].append((topic, qos)) or Pub())
    ros.ensure_map_subs()
finally:
    for n, v in had.items():
        if v is None:
            sys.modules.pop(n, None)
        else:
            sys.modules[n] = v
subs = dict(made['subs'])
amcl_qos = subs.get('/amcl_pose') or {}
check('real: /amcl_pose is subscribed latched, reliable, depth 1',
      amcl_qos == {'depth': 1, 'history': 'keep_last', 'reliability': 'reliable', 'durability': 'transient_local'}, str(made['subs']))
check('real: /initialpose is published, not latched', made['pubs'] == [('/initialpose', 10)], str(made['pubs']))
check('real: its own publisher and subscription are not counted in the topic list',
      ros._own_pubs['/initialpose'] == 1 and ros._own_subs['/amcl_pose'] == 1)


# ---------------------------------------------------------------- D. commands that arrive late
def old():
    return time.monotonic() - 60


br = new_bridge()
r = move(br, as_of=old())
check('late relocate: position not set', not r['ok'] and r['error'].startswith(NOT_SET) and 'too long' in r['error']
      and br.published == [], str(r))
check('a relocate in time is sent', move(br, as_of=time.monotonic())['ok'] is True)

br = new_bridge()
ask(br, 'estop')
time.sleep(0.05)
r = ask(br, 'estop_release', as_of=old())
check('late release: the e-stop is not released', not r['ok'] and r['error'].startswith('E-stop NOT released: ')
      and 'too long' in r['error'] and os.path.exists(br.stop_file), str(r))
asked = time.monotonic()
time.sleep(0.05)
ask(br, 'estop')                            # pressed after the release was asked for: its ping was still on the way
r = ask(br, 'estop_release', as_of=asked)
check('a release that an e-stop overtook is refused', not r['ok'] and r['error'].startswith('E-stop NOT released: ')
      and 'pressed' in r['error'] and os.path.exists(br.stop_file), str(r))
time.sleep(0.05)
r = ask(br, 'estop_release', as_of=time.monotonic())
check('a release asked for after the last e-stop works', r['ok'] is True and not os.path.exists(br.stop_file), str(r))

# pressed before the release was asked for, but still being applied then: the release lands after it has finished
br = new_bridge()
inside, go = threading.Event(), threading.Event()
real_zero = br._estop_zero
br._estop_zero = lambda: inside.set() or go.wait(5) and real_zero()
pressing = threading.Thread(target=br.h_estop, args=({},), daemon=True)
pressing.start()
inside.wait(5)
time.sleep(0.05)
asked = time.monotonic()                    # the other window's ping is answered now
time.sleep(0.05)
go.set()
pressing.join(10)
r = ask(br, 'estop_release', as_of=asked)
check('a release asked for while an e-stop was still being applied is refused',
      not r['ok'] and r['error'].startswith('E-stop NOT released: ') and os.path.exists(br.stop_file), str(r))

br = new_bridge()
br.ros.docked = False
r = ask(br, 'teleop_arm', on=True, as_of=old())
check('late arm: driving is not armed', not r['ok'] and r['error'].startswith('Driving was not armed: ')
      and br.tele['armed'] is False, str(r))
asked = time.monotonic()
time.sleep(0.05)
r = ask(br, 'teleop_arm', on=False, as_of=old())
check('a disarm is never refused as late', r['ok'] is True, str(r))
r = ask(br, 'teleop_arm', on=True, as_of=asked)
check('an arm that a disarm overtook is refused', not r['ok'] and r['error'].startswith('Driving was not armed: ')
      and br.tele['armed'] is False, str(r))
time.sleep(0.05)
r = ask(br, 'teleop_arm', on=True, as_of=time.monotonic())
check('a later arm works', r['ok'] is True and br.tele['armed'] is True, str(r))

br = new_bridge()
for name, kw in (('estop', {}), ('stop', {'run_id': 'all'}), ('trip_stop', {}), ('mapping_stop', {})):
    r = ask(br, name, as_of=old(), **kw)
    check('%s is never refused as late' % name, 'too long' not in str(r.get('error', '')), str(r)[:200])
r = ask(br, 'trip_start', trip='full', confirm=True, as_of=old())
check('late trip start says "Not started." (the page looks for it)', not r['ok'] and r['error'].startswith('Not started. '), str(r))

st = load('relocate_studio', 'studio.py')


class App:
    bus = types.SimpleNamespace(publish=lambda ev: None)

    def conn(self, *a, **k):
        pass

    def log(self, *a):
        pass


def link_with(answer_ping=True, answer=False):
    link = st.Bridge(App())
    link.connected = True
    link.sent = []

    def _send(msg, wait=None):
        link.sent.append(msg)
        if (answer_ping and msg['cmd'] == 'ping') or answer:
            slot = link.pending.pop(msg['id'])
            slot[1].append({'ok': True, 'at': 123.5})
            slot[0].set()

    link._send = _send
    return link


def said(link, cmd, timeout=0.05):
    try:
        link.request(cmd, timeout)
    except st.BridgeError as e:
        return str(e)
    return ''


for cmd in ({'cmd': 'relocate', 'x': 1, 'y': 2, 'yaw': 0, 'confirm': True}, {'cmd': 'estop_release'},
            {'cmd': 'teleop_arm', 'on': True}):
    link = link_with(answer=True)
    link.request(cmd, 1)
    check('%s asks the robot for its time first and carries it' % cmd['cmd'],
          [m['cmd'] for m in link.sent] == ['ping', cmd['cmd']] and link.sent[1].get('as_of') == 123.5, str(link.sent))
for cmd in ({'cmd': 'estop'}, {'cmd': 'stop', 'run_id': 'all'}, {'cmd': 'trip_stop'}, {'cmd': 'teleop_arm', 'on': False},
            {'cmd': 'teleop_arm'}, {'cmd': 'teleop_arm', 'on': 'yes'}, {'cmd': 'cancel_action', 'name': 'dock'},
            {'cmd': 'mapping_stop'}, {'cmd': 'shutdown'}):
    link = link_with(answer=True)
    link.request(cmd, 1)
    check('%s: no ping, no as_of' % ' '.join('%s' % v for v in cmd.values()),
          [m['cmd'] for m in link.sent] == [cmd['cmd']] and 'as_of' not in link.sent[0], str(link.sent))

for cmd, start in (({'cmd': 'relocate'}, NOT_SET), ({'cmd': 'estop_release'}, 'E-stop NOT released: '),
                   ({'cmd': 'teleop_arm', 'on': True}, 'Driving was not armed: '), ({'cmd': 'undock'}, 'not started: ')):
    link = link_with(answer_ping=False)
    st_said = None
    real_request = link.request
    link.request = lambda c, t=15.0, real=real_request: real(c, 0.05 if c['cmd'] == 'ping' else t)
    st_said = said(link, cmd)
    check('%s: without the robot time nothing is sent and the refusal says so' % cmd['cmd'],
          st_said.startswith(start) and [m['cmd'] for m in link.sent] == ['ping'], st_said)

s = said(link_with(), {'cmd': 'relocate'})
check('a relocate with no answer does not claim it was not set', 'timeout' in s and not s.startswith(NOT_SET)
      and 'may' in s, s)
s = said(link_with(), {'cmd': 'estop_release'})
check('a release with no answer says it may have been released', 'timeout' in s and 'may' in s and 'NOT' not in s, s)
link = st.Bridge(App())
check('relocate without a connection: position not set', said(link, {'cmd': 'relocate'}).startswith(NOT_SET))
check('relocate has a long enough timeout', st.SLOW_COMMANDS.get('relocate', 15) >= 30)

# things that could still drive: a program started from a terminal, a moving robot, an arm that slips in
real_which = shutil.which
shutil.which = lambda name, *a, **k: '/usr/bin/pgrep' if name == 'pgrep' else real_which(name, *a, **k)
try:
    for pids, has in ((['12'], 'motion program'), (None, 'cannot tell')):
        br = new_bridge()
        br.fake = False
        br._motion_pids = lambda pids=pids: pids
        refused('a program started outside Studio (%r)' % (pids,), br, has)
finally:
    shutil.which = real_which
br = new_bridge()
br.ros.pose_data = lambda: {'x': 0.0, 'y': 0.0, 'yaw': 0.0, 'vx': 0.1, 'wz': 0.0, 'age_s': 0.1, 'seq': 1}
refused('the robot is moving', br, 'moving')

br = new_bridge()
seen = []
br.ros.wait_amcl = lambda *a, **k: seen.append(ask(br, 'teleop_arm', on=True)) or True
move(br)
check('driving cannot be armed while the position is being set',
      seen and not seen[0]['ok'] and seen[0]['error'].startswith('Driving was not armed: ') and not br.tele['armed'],
      str(seen))

for label, during in (('a disarm', lambda b: b.h_teleop_arm({'on': False})),
                      ('an e-stop', lambda b: setattr(b, 'estop_gen', b.estop_gen + 1))):
    br = new_bridge()
    br.teleop_refusal = lambda deep=False, br=br, during=during: time.sleep(0.05) or during(br) and None
    r = ask(br, 'teleop_arm', on=True)
    check('%s during the arming checks wins' % label, not r['ok'] and not br.tele['armed'], str(r))

shutil.rmtree(OUT, ignore_errors=True)
print(f'\n{"ALL PASSED" if not fails else str(fails) + " FAILED"}')
sys.exit(fails)
