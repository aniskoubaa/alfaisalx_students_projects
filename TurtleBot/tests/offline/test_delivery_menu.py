"""Offline tests of the front-panel menu (TurtleBot/delivery/menu_core.py and the pure parts of delivery_menu.py): screens,
buttons, every state and transition, driven by a FakeIO with a virtual clock. No robot and no ROS needed.
Usage (from the repo root or from this folder): python test_delivery_menu.py
"""
import os
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
DELIVERY = os.path.normpath(os.path.join(HERE, '..', '..', 'delivery'))
sys.path.insert(0, DELIVERY)
import delivery_menu as dmenu  # noqa: E402  (ROS is imported lazily, so this works without ROS)
import menu_core as mc  # noqa: E402

fails = 0
count = 0


def check(name, cond, info=''):
    global fails, count
    count += 1
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else ''))
    if not cond:
        fails += 1


ROUTE_DIR = '/home/u/robot_code/routes/current'
OUT_DIR = '/home/u/robot_code/logs/delivery'
ROUTE_FILE = ROUTE_DIR + '/route.yaml'
HOME = '/home/u'
MENU_FILE = HOME + '/robot_code/menu/menu.yaml'
PROGRAM = HOME + '/robot_code/programs/lights.py'


# ---------------------------------------------------------------- fake I/O
class FakeIO(mc.MenuIO):
    def __init__(self, docked=True, route=True, stack=False, wheels=True, mission=None):
        self.t = 500.0
        self.docked_v, self.wheels_v = docked, wheels
        self.files = {ROUTE_FILE: 'route'} if route else {}
        self.stack_up = stack
        self.stop_file = False
        self.down = set()
        self.published, self.logs = [], []            # (time, text)
        self.calls = []
        self.stack_exit = None                         # exit code start_stack.sh gives (None = still running)
        self.stack_exit_after = 5.0                    # s after start_stack was called
        self.stack_started_at = None
        self.mission_code = -2                         # -2 = no mission running; None = running; else exit code
        self.mission_args = None
        self.action_result = None                      # result the running action will give
        self.action_after = 4.0
        self.action_started_at = None
        self.action_ok = True
        self.stack_stop_at, self.stop_takes = None, 2.0   # how long stop_stack.sh needs
        self.state_file = None                         # what mission_state() reads
        self.action_cancelled_at = None
        self.cancel_takes = 0.5                        # s until a cancelled action goal has ended (None = never)
        self.swept = 0                                 # cancel_actions calls; True is answered from sweep_ready on
        self.sweep_ready = 0.0
        self.estop_ok = self.power_ok = True
        self.estop_answer = True                       # the base's answer to e_stop: True, False, None (none)
        self.wheels_follow = True                      # /wheel_status follows an accepted e_stop
        self.cancel_done = True                        # the answer to nav_cancel: True, False (refused), None (none)
        self.stamps, self.real = {}, {}                # menu file stamps; real paths that differ from the path (links)
        self.custom_code = -2                          # -2 = no own program; None = running; else exit code
        self.custom_started_at = 0.0
        self.custom_exit_after = None                  # s after the start the program ends by itself (None = never)
        self.custom_exit_code = 0
        self.custom_dies_on = ('INT',)                 # signals that end it
        if mission is not None:
            self.mission_code = None

    # time
    def now(self):
        return self.t

    def wall_time(self):
        return 1793000000.0 + self.t

    def sleep(self, seconds):
        self.t += seconds

    # screen and buttons
    def publish(self, text):
        self.published.append((self.t, text))

    def buttons(self):
        return [i + 1 in self.down for i in range(4)]

    # robot state
    def docked(self):
        return self.docked_v

    def wheels_enabled(self):
        return self.wheels_v

    def stop_file_exists(self):
        return self.stop_file

    def path_exists(self, path):
        return path in self.files

    def read_text(self, path):
        return self.files.get(path, '')

    def log(self, line):
        self.logs.append((self.t, line))

    # processes
    def stack_running(self):
        if self.stack_stop_at is not None and self.t - self.stack_stop_at >= self.stop_takes:
            self.stack_up, self.stack_stop_at = False, None
        return self.stack_up

    def start_stack(self, route_dir, out_path):
        self.calls.append(('start_stack', route_dir, out_path))
        self.stack_started_at = self.t
        self.stack_exit = 0 if self.stack_exit is None else self.stack_exit

    def stack_poll(self):
        if self.stack_started_at is not None and self.t - self.stack_started_at >= self.stack_exit_after:
            if self.stack_exit == 0:
                self.stack_up = True
            return self.stack_exit
        return None

    def stack_cancel(self):
        self.calls.append(('stack_cancel',))
        self.stack_started_at = None

    def stop_stack_background(self):
        self.calls.append(('stop_stack',))
        self.stack_stop_at = self.t

    def start_mission(self, args, out_path):
        self.calls.append(('start_mission', tuple(args), out_path))
        self.mission_args = args
        self.mission_code = None

    def mission_poll(self):
        return None if self.mission_code is None else (mc.NO_CODE if self.mission_code == -2 else self.mission_code)

    def mission_state(self):
        return self.state_file

    def mission_interrupt(self):
        self.calls.append(('mission_interrupt',))
        return self.mission_code is None

    # actions and services
    def start_action(self, kind):
        self.calls.append(('start_action', kind))
        if not self.action_ok:
            return False
        self.action_started_at, self.action_cancelled_at = self.t, None
        return True

    def action_poll(self):
        if self.action_cancelled_at is not None:
            return False if self.cancel_takes is not None and self.t - self.action_cancelled_at >= self.cancel_takes \
                else None
        if self.action_started_at is None or self.action_result is None:
            return None
        return self.action_result if self.t - self.action_started_at >= self.action_after else None

    def action_cancel(self):
        self.calls.append(('action_cancel',))
        if self.action_cancelled_at is None:
            self.action_cancelled_at = self.t

    def cancel_actions(self):
        self.swept += 1
        return self.t >= self.sweep_ready

    def call_estop(self, on):
        self.calls.append(('estop', on))
        if self.estop_ok and self.estop_answer and self.wheels_follow:
            self.wheels_v = not on
        return self.estop_ok

    def estop_reply(self):
        return self.estop_answer

    def nav_cancel(self):
        self.calls.append(('nav_cancel',))
        return True

    def nav_cancel_done(self):
        return self.cancel_done

    def call_power(self):
        self.calls.append(('power',))
        return self.power_ok

    # own menu entries (menu file) and own programs
    def path_stamp(self, path):
        return self.stamps.get(path)

    def real_path(self, path):
        if path in self.real:
            return self.real[path]
        return path if path in self.files or path == HOME + '/robot_code' else None

    def custom_start(self, cmd, out_path):
        self.calls.append(('custom_start', tuple(cmd), out_path))
        self.custom_code = None
        self.custom_started_at = self.t

    def custom_poll(self):
        if self.custom_code is None and self.custom_exit_after is not None \
                and self.t - self.custom_started_at >= self.custom_exit_after:
            self.custom_code = self.custom_exit_code
        return mc.NO_CODE if self.custom_code == -2 else self.custom_code

    def custom_signal(self, name):
        self.calls.append(('custom_signal', name))
        if self.custom_code is None and name in self.custom_dies_on:
            self.custom_code = 130 if name == 'INT' else -15
        return True

    def set_menu_file(self, text):
        self.files[MENU_FILE] = text
        self.stamps[MENU_FILE] = (self.t, len(text))

    # helpers for the tests
    def called(self, name):
        return [c for c in self.calls if c[0] == name]


NO_CODE = mc.NO_CODE


def make(**kw):
    io = FakeIO(**kw)
    menu = mc.Menu(io, ROUTE_DIR, OUT_DIR)
    menu.start()
    menu.step()
    return io, menu


def run(io, menu, seconds):
    end = io.t + seconds - 1e-9
    while io.t < end:
        menu.step()
        io.sleep(mc.POLL)


def tap(io, menu, number, hold=0.3, after=0.3, read=True):
    if read and number == 1 and menu.state == 'confirm':
        run(io, menu, mc.CONFIRM_ARM_S)               # a person reads a question before answering it
    io.down.add(number)
    run(io, menu, hold)
    io.down.discard(number)
    run(io, menu, after)


def last(io):
    return io.published[-1][1] if io.published else None


def lines(text):
    return text.split('\n')


def fits(texts):
    return all(len(t.split('\n')) <= 5 and all(len(x) <= 18 for x in t.split('\n')) for t in texts)


def logged(io, text):
    return any(text in line for _, line in io.logs)


def go_to_mission(io, menu, kind_presses=(1, 1)):
    """From the menu on the trip entry: Select, Yes, wait for the stack if it has to start. Ends in the mission state."""
    for n in kind_presses:
        tap(io, menu, n)
    run(io, menu, 8.0)


# ---------------------------------------------------------------- pure helpers
check('fit: 5 lines of 18, leading spaces kept', mc.fit(['>Dock', ' Undock']) == '>Dock\n Undock'
      and mc.fit(['x' * 30]) == 'x' * 18 and len(mc.fit(['a'] * 9).split('\n')) == 5)
check('menu_lines: the chosen entry has the marker', mc.menu_lines(['A', 'B', 'C'], 1, 0) == [' A', '>B', ' C'])
check('scroll: down moves the cursor, the window follows after 5 entries', mc.scroll(0, 0, 8, 1) == (1, 0)
      and mc.scroll(4, 0, 8, 1) == (5, 1) and mc.scroll(7, 3, 8, 1) == (7, 3))
check('scroll: up at the top does nothing, up scrolls the window back', mc.scroll(0, 0, 8, -1) == (0, 0)
      and mc.scroll(3, 3, 8, -1) == (2, 2))
check('new_presses: only False -> True, the first sample is a baseline', mc.new_presses(None, [1, 0, 0, 0]) == []
      and mc.new_presses([0, 0, 0, 0], [0, 1, 0, 1]) == [2, 4] and mc.new_presses([0, 1, 0, 0], [0, 1, 0, 0]) == []
      and mc.new_presses([0, 1, 0, 0], [0, 0, 0, 0]) == [])
check('route_dir_from: default, env, and ~ expansion', mc.route_dir_from({}, '/home/u') == '/home/u/robot_code/routes/current'
      and mc.route_dir_from({'DELIVERY_ROUTE_DIR': '/data/r'}, '/home/u') == '/data/r'
      and mc.route_dir_from({'DELIVERY_ROUTE_DIR': '~/x'}, '/home/u') == '/home/u/x')
check('mission_args: full trip', mc.mission_args(ROUTE_DIR, 'full') == ['--route', ROUTE_FILE, '--yes'])
check('mission_args: home trip allows undocked', mc.mission_args(ROUTE_DIR, 'home')
      == ['--route', ROUTE_FILE, '--yes', '--trip', 'home', '--allow-undocked'])
check('mission_args never passes DELIVERY_PAUSE or anything else', 'DELIVERY_PAUSE' not in ' '.join(mc.mission_args(ROUTE_DIR, 'full')))
check('refusal_reason: finds the last reason in the mission output', mc.refusal_reason(
    '14:00:01 run=x REFUSING: battery 20 % is below the minimum 40 %\n14:00:02 run=x other\n') == 'battery 20 % is below the minimum 40 %')
check('refusal_reason: the last one wins, SETUP FAILED and ERROR and result lines count', mc.refusal_reason(
    'REFUSING: a\nERROR: b\n') == 'b' and mc.refusal_reason('x SETUP FAILED: missing /odom. Restart\n') == 'missing /odom. Restart'
      and mc.refusal_reason('12:00 run=1 result: refused (exit 2) Nav2 / AMCL did not become ready') == 'Nav2 / AMCL did not become ready'
      and mc.refusal_reason('nothing here') is None and mc.refusal_reason('') is None)
rl = mc.refusal_lines('the robot is not on the dock (put it on the dock, or use --allow-undocked)')
check('refusal_lines: Cannot start plus the reason cut to the screen', rl[0] == 'Cannot start' and len(rl) == 5
      and fits(['\n'.join(rl)]), str(rl))
check('refusal_lines: no reason still gives a screen', mc.refusal_lines(None)[0] == 'Cannot start' and 2 <= len(mc.refusal_lines(None)) <= 3)
check('out_name: menu_<date>_<time>.out', mc.out_name(1793000000.0).startswith('menu_') and mc.out_name(1793000000.0).endswith('.out')
      and len(mc.out_name(1793000000.0)) == len('menu_20261026_120000.out'))

# ---------------------------------------------------------------- the main menu
io, menu = make()
check('first screen: trip entry first, 5 entries, marker on the first',
      last(io) == '>Go to food court\n Dock\n Undock\n EStop\n Wall Follow Left', last(io))
io2, menu2 = make(docked=False)
check('undocked: the top entry is "Back to the lab"', lines(last(io2))[0] == '>Back to the lab', last(io2))
io3, menu3 = make(docked=None)
check('dock status unknown: the label is the safe default (food court)', lines(last(io3))[0] == '>Go to food court')
tap(io3, menu3, 1)
check('dock status unknown: Select on the trip shows a note and starts nothing', lines(last(io3))[0] == 'Waiting for'
      and not io3.called('start_stack') and not io3.called('start_mission'))

# scrolling
io, menu = make()
for _ in range(4):
    tap(io, menu, 4)
check('4 x Down: cursor on Wall Follow Left, window still at the top',
      last(io) == ' Go to food court\n Dock\n Undock\n EStop\n>Wall Follow Left', last(io))
tap(io, menu, 4)
check('5th Down scrolls the window by one', last(io) == ' Dock\n Undock\n EStop\n Wall Follow Left\n>Wall Follow Right', last(io))
for _ in range(5):
    tap(io, menu, 4)
check('Down at the bottom does nothing: last five entries, Help chosen', last(io) == ' Wall Follow Left\n Wall Follow Right\n Power\n EStop Release\n>Help', last(io))
tap(io, menu, 3)
check('Up moves the marker, the window stays', last(io).split('\n')[3] == '>EStop Release', last(io))
tap(io, menu, 2)
check('Back returns the cursor to the top', last(io) == '>Go to food court\n Dock\n Undock\n EStop\n Wall Follow Left', last(io))
tap(io, menu, 3)
check('Up at the top does nothing', last(io).split('\n')[0] == '>Go to food court')
check('all menu screens fit 5 x 18', fits([t for _, t in io.published]))

# publishing rhythm
io, menu = make()
n0 = len(io.published)
run(io, menu, 10.0)
check('the screen is published again every 3 s', 3 <= len(io.published) - n0 <= 4, str(len(io.published) - n0))
n0 = len(io.published)
io.down.add(2)
run(io, menu, 0.3)
check('button 2 (clears the override of the stock node) gets a re-publish right away', len(io.published) > n0
      and io.published[-1][0] - io.t > -0.5)
io.down.discard(2)
run(io, menu, 0.3)
io, menu = make()
io.down.add(4)
run(io, menu, 2.0)
check('Down held for 2 s moves the cursor once', menu.cursor == 1, str(menu.cursor))
io.down.discard(4)
run(io, menu, 0.3)
tap(io, menu, 4)
check('releasing and pressing again counts again', menu.cursor == 2)
io = FakeIO()
io.down.add(4)
menu = mc.Menu(io, ROUTE_DIR, OUT_DIR)
menu.start()
run(io, menu, 1.0)
check('a button held when the program starts does not count', menu.cursor == 0)
io.down.discard(4)
run(io, menu, 0.3)
tap(io, menu, 4)
check('...but the next press does', menu.cursor == 1)

# log
io, menu = make()
tap(io, menu, 4)
tap(io, menu, 3)
check('every press is logged with its button and state', logged(io, 'press 4 in state menu') and logged(io, 'press 3 in state menu'))
check('menu start is logged with the route dir', logged(io, 'menu started') and logged(io, ROUTE_DIR))

# ---------------------------------------------------------------- Help
io, menu = make()
for _ in range(8):
    tap(io, menu, 4)
tap(io, menu, 1)
check('Help screen', last(io) == '1 Select  2 Back\n3 Up  4 Down\nTop = delivery', last(io))
tap(io, menu, 3)
check('any press leaves Help for the menu', lines(last(io))[0].startswith(' ') or lines(last(io))[0].startswith('>'))

# ---------------------------------------------------------------- trip: Go to food court
io, menu = make()
tap(io, menu, 1)
check('trip: Select asks first', last(io) == 'Go to food court?\n1 = Yes\n2 = No', last(io))
check('trip: nothing starts without the second press', not io.calls, str(io.calls))
run(io, menu, 10.0)
check('trip: the question stays on the screen and nothing starts by itself', last(io).startswith('Go to food court?') and not io.calls)
tap(io, menu, 3)
tap(io, menu, 4)
check('trip: buttons 3 and 4 do nothing in the question', last(io).startswith('Go to food court?') and not io.calls)
tap(io, menu, 2)
check('trip: 2 = No goes back to the menu, nothing started', lines(last(io))[0] == '>Go to food court' and not io.calls)
tap(io, menu, 1)
tap(io, menu, 1)
check('trip: Yes with the stack not running starts the stack first (route dir, output file)',
      len(io.called('start_stack')) == 1 and io.called('start_stack')[0][1] == ROUTE_DIR
      and io.called('start_stack')[0][2].startswith(OUT_DIR + '/menu_') and not io.called('start_mission'), str(io.calls))
check('trip: stack start screen', last(io) == 'Starting\nabout 1 minute\n2 = Cancel', last(io))
run(io, menu, 8.0)
check('trip: when the stack is up the mission starts as a child (route, --yes, no --trip)',
      len(io.called('start_mission')) == 1 and io.mission_args == ['--route', ROUTE_FILE, '--yes'], str(io.calls))
check('trip: the mission output goes to the same menu_*.out file as the stack',
      io.called('start_mission')[0][2] == io.called('start_stack')[0][2])
check('trip: the menu draws the first screen while the mission loads', last(io) == 'Starting\nplease wait\n2 = Stop')
io.files[io.called('start_mission')[0][2]] = 'x [stop_button] armed\n'
run(io, menu, mc.ARMED_CHECK_S + 0.2)
check('trip: the armed line hands the screen to the mission', menu.state == 'mission')
n0 = len(io.published)
for n in (1, 2, 3, 4, 2, 2):
    tap(io, menu, n)
run(io, menu, 30.0)
check('while the mission runs the menu publishes NOTHING and ignores every button', len(io.published) == n0, str(len(io.published) - n0))
check('...but it logs the presses (so a physical press can be confirmed)', logged(io, 'press 2 in state mission'))
check('mission state: no second mission, no stack stop', len(io.called('start_mission')) == 1 and not io.called('stop_stack'))

# the mission ends at the dock with exit 0
io.docked_v = True
io.mission_code = 0
run(io, menu, 1.0)
check('mission exit 0 at the dock: the stack is stopped in the background (once)', len(io.called('stop_stack')) == 1)
n0 = len(io.published)
run(io, menu, 30.0)
check('result state: the text stays on the screen, drawn by the menu', menu.state == 'result' and last(io) == 'Delivery done')
tap(io, menu, 3)
check('result state: any press returns to the menu (cursor at the top)', lines(last(io))[0] == '>Go to food court')
check('...and the stack was not stopped again', len(io.called('stop_stack')) == 1)

# result: auto return after 60 s only when docked and exit 0
def finished(code, docked, wait):
    io, menu = make(stack=True)
    go_to_mission(io, menu)
    io.docked_v = docked
    io.mission_code = code
    run(io, menu, 1.0)
    n0 = len(io.published)
    run(io, menu, wait)
    return io, menu, len(io.published) - n0

io, menu, extra = finished(0, True, 59.0)
check('docked + exit 0: still the result after 59 s', menu.state == 'result' and last(io) == 'Delivery done')
run(io, menu, 3.0)
check('docked + exit 0: back to the menu by itself after 60 s', menu.state == 'menu' and lines(last(io))[0] == '>Go to food court')
io, menu, extra = finished(0, False, 90.0)
check('not docked + exit 0: stays in the result state, stack kept running', menu.state == 'result' and not io.called('stop_stack'))
io, menu, extra = finished(3, True, 90.0)
check('alarm (exit 3) at the dock: stack stopped but the NEED HELP text stays (no auto return)',
      menu.state == 'result' and len(io.called('stop_stack')) == 1 and last(io) == 'NEED HELP', last(io))
io, menu, extra = finished(130, False, 90.0)
check('stopped away from the dock (exit 130): result state, stack kept for Back to the lab', menu.state == 'result'
      and not io.called('stop_stack'))
io, menu, extra = finished(4, True, 65.0)
check('exit 4 (returned) at the dock also returns to the menu after 60 s', menu.state == 'menu')
io, menu, extra = finished(0, None, 90.0)
check('dock status unknown at the end: stack kept, no auto return', menu.state == 'result' and not io.called('stop_stack'))

# exit 2: refused
io, menu = make(stack=True)
go_to_mission(io, menu)
out = io.called('start_mission')[0][2]
io.files[out] = '12:00:00 run=a REFUSING: battery 20 % is below the minimum 40 %\n'
io.mission_code = 2
run(io, menu, 1.0)
check('exit 2: "Cannot start" and the reason from the output file', lines(last(io))[0] == 'Cannot start'
      and 'battery 20' in last(io) and fits([last(io)]), last(io))
tap(io, menu, 3)
check('exit 2: any press returns to the menu', lines(last(io))[0].lstrip('> ') == 'Go to food court')
io, menu = make(stack=True)
go_to_mission(io, menu)
io.files[io.called('start_mission')[0][2]] = 'x run=a result: refused (exit 2) Nav2 / AMCL did not become ready\n'
io.mission_code = 2
run(io, menu, 1.0)
check('exit 2: the reason of a refusal inside the mission is found too', 'Nav2' in last(io), last(io))
run(io, menu, mc.REFUSED_S + 1)
check('exit 2: the menu comes back by itself', menu.state == 'menu')

# stack already running at the dock
io, menu = make(stack=True)
go_to_mission(io, menu)
check('stack already running: no start_stack, the mission starts at once', not io.called('start_stack')
      and len(io.called('start_mission')) == 1)

# cancel while the stack starts
io, menu = make()
tap(io, menu, 1)
tap(io, menu, 1)
run(io, menu, 2.0)
tap(io, menu, 3)
tap(io, menu, 4)
check('stack start: 3 and 4 do nothing', menu.state == 'starting')
tap(io, menu, 2)
check('stack start: 2 cancels and stops the stack, no mission', io.called('stack_cancel') and io.called('stop_stack')
      and not io.called('start_mission') and last(io) == 'Cancelled', str(io.calls))
run(io, menu, 10.0)
check('stack start: after the cancel the menu is back and the mission never starts', menu.state == 'menu'
      and not io.called('start_mission'))

# start_stack.sh fails
io, menu = make()
io.stack_exit = 1
tap(io, menu, 1)
tap(io, menu, 1)
io.files[io.called('start_stack')[0][2]] = 'ERROR: /home/u/robot_code/routes/current/map.yaml is missing\n'
run(io, menu, 8.0)
check('stack start fails: "Cannot start" and the ERROR reason, no mission', lines(last(io))[0] == 'Cannot start'
      and 'map.yaml' in last(io).replace('\n', '') and not io.called('start_mission'), last(io))
io, menu = make()
io.stack_exit = 1
tap(io, menu, 1)
tap(io, menu, 1)
run(io, menu, 8.0)
check('stack start fails without a reason: still a screen', lines(last(io))[0] == 'Cannot start')
io, menu = make()
io.stack_exit_after = 10 ** 6
io.stack_exit = 0
tap(io, menu, 1)
tap(io, menu, 1)
run(io, menu, mc.STACK_START_TIMEOUT + 2)
check('stack start that never ends: cancelled after the timeout, no mission', io.called('stack_cancel')
      and not io.called('start_mission') and menu.state in ('note', 'menu'))

# no route
io, menu = make(route=False)
tap(io, menu, 1)
check('Go to food court without a saved route: refused at once with the 3 lines', last(io) == 'No route saved\nMap the route\nfirst', last(io))
check('...nothing started, no question asked', not io.calls and menu.state == 'note')
run(io, menu, mc.REFUSED_S + 1)
check('...and the menu comes back', menu.state == 'menu')
io, menu = make(route=False, stack=True)
tap(io, menu, 1)
check('no route is checked even with the stack running', lines(last(io))[0] == 'No route saved')

# the route is looked for in the right place
io = FakeIO(route=False)
io.files['/data/other/route.yaml'] = 'x'
menu = mc.Menu(io, '/data/other', OUT_DIR)
menu.start()
menu.step()
tap(io, menu, 1)
check('DELIVERY_ROUTE_DIR style folder: the route.yaml in it is found', last(io).startswith('Go to food court?'))

# ---------------------------------------------------------------- trip: Back to the lab
io, menu = make(docked=False, stack=False)
tap(io, menu, 1)
check('Back to the lab without the stack: "Not on the map" and nothing else',
      last(io) == 'Not on the map\nUse the controller\nthen Dock', last(io))
check('...the stack is never started away from the dock', not io.called('start_stack') and not io.called('start_mission')
      and [c for c in io.calls if c != ('nav_cancel',)] == [])   # only the start-up cancel
tap(io, menu, 1)
check('...even if the person presses Select again', not io.called('start_stack'))
run(io, menu, 30.0)
check('...and again after the note', not io.called('start_stack') and menu.state == 'menu')

io, menu = make(docked=False, stack=True)
tap(io, menu, 1)
check('Back to the lab with the stack running: asks first', last(io) == 'Back to the lab?\n1 = Yes\n2 = No', last(io))
check('...nothing started yet', [c for c in io.calls if c != ('nav_cancel',)] == [])
tap(io, menu, 1)
check('...Yes: the mission starts with --trip home --allow-undocked and no stack start',
      io.mission_args == ['--route', ROUTE_FILE, '--yes', '--trip', 'home', '--allow-undocked'] and not io.called('start_stack'),
      str(io.calls))
io.files[io.called('start_mission')[0][2]] = 'x [stop_button] armed\n'
run(io, menu, mc.ARMED_CHECK_S + 0.2)
n0 = len(io.published)
run(io, menu, 30.0)
check('...and the menu is silent once the mission has loaded', len(io.published) == n0)
io.mission_code = 4
run(io, menu, 1.0)
check('home trip ended not docked (exit 4): result state, stack kept', menu.state == 'result' and not io.called('stop_stack'))
io.docked_v = True
run(io, menu, 61.0)
check('...docked later: back to the menu after 60 s from the end of the mission', menu.state == 'menu')

io, menu = make(docked=False, stack=True, route=False)
tap(io, menu, 1)
check('Back to the lab without a route file: No route saved', lines(last(io))[0] == 'No route saved')

# the dock status changes while the question is on the screen
io, menu = make(docked=True)
tap(io, menu, 1)
io.docked_v = False
tap(io, menu, 1)
check('dock status changes during the question: refused, nothing started', lines(last(io))[0] == 'Status changed'
      and not io.calls)
io, menu = make(docked=True)
tap(io, menu, 1)
io.files.pop(ROUTE_FILE)
tap(io, menu, 1)
check('route disappears during the question: refused at Yes', lines(last(io))[0] == 'No route saved' and not io.calls)

# stop file
io, menu = make()
io.stop_file = True
tap(io, menu, 1)
check('~/STOP exists: the trip is refused with a clear text', lines(last(io))[0] == 'STOP file is set' and not io.calls)

# a mission is already running (started by hand): the menu does not start another
io, menu = make()
io.mission_code = None
tap(io, menu, 1)
check('another mission running: no second trip', lines(last(io))[0] == 'A delivery' and not io.called('start_mission'))

# ---------------------------------------------------------------- adopting a running mission after a menu restart
io = FakeIO()
io.mission_code = None
menu = mc.Menu(io, ROUTE_DIR, OUT_DIR)
menu.start()
run(io, menu, 10.0)
check('menu restarted while a mission runs: it stays silent and does not touch the mission', not io.published
      and menu.state == 'mission' and not io.calls)
tap(io, menu, 1)
check('...buttons are ignored', not io.published)
io.docked_v = True
io.mission_code = mc.NO_CODE
run(io, menu, 1.0)
check('...when it ends (code unknown) the result state starts, the stack is stopped at the dock', menu.state == 'result'
      and len(io.called('stop_stack')) == 1)

# ---------------------------------------------------------------- the seconds before the mission listens to the buttons
def loading(**kw):
    """Yes was pressed with the stack already up: the mission has been started and is loading."""
    io, menu = make(stack=True, **kw)
    tap(io, menu, 1)
    tap(io, menu, 1)
    return io, menu, io.called('start_mission')[0][2]


io, menu, out = loading()
check('mission started: the menu keeps the screen, 2 = Stop is on it', menu.state == 'loading'
      and last(io) == 'Starting\nplease wait\n2 = Stop', last(io))
tap(io, menu, 3)
tap(io, menu, 4)
tap(io, menu, 1)
check('...1, 3 and 4 do nothing and start no stock entry', menu.state == 'loading' and not io.called('mission_interrupt')
      and len(io.called('start_mission')) == 1 and last(io) == 'Starting\nplease wait\n2 = Stop', last(io))
check('...the mission gets no SIGINT by itself', not io.called('mission_interrupt'))
now = len(io.published)
run(io, menu, mc.REPUBLISH_S + 0.5)
check('...the text is published again while it loads (the stock node may have drawn over it)', len(io.published) > now)
tap(io, menu, 2)
check('button 2 while it loads: SIGINT, screen says Stopping', io.called('mission_interrupt') == [('mission_interrupt',)]
      and last(io) == 'Stopping\nplease wait', last(io))
tap(io, menu, 2)
run(io, menu, 1.0)
tap(io, menu, 2)
check('...more presses send no second SIGINT', len(io.called('mission_interrupt')) == 1)
io.mission_code = mc.EXIT_STOPPED
run(io, menu, 1.0)
check('...the mission exits 130 at the dock: Stopped, the stack is stopped', menu.state == 'result'
      and last(io) == 'Stopped' and len(io.called('stop_stack')) == 1, last(io))
tap(io, menu, 1)
check('...any press returns to the menu, no new trip', menu.state == 'menu' and len(io.called('start_mission')) == 1)

io, menu, out = loading()
tap(io, menu, 2)
io.mission_code = -9       # the real code would be -2 (SIGINT), which this fake reserves for "no mission"
run(io, menu, 1.0)
check('killed by the SIGINT before its handler was set (negative code): still Stopped, not "Trip ended"',
      menu.state == 'result' and last(io) == 'Stopped', last(io))

io, menu, out = loading(docked=True)
io.files[out] = 'x\n12:00:00 run=a [stop_button] armed\n'
run(io, menu, mc.ARMED_CHECK_S + 0.2)
now = len(io.published)
check('armed line in the output: the mission owns the screen and the buttons', menu.state == 'mission')
run(io, menu, mc.REPUBLISH_S + 1.0)
tap(io, menu, 2)
check('...the menu stays silent and sends no SIGINT, the mission handles button 2', len(io.published) == now
      and not io.called('mission_interrupt'))

io, menu, out = loading()
run(io, menu, mc.MISSION_LOAD_S + 1.0)
now = len(io.published)
check('no armed line ever: after MISSION_LOAD_S the menu leaves the screen to the mission', menu.state == 'mission')
run(io, menu, mc.REPUBLISH_S + 1.0)
check('...and stays silent, it cannot draw over a prompt', len(io.published) == now)

io, menu, out = loading()
io.files[out] = 'x REFUSING: battery too low\n'
io.mission_code = mc.EXIT_REFUSED
run(io, menu, 1.0)
check('mission refuses while it loads: Cannot start with the reason', lines(last(io))[0] == 'Cannot start'
      and not io.called('mission_interrupt'), last(io))

io, menu, out = loading()
tap(io, menu, 2)
io.mission_code = 0   # the SIGINT lost the race against a very short mission: keep the mission's own result
io.files[out] = 'x [show] Delivered\n'
run(io, menu, 1.0)
check('a known exit code is kept even after a SIGINT', menu.result_code == 0 and last(io) == 'Delivered', last(io))
io, menu, out = loading()
tap(io, menu, 2)
io.mission_code = 130
run(io, menu, 3.0)            # the stack is stopped (the fake takes 2 s)
tap(io, menu, 1)
tap(io, menu, 1)
tap(io, menu, 1)
run(io, menu, 5.0)            # the stack was stopped after the last trip, so it starts first
check('the next trip after a stop while loading starts clean', menu.state == 'loading'
      and last(io) == 'Starting\nplease wait\n2 = Stop', last(io))

# ---------------------------------------------------------------- Dock, Undock, Wall Follow
def at_entry(n, **kw):
    io, menu = make(**kw)
    for _ in range(n):
        tap(io, menu, 4)
    return io, menu


io, menu = at_entry(1, docked=False)
io.action_result = True
tap(io, menu, 1)
check('Dock: the action starts and the screen says Docking... with 2 = Cancel', io.called('start_action') == [('start_action', 'dock')]
      and last(io) == 'Docking...\n2 = Cancel', last(io))
run(io, menu, 5.0)
check('Dock worked: "Docked" for a few seconds', last(io) == 'Docked', last(io))
run(io, menu, mc.NOTE_S + 0.5)
check('...then the menu', menu.state == 'menu')
io, menu = at_entry(1, docked=False)
io.action_result = False
tap(io, menu, 1)
run(io, menu, 5.0)
check('Dock failed: "Dock failed"', last(io) == 'Dock failed', last(io))
io, menu = at_entry(1, docked=False)
io.action_result = True
tap(io, menu, 1)
run(io, menu, 1.0)
tap(io, menu, 3)
tap(io, menu, 4)
check('Dock running: 3 and 4 do nothing', menu.state == 'action')
io.cancel_takes = 4.0
tap(io, menu, 2)
check('Dock running: 2 cancels the goal, "Cancelling" while it has not ended',
      io.called('action_cancel') and last(io) == 'Cancelling\nplease wait' and menu.state == 'cancelling', last(io))
tap(io, menu, 1)
tap(io, menu, 3)
check('...no button starts anything meanwhile', menu.state == 'cancelling' and len(io.called('start_action')) == 1)
run(io, menu, 3.0)
check('..."Cancelled" once the goal has ended', last(io) == 'Cancelled', last(io))
run(io, menu, 10.0)
check('...the late result of the cancelled goal is not shown', menu.state == 'menu')
io, menu = at_entry(1, docked=False)
io.action_result = None   # the goal never finishes
tap(io, menu, 1)
run(io, menu, mc.ACTION_TIMEOUT['dock'] + 2)
check('Dock that never finishes: cancelled after its timeout, "Dock failed"', io.called('action_cancel')
      and last(io) == 'Dock failed', last(io))
io, menu = at_entry(1, docked=False)
io.action_result, io.cancel_takes = None, None   # the base never ends the goal
tap(io, menu, 1)
tap(io, menu, 2)
run(io, menu, mc.ACTION_CANCEL_WAIT - 2.0)
check('a cancel the base does not answer: still "Cancelling" for ACTION_CANCEL_WAIT', menu.state == 'cancelling')
run(io, menu, 3.0)
check('...then "Not confirmed", the cancel is sent once more, and the menu is usable again',
      last(io) == 'Not confirmed\ncheck the robot' and len(io.called('action_cancel')) == 2, last(io))
run(io, menu, 20.0)
check('...it comes back to the menu', menu.state == 'menu')
for takes_, most_ in ((1.0, 2.0), (None, mc.EXIT_CANCEL_WAIT + 0.5)):
    io, menu = at_entry(1, docked=False)
    io.action_result, io.cancel_takes = None, takes_
    tap(io, menu, 1)
    start_ = io.t
    menu.shutdown()
    check(f'the program ends during a Dock: cancels and waits for its end, {most_} s at most ({takes_})',
          io.called('action_cancel') and (takes_ or mc.EXIT_CANCEL_WAIT) - 0.2 <= io.t - start_ <= most_,
          f'{io.t - start_:.1f}')
io, menu = at_entry(0)
start_ = io.t
menu.shutdown()
check('the program ends with no action running: nothing is cancelled', not io.called('action_cancel')
      and io.t == start_)
io = FakeIO()
io.sweep_ready = io.t + 3.0
menu = mc.Menu(io, ROUTE_DIR, OUT_DIR)
menu.start()
run(io, menu, 10.0)
n_ = io.swept
run(io, menu, 5.0)
check('at the start the base actions are cancelled, asked again until the servers are there, then no more',
      n_ > 1 and io.swept == n_, f'{n_} {io.swept}')
io = FakeIO()
io.sweep_ready = io.t + 1e9
menu = mc.Menu(io, ROUTE_DIR, OUT_DIR)
menu.start()
run(io, menu, mc.ACTION_SWEEP_S + 1.0)
n_ = io.swept
run(io, menu, 5.0)
check('...given up after ACTION_SWEEP_S', n_ > 1 and io.swept == n_, f'{n_} {io.swept}')
for what_, kw_ in (('a mission runs', {'mission': True}),):
    io = FakeIO(**kw_)
    menu = mc.Menu(io, ROUTE_DIR, OUT_DIR)
    menu.start()
    run(io, menu, 5.0)
    check(f'{what_} at the start: its dock and undock goals are not cancelled', io.swept == 0, str(io.swept))
io, menu = at_entry(1, docked=False)
io.sweep_ready = io.t + 1e9
menu.sweep_until = io.t + mc.ACTION_SWEEP_S
tap(io, menu, 1)
n_ = io.swept
run(io, menu, 2.0)
check('a goal the menu starts is never cancelled by the start-up sweep', menu.sweep_until is None and io.swept == n_)

ros = object.__new__(dmenu.RosMenuIO)
asked_, ready_ = [], {'dock': True, 'undock': False, 'wall_follow': True}
ros.dry_run, ros.CancelGoal = False, type('C', (), {'Request': staticmethod(lambda: 'every goal')})
ros.action_cancel_clients = {
    n: type('Cl', (), {'service_is_ready': lambda s, n=n: ready_[n],
                       'call_async': lambda s, q, n=n: asked_.append((n, q))})() for n in ready_}
ros.uncancelled = set(ready_)
check('RosMenuIO.cancel_actions: every goal of each ready server, and not done while one is not there',
      ros.cancel_actions() is False and asked_ == [('dock', 'every goal'), ('wall_follow', 'every goal')], str(asked_))
ready_['undock'] = True
check('...the missing one later, the others not again', ros.cancel_actions() is True
      and asked_[2:] == [('undock', 'every goal')], str(asked_))

io, menu = at_entry(1, docked=False)
io.action_result = None
tap(io, menu, 1)
io.stop_file = True
run(io, menu, 1.0)
check('~/STOP cancels a running action', io.called('action_cancel'))
io, menu = at_entry(1, docked=False)
io.stop_file = True
tap(io, menu, 1)
check('~/STOP blocks a new action', not io.called('start_action') and lines(last(io))[0] == 'STOP file is set')
io, menu = at_entry(2, docked=True)
io.action_result = True
tap(io, menu, 1)
check('Undock: Undocking... screen', io.called('start_action') == [('start_action', 'undock')]
      and last(io) == 'Undocking...\n2 = Cancel', last(io))
run(io, menu, 5.0)
check('Undock worked', last(io) == 'Undocked')
io, menu = at_entry(2, docked=True)
io.action_ok = False
tap(io, menu, 1)
check('an action that cannot be sent: "Undock failed" at once', last(io) == 'Undock failed')

io, menu = at_entry(4, docked=True)
tap(io, menu, 1)
check('Wall Follow Left while docked: "Undock first", nothing sent', last(io) == 'Undock first' and not io.called('start_action'))
io, menu = at_entry(5, docked=True)
tap(io, menu, 1)
check('Wall Follow Right while docked: "Undock first", nothing sent', last(io) == 'Undock first' and not io.called('start_action'))
io, menu = at_entry(4, docked=False)
io.action_result = True
tap(io, menu, 1)
check('Wall Follow Left undocked: starts, screen with 2 = Cancel', io.called('start_action') == [('start_action', 'wall_left')]
      and last(io) == 'Wall following\nleft side\n2 = Cancel', last(io))
run(io, menu, 5.0)
check('Wall follow done', last(io) == 'Wall follow done')
io, menu = at_entry(5, docked=False)
io.action_result = False
tap(io, menu, 1)
run(io, menu, 5.0)
check('Wall Follow Right failed', last(io) == 'Wall follow failed')
check('Wall follow timeout is as long as the goal plus a margin', mc.ACTION_TIMEOUT['wall_left'] > mc.WALL_FOLLOW_SECONDS)

# ---------------------------------------------------------------- EStop and Power
io, menu = at_entry(3, wheels=True)
tap(io, menu, 1)
check('EStop with wheels enabled: e_stop_on=True and "EStop ON"', io.called('estop') == [('estop', True)] and last(io) == 'EStop ON', str(io.calls))
run(io, menu, mc.NOTE_S + 0.5)
check('...the menu comes back', menu.state == 'menu')
for wheels_ in (False, None):
    io, menu = at_entry(3, wheels=wheels_)
    tap(io, menu, 1)
    check(f'EStop only ever sets the stop (wheels enabled: {wheels_})', io.called('estop') == [('estop', True)], str(io.calls))
io, menu = at_entry(3)
tap(io, menu, 1)
tap(io, menu, 1)
tap(io, menu, 1)
check('three presses on EStop never release it', ('estop', False) not in io.called('estop'), str(io.calls))
io, menu = at_entry(3)
io.estop_ok = False
tap(io, menu, 1)
check('EStop service missing: "EStop failed"', last(io) == 'EStop failed')
for answer_, follow_, shown_ in ((False, True, 'EStop failed'), (None, True, 'EStop sent'), (True, False, 'EStop sent')):
    io, menu = at_entry(3)
    io.estop_answer, io.wheels_follow = answer_, follow_
    tap(io, menu, 1)
    run(io, menu, mc.ESTOP_WAIT)
    check(f'base answers {answer_}, wheels follow {follow_}: no "EStop ON", "{shown_}"',
          not any('EStop ON' in text for _, text in io.published) and lines(last(io))[0] == shown_ and fits([last(io)]),
          last(io))

io, menu = at_entry(7, wheels=False)
tap(io, menu, 1)
check('EStop Release asks first', last(io) == 'Release EStop?\n1 = Yes\n2 = No' and not io.calls, last(io))
tap(io, menu, 1)
check('...Yes releases, "EStop off"', io.called('estop') == [('estop', False)] and last(io) == 'EStop off', (str(io.calls), last(io)))
io, menu = at_entry(7, wheels=False)
tap(io, menu, 1)
tap(io, menu, 2)
check('...No releases nothing', menu.state == 'menu' and not io.calls)
io, menu = at_entry(7, wheels=False, stack=True)
io.cancel_done = None
tap(io, menu, 1)
menu.cancel_at = io.t + mc.CONFIRM_ARM_S      # still unconfirmed when Yes is pressed
tap(io, menu, 1)
check('no release while a navigation goal is not confirmed cancelled', not io.called('estop')
      and lines(last(io))[0] == 'Stopping the', (str(io.calls), last(io)))

io, menu = at_entry(6)
tap(io, menu, 1)
check('Power asks first', last(io) == 'Power off?\n1 = Yes\n2 = No' and not io.calls, last(io))
tap(io, menu, 2)
check('Power: 2 = No does nothing', not io.calls and menu.state == 'menu')
tap(io, menu, 1)
run(io, menu, 10.0)
check('Power: no call while the question waits', not io.calls and last(io).startswith('Power off?'))
tap(io, menu, 1)
check('Power: after Yes the service is called once', io.called('power') == [('power',)] and last(io) == 'Powering off')
io, menu = at_entry(6)
io.power_ok = False
tap(io, menu, 1)
tap(io, menu, 1)
check('Power service missing: "Power failed"', last(io) == 'Power failed')

# ---------------------------------------------------------------- every screen fits the display
io, menu = make(stack=True)
tap(io, menu, 1)
tap(io, menu, 1)
check('every text ever published fits 5 x 18 (food court run)', fits([t for _, t in io.published]))
check('no published text contains a tab or an empty screen', all(t.strip() and '\t' not in t for _, t in io.published))

# ---------------------------------------------------------------- run loop and the adapter module
io = FakeIO()
menu = mc.Menu(io, ROUTE_DIR, OUT_DIR)
ticks = []
menu.run(lambda: (ticks.append(1), len(ticks) > 50)[1])
check('run(): steps until should_stop says so, publishes the first screen', len(io.published) >= 1 and io.t > 500.0)

check('menu_core imports no ROS', 'rclpy' not in open(os.path.join(DELIVERY, 'menu_core.py'), encoding='utf-8').read())
check('delivery_menu imports ROS only inside functions', not any(
    ln.startswith(('import rclpy', 'from rclpy', 'from irobot', 'from std_msgs', 'from turtlebot4'))
    for ln in open(os.path.join(DELIVERY, 'delivery_menu.py'), encoding='utf-8').read().splitlines()))
check('delivery_menu.parse_args --help style options exist', dmenu.parse_args(['--dry-run']).dry_run is True
      and dmenu.parse_args([]).dry_run is False)
check('delivery_menu: route dir comes from the environment', dmenu.resolve_route_dir({'DELIVERY_ROUTE_DIR': '/x/y'}) == '/x/y')
check('delivery_menu: the stack pattern is the one the stop script uses', dmenu.STACK_PATTERN == 'delivery_stack.launch.py')
check('delivery_menu: the mission pattern is the one deploy.py uses', dmenu.MISSION_PATTERN == 'delivery_mission.py')

# ---------------------------------------------------------------- the stock node clears the text when 2 is RELEASED
io, menu = make()
io.down.add(2)
run(io, menu, 0.3)
io.down.discard(2)
n0 = len(io.published)
menu.step()                                              # the step that sees the release
io.sleep(mc.POLL)
run(io, menu, 0.4)
check('button 2: the screen is published again after the release, not only at the press', len(io.published) - n0 >= 3,
      str(len(io.published) - n0))
n0 = len(io.published)
run(io, menu, 1.5)
check('...and only for a moment, no flood afterwards', len(io.published) - n0 <= 3, str(len(io.published) - n0))

# ---------------------------------------------------------------- a double or triple press must not answer a question
io, menu = make()
for _ in range(3):
    tap(io, menu, 1, hold=0.2, after=0.2, read=False)
check('double press: the question stays, nothing starts', menu.state == 'confirm' and not io.calls, str(io.calls))
for _ in range(8):
    tap(io, menu, 1, hold=0.2, after=0.2, read=False)
check('steady impatient pressing never starts a trip', menu.state == 'confirm' and not io.calls, str(io.calls))
tap(io, menu, 2, read=False)
check('double press: 2 = No is taken at once', menu.state == 'menu' and not io.calls, menu.state)
tap(io, menu, 1)
tap(io, menu, 1)
check('...and a Yes after the question has been read starts the trip', len(io.called('start_stack')) == 1, str(io.calls))
io, menu = make(docked=False, stack=True)
menu._mission_ended(1, io.t)                             # an alarm is on the screen
for _ in range(3):
    tap(io, menu, 1, hold=0.2, after=0.2, read=False)
check('three presses on an alarm screen do not send the robot home', menu.state == 'confirm'
      and not io.called('start_mission'), str(io.calls))

# ---------------------------------------------------------------- an unanswered question expires
for name, downs in (('trip', 0), ('power', 6)):
    io, menu = make()
    for _ in range(downs):
        tap(io, menu, 4)
    tap(io, menu, 1)
    check(f'{name}: the question is asked', menu.state == 'confirm', (menu.state, last(io)))
    run(io, menu, mc.CONFIRM_EXPIRE_S)
    check(f'{name}: with no answer the menu comes back, nothing done', menu.state == 'menu' and menu.pending is None
          and not io.calls, (menu.state, str(io.calls)))
    tap(io, menu, 1)
    check(f'{name}: a later press only asks again', menu.state == 'confirm' and not io.calls, (menu.state, str(io.calls)))

# ---------------------------------------------------------------- contact bounce (a physical button is not clean)
io, menu = make()
tap(io, menu, 1, hold=0.1, after=0.1)                    # Select on "Go to food court": the question comes up
check('bounce: first press opens the question', menu.state == 'confirm', menu.state)
tap(io, menu, 1, hold=0.1, after=0.3, read=False)        # 0.2 s later is a real second press
check('bounce: a press 0.2 s later still counts', logged(io, 'Yes ignored') and not logged(io, 'contact bounce'))
io, menu = make()
menu.last_press = io.t                                   # a press just counted
io.down.add(1)
menu.step()
check('bounce: a second edge straight after a press is ignored', menu.state == 'menu' and logged(io, 'contact bounce'),
      menu.state)
io.down.discard(1)

# ---------------------------------------------------------------- whoever walks up finds the delivery on top
io, menu = make()
tap(io, menu, 4)
tap(io, menu, 4)
check('idle: the cursor stays where it is for now', last(io).split('\n')[2] == '>Undock', last(io))
run(io, menu, 29.0)
check('idle: still there before 30 s', last(io).split('\n')[2] == '>Undock', last(io))
run(io, menu, 2.0)
check('idle: after 30 s without a press the cursor is back on the top entry', last(io).split('\n')[0] == '>Go to food court', last(io))
io, menu = make()
tap(io, menu, 4)
tap(io, menu, 1)
check('Dock while docked: "Already docked", no goal sent', last(io) == 'Already docked' and not io.called('start_action'), last(io))
io, menu = make(docked=False)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 1)
check('Undock while not docked: "Not docked", no goal sent', last(io) == 'Not docked' and not io.called('start_action'), last(io))

# ---------------------------------------------------------------- the result screen comes from the mission's output
check('last_shown: the last [show] line wins, split into lines', mc.last_shown(
    '12:00 run=1 [show] Going | home\n12:01 run=1 [chime] x\n12:02 run=1 [show] Stopped\n12:03 run=1 result: x') == ['Stopped'])
check('last_shown: none in the text', mc.last_shown('nothing') is None and mc.last_shown('') is None)
io, menu = make(stack=True)
go_to_mission(io, menu)
io.files[io.called('start_mission')[0][2]] = 'x [show] Your food is here | >Done, thank you | Press button 1\n'
io.docked_v = True
io.mission_code = 0
run(io, menu, 1.0)
check('result: the mission\'s last screen is drawn', last(io) == 'Your food is here\n>Done, thank you\nPress button 1', last(io))
run(io, menu, 90.0)
check('result: food still waiting: the message stays, no return to the menu by itself', menu.state == 'result')

# ================================================================ the menu file (own entries, hidden entries)
BASE = '''
entries:
  - id: lights
    label: Lights demo
    program: ~/robot_code/programs/lights.py
    after: dock
'''


def make_file(text=None, with_program=True, **kw):
    io = FakeIO(**kw)
    if with_program:
        io.files[PROGRAM] = 'print(1)'
    if text is not None:
        io.set_menu_file(text)
    menu = mc.Menu(io, ROUTE_DIR, OUT_DIR, menu_file=MENU_FILE, home=HOME)
    menu.start()
    menu.step()
    return io, menu


def screen_lines(io):
    return last(io).split('\n')


def goto_entry(io, menu, label):
    """Press 4 until the cursor is on the entry with this label."""
    for _ in range(20):
        if any(x == '>' + label for x in menu.screen()):
            return
        tap(io, menu, 4)


# ---- missing, invalid and valid files
io, menu = make_file(None)
check('menu file missing: today\'s menu, the problem is only logged, no note', menu.state == 'menu'
      and [x[1:] for x in screen_lines(io)] == ['Go to food court', 'Dock', 'Undock', 'EStop', 'Wall Follow Left']
      and logged(io, 'no menu file'), (menu.state, last(io)))
io, menu = make_file('hide: [dock]\n')
check('menu file invalid: a short note at start, the error is logged', menu.state == 'note' and screen_lines(io)[0] == 'Menu file error'
      and fits([last(io)]) and logged(io, 'menu file rejected') and logged(io, 'locked'), (menu.state, last(io)))
tap(io, menu, 3)
check('menu file invalid: a press dismisses the note and the menu is exactly today\'s menu', menu.state == 'menu'
      and menu.keys == list(mc.ENTRIES) and last(io).split('\n')[0] == '>Go to food court', (menu.state, last(io)))
io, menu = make_file('entries: [unclosed')
check('menu file broken YAML: standard menu and a note, no crash', menu.state == 'note' and menu.keys == list(mc.ENTRIES))
io, menu = make_file(BASE)
check('menu file valid: own entry below Dock', menu.state == 'menu' and screen_lines(io) == ['>Go to food court', ' Dock', ' Lights demo', ' Undock', ' EStop'],
      screen_lines(io))
check('menu file valid: the trip entry is first and the log says what was loaded', menu.keys[0] == 'trip' and logged(io, 'menu file loaded'))
io, menu = make_file('hide: [undock, wall_left, wall_right, help]\n')
check('hide: the hidden entries are gone, Dock EStop Power EStop Release stay',
      menu.keys == ['trip', 'dock', 'estop', 'power', 'estop_release']
      and screen_lines(io) == ['>Go to food court', ' Dock', ' EStop', ' Power', ' EStop Release'], screen_lines(io))
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
check('hide: the cursor stops on the last entry', screen_lines(io)[-1] == '>EStop Release', screen_lines(io))
many = 'entries:\n' + ''.join(f'  - {{id: e{i}, label: Entry {i}, program: a.py}}\n' for i in range(8))
io, menu = make_file(many)
for _ in range(16):
    tap(io, menu, 4)
check('17 entries: scrolling shows 5 lines and reaches the last one', len(screen_lines(io)) == 5 and screen_lines(io)[-1] == '>Entry 7', screen_lines(io))
io, menu = make_file(BASE, docked=False)
check('trip label still follows the dock status with a menu file', screen_lines(io)[0] == '>Back to the lab', screen_lines(io))

# ---- pick up changes when the menu returns to the top menu
io, menu = make_file(None)
io.set_menu_file(BASE)
run(io, menu, 5.0)
check('reload: a change is not read while the menu just sits there', 'lights' not in menu.keys)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 4)
tap(io, menu, 1)         # Help
check('reload: help screen is up', menu.state == 'help')
tap(io, menu, 1)         # any press: back to the menu
check('reload: the file is read when the menu comes back, no restart', menu.state == 'menu' and 'lights' in menu.keys
      and logged(io, 'menu file loaded'), (menu.state, menu.keys))
n = len([1 for _, line in io.logs if 'menu file loaded' in line])
tap(io, menu, 1)
tap(io, menu, 1)
check('reload: the same file (same stamp) is not read again', len([1 for _, line in io.logs if 'menu file loaded' in line]) == n)
io, menu = make_file(BASE)
goto_entry(io, menu, 'Lights demo')
io.set_menu_file(BASE.replace('Lights demo', 'Lights show').replace('after: dock', 'after: trip'))
tap(io, menu, 1)         # select: asks nothing, starts the program (no confirm)
check('reload: not while the program runs, the screen keeps the old label', menu.state == 'custom'
      and screen_lines(io)[0] == 'Lights demo', (menu.state, last(io)))
io.custom_exit_after, io.custom_exit_code = 0.5, 0
run(io, menu, 1.0)
tap(io, menu, 1)         # any press: back to the menu, the new file is read now
check('reload: after the program the menu reads the file again', menu.state == 'menu' and 'Lights show' in menu.labels(), menu.labels())
io, menu = make_file(BASE)
goto_entry(io, menu, 'Lights demo')
io.set_menu_file(BASE.replace('after: dock', 'after: trip'))
run(io, menu, 31.0)      # idle: the cursor falls back to the top, and the menu file is read again
check('reload: the idle return to the top reads the file too', menu.keys[:2] == ['trip', 'lights'] and menu.cursor == 0, menu.keys)
io, menu = make_file(BASE)
goto_entry(io, menu, 'Lights demo')
io.set_menu_file(BASE.replace('after: dock', 'after: trip'))
tap(io, menu, 3)         # a press that does not leave the menu does not reload
check('reload: moving the cursor in the menu does not reload', menu.keys[2] == 'lights')
io, menu = make_file(BASE)
io.set_menu_file('hide: [trip]\n')
goto_entry(io, menu, 'Help')
tap(io, menu, 1)
tap(io, menu, 1)
check('reload: a file that became invalid gives a note and today\'s menu', menu.state == 'note' and screen_lines(io)[0] == 'Menu file error'
      and menu.keys == list(mc.ENTRIES), (menu.state, menu.keys))
io, menu = make_file(BASE)
del io.files[MENU_FILE]
del io.stamps[MENU_FILE]
goto_entry(io, menu, 'Help')
tap(io, menu, 1)
tap(io, menu, 1)
check('reload: a file that was removed gives today\'s menu, no note', menu.state == 'menu' and menu.keys == list(mc.ENTRIES)
      and logged(io, 'menu file removed'), (menu.state, menu.keys))
io, menu = make_file(BASE)
goto_entry(io, menu, 'Dock')
io.set_menu_file('hide: [wall_left]\n')
tap(io, menu, 1)         # Dock: the robot is docked, a note comes up; any press returns to the menu
tap(io, menu, 1)
check('reload: after a note the new file is in use and the cursor is on a real entry', 'wall_left' not in menu.keys
      and menu.cursor < len(menu.keys), (menu.state, menu.keys, menu.cursor))
check('reload: the cursor stays on the same entry when it is still there', menu.keys[menu.cursor] == 'dock', (menu.cursor, menu.keys))

# ---- running an own entry
def lights(io, menu):
    goto_entry(io, menu, 'Lights demo')
    tap(io, menu, 1)


io, menu = make_file(BASE)
lights(io, menu)
cmds = io.called('custom_start')
check('run: no question for a harmless program, the program starts at once', menu.state == 'custom' and len(cmds) == 1, menu.state)
check('run: the command is python3, the path under robot_code, no shell', cmds[0][1] == ('python3', PROGRAM), cmds[0][1])
check('run: output file menu_custom_<date>_<time>.out in the log folder', cmds[0][2].startswith(OUT_DIR + '/menu_custom_')
      and cmds[0][2].endswith('.out'), cmds[0][2])
check('run: the screen shows the label and 2 = Stop', screen_lines(io) == ['Lights demo', 'Running', '2 = Stop'], screen_lines(io))
check('run: no delivery mission and no stack were started', not io.called('start_mission') and not io.called('start_stack'))
tap(io, menu, 1)
tap(io, menu, 3)
tap(io, menu, 4)
check('run: buttons 1, 3 and 4 do nothing while it runs', menu.state == 'custom' and not io.called('custom_signal'))
tap(io, menu, 2)
check('run: button 2 sends SIGINT once and the screen says Stopping', io.called('custom_signal') == [('custom_signal', 'INT')]
      and screen_lines(io) == ['Lights demo', 'Stopping', 'please wait'] or menu.state == 'result', screen_lines(io))
io, menu = make_file(BASE)
io.custom_dies_on = ()
lights(io, menu)
tap(io, menu, 2)
tap(io, menu, 2)
tap(io, menu, 2)
check('run: more presses of 2 send no second SIGINT', io.called('custom_signal') == [('custom_signal', 'INT')], io.calls)
check('run: the screen says Stopping while it ends', screen_lines(io) == ['Lights demo', 'Stopping', 'please wait'], screen_lines(io))
run(io, menu, 15.0)
check('run: still running 15 s after SIGINT: SIGTERM once', ('custom_signal', 'TERM') in io.calls and io.calls.count(('custom_signal', 'TERM')) == 1, io.calls)
run(io, menu, 10.0)
check('run: still running 10 s after that: SIGKILL once', io.calls.count(('custom_signal', 'KILL')) == 1, io.calls)
io.custom_code = -9
run(io, menu, 1.0)
check('run: killed program: result screen says Stopped with the exit code', menu.state == 'result'
      and screen_lines(io) == ['Lights demo', 'Stopped', 'Exit code -9'], screen_lines(io))

io, menu = make_file(BASE)
io.custom_exit_after, io.custom_exit_code = 3.0, 0
lights(io, menu)
run(io, menu, 4.0)
check('result: exit 0 = Finished with the exit code', menu.state == 'result' and screen_lines(io) == ['Lights demo', 'Finished', 'Exit code 0'], screen_lines(io))
check('result: the menu does not stop the navigation stack for an own program', not io.called('stop_stack'))
run(io, menu, 26.0)
check('result: stays 30 s', menu.state == 'result')
run(io, menu, 4.0)
check('result: back to the menu by itself after 30 s', menu.state == 'menu')
io, menu = make_file(BASE)
io.custom_exit_after, io.custom_exit_code = 3.0, 7
lights(io, menu)
run(io, menu, 4.0)
check('result: a non-zero exit code = Failed with the code', screen_lines(io) == ['Lights demo', 'Failed', 'Exit code 7'], screen_lines(io))
tap(io, menu, 3)
check('result: any press returns to the menu', menu.state == 'menu')
io, menu = make_file(BASE)
lights(io, menu)
tap(io, menu, 2)
run(io, menu, 1.0)
check('result: ended by button 2 = Stopped with the exit code', screen_lines(io) == ['Lights demo', 'Stopped', 'Exit code 130'], screen_lines(io))

# ---- timeout and the STOP file
io, menu = make_file(BASE.replace('after: dock', 'after: dock\n    timeout: 20'))
lights(io, menu)
run(io, menu, 19.0)
check('timeout: nothing before the time is up', not io.called('custom_signal'))
run(io, menu, 2.0)
check('timeout: SIGINT once, result says Timed out', io.called('custom_signal') == [('custom_signal', 'INT')]
      and screen_lines(io) == ['Lights demo', 'Timed out', 'Exit code 130'], (io.calls, screen_lines(io)))
io, menu = make_file(BASE)
lights(io, menu)
io.stop_file = True
run(io, menu, 1.0)
check('STOP file while it runs: SIGINT once, result Stopped', io.called('custom_signal') == [('custom_signal', 'INT')]
      and screen_lines(io)[1] == 'Stopped' and logged(io, 'stopfile'), (io.calls, screen_lines(io)))

# ---- confirm and moving programs
CONF = BASE.replace('after: dock', 'after: dock\n    confirm: true')
io, menu = make_file(CONF)
lights(io, menu)
check('confirm: asks first, nothing starts', menu.state == 'confirm' and screen_lines(io) == ['Lights demo?', '1 = Yes', '2 = No']
      and not io.called('custom_start'), screen_lines(io))
tap(io, menu, 2)
check('confirm: 2 = No goes back, nothing started', menu.state == 'menu' and not io.called('custom_start'))
lights(io, menu)
tap(io, menu, 1)
check('confirm: 1 = Yes starts the program', menu.state == 'custom' and len(io.called('custom_start')) == 1)
LONG = BASE.replace('Lights demo', 'L' * 17).replace('after: dock', 'after: dock\n    confirm: true')
io, menu = make_file(LONG)
goto_entry(io, menu, 'L' * 17)
tap(io, menu, 1)
check('confirm: a 17 character label still fits the title (18)', fits([last(io)]) and screen_lines(io)[0] == 'L' * 17 + '?', screen_lines(io))
MOVE = BASE.replace('after: dock', 'after: dock\n    moves: true')
io, menu = make_file(MOVE, docked=False)
lights(io, menu)
check('moves: always asks, and says the robot will move', menu.state == 'confirm' and screen_lines(io)
      == ['Lights demo?', 'Robot will move', '1 = Yes', '2 = No'], screen_lines(io))
tap(io, menu, 1)
check('moves: Yes while undocked starts it', menu.state == 'custom')
io, menu = make_file(MOVE, docked=True)
lights(io, menu)
check('moves: refused while docked ("Undock first"), nothing asked or started', menu.state == 'note' and screen_lines(io) == ['Undock first']
      and not io.called('custom_start'), (menu.state, last(io)))
io, menu = make_file(MOVE.replace('moves: true', 'undocks: true'), docked=True)
lights(io, menu)
check('undocks: a moving program that undocks itself may start while docked (after a question)', menu.state == 'confirm', menu.state)
tap(io, menu, 1)
check('undocks: Yes starts it', menu.state == 'custom')
io, menu = make_file(MOVE, docked=None)
lights(io, menu)
check('moves: refused while the dock status is unknown', menu.state == 'note' and screen_lines(io)[0] == 'Waiting for', last(io))
io, menu = make_file(BASE, docked=None)
lights(io, menu)
check('harmless program: dock status does not matter', menu.state == 'custom')
io, menu = make_file(MOVE, docked=False)
lights(io, menu)
io.docked_v = True
tap(io, menu, 1)
check('moves: the dock status is checked again at Yes', menu.state == 'note' and not io.called('custom_start'), (menu.state, last(io)))

# ---- refusals
io, menu = make_file(BASE)
io.stop_file = True
lights(io, menu)
check('refused: ~/STOP exists', menu.state == 'note' and screen_lines(io)[0] == 'STOP file is set' and not io.called('custom_start'), last(io))
io, menu = make_file(BASE)
io.mission_code = None
lights(io, menu)
check('a delivery is running: the menu is silent and the presses start nothing', menu.state == 'mission' and not io.called('custom_start'),
      menu.state)
check('and an own program chosen just before it is noticed is still refused',
      menu._custom_problem(next(iter(menu.custom.values()))) == ['A delivery', 'is running'])
io, menu = make_file(BASE, with_program=False)
lights(io, menu)
check('refused: the program file is missing', menu.state == 'note' and screen_lines(io)[0] == 'Program not found'
      and not io.called('custom_start'), last(io))
io, menu = make_file(BASE)
io.real[PROGRAM] = '/etc/evil.py'
lights(io, menu)
check('refused: a link that leads outside robot_code', menu.state == 'note' and screen_lines(io)[0] == 'Not allowed'
      and not io.called('custom_start'), last(io))
io, menu = make_file(BASE)
io.real[HOME + '/robot_code'] = HOME + '/robot_code'
io.real[PROGRAM] = HOME + '/robot_code/real/lights.py'
lights(io, menu)
check('allowed: a link that stays inside robot_code', menu.state == 'custom' and fits(io.published and [last(io)] or []), (menu.state, last(io)))
io, menu = make_file(CONF)
lights(io, menu)
io.stop_file = True
tap(io, menu, 1)
check('refused: ~/STOP appears while the question is on the screen', menu.state == 'note' and not io.called('custom_start'), (menu.state, last(io)))
io, menu = make_file(CONF)
lights(io, menu)
run(io, menu, mc.CONFIRM_ARM_S)
io.mission_code = None
tap(io, menu, 1, read=False)
check('refused: a delivery starts while the question is on the screen', menu.state == 'note' and not io.called('custom_start'))
io, menu = make_file(BASE, stack=True)
io.custom_code = None
tap(io, menu, 1)
check('a trip is refused while an own program runs', menu._trip_problem('full') == ['A program', 'is running'], menu._trip_problem('full'))

# ---- the old menu still works when a file exists but changes nothing
io, menu = make_file('version: 1\n')
check('empty menu file: exactly today\'s menu', menu.keys == list(mc.ENTRIES) and screen_lines(io)[0] == '>Go to food court')

# ---- the example file
EXAMPLE = os.path.join(DELIVERY, 'menu.example.yaml')
with open(EXAMPLE, encoding='utf-8') as f:
    ex = mc.menu_config.parse(f.read(), HOME)
check('menu.example.yaml is valid', ex.ok, ex.errors)

# ---- the ROS adapter's own-program runner (real processes, so only where process groups exist)
check('parse_args: --menu-file and the default (env DELIVERY_MENU_FILE, else ~/robot_code/menu/menu.yaml)',
      dmenu.parse_args(['--menu-file', '/x/m.yaml']).menu_file == '/x/m.yaml' and dmenu.parse_args([]).menu_file is None
      and dmenu.resolve_menu_file({}, '/home/u') == MENU_FILE and dmenu.resolve_menu_file({'DELIVERY_MENU_FILE': '/y.yaml'}, '/home/u') == '/y.yaml')
if os.name == 'posix':
    import tempfile
    import time as _time
    with tempfile.TemporaryDirectory() as tmp:
        polite = os.path.join(tmp, 'polite.py')
        stubborn = os.path.join(tmp, 'stubborn.py')
        with open(polite, 'w') as f:
            f.write('import os, signal, sys, time\nsignal.signal(signal.SIGINT, lambda *a: (print("got int", os.getcwd()), sys.exit(5)))\n'
                    'print("ready", sys.argv[1:], flush=True)\nwhile True: time.sleep(0.05)\n')
        with open(stubborn, 'w') as f:
            f.write('import signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\n'
                    'while True: time.sleep(0.05)\n')
        out = os.path.join(tmp, 'o.out')

        def wait_code(runner, seconds=10.0):
            end = _time.time() + seconds
            while _time.time() < end:
                if runner.poll() is not None:
                    return runner.poll()
                _time.sleep(0.05)
            return None

        runner = dmenu.CustomRunner()
        check('runner: no program started = NO_CODE and signals are refused', runner.poll() == mc.NO_CODE and runner.signal('INT') is False)
        runner.start(['python3', polite, 'a', '3'], out)
        check('runner: running = None', runner.poll() is None)
        _time.sleep(0.5)
        check('runner: SIGINT reaches the program, its exit code comes back', runner.signal('INT') is True and wait_code(runner) == 5, runner.poll())
        with open(out) as f:
            text = f.read()
        check('runner: output goes to the file, the folder of the program is the working folder, args kept',
              "ready ['a', '3']" in text and 'got int ' + os.path.realpath(tmp) in text, text)
        check('runner: a finished program cannot be signalled again', runner.signal('INT') is False)
        runner.start(['python3', stubborn], out)
        _time.sleep(0.5)
        runner.signal('INT')
        runner.signal('TERM')
        _time.sleep(0.5)
        check('runner: a program that ignores SIGINT and SIGTERM is still running', runner.poll() is None)
        runner.signal('KILL')
        check('runner: SIGKILL ends it (exit code -9)', wait_code(runner) == -9, runner.poll())

        second = os.path.join(tmp, 'second.txt')
        two = os.path.join(tmp, 'two.sh')
        with open(two, 'w', newline='\n') as f:
            f.write(f'python3 "{polite}"\necho went on > "{second}"\n')
        runner.start(['bash', two], out)
        _time.sleep(0.8)
        runner.signal('INT')
        wait_code(runner)
        _time.sleep(0.3)
        check('runner: Stop on a .sh does not let the script go on to its next line', not os.path.exists(second))

        behind = os.path.join(tmp, 'behind.sh')
        with open(behind, 'w', newline='\n') as f:
            f.write(f'python3 "{stubborn}" & wait\n')
        pid_file = os.path.join(tmp, 'logs', 'own.pid')
        runner = dmenu.CustomRunner(pid_file)
        runner.start(['bash', behind], out)
        _time.sleep(0.8)
        runner.signal('INT')
        _time.sleep(0.8)
        check('runner: a .sh whose child ignores Stop still counts as running', runner.poll() is None, runner.poll())
        again = dmenu.CustomRunner(pid_file)
        check('runner: a new runner (restarted menu) finds the running program', again.poll() is None, again.poll())
        again.signal('KILL')
        check('runner: and can end it; the file is removed', wait_code(again) is not None and not os.path.exists(pid_file), again.poll())
        wait_code(runner)

        # what `ros2 topic echo` and friends leave behind: the ros2 daemon, in the group of the program that started it
        leaves = os.path.join(tmp, 'leaves.sh')
        kid = os.path.join(tmp, 'kid.pid')
        with open(leaves, 'w', newline='\n') as f:
            f.write(f'python3 "{stubborn}" --name ros2-daemon > /dev/null 2>&1 &\necho $! > "{kid}"\n')
        runner = dmenu.CustomRunner()
        runner.start(['bash', leaves], out)
        check('runner: a .sh that only leaves the ros2 daemon behind has finished', wait_code(runner, 5.0) == 0, runner.poll())
        with open(kid) as f:
            daemon = int(f.read())
        check('runner: and the daemon is left alone', runner.signal('KILL') is False and os.kill(daemon, 0) is None)
        os.kill(daemon, 9)

        orphan = os.path.join(tmp, 'orphan.sh')
        with open(orphan, 'w', newline='\n') as f:
            f.write(f'python3 "{stubborn}" > /dev/null 2>&1 &\n')
        runner = dmenu.CustomRunner(pid_file)
        runner.start(['bash', orphan], out)
        _time.sleep(0.8)
        again = dmenu.CustomRunner(pid_file)   # the shell has ended, and this menu never had it as a child
        runner.proc.wait()
        check('runner: Stop says it was sent when only a child of the ended .sh is left', again.signal('INT') is True)
        again.signal('KILL')
        wait_code(again)
else:
    print('SKIP runner tests: they need process groups (Linux / macOS)')

# ---------------------------------------------------------------- a trip program that dies, an early Cancel (2026-12-24)
for code_, docked_, cancels_, text_ in ((-9, False, 1, ['NEED HELP', 'Trip broke off']), (1, None, 1, ['NEED HELP', 'Trip broke off']),
                                        (-9, True, 0, ['Trip ended']), (130, False, 1, ['Stopped']), (3, False, 1, ['NEED HELP'])):
    io, menu = make(stack=True)
    go_to_mission(io, menu)
    io.files[io.called('start_mission')[0][2]] = ''
    io.docked_v, io.mission_code = docked_, code_
    run(io, menu, 1.0)
    check(f'mission ends with {code_}, docked {docked_}: navigation cancels {cancels_}, screen {text_}',
          len(io.called('nav_cancel')) == cancels_ and lines(last(io))[:len(text_)] == text_,
          f'{io.called("nav_cancel")} {last(io)!r}')


# ---------------------------------------------------------------- the old stack is still shutting down
def after_trip(stop_takes):
    io, menu = make(stack=True)
    io.stop_takes = stop_takes
    go_to_mission(io, menu)
    io.mission_code = 0
    run(io, menu, 1.0)
    tap(io, menu, 1)          # leave the result screen
    run(io, menu, 1.0)
    n = len(io.called('start_mission'))
    tap(io, menu, 1)          # Select
    return io, menu, n


io, menu, n_ = after_trip(60.0)
check('a trip right after docking: "Please wait" while the old stack is still there, nothing is started',
      lines(last(io)) == mc.STOPPING_STACK_LINES and len(io.called('start_mission')) == n_
      and not io.called('start_stack'), f'{menu.state} {last(io)!r}')
run(io, menu, 65.0)
tap(io, menu, 1)
tap(io, menu, 1)
run(io, menu, 1.0)
check('...and once it is gone the trip starts the stack anew', len(io.called('start_stack')) == 1, str(io.calls[-4:]))
io, menu, n_ = after_trip(10 ** 6)
run(io, menu, mc.STACK_STOP_S)
tap(io, menu, 1)
tap(io, menu, 1)
run(io, menu, 1.0)
check('a stack that never stops does not block the menu for good', len(io.called('start_mission')) == n_ + 1,
      f'{menu.state} {last(io)!r}')

ros = object.__new__(dmenu.RosMenuIO)
ros.dry_run = False
real_pgrep_lines_ = dmenu.pgrep_lines
for left_, want_ in ((None, True), ('delivery_stack.launch.py', False), ('delivery_container', False),
                     ('nav2.launch.py', False), ('localization.launch.py', False)):
    dmenu.pgrep_lines = lambda p, left_=left_: ['1 x'] if p == left_ else []
    check(f'RosMenuIO.stack_stopped with {left_} left: {want_}', ros.stack_stopped() is want_)
dmenu.pgrep_lines = real_pgrep_lines_

# ---------------------------------------------------------------- started elsewhere, or before a restart (2026-12-25)
io, menu = make(stack=True)
run(io, menu, 1.0)
io.mission_code = None                      # someone starts a mission by hand while the menu shows its list
run(io, menu, 1.0)
check('a mission started elsewhere: the menu goes silent', menu.state == 'mission', menu.state)
io.docked_v, io.mission_code = False, -2    # it is killed away from the dock
run(io, menu, 1.0)
check('that mission dies away from the dock: navigation is cancelled', len(io.called('nav_cancel')) == 1, str(io.calls[-4:]))

io = FakeIO(stack=True)
io.custom_code = None                       # an own program from before the restart still runs
menu = mc.Menu(io, '/r', '/o')
menu.start()
run(io, menu, 1.0)
check('a restarted menu takes over a running own program', menu.state == 'custom' and lines(last(io))[:2] == ['Own program', 'Running'],
      f'{menu.state} {last(io)!r}')
tap(io, menu, 2)
run(io, menu, 1.0)
check('button 2 stops the program it took over', ('custom_signal', 'INT') in io.calls and menu.state == 'result', str(io.calls[-4:]))


io, menu = make(stack=True)
run(io, menu, 1.0)
io.mission_code = None
run(io, menu, 1.0)
io.mission_code = -2                        # the hand-started mission ends on the dock
run(io, menu, 1.0)
check('a mission started elsewhere that ends on the dock: its navigation stack is left running',
      menu.state == 'result' and not io.called('stop_stack'), f'{menu.state} {io.calls[-4:]}')

for what_, state_, docked_, want_ in (
        ('an alarm', {'code': 3, 'text': 'NEED HELP\nBUMP'}, False, ['NEED HELP', 'BUMP']),
        ('food waiting', {'code': 0, 'text': 'Your food is here\n>Done, thank you\nPress button 1'}, True,
         ['Your food is here', '>Done, thank you', 'Press button 1']),
        ('a refusal', {'code': 2, 'text': None}, True, ['Cannot start']),
        ('no end written, on the dock', {'code': None, 'text': '2 = Stop'}, True, mc.DIED_LINES),
        ('no end written, away from it', {'code': None, 'text': '2 = Stop'}, False, mc.DIED_LINES),
        ('no state file, away from the dock', None, False, ['Trip ended'])):
    io, menu = make(stack=True)
    run(io, menu, 1.0)
    io.mission_code, io.state_file = None, state_
    run(io, menu, 1.0)
    io.docked_v, io.mission_code = docked_, -2
    run(io, menu, 1.0)
    check(f'a hand-started trip ends with {what_}: the screen shows it', menu.state == 'result'
          and lines(last(io)) == want_, f'{menu.state} {last(io)!r}')
    if what_ == 'food waiting':
        run(io, menu, mc.RESULT_RETURN_S + 5.0)
        check('...and the food message stays on the screen', menu.state == 'result', menu.state)

ros = object.__new__(dmenu.RosMenuIO)
ros.dry_run = False
real_state_, dmenu.core.MISSION_STATE_FILE = dmenu.core.MISSION_STATE_FILE, os.path.join(tempfile.mkdtemp(), 'state')
try:
    check('RosMenuIO.mission_state: no file', ros.mission_state() is None)
    for text_, want_ in (('{"code": 3, "text": "NEED HELP"}', {'code': 3, 'text': 'NEED HELP'}),
                         ('{"code": null, "text": null}', {'code': None, 'text': None}),
                         ('{"code": 3, "te', None), ('[1]', None),
                         ('{"code": "x", "text": 5}', {'code': None, 'text': None})):
        with open(dmenu.core.MISSION_STATE_FILE, 'w', encoding='utf-8') as f:
            f.write(text_)
        check(f'RosMenuIO.mission_state: {text_!r}', ros.mission_state() == want_, str(ros.mission_state()))
finally:
    dmenu.core.MISSION_STATE_FILE = real_state_

io, menu = make(stack=True)
io.mission_elsewhere = lambda: False        # a dry run or an editor matches the process search, nothing drives
io.mission_code = None
run(io, menu, 1.0)
check('a dry run while the menu shows its list: the menu stays', menu.state == 'menu', menu.state)

for cmd_, real_ in (('python3 /home/u/robot_code/delivery/delivery_mission.py --route r.yaml --yes', True),
                    ('/usr/bin/python3 delivery_mission.py --route r.yaml', True),
                    ('python3 delivery_mission.py --route r.yaml --dry-run', False),
                    ('nano delivery_mission.py', False), ('tail -f delivery_mission.py', False),
                    ('python3 -m pytest test_delivery_mission.py', False)):
    check(f'real_mission({cmd_!r}) is {real_}', dmenu.real_mission(cmd_) is real_)


class _Sent:
    def __init__(self):
        self.value, self.callbacks = None, []

    def done(self):
        return self.value is not None

    def result(self):
        return self.value

    def add_done_callback(self, fn):
        self.callbacks.append(fn)


class _Took:
    accepted = True
    cancels = 0

    def cancel_goal_async(self):
        self.cancels += 1


sent_ = _Sent()
goal_ = dmenu._Goal(type('C', (), {'wait_for_server': lambda s, timeout_sec: True,
                                    'send_goal_async': lambda s, g: sent_})(), None, 4)
goal_.cancel()
sent_.value = _Took()
for fn_ in sent_.callbacks:
    fn_(sent_)
check('Cancel before the base took the dock / undock goal: cancelled as soon as it is taken', sent_.value.cancels == 1,
      str(sent_.value.cancels))

# ---------------------------------------------------------------- "could not check" is not "no mission runs"
def no_pgrep(*a, **k):
    raise dmenu.subprocess.TimeoutExpired('pgrep', 5)


def pgrep_failed(*a, **k):
    return dmenu.subprocess.CompletedProcess(a, 3, '', '')


for why_, run_ in (('a slow pgrep', no_pgrep), ('a failed pgrep', pgrep_failed)):
    real_run_ = dmenu.subprocess.run
    dmenu.subprocess.run = run_
    try:
        ros_ = object.__new__(dmenu.RosMenuIO)   # only the process checks: no ROS
        ros_.dry_run, ros_.mission_proc, ros_.mission_lines, ros_.mission_lines_at = False, None, [], -1e9
        check(f'{why_}: a trip the menu did not start is taken as still running', ros_.mission_poll() is None,
              str(ros_.mission_poll()))
        check(f'{why_}: the idle menu does not go silent for a mission nobody has seen', ros_.mission_elsewhere() is False)
        own_ = type('P', (), {'poll': lambda s: 1})()
        ros_.mission_proc = own_
        check(f'{why_}: the exit code of the own mission is kept for later', ros_.mission_poll() is None
              and ros_.mission_proc is own_)
    finally:
        dmenu.subprocess.run = real_run_

# ---------------------------------------------------------------- the cancel after a trip is repeated until confirmed
def ended(code, done=None, stack=True):
    """A trip that was running ends with `code` away from the dock; nav_cancel is answered with `done`."""
    io, menu = make(docked=False, stack=stack, mission=True)
    io.cancel_done = done
    io.mission_code = code
    run(io, menu, 0.5)
    return io, menu


for code_ in (mc.EXIT_STOPPED, mc.EXIT_ALARM, -9):
    io, menu = ended(code_)
    run(io, menu, 10.0)
    check(f'trip ended with {code_} away from the dock: the cancel is repeated while unanswered',
          len(io.called('nav_cancel')) >= 4, str(len(io.called('nav_cancel'))))
    io.cancel_done = True
    run(io, menu, 1.0)
    n = len(io.called('nav_cancel'))
    run(io, menu, 10.0)
    check(f'trip ended with {code_}: no more cancels once confirmed', len(io.called('nav_cancel')) == n)
io, menu = ended(mc.EXIT_STOPPED)
tap(io, menu, 1)   # leave the result screen
tap(io, menu, 1)   # the trip entry
check('no new trip while the last goal is not confirmed cancelled', menu.state == 'note'
      and 'Please wait' in last(io) and not io.called('start_mission'), repr(last(io)))
run(io, menu, 8.0)
menu._begin_action('dock')
check('no dock either while the last goal is not confirmed cancelled', not io.called('start_action'))
io.cancel_done = True
run(io, menu, 8.0)
tap(io, menu, 1)
check('after the confirmation the trip can be chosen again', menu.state == 'confirm', menu.state)
io, menu = ended(mc.EXIT_ALARM, stack=False)
run(io, menu, 5.0)
tap(io, menu, 1)
tap(io, menu, 1)
check('no navigation stack left: nothing to cancel, the menu does not wait for ever',
      'Please wait' not in last(io) and len(io.called('nav_cancel')) == 1, repr(last(io)))
io, menu = ended(mc.EXIT_STOPPED)
io.mission_code = None            # a new trip was started by hand: its goal must not be cancelled
n = len(io.called('nav_cancel'))
run(io, menu, 10.0)
check('a new trip ends the repeated cancel', len(io.called('nav_cancel')) == n, str(len(io.called('nav_cancel')) - n))
io, menu = make(docked=False, stack=True)
check('a menu that starts away from the dock with no trip running cancels what is left', io.called('nav_cancel'))
io, menu = make(docked=True, stack=True)
run(io, menu, 5.0)
check('a menu that starts on the dock sends no cancel', not io.called('nav_cancel'))

# a process check that fails must not end the repeated cancel
io, menu = ended(mc.EXIT_STOPPED)
io.mission_poll, io.mission_elsewhere, io.stack_gone = (lambda: None), (lambda: False), (lambda: False)
io.stack_up = False
n = len(io.called('nav_cancel'))
run(io, menu, 10.0)
check('the cancel is repeated when the mission and stack checks fail', len(io.called('nav_cancel')) > n + 1,
      str(len(io.called('nav_cancel')) - n))
real_run_ = dmenu.subprocess.run
for why_, run_ in (('a slow pgrep', no_pgrep), ('a failed pgrep', pgrep_failed)):
    dmenu.subprocess.run = run_
    ros = object.__new__(dmenu.RosMenuIO)
    ros.dry_run = False
    check(f'{why_}: the navigation stack is not taken as gone', ros.stack_gone() is False)
dmenu.subprocess.run = lambda *a, **k: dmenu.subprocess.CompletedProcess(a, 1, '', '')
check('pgrep finds nothing: the navigation stack is gone', ros.stack_gone() is True)


def only_container(args, **kw):
    found = args[-1] == dmenu.pgrep_regex('delivery_container')
    out = '812 component_container_isolated --ros-args -r __node:=delivery_container\n' if found else ''
    return dmenu.subprocess.CompletedProcess(args, 0 if found else 1, out, '')


dmenu.subprocess.run = only_container
check('the launch file is dead but its container still runs: the navigation stack is not gone',
      ros.stack_gone() is False)
dmenu.subprocess.run = real_run_

# the real cancel of every goal and its answer (only the stand-in menu was tested)
def cancel_io(ready=True):
    ros = object.__new__(dmenu.RosMenuIO)
    ros.dry_run, ros.nav_cancel_future, sent, dropped = False, None, [], []

    def call(request):
        sent.append(request)
        future = type('F', (), {'res': None, 'done': lambda s: s.res is not None, 'result': lambda s: s.res})()
        return future
    ros.CancelGoal = type('C', (), {'Request': staticmethod(lambda: 'every goal')})
    ros.nav_cancel_client = type('Cl', (), {'service_is_ready': lambda s: ready, 'call_async': lambda s, q: call(q),
                                            'remove_pending_request': lambda s, f: dropped.append(f)})()
    return ros, sent, dropped


ros, sent, dropped = cancel_io()
check('RosMenuIO.nav_cancel_done before any cancel: not known', ros.nav_cancel_done() is None)
check('RosMenuIO.nav_cancel sends the request for every goal', ros.nav_cancel() is True and sent == ['every goal'])
check('...not confirmed until the answer is in', ros.nav_cancel_done() is None)
first_ = ros.nav_cancel_future
ros.nav_cancel()
check('...a repeat drops the unanswered request and sends a new one', dropped == [first_] and len(sent) == 2)
for code_, want in ((0, True), (1, False), (3, True)):
    ros.nav_cancel_future.res = type('R', (), {'return_code': code_})()
    check(f'RosMenuIO.nav_cancel_done, return code {code_}: {want}', ros.nav_cancel_done() is want)
ros, sent, dropped = cancel_io(ready=False)
check('RosMenuIO.nav_cancel with no service: says so, sends nothing', ros.nav_cancel() is False and not sent
      and ros.nav_cancel_done() is None)

# this base answers success=False even when the stop works: the reply only says that the base answered
ros = object.__new__(dmenu.RosMenuIO)
ros.dry_run = False
for what_, done, result, want in (('answered success=False', True, type('R', (), {'success': False})(), True),
                                  ('the call failed', True, None, False),
                                  ('no answer yet', False, None, None)):
    ros.estop_future = type('F', (), {'done': lambda self, d=done: d, 'result': lambda self, r=result: r})()
    check(f'RosMenuIO.estop_reply, {what_}: {want}', ros.estop_reply() is want)

print(f'\n{count} checks, {fails} failure(s)')
sys.exit(1 if fails else 0)
