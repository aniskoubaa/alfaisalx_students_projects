#!/usr/bin/env python3
"""Short supervised motion steps on the real robot, one program for one batch (TB-25: one new ROS participant).

THIS MOVES THE ROBOT. A person stays next to it with the controller (button B = emergency stop). Run it on the robot:

    source /etc/turtlebot4/setup.bash
    python3 motion_probe.py status undock status scan drive:0.25 status dock status

Steps, run in the order given; the first failed step stops the batch and no later step runs:
    status        odometry position, distance from where the program started, dock_visible, is_docked, battery
    scan          nearest lidar return in each of 8 sectors around the robot (needs the lidar spinning: undocked)
    undock        built-in Undock action
    dock          built-in Dock action
    drive:M       built-in DriveDistance action, M metres (negative = backwards), 0.15 m/s. Refused when a lidar return
                  lies in the robot's path (0.22 m each side, up to M + 0.30 m ahead); needs /scan
    turn:DEG      built-in RotateAngle action, degrees, positive = left
    wall:SIDE:S   built-in WallFollow action, SIDE = left or right, S seconds; logs the distance from the lidar centre
                  to the nearest return on that side during the run (minimum, mean, maximum)
    wait:S        wait S seconds
    face:dock     turn on the spot to face the point where the program started (use only when it started on the dock)

To stop: Ctrl+C, SIGTERM, a dropped ssh session or `touch ~/STOP`. Without a terminal a dropped session sends no
signal: a line that can no longer be printed counts as a stop, and a running goal prints one every 2 s.
The running goal is cancelled and waited for; if that cannot be confirmed the program says so: press B. A batch refuses
to start while ~/STOP exists.

Every line is also written to the log file given with --log. It sends no /cmd_vel: the Create 3 actions keep their own
bump and cliff stops. Exit code 0 = every step succeeded, 1 = a step failed, 2 = setup failure.
"""
import argparse
import math
import os
import signal
import sys
import time

STOP_FILE = os.path.expanduser('~/STOP')
ANSWER_WAIT = 20.0     # s, for the server to answer a goal
CANCEL_WAIT = 15.0     # s, for a cancelled goal to be answered and to end (the base can stall for 12 s, TB-25)
BEAT_S = 2.0           # s between two lines while a goal runs, so that a lost output is noticed during the move
stop_signal = None


class Stopped(Exception):
    """A signal or ~/STOP asked the batch to stop."""


def on_signal(signum, frame):
    global stop_signal
    stop_signal = signal.Signals(signum).name


def stop_reason():
    return stop_signal or (f'{STOP_FILE} exists' if os.path.exists(STOP_FILE) else None)


def make_say(logfile):
    """say(text): print a line with the time and add it to logfile. A print that fails (a dropped ssh session without
    a terminal gets no SIGHUP) becomes the stop reason; say() itself never raises, so the clean-up goes on."""
    def say(text):
        global stop_signal
        line = f'{time.strftime("%H:%M:%S")} {text}'
        try:
            if logfile:
                logfile.write(line + '\n')
                logfile.flush()
        except OSError:
            pass
        try:
            print(line, flush=True)
        except OSError:
            stop_signal = stop_signal or 'the output is gone'
    return say


def wait_until(ready, seconds, spin, stop=stop_reason, clock=time.monotonic):
    """True once ready(), False after `seconds`. Raises Stopped on a stop request."""
    end = clock() + seconds
    while True:
        why = stop()
        if why:
            raise Stopped(why)
        if ready():
            return True
        if clock() >= end:
            return False
        spin(0.05)


def end_goal(sent, result, cancel_all, spin, clock=time.monotonic):
    """Cancel a goal and wait until it has ended. sent = the future of send_goal_async, result = the result future if
    the goal was taken. False when the end is not confirmed; every goal of that server has then been cancelled."""
    end = clock() + CANCEL_WAIT
    while not sent.done() and clock() < end:   # a goal answered late still needs its cancel
        spin(0.05)
    if sent.done():
        handle = sent.result()
        if handle is None or not handle.accepted:
            return True
        result = result or handle.get_result_async()
        handle.cancel_goal_async()
        while not result.done() and clock() < end:
            spin(0.05)
        if result.done():
            return True
    cancel_all()
    end = clock() + 1.0
    while clock() < end:
        spin(0.05)
    return False


def run_goal(name, client, cancel_all, goal, timeout, spin, say, stop=stop_reason, clock=time.monotonic):
    """Send one goal and return its result future's value, or None. However the wait ends early (stop request,
    timeout, no answer, any error) the goal is cancelled and waited for first."""
    sent = client.send_goal_async(goal)
    result, pending = None, True
    try:
        if not wait_until(sent.done, ANSWER_WAIT, spin, stop, clock):
            say(f'{name}: no answer to the goal after {ANSWER_WAIT:.0f} s')
            return None
        handle = sent.result()
        if handle is None or not handle.accepted:
            pending = False
            say(f'{name}: goal refused')
            return None
        result = handle.get_result_async()
        beat = clock() + BEAT_S

        def ended():
            nonlocal beat
            if not result.done() and clock() >= beat:
                beat = clock() + BEAT_S
                say(f'{name}: running')
            return result.done()

        if not wait_until(ended, timeout, spin, stop, clock):
            say(f'{name}: no result after {timeout:.0f} s')
            return None
        pending = False
        return result.result()
    finally:
        if pending:
            if end_goal(sent, result, cancel_all, spin, clock):
                say(f'{name}: cancelled')
            else:
                say(f'{name}: NOT CONFIRMED STOPPED, press B on the controller')


def sector_name(angle):
    names = ['front', 'front-left', 'left', 'back-left', 'back', 'back-right', 'right', 'front-right']
    return names[int(((angle + math.pi / 8) % (2 * math.pi)) // (math.pi / 4))]


def main(argv=None):
    parser = argparse.ArgumentParser(description='Short supervised motion steps (moves the robot).')
    parser.add_argument('steps', nargs='+')
    parser.add_argument('--log', default=None)
    args = parser.parse_args(argv)

    import rclpy
    from action_msgs.srv import CancelGoal
    from rclpy.action import ActionClient
    from rclpy.node import Node
    from rclpy.qos import qos_profile_sensor_data
    from rclpy.signals import SignalHandlerOptions
    from builtin_interfaces.msg import Duration
    from irobot_create_msgs.action import DriveDistance, Dock, RotateAngle, Undock, WallFollow
    from irobot_create_msgs.msg import DockStatus
    from nav_msgs.msg import Odometry
    from sensor_msgs.msg import BatteryState, LaserScan

    logfile = open(args.log, 'a') if args.log else None

    say = make_say(logfile)

    if os.path.exists(STOP_FILE):
        say(f'REFUSING: {STOP_FILE} exists (left from an earlier stop). Delete it first: rm {STOP_FILE}')
        return 2
    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)
    # A dropped ssh session stops the robot too. Not under nohup, which ignores the signal on purpose.
    if hasattr(signal, 'SIGHUP') and signal.getsignal(signal.SIGHUP) != signal.SIG_IGN:
        signal.signal(signal.SIGHUP, on_signal)
    rclpy.init(signal_handler_options=SignalHandlerOptions.NO)   # the default handler shuts ROS down before a cancel
    node = Node('motion_probe')
    state = {'odom': None, 'odom_t': None, 'start': None, 'gap': 0.0, 'dock': None, 'battery': None, 'scan': None}

    def on_odom(msg):
        now = time.monotonic()
        if state['odom_t'] is not None:
            state['gap'] = max(state['gap'], now - state['odom_t'])
        state['odom_t'] = now
        state['odom'] = msg.pose.pose
        if state['start'] is None:
            state['start'] = msg.pose.pose

    node.create_subscription(Odometry, '/odom', on_odom, qos_profile_sensor_data)
    node.create_subscription(DockStatus, '/dock_status', lambda m: state.__setitem__('dock', m),
                             qos_profile_sensor_data)
    node.create_subscription(BatteryState, '/battery_state', lambda m: state.__setitem__('battery', m.percentage),
                             qos_profile_sensor_data)
    wall = {'side': None, 'samples': []}

    def on_scan(msg):
        state['scan'] = (time.monotonic(), msg)
        if wall['side'] is not None:
            names = (('left', 'front-left', 'back-left') if wall['side'] == 'left'
                     else ('right', 'front-right', 'back-right'))
            best = nearest_by_sector(msg)
            values = [best[n] for n in names if n in best]
            if values:
                wall['samples'].append(min(values))

    node.create_subscription(LaserScan, '/scan', on_scan, qos_profile_sensor_data)
    clients = {'undock': ActionClient(node, Undock, '/undock'), 'dock': ActionClient(node, Dock, '/dock'),
               'drive': ActionClient(node, DriveDistance, '/drive_distance'),
               'turn': ActionClient(node, RotateAngle, '/rotate_angle'),
               'wall': ActionClient(node, WallFollow, '/wall_follow')}

    def spin(seconds):
        rclpy.spin_once(node, timeout_sec=seconds)

    def spin_for(seconds):
        wait_until(lambda: False, seconds, spin)

    cancel_clients = {name: node.create_client(CancelGoal, f'{action}/_action/cancel_goal') for name, action in
                      (('undock', '/undock'), ('dock', '/dock'), ('drive', '/drive_distance'),
                       ('turn', '/rotate_angle'), ('wall', '/wall_follow'))}

    def yaw_of(q):
        return math.atan2(2.0 * (q.w * q.z + q.x * q.y), 1.0 - 2.0 * (q.y * q.y + q.z * q.z))

    def from_start():
        return math.hypot(state['odom'].position.x - state['start'].position.x,
                          state['odom'].position.y - state['start'].position.y)

    def status():
        d = state['dock']
        spin_for(0.3)
        p = state['odom'].position
        say(f'status x={p.x:.3f} y={p.y:.3f} yaw={math.degrees(yaw_of(state["odom"].orientation)):.1f} deg '
            f'from_start={from_start():.3f} m docked={d.is_docked if d else "?"} '
            f'dock_visible={d.dock_visible if d else "?"} battery={(state["battery"] or 0) * 100:.0f} % '
            f'longest_odom_gap={state["gap"]:.3f} s')
        return True

    def fresh_scan(max_wait=20.0):
        def fresh():
            return state['scan'] is not None and time.monotonic() - state['scan'][0] < 0.5
        return state['scan'][1] if wait_until(fresh, max_wait, spin) else None

    def nearest_by_sector(scan):
        # the RPLIDAR on this robot is mounted turned by 90 degrees: base_link angle = scan angle + 90 degrees is read
        # from the tf at run time by the stack; here the fixed mount of the TurtleBot 4 Standard is assumed
        best = {}
        for i, r in enumerate(scan.ranges):
            if not (scan.range_min < r < scan.range_max) or math.isinf(r) or math.isnan(r):
                continue
            name = sector_name(scan.angle_min + i * scan.angle_increment + math.pi / 2)
            best[name] = min(best.get(name, 99.0), r)
        return best

    def free_path(scan, sign):
        """Distance to the nearest lidar return inside the robot's path, ahead (sign 1) or behind (sign -1)."""
        free = 99.0
        for i, r in enumerate(scan.ranges):
            if not (scan.range_min < r < scan.range_max) or math.isinf(r) or math.isnan(r):
                continue
            a = scan.angle_min + i * scan.angle_increment + math.pi / 2
            x, y = r * math.cos(a) * sign, r * math.sin(a)
            if x > 0.05 and abs(y) < 0.22:   # a return beside or behind the centre is not in the way of this move
                free = min(free, x)
        return free

    def scan_step():
        scan = fresh_scan()
        if scan is None:
            say('scan: no fresh /scan (lidar off while docked?)')
            return False
        best = nearest_by_sector(scan)
        say('scan nearest: ' + ' '.join(f'{k}={v:.2f}' for k, v in sorted(best.items())) +
            f' free_ahead={free_path(scan, 1):.2f} free_behind={free_path(scan, -1):.2f}')
        return True

    def run_action(name, goal, timeout):
        client = clients[name]
        if not wait_until(lambda: client.wait_for_server(timeout_sec=0.2), 30.0, spin):
            say(f'{name}: no action server after 30 s')
            return False
        before = time.monotonic()
        res = run_goal(name, client, lambda: cancel_clients[name].call_async(CancelGoal.Request()), goal, timeout,
                       spin, say)
        if res is None:
            return False
        took = time.monotonic() - before
        say(f'{name}: status {res.status} (4 = succeeded) in {took:.1f} s')
        ok = res.status == 4
        if name in ('dock', 'undock'):
            value = getattr(res.result, 'is_docked', None)
            say(f'{name}: is_docked in the result = {value}')
            ok = ok and value is (name == 'dock')
        return ok

    def drive_step(metres):
        scan = fresh_scan()
        if scan is None:
            say('drive: no /scan, refusing')
            return False
        free = free_path(scan, 1 if metres > 0 else -1)
        if free < abs(metres) + 0.30:
            say(f'drive: the path is free for {free:.2f} m only, refusing {metres} m')
            return False
        goal = DriveDistance.Goal(distance=metres, max_translation_speed=0.15)
        return run_action('drive', goal, abs(metres) / 0.15 + 30)

    def turn_step(deg):
        return run_action('turn', RotateAngle.Goal(angle=math.radians(deg), max_rotation_speed=0.6), abs(deg) / 30 + 30)

    def wall_step(side, seconds):
        goal = WallFollow.Goal(follow_side=1 if side == 'left' else -1, max_runtime=Duration(sec=int(seconds)))
        wall['side'], wall['samples'] = side, []
        ok = run_action('wall', goal, seconds + 20)
        wall['side'] = None
        v = sorted(wall['samples'])
        if v:
            say(f'wall {side}: nearest return min {v[0]:.2f} mean {sum(v) / len(v):.2f} max {v[-1]:.2f} m, '
                f'{len(v)} scans')
        return ok

    def face_start():
        p, s = state['odom'].position, state['start'].position
        target = math.atan2(s.y - p.y, s.x - p.x)
        delta = (target - yaw_of(state['odom'].orientation) + math.pi) % (2 * math.pi) - math.pi
        say(f'face:dock turning {math.degrees(delta):.1f} deg')
        return turn_step(math.degrees(delta))

    code = 1
    try:
        end = time.monotonic() + 60
        wait_until(lambda: None not in (state['odom'], state['dock'], state['battery']), end - time.monotonic(), spin)
        if state['odom'] is None or state['dock'] is None:
            say('SETUP FAILED: no /odom or /dock_status after 60 s')
            return 2
        # TB-25: this program is a new participant, wait until /odom is steady before moving
        steady_from = time.monotonic()
        limit = time.monotonic() + 60
        state['gap'] = 0.0
        while time.monotonic() - steady_from < 5.0 and time.monotonic() < limit:
            wait_until(lambda: True, 0.0, spin)   # a stop request ends the wait
            rclpy.spin_once(node, timeout_sec=0.05)
            if state['gap'] > 0.3:
                say(f'odometry gap {state["gap"]:.2f} s, waiting for 5 s steady')
                state['gap'] = 0.0
                steady_from = time.monotonic()
        if time.monotonic() >= limit:
            say('REFUSING: /odom not steady for 5 s within 60 s')
            return 2
        for step in args.steps:
            wait_until(lambda: True, 0.0, spin)   # no next step after a stop request
            say(f'-- {step}')
            state['gap'] = 0.0
            name, _, value = step.partition(':')
            if name == 'status':
                ok = status()
            elif name == 'scan':
                ok = scan_step()
            elif name == 'undock':
                ok = run_action('undock', Undock.Goal(), 90)
            elif name == 'dock':
                ok = run_action('dock', Dock.Goal(), 120)
            elif name == 'drive':
                ok = drive_step(float(value))
            elif name == 'turn':
                ok = turn_step(float(value))
            elif name == 'wall':
                side, _, seconds = value.partition(':')
                ok = wall_step(side, float(seconds))
            elif name == 'wait':
                spin_for(float(value))
                ok = True
            elif name == 'face':
                ok = face_start()
            else:
                say(f'unknown step {step}')
                ok = False
            if not ok:
                say(f'step {step} failed, stopping the batch')
                status()
                return 1
        code = 0
    except Stopped as e:
        say(f'stopped by {e}')
        code = 1
    finally:
        node.destroy_node()
        rclpy.try_shutdown()
        if logfile:
            logfile.close()
    return code


if __name__ == '__main__':
    sys.exit(main())
