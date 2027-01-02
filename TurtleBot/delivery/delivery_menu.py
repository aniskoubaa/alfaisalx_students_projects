#!/usr/bin/env python3
"""Front-panel menu of the delivery robot: "Go to food court" / "Back to the lab" at the top of the TurtleBot 4 display
menu, then Dock, Undock, EStop, Wall Follow Left, Wall Follow Right, Power, EStop Release and Help.

THIS PROGRAM CAN MOVE THE ROBOT, but only after a person presses a front-panel button: Dock, Undock and Wall Follow are
the same actions the stock menu runs, and a delivery trip needs a second press ("1 = Yes") before anything starts. The
trip itself is delivery_mission.py (it has the speed limits, hazard and stale-sensor stops, the stop button and the
timeouts). This program sends no /cmd_vel at all. ~/STOP stops an action it started and refuses to start new ones.

Why: the stock menu of turtlebot4_node cannot take custom entries and changing it needs sudo. Publishing text on
/hmi/display/message puts that node in "menu override": it shows the text, the buttons 1, 3 and 4 do nothing, and
button 2 clears the override. So this program draws its own menu through that channel and publishes it again right
after every button press and every 3 s. The logic is in menu_core.py (no ROS, tested offline).

It runs as a systemd USER service (robot/install_menu.sh, no sudo). One long-lived node only, no /odom subscription, all
clients created at the start (TB-25: every new ROS participant can stall the base topics for up to 12 s).

    python3 delivery_menu.py --help
    python3 delivery_menu.py --dry-run    # draws the menu and logs what it would do; sends no goal, no service call and
                                          # starts no process (trips and stack start are only logged)
    python3 delivery_menu.py              # the real thing (normally started by systemd)

Needs the ROS environment (source /etc/turtlebot4/setup.bash). Stop it with Ctrl+C or SIGTERM: it leaves cleanly. A
running mission and the navigation stack are NOT stopped: they were started in their own session and carry on (once it
has loaded, the mission owns the screen and the buttons; a restarted menu notices it with pgrep and stays silent).

Own entries: a YAML file (default ~/robot_code/menu/menu.yaml, env DELIVERY_MENU_FILE, or --menu-file) can hide some
built-in entries and add entries that run a program under ~/robot_code (menu_config.py checks it, menu_core.py runs it).
The file is read again whenever the menu returns to the top menu. Check a file first:
    python3 menu_config.py --check FILE

Files: ~/robot_code/logs/delivery/menu.log (time stamp, every press and state change), menu_<date>_<time>.out (output of
start_stack.sh and the mission of one trip), menu_custom_<date>_<time>.out (output of an own entry).
Route folder: env DELIVERY_ROUTE_DIR, default ~/robot_code/routes/current
(must hold route.yaml, written by tools/plan_route.py).

Tested on the real robot since 2026-11-06; delivery/README.md section 9 lists what was and was not tested.
"""
import argparse
import json
import os
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import delivery_core as core  # noqa: E402
import menu_config  # noqa: E402
import menu_core as mc  # noqa: E402
from ros_buttons import ButtonPoller  # noqa: E402

STACK_PATTERN = 'delivery_stack.launch.py'    # pgrep -f: the navigation stack runs
MISSION_PATTERN = 'delivery_mission.py'       # pgrep -f: a mission runs (the same pattern deploy.py checks)
OWN_PID_FILE = '~/robot_code/logs/delivery/own_program.pid'   # the process group of a running own entry
ROS_DAEMON_ARGS = '--name ros2-daemon'   # on its command line: the helper most `ros2` commands leave running
START_STACK = os.path.join(HERE, 'robot', 'start_stack.sh')
STOP_STACK = os.path.join(HERE, 'robot', 'stop_stack.sh')
MISSION = os.path.join(HERE, 'delivery_mission.py')
DEFAULT_LOG_DIR = mc.DEFAULT_OUT_DIR
STOP_FILE = os.path.expanduser('~/STOP')
PGREP_CACHE_S = 1.0     # s, do not fork pgrep more often than this
IDLE_PGREP_S = 3.0      # s, the same while the menu only looks out for a mission started elsewhere
LOG_CHUNK = 20000       # characters read from the end of an output file


def parse_args(argv=None):
    p = argparse.ArgumentParser(description='Front-panel menu of the delivery robot (Go to food court / Back to the '
                                            'lab and the stock entries). Long-lived; started by systemd.')
    p.add_argument('--dry-run', action='store_true',
                   help='draw the menu and log what would happen; no goal, no service call, no process is started')
    p.add_argument('--route-dir', default=None,
                   help=f'folder with route.yaml (default: env DELIVERY_ROUTE_DIR, else {mc.DEFAULT_ROUTE_DIR})')
    p.add_argument('--menu-file', default=None,
                   help=f'YAML file with own entries (default: env DELIVERY_MENU_FILE, else '
                        f'{menu_config.DEFAULT_MENU_FILE}; '
                        'a missing file means the standard menu)')
    p.add_argument('--log-dir', default=DEFAULT_LOG_DIR,
                   help=f'menu.log and the trip output files (default {DEFAULT_LOG_DIR})')
    return p.parse_args(argv)


def resolve_route_dir(environ, home=None):
    return mc.route_dir_from(environ, home or os.path.expanduser('~'))


def resolve_menu_file(environ, home=None):
    return menu_config.menu_file_from(environ, home or os.path.expanduser('~'))


class CustomRunner:
    """One own program (menu entry from the menu file) as a child process in its own session, so it survives a
    restart of this program, and signals go to its whole process group (like Ctrl+C in a terminal). It counts as
    running while anything in that group lives (a .sh can leave a child behind) except the ros2 daemon, which stays
    for hours; pid_file remembers the group so a restarted menu finds it again. No ROS here: tested offline."""
    SIGNALS = {'INT': signal.SIGINT, 'TERM': signal.SIGTERM, 'KILL': getattr(signal, 'SIGKILL', signal.SIGTERM)}

    def __init__(self, pid_file=None):
        self.proc = None
        self.pid_file = pid_file
        self.seen = (None, 0.0, True)   # (group, time, something in it runs) of the last /proc walk
        self.pgid, self.shell = self._load()

    def _load(self):
        try:
            with open(self.pid_file) as f:
                boot, pgid, shell = f.read().split()
            if boot == boot_id():   # after a reboot the number may belong to something else
                return int(pgid), shell == 'bash'
        except (TypeError, OSError, ValueError):
            pass
        return None, False

    def _remember(self):
        if not self.pid_file:
            return
        try:
            if self.pgid is None:
                os.remove(self.pid_file)
                return
            os.makedirs(os.path.dirname(self.pid_file), exist_ok=True)
            with open(self.pid_file + '.tmp', 'w') as f:
                f.write(f'{boot_id()} {self.pgid} {"bash" if self.shell else "python3"}\n')
            os.replace(self.pid_file + '.tmp', self.pid_file)
        except OSError:
            pass   # the program still runs and stops; only a restarted menu would not know it

    def start(self, cmd, out_path):
        out = open(os.path.expanduser(out_path), 'ab')
        try:
            self.proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                         cwd=os.path.dirname(os.path.abspath(cmd[1])), env=clean_env(),
                                         start_new_session=True)
        finally:
            out.close()
        self.pgid, self.shell = self.proc.pid, cmd[0] == 'bash'
        self._remember()

    def _group_alive(self):
        if self.pgid is None:
            return False
        try:
            os.killpg(self.pgid, 0)
        except ProcessLookupError:
            return False
        except OSError:
            return True
        now = time.monotonic()   # poll() is called 10 times a second: walk /proc only now and then
        if self.seen[0] != self.pgid or now - self.seen[1] >= PGREP_CACHE_S:
            members = group_members(self.pgid)
            busy = members is None or any(ROS_DAEMON_ARGS not in cmdline for cmdline in members)
            self.seen = (self.pgid, now, busy)
        return self.seen[2]

    def poll(self):
        """None while it runs, else the exit code (negative = ended by a signal), NO_CODE when it is not known."""
        code = None if self.proc is None else self.proc.poll()
        if self.proc is not None and code is None:
            return None
        if self._group_alive():
            return None
        if self.pgid is not None:
            self.pgid = None
            self._remember()
        return mc.NO_CODE if self.proc is None else code

    def signal(self, name):
        if self.poll() is not None:
            return False
        try:
            os.killpg(self.pgid, self.SIGNALS[name])
        except (ProcessLookupError, PermissionError, OSError):
            return False
        # A shell goes on to its next line when a command handles Ctrl+C itself, so the shell is ended too.
        if name == 'INT' and self.shell and (self.proc is None or self.proc.poll() is None):
            try:
                os.kill(self.pgid, signal.SIGTERM)
            except OSError:
                pass   # the shell has already ended, the rest of its group has the SIGINT
        return True


def group_members(pgid):
    """The command lines of the live processes in a process group, from /proc; None where there is no /proc."""
    try:
        pids = [name for name in os.listdir('/proc') if name.isdigit()]
    except OSError:
        return None
    found = []
    for pid in pids:
        try:
            with open(f'/proc/{pid}/stat') as f:
                state, _parent, group = f.read().rsplit(')', 1)[1].split()[:3]
            if int(group) != pgid or state == 'Z':
                continue
            with open(f'/proc/{pid}/cmdline', 'rb') as f:
                found.append(f.read().replace(b'\0', b' ').decode('utf-8', 'replace'))
        except (OSError, IndexError, ValueError):
            continue   # it ended while we looked
    return found


def boot_id():
    try:
        with open('/proc/sys/kernel/random/boot_id') as f:
            return f.read().strip()
    except OSError:
        return 'unknown'


def pgrep_regex(pattern):
    """'delivery_mission.py' -> '[d]elivery_mission.py': the pgrep command line itself (or a shell running it) does not
    match its own pattern."""
    return '[' + pattern[0] + ']' + pattern[1:]


def real_mission(cmdline):
    """True for the command line of a mission that can drive: python running delivery_mission.py without --dry-run,
    not an editor or tail that has the file open."""
    args = cmdline.split()
    return (bool(args) and os.path.basename(args[0]).startswith('python') and '--dry-run' not in args
            and any(os.path.basename(a) == MISSION_PATTERN for a in args[1:]))


def pgrep_lines(pattern):
    """The command lines of the processes that match, as pgrep -af prints them without the pid. None = could not check
    (pgrep too slow or not started): not the same as "nothing matches"."""
    try:
        r = subprocess.run(['pgrep', '-af', pgrep_regex(pattern)], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode not in (0, 1):   # 0 = matches, 1 = none, anything else = pgrep itself failed
        return None
    return [line.split(' ', 1)[1] for line in r.stdout.splitlines() if ' ' in line]


def pgrep(pattern):
    try:
        r = subprocess.run(['pgrep', '-f', pgrep_regex(pattern)], capture_output=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return r.returncode == 0


def clean_env():
    """Environment for child processes: never DELIVERY_PAUSE (it shortens the pauses that protect the base, TB-25)."""
    env = dict(os.environ)
    env.pop('DELIVERY_PAUSE', None)
    return env


class _Goal:
    """One action goal, polled without blocking. poll(): None running, True succeeded, False failed or rejected."""

    def __init__(self, client, goal, success_status):
        self.success_status = success_status
        self.cancelled = False
        self.handle = self.result_future = None
        self.failed = not client.wait_for_server(timeout_sec=0.0)
        self.send_future = None if self.failed else client.send_goal_async(goal)

    def poll(self):
        if self.failed:
            return False
        if self.result_future is None:
            if not self.send_future.done():
                return None
            self.handle = self.send_future.result()
            if self.handle is None or not self.handle.accepted:
                self.failed = True
                return False
            self.result_future = self.handle.get_result_async()
            if self.cancelled:
                self.handle.cancel_goal_async()
        if not self.result_future.done():
            return None
        res = self.result_future.result()
        return res is not None and res.status == self.success_status

    def cancel(self):
        self.cancelled = True
        if self.handle is None:
            if self.send_future is not None:   # not taken yet, and the menu stops polling: cancel when it is
                self.send_future.add_done_callback(self._cancel_taken)
        elif self.result_future is not None and not self.result_future.done():
            self.handle.cancel_goal_async()

    @staticmethod
    def _cancel_taken(future):
        handle = future.result()
        if handle is not None and handle.accepted:
            handle.cancel_goal_async()


class RosMenuIO(mc.MenuIO):
    """menu_core.MenuIO on ROS 2. ONE node, created once; ROS is imported here, so --help and tests work without it."""

    def __init__(self, dry_run, log_dir):
        self.dry_run = dry_run
        self.log_dir = os.path.expanduser(log_dir)
        self.log_path = os.path.join(self.log_dir, 'menu.log')
        import rclpy
        from rclpy.action import ActionClient
        from rclpy.qos import qos_profile_sensor_data
        from rclpy.signals import SignalHandlerOptions
        from action_msgs.msg import GoalStatus
        from action_msgs.srv import CancelGoal
        from builtin_interfaces.msg import Duration
        from irobot_create_msgs.action import Dock, Undock, WallFollow
        from irobot_create_msgs.msg import DockStatus, WheelStatus
        from irobot_create_msgs.srv import EStop, RobotPower
        from std_msgs.msg import String
        os.makedirs(self.log_dir, exist_ok=True)   # only after the imports worked: nothing is created without ROS
        self.rclpy, self.String, self.Duration = rclpy, String, Duration
        self.Dock, self.Undock, self.WallFollow = Dock, Undock, WallFollow
        self.EStop, self.RobotPower = EStop, RobotPower
        self.success_status = GoalStatus.STATUS_SUCCEEDED
        rclpy.init(signal_handler_options=SignalHandlerOptions.NO)   # we handle Ctrl+C and SIGTERM ourselves
        self.node = node = rclpy.create_node('delivery_menu')
        self.state = [False] * 4
        self.latch = [False] * 4
        self.is_docked = self.wheels = None
        self.goal = None
        self.stack_proc = self.mission_proc = None
        self.runner = CustomRunner(os.path.expanduser(OWN_PID_FILE))
        self.pgrep_at = {}
        self.pgrep_value = {}
        self.mission_lines, self.mission_lines_at = [], -1e9
        self.button_poller = ButtonPoller('delivery_menu_buttons', self._on_buttons)   # about 95 Hz: polled, not spun
        node.create_subscription(DockStatus, '/dock_status', self._on_dock, qos_profile_sensor_data)
        node.create_subscription(WheelStatus, '/wheel_status', self._on_wheels, qos_profile_sensor_data)
        self.display_pub = node.create_publisher(String, '/hmi/display/message', 10)
        # every client now, at the start (TB-25: nothing new is created while the robot works)
        self.clients = {'dock': ActionClient(node, Dock, 'dock'), 'undock': ActionClient(node, Undock, 'undock'),
                        'wall': ActionClient(node, WallFollow, 'wall_follow')}
        self.CancelGoal = CancelGoal
        self.nav_cancel_client = node.create_client(CancelGoal, 'navigate_through_poses/_action/cancel_goal')
        self.nav_cancel_future = None
        self.action_cancel_clients = {name: node.create_client(CancelGoal, f'{name}/_action/cancel_goal')
                                      for name in ('dock', 'undock', 'wall_follow')}
        self.uncancelled = set(self.action_cancel_clients)
        self.estop_client = node.create_client(EStop, 'e_stop')
        self.estop_future = None
        self.power_client = node.create_client(RobotPower, 'robot_power')

    # ---- callbacks
    def _on_buttons(self, msg):
        self.state = [bool(b) for b in msg.button]
        self.latch = [a or b for a, b in zip(self.latch, self.state)]

    def _on_dock(self, msg):
        self.is_docked = bool(msg.is_docked)

    def _on_wheels(self, msg):
        self.wheels = bool(msg.wheels_enabled)

    # ---- time
    def now(self):
        return time.monotonic()

    def wall_time(self):
        return time.time()

    def sleep(self, seconds):
        end = time.monotonic() + seconds
        while True:
            left = end - time.monotonic()
            if left <= 0:
                return
            self.rclpy.spin_once(self.node, timeout_sec=left)

    # ---- screen, buttons, state
    def publish(self, text):
        msg = self.String()
        msg.data = core.display_wire(text)
        self.display_pub.publish(msg)

    def buttons(self):
        self.button_poller.poll()
        out = [a or b for a, b in zip(self.latch, self.state)]
        self.latch = list(self.state)   # a tap released between two calls is reported once, then forgotten
        return out

    def docked(self):
        return self.is_docked

    def wheels_enabled(self):
        return self.wheels

    def stop_file_exists(self):
        return os.path.exists(STOP_FILE)

    def path_exists(self, path):
        return os.path.isfile(os.path.expanduser(path))

    def read_text(self, path):
        try:
            with open(os.path.expanduser(path), encoding='utf-8', errors='replace') as f:
                return f.read()[-LOG_CHUNK:]
        except OSError:
            return ''

    def log(self, line):
        text = f'{time.strftime("%Y-%m-%d %H:%M:%S")} {line}'
        print(text, flush=True)
        try:
            with open(self.log_path, 'a', encoding='utf-8') as f:
                f.write(text + '\n')
        except OSError:
            pass

    # ---- processes
    def _cached_pgrep(self, pattern):
        now = time.monotonic()
        if now - self.pgrep_at.get(pattern, -1e9) >= PGREP_CACHE_S:
            self.pgrep_value[pattern] = pgrep(pattern)
            self.pgrep_at[pattern] = now
        return self.pgrep_value[pattern]

    def _missions(self, max_age=PGREP_CACHE_S):
        now = time.monotonic()
        if now - self.mission_lines_at >= max_age:   # one list for both questions below, so they cannot disagree
            self.mission_lines, self.mission_lines_at = pgrep_lines(MISSION_PATTERN), now
        return self.mission_lines

    def mission_elsewhere(self):
        if self.dry_run or (self.mission_proc is not None and self.mission_proc.poll() is None):
            return False
        return any(real_mission(line) for line in self._missions(IDLE_PGREP_S) or ())   # only a mission really seen

    def stack_running(self):
        return self._cached_pgrep(STACK_PATTERN) if not self.dry_run else False

    def stack_gone(self):
        if self.dry_run:
            return True
        # the launch file, and the container that runs Nav2 and can outlive it
        return all(pgrep_lines(pattern) == [] for pattern in (STACK_PATTERN, 'delivery_container'))

    def stack_stopped(self):
        if self.dry_run:
            return True
        # everything start_stack.sh refuses to start beside
        return self.stack_gone() and all(pgrep_lines(p) == [] for p in ('nav2.launch.py', 'localization.launch.py'))

    def _spawn(self, cmd, out_path, cwd=None):
        out = open(os.path.expanduser(out_path), 'ab')
        try:   # its own session: it survives this program (a restart of the menu must not stop it)
            return subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, cwd=cwd,
                                    env=clean_env(), start_new_session=True)
        finally:
            out.close()

    def start_stack(self, route_dir, out_path):
        cmd = ['bash', START_STACK, 'nav', '--route-dir', route_dir]
        if self.dry_run:
            self.log('DRY RUN would run: ' + ' '.join(cmd))
            self.stack_proc = None
            return
        self.log('running: ' + ' '.join(cmd))
        self.stack_proc = self._spawn(cmd, out_path)

    def stack_poll(self):
        if self.dry_run:
            return 0
        return None if self.stack_proc is None else self.stack_proc.poll()

    def stack_cancel(self):
        if self.stack_proc is not None and self.stack_proc.poll() is None:
            self.stack_proc.terminate()

    def stop_stack_background(self):
        if self.dry_run:
            self.log('DRY RUN would run: bash ' + STOP_STACK)
            return
        self.log('running in the background: bash ' + STOP_STACK)
        subprocess.Popen(['bash', STOP_STACK], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, env=clean_env(), start_new_session=True)

    def start_mission(self, args, out_path):
        cmd = ['python3', MISSION, *args]
        if self.dry_run:
            self.log('DRY RUN would run: ' + ' '.join(cmd))
            self.mission_proc = None
            return
        self.log('running: ' + ' '.join(cmd))
        self.mission_proc = self._spawn(cmd, out_path, cwd=HERE)

    def mission_interrupt(self):
        if self.dry_run:
            self.log('DRY RUN would send the mission SIGINT')
            return True
        if self.mission_proc is None or self.mission_proc.poll() is not None:
            return False
        self.mission_proc.send_signal(signal.SIGINT)
        return True

    def nav_cancel(self):
        if self.dry_run:
            self.log('DRY RUN would cancel every navigation goal')
            return True
        if self.nav_cancel_future is not None and not self.nav_cancel_future.done():
            self.nav_cancel_client.remove_pending_request(self.nav_cancel_future)
        self.nav_cancel_future = None
        if not self.nav_cancel_client.service_is_ready():
            return False
        self.nav_cancel_future = self.nav_cancel_client.call_async(self.CancelGoal.Request())   # zero = every goal
        return True

    def nav_cancel_done(self):
        if self.dry_run:
            return True
        f = self.nav_cancel_future
        if f is None or not f.done():
            return None
        res = f.result()
        return res is not None and res.return_code != 1   # 1 = a goal refused to be cancelled

    def mission_state(self):
        if self.dry_run:
            return None
        try:
            with open(os.path.expanduser(core.MISSION_STATE_FILE), encoding='utf-8') as f:
                state = json.load(f)
        except (OSError, ValueError):
            return None
        if not isinstance(state, dict):
            return None
        code, text = state.get('code'), state.get('text')
        return {'code': code if isinstance(code, int) else None, 'text': text if isinstance(text, str) else None}

    def cancel_actions(self):
        if self.dry_run:
            self.log('DRY RUN would cancel every dock, undock and wall follow goal')
            return True
        for name in sorted(self.uncancelled):
            if self.action_cancel_clients[name].service_is_ready():
                self.action_cancel_clients[name].call_async(self.CancelGoal.Request())   # zero = every goal
                self.uncancelled.discard(name)
        return not self.uncancelled

    # ---- menu file and own programs
    def path_stamp(self, path):
        try:
            st = os.stat(os.path.expanduser(path))
        except OSError:
            return None
        return (st.st_mtime_ns, st.st_size)

    def real_path(self, path):
        path = os.path.expanduser(path)
        return os.path.realpath(path) if os.path.exists(path) else None

    def custom_start(self, cmd, out_path):
        if self.dry_run:
            self.log('DRY RUN would run: ' + ' '.join(cmd))
            return
        self.log('running: ' + ' '.join(cmd))
        self.runner.start(cmd, out_path)

    def custom_poll(self):
        return mc.NO_CODE if self.dry_run else self.runner.poll()

    def custom_signal(self, name):
        if self.dry_run:
            self.log(f'DRY RUN would send the own program SIG{name}')
            return True
        return self.runner.signal(name)

    def mission_poll(self):
        if self.dry_run:
            return mc.NO_CODE
        if self.mission_proc is not None and self.mission_proc.poll() is None:
            return None
        missions = self._missions()
        if missions is None:   # could not check: taken as still running (no new trip or dock, no cancel), asked again
            return None
        if missions:           # started by hand, or by a menu that has been restarted
            self.mission_proc = None               # the old trip's exit code says nothing about this one
            return None
        return mc.NO_CODE if self.mission_proc is None else self.mission_proc.poll()

    # ---- actions and services
    def start_action(self, kind):
        if self.dry_run:
            self.log(f'DRY RUN would send the {kind} goal')
            self.goal = None
            return True
        if kind == 'dock':
            self.goal = _Goal(self.clients['dock'], self.Dock.Goal(), self.success_status)
        elif kind == 'undock':
            self.goal = _Goal(self.clients['undock'], self.Undock.Goal(), self.success_status)
        else:
            goal = self.WallFollow.Goal()
            goal.follow_side = (self.WallFollow.Goal.FOLLOW_LEFT if kind == 'wall_left'
                                else self.WallFollow.Goal.FOLLOW_RIGHT)
            goal.max_runtime = self.Duration(sec=mc.WALL_FOLLOW_SECONDS)
            self.goal = _Goal(self.clients['wall'], goal, self.success_status)
        return not self.goal.failed

    def action_poll(self):
        if self.dry_run:
            return True
        return None if self.goal is None else self.goal.poll()

    def action_cancel(self):
        if self.goal is not None:
            self.goal.cancel()

    def call_estop(self, on):
        if self.dry_run:
            self.log(f'DRY RUN would call e_stop with e_stop_on={on}')
            return True
        if not self.estop_client.service_is_ready():
            return False
        request = self.EStop.Request()
        request.e_stop_on = bool(on)
        self.estop_future = self.estop_client.call_async(request)
        return True

    def estop_reply(self):
        if self.dry_run:
            return True
        f = self.estop_future
        if f is None or not f.done():
            return None
        # only "answered" counts: this base answers success=False even when the stop works (TurtleBot/MAINTENANCE.md),
        # so /wheel_status decides what happened
        return f.result() is not None

    def call_power(self):
        if self.dry_run:
            self.log('DRY RUN would call robot_power')
            return True
        if not self.power_client.service_is_ready():
            return False
        self.power_client.call_async(self.RobotPower.Request())
        return True

    def close(self):
        try:
            self.node.destroy_node()
        finally:
            self.rclpy.try_shutdown()


# ---------------------------------------------------------------- main
stop_signal = None


def on_signal(signum, frame):
    global stop_signal
    stop_signal = signal.Signals(signum).name


def main(argv=None):
    args = parse_args(argv)
    route_dir = args.route_dir or resolve_route_dir(os.environ)
    menu_file = args.menu_file or resolve_menu_file(os.environ)
    log_dir = os.path.expanduser(args.log_dir)
    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)
    try:
        io = RosMenuIO(args.dry_run, log_dir)
    except ImportError as e:
        print(f'SETUP FAILED: ROS 2 / TurtleBot 4 packages not found ({e}). Run this on the robot with the ROS '
              'environment loaded (source /etc/turtlebot4/setup.bash)', file=sys.stderr)
        return core.EXIT_REFUSED
    menu = mc.Menu(io, route_dir, log_dir, menu_file=menu_file, home=os.path.expanduser('~'))
    try:
        io.log(f'delivery_menu started{" (DRY RUN)" if args.dry_run else ""}, pid {os.getpid()}, menu file {menu_file}')
        menu.run(lambda: stop_signal is not None)
        io.log(f'leaving on {stop_signal}; a running mission and the navigation stack are left alone')
    finally:
        try:
            menu.shutdown()   # the goal this program started: cancel and wait for its end
        finally:
            io.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
