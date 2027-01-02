"""Offline tests of the stop handling in delivery/robot/motion_probe.py (which moves the robot). No robot and no ROS:
the action client, the goal and the clock are stand-ins. Usage: python test_delivery_probe.py
"""
import os
import signal
import sys
import types

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROBOT = os.path.normpath(os.path.join(HERE, '..', '..', 'delivery', 'robot'))
sys.path.insert(0, ROBOT)
import motion_probe as mp  # noqa: E402  (ROS is imported inside main)

fails = 0
count = 0


def check(name, cond, info=''):
    global fails, count
    count += 1
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else ''))
    if not cond:
        fails += 1


class Clock:
    t = 0.0

    def __call__(self):
        return self.t

    def spin(self, seconds):
        self.t += seconds


class Future:
    """Done once the clock reaches `at`."""

    def __init__(self, clock, at, value=None):
        self.clock, self.at, self.value = clock, at, value

    def done(self):
        return self.clock.t >= self.at

    def result(self):
        return self.value


class Server:
    """One action server: it answers the goal at `taken` s; the goal ends by itself at `ends` s."""

    def __init__(self, clock, taken=1.0, ends=1e9, accepted=True, obeys=True):
        self.clock, self.obeys, self.asked = clock, obeys, []
        self.result = Future(clock, ends, 'the result')
        self.handle = types.SimpleNamespace(accepted=accepted, get_result_async=lambda: self.result,
                                            cancel_goal_async=self._cancel)
        self.sent = Future(clock, taken, self.handle)

    def _cancel(self):
        self.asked.append('cancel')
        if self.obeys:
            self.result.at = self.clock.t + 0.5

    def send_goal_async(self, goal):
        return self.sent


def go(timeout=60.0, stop_at=None, **kw):
    clock, said = Clock(), []
    server = Server(clock, **kw)
    stop = (lambda: 'SIGINT' if stop_at is not None and clock.t >= stop_at else None)
    try:
        out = mp.run_goal('drive', server, lambda: server.asked.append('all'), None, timeout, clock.spin, said.append,
                          stop, clock)
    except mp.Stopped as e:
        out = f'stopped {e}'
    return out, server, said, clock


out, server, said, clock = go(ends=5.0)
check('a goal that ends by itself returns its result and is not cancelled', out == 'the result' and server.asked == [])
out, server, said, clock = go(stop_at=3.0)
check('a stop request cancels the running goal and waits for its end',
      out == 'stopped SIGINT' and server.asked == ['cancel'] and server.result.done(), f'{out} {server.asked}')
out, server, said, clock = go(timeout=10.0)
check('a goal without a result in time is cancelled and waited for',
      out is None and server.asked == ['cancel'] and server.result.done(), f'{out} {server.asked}')
out, server, said, clock = go(taken=25.0)
check('a goal answered late is cancelled, not reported as refused',
      out is None and server.asked == ['cancel'] and not any('refused' in s for s in said), f'{server.asked} {said}')
out, server, said, clock = go(taken=2.0, stop_at=0.5)
check('Stop before the goal is answered: waits for the answer, then cancels',
      out == 'stopped SIGINT' and server.asked == ['cancel'] and server.result.done(), f'{server.asked}')
out, server, said, clock = go(taken=1e9)
check('a goal never answered: every goal of the server is cancelled and the log asks for button B',
      out is None and server.asked == ['all'] and any('press B' in s for s in said), f'{server.asked} {said}')
out, server, said, clock = go(stop_at=3.0, obeys=False)
check('a cancel that does not end the goal is reported, with button B',
      server.asked == ['cancel', 'all'] and any('press B' in s for s in said), f'{server.asked} {said}')
out, server, said, clock = go(accepted=False)
check('a refused goal: nothing to cancel', out is None and server.asked == [] and any('refused' in s for s in said))
clock, said = Clock(), []
server = Server(clock)


def broken(seconds):
    clock.spin(seconds)
    if 3.0 < clock.t < 3.1:
        raise OSError('the terminal is gone')


try:
    mp.run_goal('drive', server, lambda: None, None, 60.0, broken, said.append, lambda: None, clock)
except OSError:
    pass
check('any error while waiting still cancels the goal', server.asked == ['cancel'])

mp.on_signal(signal.SIGINT, None)
check('a signal is kept as the stop reason', mp.stop_reason() == 'SIGINT')
mp.stop_signal = None
old, mp.STOP_FILE = mp.STOP_FILE, __file__
check('the ~/STOP file is a stop reason', mp.stop_reason() == f'{__file__} exists')
mp.STOP_FILE = old


def lost(*args, **kw):
    raise BrokenPipeError(32, 'Broken pipe')


real_print, mp.print = print, lost
clock = Clock()
server = Server(clock)
try:
    out = mp.run_goal('wall', server, lambda: None, None, 60.0, clock.spin, mp.make_say(None), mp.stop_reason, clock)
except mp.Stopped as e:
    out = f'stopped {e}'
finally:
    mp.print = real_print
    mp.stop_signal = None
check('the output is gone during a move: the running goal is cancelled and waited for',
      out == 'stopped the output is gone' and server.asked == ['cancel'] and server.result.done() and clock.t < 5.0,
      f'{out} {server.asked} {clock.t:.1f}')

class RosStarted(Exception):
    pass


def stub_ros():
    """Stand-ins for everything main() imports. Starting ROS raises RosStarted: nothing after it runs."""
    def init(**kw):
        raise RosStarted

    names = {'rclpy': {'init': init}, 'rclpy.action': {'ActionClient': None}, 'rclpy.node': {'Node': None},
             'rclpy.qos': {'qos_profile_sensor_data': None}, 'rclpy.signals': {'SignalHandlerOptions':
             types.SimpleNamespace(NO=0)}, 'action_msgs': {}, 'action_msgs.srv': {'CancelGoal': None},
             'builtin_interfaces': {}, 'builtin_interfaces.msg': {'Duration': None}, 'irobot_create_msgs': {},
             'irobot_create_msgs.action': dict.fromkeys(['DriveDistance', 'Dock', 'RotateAngle', 'Undock',
                                                         'WallFollow']),
             'irobot_create_msgs.msg': {'DockStatus': None}, 'nav_msgs': {}, 'nav_msgs.msg': {'Odometry': None},
             'sensor_msgs': {}, 'sensor_msgs.msg': {'BatteryState': None, 'LaserScan': None}}
    for name, attrs in names.items():
        module = sys.modules[name] = types.ModuleType(name)
        module.__dict__.update(attrs)


def start_main():
    try:
        return mp.main(['drive:0.5'])
    except RosStarted:
        return 'started'


stub_ros()
handled = [getattr(signal, n) for n in ('SIGINT', 'SIGTERM', 'SIGHUP') if hasattr(signal, n)]
before = {s: signal.getsignal(s) for s in handled}
real_stop_file = mp.STOP_FILE
try:
    mp.STOP_FILE = __file__
    check('a batch refuses to start while ~/STOP exists, before ROS is started', start_main() == 2)
    mp.STOP_FILE = __file__ + '.not-there'
    started = start_main()
    ours = {s: signal.getsignal(s) is mp.on_signal for s in handled}
    check('Ctrl+C and SIGTERM (and a hang-up) set the stop reason once the batch runs',
          started == 'started' and all(ours.values()), f'{started} {ours}')
finally:
    mp.STOP_FILE = real_stop_file
    for s, handler in before.items():
        signal.signal(s, handler)
source = open(os.path.join(ROBOT, 'motion_probe.py'), encoding='utf-8').read()
check('ROS is started without its own signal handler (it would shut down before a cancel can be sent)',
      'SignalHandlerOptions.NO' in source and 'SIGHUP' in source and 'spin_until_future_complete' not in source)

print(f'\n{count} checks, {fails} failure(s)')
sys.exit(1 if fails else 0)
