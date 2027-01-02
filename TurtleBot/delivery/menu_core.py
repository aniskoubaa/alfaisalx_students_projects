"""Pure logic of the TurtleBot 4 front-panel menu for the delivery system (no ROS, no clock of its own, no files):
the screens, the buttons and the state machine. Run on the robot through delivery_menu.py, tested off the robot with a
fake MenuIO and a virtual clock in tests/offline/test_delivery_menu.py.

Why it exists: the stock menu of turtlebot4_node has a fixed list of entries and changing it needs sudo. Publishing
std_msgs/String on /hmi/display/message puts the node in "menu override": it shows the text, buttons 1, 3 and 4 do
nothing, and button 2 (Back) clears the override and shows the stock menu. So this program draws its own menu through
that channel and publishes it again right after every button press, which means it owns the screen and the buttons.

Buttons (same meaning as the stock menu): 1 = Select, 2 = Back, 3 = Up, 4 = Down. A press is the change False -> True.
Entries, top to bottom: TRIP ("Go to food court" when the robot is docked, "Back to the lab" when it is not), Dock,
Undock, EStop, Wall Follow Left, Wall Follow Right, Power, Help. Five entries show at a time; Back returns to the top.

Screens and states:
  menu      the entries with a ">" in front of the chosen one.
  confirm   TRIP and Power ask "1 = Yes / 2 = No". Nothing happens without that second press, and a Yes in the
            first CONFIRM_ARM_S of the question is ignored and starts that time again. With no answer
            for CONFIRM_EXPIRE_S the menu comes back.
  estop     EStop (it only sets the emergency stop) or EStop Release (asked first) is waiting for the base: "EStop ON"
            or "EStop off" shows only when the answer and /wheel_status agree, at most ESTOP_WAIT.
  note      a short text (a result or a refusal) that goes back to the menu after a few seconds or on any press.
  help      what the buttons do.
  action    Dock, Undock or Wall Follow is running; 2 = Cancel.
  starting  the navigation stack is starting (about a minute); 2 = Cancel stops it again.
  loading   delivery_mission.py was started but is not listening to the buttons yet (its imports take about 12 s on
            the Pi). This program keeps the screen, and 2 = Stop sends the mission SIGINT, once. It ends when the
            output file shows the mission's "[stop_button] armed" line, after MISSION_LOAD_S at the latest.
  mission   delivery_mission.py runs as a child process in its own session. The mission owns the screen and the
            buttons: this program publishes nothing and ignores the buttons (it only logs them).
  result    the mission ended. The mission's last text (from its output file, or a short text for the exit code) stays
            on the screen, drawn by this program so button 2 cannot wipe it; any press returns to the menu. Docked and
            exit 0 or 4: back to the menu by itself after RESULT_RETURN_S, unless the text says the food still waits.
            Exit 2 (refused) shows "Cannot start" and the reason from the output file instead.
  custom    an own entry from the menu file (menu_config.py) runs as a child process in its own session. This
            program keeps
            the screen ("<label> / Running / 2 = Stop"); 2 = Stop sends SIGINT to its process group once, SIGTERM after
            CUSTOM_TERM_S and SIGKILL after CUSTOM_KILL_S more. The same stop happens at the entry's timeout and when
            ~/STOP appears. Its end shows on the result screen (Finished / Failed / Stopped / Timed out, exit code).
The menu file is read at start and again whenever the menu returns to the top menu, if its modification stamp changed.
A missing file or an invalid one gives today's menu (an invalid one also gives a note on the screen).
After a mission that ends while the robot is docked, the navigation stack is stopped (stop_stack.sh, in the
background). If the robot is not docked the stack keeps running, so "Back to the lab" works afterwards. The stack is
never started away from the dock: AMCL would be told the robot is on the dock.

Every press and every change of state goes to the menu log through MenuIO.log (read it to confirm
that a physical press happened).
"""
import abc
import re
import textwrap
import time

import menu_config

# ---------------------------------------------------------------- constants (units in comments)
DISPLAY_LINES = 5            # lines on the TurtleBot 4 display
DISPLAY_CHARS = 18           # characters per line
POLL = 0.1                   # s, step of the main loop
DEBOUNCE_S = 0.2             # s, a second press of any button this soon after a press is contact bounce: not counted
CANCEL_REPEAT_S = 3.0         # s between two cancel requests that got no confirmation
CANCELLING_LINES = ['Stopping the', 'last trip', 'Please wait']
REPUBLISH_S = 3.0            # s, publish the current screen again this often (the stock node may restart)
REDRAW_AFTER_S = 0.6         # s, after a press or a release publish at every step: the stock node acts on button 2 when
                             # it is RELEASED (tested 2026-11-06), so a redraw at the press alone is wiped straight away
IDLE_TOP_S = 30.0            # s, with no press for this long the cursor goes back to the top entry (the delivery)
NOTE_S = 3.0                 # s, a result text stays this long, then the menu comes back
REFUSED_S = 10.0             # s, a refusal ("Cannot start" and the reason) stays this long
CONFIRM_ARM_S = 1.5          # s, no "Yes" sooner than this after the question or an ignored Yes: no double press
CONFIRM_EXPIRE_S = 15.0      # s, an unanswered question goes back to the menu: a later press must not start a trip
RESULT_RETURN_S = 60.0       # s, after a docked, successful mission the menu comes back by itself
MISSION_LOAD_S = 90.0        # s, the menu keeps the screen at most this long after starting the mission
CUSTOM_TERM_S = 15.0         # s, an own program still runs this long after SIGINT: SIGTERM
CUSTOM_KILL_S = 10.0         # s, and this long after SIGTERM: SIGKILL
CUSTOM_RESULT_S = 30.0       # s, the result of an own program stays this long, then the menu comes back
ARMED_CHECK_S = 0.5          # s, how often the output file is read for ARMED_MARK while the mission loads
ARMED_MARK = '[stop_button] armed'   # the mission's log line: from here on it handles the buttons itself
STACK_START_TIMEOUT = 150.0  # s, start_stack.sh must be done within this time
STACK_STOP_S = 90.0          # s, stop_stack.sh waits up to 20 s for each of its four groups. Never held longer
STOPPING_STACK_LINES = ['Closing the', 'last trip', 'Please wait']
ACTION_TIMEOUT = {'dock': 120.0, 'undock': 60.0, 'wall_left': 20.0, 'wall_right': 20.0}   # s, then cancel
WALL_FOLLOW_SECONDS = 10     # s, max_runtime of the wall follow goal (same as the stock menu)
ACTION_CANCEL_WAIT = 15.0    # s, for a cancelled dock / undock / wall follow goal to end (base stalls, TB-25)
ACTION_SWEEP_S = 30.0        # s after the start in which goals left on the base's actions are still cancelled
EXIT_CANCEL_WAIT = 5.0       # s, the program ending waits this long for its own cancelled goal
CANCELLING_ACTION_LINES = ['Cancelling', 'please wait']
UNCONFIRMED_LINES = ['Not confirmed', 'check the robot']
NO_CODE = -1                 # exit code of a mission whose exit status is unknown (it was started by an earlier menu)
ROUTE_FILE = 'route.yaml'
DEFAULT_ROUTE_DIR = '~/robot_code/routes/current'   # env DELIVERY_ROUTE_DIR replaces it
DEFAULT_OUT_DIR = '~/robot_code/logs/delivery'      # menu.log and menu_<date>_<time>.out go here
EXIT_REFUSED, EXIT_DELIVERED, EXIT_NO_FOOD, EXIT_ALARM, EXIT_STOPPED = 2, 0, 4, 3, 130   # same as delivery_core

ENTRIES = ('trip', 'dock', 'undock', 'estop', 'wall_left', 'wall_right', 'power', 'estop_release', 'help')
LABELS = {'dock': 'Dock', 'undock': 'Undock', 'estop': 'EStop', 'wall_left': 'Wall Follow Left',
          'wall_right': 'Wall Follow Right', 'power': 'Power', 'estop_release': 'EStop Release', 'help': 'Help'}
TRIP_LABELS = {'full': 'Go to food court', 'home': 'Back to the lab'}
CONFIRM_TITLES = {'full': 'Go to food court?', 'home': 'Back to the lab?', 'power': 'Power off?',
                  'release': 'Release EStop?'}
ESTOP_WAIT = 3.0             # s, time the base has to answer e_stop and /wheel_status to agree
ACTION_TEXT = {   # while running, if it worked, if it failed
    'dock': (['Docking...'], 'Docked', 'Dock failed'),
    'undock': (['Undocking...'], 'Undocked', 'Undock failed'),
    'wall_left': (['Wall following', 'left side'], 'Wall follow done', 'Wall follow failed'),
    'wall_right': (['Wall following', 'right side'], 'Wall follow done', 'Wall follow failed'),
}
HELP_LINES = ['1 Select  2 Back', '3 Up  4 Down', 'Top = delivery']
STARTING_LINES = ['Starting', 'about 1 minute', '2 = Cancel']
MISSION_STARTING_LINES = ['Starting', 'please wait', '2 = Stop']   # same text the mission shows first
MISSION_STOPPING_LINES = ['Stopping', 'please wait']
RESULT_TEXT = {EXIT_DELIVERED: ['Delivery done'], EXIT_NO_FOOD: ['Back at the lab'], EXIT_ALARM: ['NEED HELP'],
               EXIT_STOPPED: ['Stopped'], EXIT_REFUSED: ['Cannot start'], NO_CODE: ['Trip ended']}
DIED_LINES = ['NEED HELP', 'Trip broke off']   # the trip program ended without saying how (killed, crashed)
PUBLISHING = ('menu', 'confirm', 'note', 'help', 'action', 'cancelling', 'starting', 'loading', 'custom', 'estop',
              'result')   # this program draws


# ---------------------------------------------------------------- pure helpers
def fit(lines):
    """The wire text for a list of lines: at most 5 lines of 18 characters, leading spaces kept (the menu needs them),
    lines joined with newline (core.display_wire turns the newlines into padding)."""
    return '\n'.join(str(x)[:DISPLAY_CHARS] for x in list(lines)[:DISPLAY_LINES])


def route_dir_from(environ, home):
    """The route folder: env DELIVERY_ROUTE_DIR (with ~ expanded), else ~/robot_code/routes/current."""
    value = environ.get('DELIVERY_ROUTE_DIR') or DEFAULT_ROUTE_DIR
    if value.startswith('~'):
        value = home.rstrip('/') + value[1:]
    return value


def route_file(route_dir):
    return route_dir.rstrip('/') + '/' + ROUTE_FILE


def mission_args(route_dir, kind):
    """Arguments of delivery_mission.py (after the script name) for the trip kind 'full' or 'home'."""
    args = ['--route', route_file(route_dir), '--yes']
    if kind == 'home':
        args += ['--trip', 'home', '--allow-undocked']
    return args


def out_name(wall_time):
    """File name of the output file of one trip: menu_<date>_<time>.out"""
    return time.strftime('menu_%Y%m%d_%H%M%S.out', time.localtime(wall_time))


_REASON_PATTERNS = (re.compile(r'(?:REFUSING|SETUP FAILED|ERROR):\s*(.+)$'),
                    re.compile(r'result: refused \(exit 2\)\s*(.+)$'))


def refusal_reason(text):
    """The last reason in the output of delivery_mission.py or start_stack.sh ("REFUSING: ...", "SETUP FAILED: ...",
    "ERROR: ...", "result: refused (exit 2) ..."), or None."""
    for line in reversed(str(text).splitlines()):
        for pattern in _REASON_PATTERNS:
            m = pattern.search(line.strip())
            if m:
                return m.group(1).strip()
    return None


_SHOW_PATTERN = re.compile(r'\[show\] (.+)$')


def last_shown(text):
    """The lines of the last screen delivery_mission.py logged ("[show] Stopped | ..."), or None."""
    for line in reversed(str(text).splitlines()):
        m = _SHOW_PATTERN.search(line.rstrip())
        if m:
            return m.group(1).split(' | ')
    return None


def refusal_lines(reason):
    """'Cannot start' plus the reason cut to the screen: 4 lines of 18 characters."""
    words = ' '.join((reason or 'see the output file').split())
    return ['Cannot start'] + textwrap.wrap(words, width=DISPLAY_CHARS, break_long_words=True)[:DISPLAY_LINES - 1]


def menu_lines(labels, cursor, top):
    """The 5 visible entries; '>' in front of the chosen one, a space in front of the others."""
    return [('>' if i == cursor else ' ') + labels[i] for i in range(top, min(top + DISPLAY_LINES, len(labels)))]


def scroll(cursor, top, count, step):
    """Move the cursor by step (+1 down, -1 up) like the stock menu: no wrap, the window follows the cursor."""
    cursor = max(0, min(count - 1, cursor + step))
    if cursor < top:
        top = cursor
    if cursor >= top + DISPLAY_LINES:
        top = cursor - DISPLAY_LINES + 1
    return cursor, top


def new_presses(prev, cur):
    """Buttons (1..4) that went from False to True between two samples. prev None = first sample = no press."""
    if prev is None or cur is None:
        return []
    return [i + 1 for i in range(4) if cur[i] and not prev[i]]


# ---------------------------------------------------------------- I/O interface
class MenuIO(abc.ABC):
    """What the menu needs from the robot. The ROS adapter (delivery_menu.py) and the test fake implement all of it.
    now() is a monotonic clock in seconds; sleep(s) waits and lets ROS callbacks run (in tests it advances a virtual
    clock). Getters return None when no data has arrived yet. Start methods return at once; *_poll methods poll."""

    def nav_cancel(self):
        """Cancel every navigation goal (a trip program that died leaves its goal running). True if asked."""
        return False

    def nav_cancel_done(self):
        """The answer to the last nav_cancel: True accepted, False refused, None no answer (yet)."""
        return True

    def mission_state(self):
        """What the last mission wrote about itself: {'code': exit code or None, 'text': its last screen or None}.
        None if there is nothing to read."""
        return None

    def cancel_actions(self):
        """Cancel every dock, undock and wall follow goal on the base. True once all three were asked."""
        return True

    @abc.abstractmethod
    def now(self): ...

    @abc.abstractmethod
    def wall_time(self):
        """Seconds since the epoch (for file names)."""

    @abc.abstractmethod
    def sleep(self, seconds): ...

    @abc.abstractmethod
    def publish(self, text):
        """Publish text on /hmi/display/message (lines separated by newline, at most 5 x 18 characters)."""

    @abc.abstractmethod
    def buttons(self):
        """Latest state of the 4 buttons as a list of bools, or None. The adapter latches a press that was released
        again between two calls, so a quick tap is not lost."""

    @abc.abstractmethod
    def docked(self):
        """True / False from /dock_status, or None if unknown."""

    @abc.abstractmethod
    def wheels_enabled(self):
        """True / False from /wheel_status, or None if unknown."""

    def stack_gone(self):
        """True only when the navigation stack is seen to be gone: a check that failed is not "gone"."""
        return not self.stack_running()

    def stack_stopped(self):
        """True once nothing that would keep start_stack.sh from starting is left after stop_stack.sh."""
        return self.stack_gone()

    def mission_elsewhere(self):
        """True while a mission that can drive runs and was not started here (not a dry run)."""
        return self.mission_poll() is None

    @abc.abstractmethod
    def stop_file_exists(self):
        """True while ~/STOP exists."""

    @abc.abstractmethod
    def path_exists(self, path): ...

    @abc.abstractmethod
    def read_text(self, path):
        """The text of a file ('' if it cannot be read)."""

    @abc.abstractmethod
    def log(self, line):
        """Append a line to the menu log (the adapter adds the time stamp)."""

    @abc.abstractmethod
    def stack_running(self):
        """True while the navigation stack runs (pgrep -f delivery_stack.launch.py)."""

    @abc.abstractmethod
    def start_stack(self, route_dir, out_path):
        """Start `bash robot/start_stack.sh nav --route-dir DIR` (it detaches the stack and returns), output appended
        to out_path."""

    @abc.abstractmethod
    def stack_poll(self):
        """None while start_stack.sh runs, else its exit code."""

    @abc.abstractmethod
    def stack_cancel(self):
        """Stop start_stack.sh if it still runs."""

    @abc.abstractmethod
    def stop_stack_background(self):
        """Run robot/stop_stack.sh in the background."""

    @abc.abstractmethod
    def start_mission(self, args, out_path):
        """Start delivery_mission.py with these arguments in its own session (it must survive this program), output
        appended to out_path."""

    @abc.abstractmethod
    def mission_poll(self):
        """None while a delivery mission runs (the child started here, or any other one found with pgrep), else its
        exit code, or NO_CODE when the code is unknown."""

    @abc.abstractmethod
    def mission_interrupt(self):
        """Send SIGINT to the mission started here. False if there is none."""

    @abc.abstractmethod
    def start_action(self, kind):
        """Send the goal for 'dock', 'undock', 'wall_left' or 'wall_right'. False if it cannot be sent."""

    @abc.abstractmethod
    def action_poll(self):
        """None while the goal runs, True if it succeeded, False if it failed or was rejected."""

    @abc.abstractmethod
    def action_cancel(self): ...

    # ---- menu file and own programs (not abstract: an adapter without them gives a menu without own entries)
    def path_stamp(self, path):
        """Something that changes when the file at path changes (modification time and size), None if it is missing."""
        return None

    def real_path(self, path):
        """The path with links resolved, None if it does not exist."""
        return None

    def custom_start(self, cmd, out_path):
        """Start the command (a list, no shell) in its own session, in the folder of the program, output appended to
        out_path."""
        raise NotImplementedError

    def custom_poll(self):
        """None while the own program runs, else its exit code, NO_CODE when there is none."""
        return NO_CODE

    def custom_signal(self, name):
        """Send 'INT', 'TERM' or 'KILL' to the own program's process group. False if there is none."""
        return False

    @abc.abstractmethod
    def call_estop(self, on):
        """Call the e_stop service with e_stop_on=on. False if it cannot be called."""

    @abc.abstractmethod
    def estop_reply(self):
        """The base's answer to the last call_estop: True done, False refused, None no answer yet."""

    @abc.abstractmethod
    def call_power(self):
        """Call the robot_power service (powers the robot off). False if it cannot be called."""


# ---------------------------------------------------------------- the menu
class Menu:
    """The state machine. start() once, then step() every POLL seconds (or run())."""

    def __init__(self, io, route_dir, out_dir=DEFAULT_OUT_DIR, menu_file=None, home=None):
        self.io, self.route_dir, self.out_dir = io, route_dir, out_dir
        self.menu_file, self.home = menu_file, (home or '~')
        self.keys = list(ENTRIES)     # the entries on the menu, top to bottom: built-in ids and own ids
        self.custom = {}              # own entries from the menu file: id -> entry dict
        self.stamp_seen, self.stamp_known = None, False
        self.config_note = None       # lines to show once the menu is up (the file was rejected)
        self.custom_entry = None      # the own entry that runs
        self.custom_stage = 0         # 0 running, 1 SIGINT sent, 2 SIGTERM sent, 3 SIGKILL sent
        self.custom_stage_at = self.custom_deadline = 0.0
        self.custom_why = None        # 'stop', 'timeout' or 'stopfile'
        self.result_custom = False
        self.state = 'menu'
        self.cursor = self.top = 0
        self.prev_buttons = None
        self.last_press = None        # time of the last press that counted (DEBOUNCE_S)
        self.last_pub = None          # time of the last publish, None = nothing published since the screen went silent
        self.last_text = None
        self.note_lines, self.note_until = [], 0.0
        self.pending = None          # what the confirm screen is about: 'full', 'home' or 'power'
        self.confirm_at = 0.0        # time the question appeared (CONFIRM_ARM_S)
        self.estop_on = True         # what the running e_stop call asked for, and when to give up on it
        self.estop_deadline = 0.0
        self.action = None           # kind of the running action
        self.action_deadline = 0.0
        self.stack_deadline = 0.0
        self.load_deadline = 0.0
        self.armed_check_at = 0.0
        self.stop_sent = False       # button 2 already sent the loading mission its SIGINT
        self.elsewhere = False       # the mission on the screen was started by someone else, not by this menu
        self.out_path = None
        self.result_code = None
        self.result_at = 0.0
        self.result_lines = []
        self.redraw_until = 0.0
        self.cancel_at = None        # time of the last unconfirmed nav_cancel, None = nothing to confirm
        self.stack_stop_at = None    # when the menu last started stop_stack.sh, None = it is gone
        self.cancel_text = ''        # what to show once the cancelled action has ended
        self.sweep_until = None      # until then cancel_actions() is still to be sent

    # ---- helpers
    def _log(self, text):
        self.io.log(text)

    def _cancel_navigation(self):
        """Cancel every navigation goal and keep doing it until the answer confirms it (_poll_cancel)."""
        self.cancel_at = self.io.now()
        self._log(f'cancelling navigation, asked: {self.io.nav_cancel()}')

    def _poll_cancel(self, now):
        io = self.io
        if self.cancel_at is None:
            return
        if self.state in ('loading', 'mission'):   # a new trip watches its own goal: never cancel that one
            self.cancel_at = None
        elif io.nav_cancel_done() is True:
            self._log('navigation cancel confirmed')
            self.cancel_at = None
        elif now - self.cancel_at >= CANCEL_REPEAT_S:
            if io.mission_elsewhere():      # only a mission really seen: a failed process check keeps the cancel
                self.cancel_at = None
            elif io.stack_gone():
                self._log('no navigation stack: nothing left to cancel')
                self.cancel_at = None
            else:
                self._cancel_navigation()

    def _goto(self, state):
        if state != self.state:
            self._log(f'state {self.state} -> {state}')
        self.state = state
        if state in ('action', 'starting', 'loading', 'mission', 'custom'):
            self.sweep_until = None   # from here on a goal may be wanted: never cancel it from the start-up sweep
        if state == 'confirm':
            self.confirm_at = self.io.now()
        if state not in PUBLISHING:
            self.last_pub = self.last_text = None
        if state == 'menu':
            self._reload_and_note()

    def _note(self, lines, seconds=NOTE_S):
        self.note_lines, self.note_until = list(lines), self.io.now() + seconds
        self._goto('note')

    def _to_menu(self, keep_cursor=True):
        if not keep_cursor:
            self.cursor = self.top = 0
        self.pending = self.action = None
        self._goto('menu')

    def trip_kind(self):
        """'full' when the robot is docked, 'home' when it is not, None while /dock_status is unknown."""
        docked = self.io.docked()
        return None if docked is None else ('full' if docked else 'home')

    def labels(self):
        kind = self.trip_kind() or 'full'
        names = dict(LABELS, **{k: e['label'] for k, e in self.custom.items()})
        return [TRIP_LABELS[kind] if key == 'trip' else names[key] for key in self.keys]

    # ---- the menu file
    def _reload_and_note(self):
        self._reload_menu_file()
        if self.config_note:
            lines, self.config_note = self.config_note, None
            self._note(lines, REFUSED_S)

    def _reload_menu_file(self):
        """Read the menu file if its stamp changed since the last look (also the first look). Invalid or missing =
        today's menu. Never raises: a broken file must not stop the menu."""
        if self.menu_file is None:
            return
        io = self.io
        stamp = io.path_stamp(self.menu_file)
        if self.stamp_known and stamp == self.stamp_seen:
            return
        first = not self.stamp_known
        self.stamp_seen, self.stamp_known = stamp, True
        before = self.keys[self.cursor] if self.cursor < len(self.keys) else None
        keys, custom = list(ENTRIES), {}
        if stamp is None:
            self._log(f'no menu file at {self.menu_file}: standard menu' if first
                      else f'menu file removed ({self.menu_file}): standard menu')
        else:
            try:
                res = menu_config.parse(io.read_text(self.menu_file), self.home)
            except Exception as e:   # noqa: BLE001  (a bug in the checker must not stop the menu)
                res = menu_config.Result()
                res.errors.append(f'cannot check the file: {e}')
            if res.ok:
                keys, custom = res.layout(), res.custom
                self._log(f'menu file loaded ({len(custom)} own entries, hidden: {",".join(res.hide) or "none"}): '
                          + ', '.join(keys))
                for w in res.warnings:
                    self._log('menu file note: ' + w)
            else:
                self._log('menu file rejected, standard menu: ' + '; '.join(res.errors))
                self.config_note = menu_config.screen_note(res.errors)
        self.keys, self.custom = keys, custom
        self.cursor = keys.index(before) if before in keys else min(self.cursor, len(keys) - 1)
        self.cursor, self.top = scroll(self.cursor, min(self.top, max(0, len(keys) - DISPLAY_LINES)), len(keys), 0)

    def screen(self):
        """The lines of the current screen (only for the states in PUBLISHING)."""
        if self.state == 'menu':
            return menu_lines(self.labels(), self.cursor, self.top)
        if self.state == 'confirm':
            if str(self.pending).startswith('custom:'):
                entry = self.custom.get(self.pending[7:], {})
                title = [entry.get('label', '')[:DISPLAY_CHARS - 1] + '?']
                return title + (['Robot will move'] if entry.get('moves') else []) + ['1 = Yes', '2 = No']
            return [CONFIRM_TITLES[self.pending], '1 = Yes', '2 = No']
        if self.state == 'note':
            return self.note_lines
        if self.state == 'help':
            return HELP_LINES
        if self.state == 'estop':
            return ['EStop' if self.estop_on else 'EStop release', 'please wait']
        if self.state == 'action':
            return ACTION_TEXT[self.action][0] + ['2 = Cancel']
        if self.state == 'cancelling':
            return CANCELLING_ACTION_LINES
        if self.state == 'starting':
            return STARTING_LINES
        if self.state == 'loading':
            return MISSION_STOPPING_LINES if self.stop_sent else MISSION_STARTING_LINES
        if self.state == 'custom':
            label = self.custom_entry['label']
            return [label, 'Stopping', 'please wait'] if self.custom_stage else [label, 'Running', '2 = Stop']
        if self.state == 'result':
            return self.result_lines
        return []

    # ---- start
    def start(self):
        """A mission that is already running (this program was restarted) is adopted: stay silent."""
        self._log('menu started, route dir ' + self.route_dir)
        if self.io.mission_poll() is None:
            self._log('a delivery mission is already running: staying silent')
            self._goto('mission')
        elif self.io.custom_poll() is None:
            self._log('an own program is still running: button 2 and ~/STOP stop it')
            self.custom_entry, self.custom_stage, self.custom_why = {'id': '?', 'label': 'Own program'}, 0, None
            self.custom_deadline = self.io.now() + menu_config.DEFAULT_TIMEOUT_S
            self._goto('custom')
        else:
            self._goto('menu')
            self.sweep_until = self.io.now() + ACTION_SWEEP_S   # a goal left by a menu that was killed
            if self.io.docked() is not True:   # no trip runs: a goal left on Nav2 has nobody watching it
                self._cancel_navigation()

    # ---- one step
    def step(self):
        io = self.io
        now = io.now()
        sample = io.buttons()
        pressed = new_presses(self.prev_buttons, sample)
        released = self.prev_buttons is not None and sample is not None and any(self.prev_buttons) and not any(sample)
        if pressed or released:
            self.redraw_until = now + REDRAW_AFTER_S
        if sample is not None:
            self.prev_buttons = [bool(b) for b in sample[:4]] + [False] * (4 - len(sample))
        if pressed and self.last_press is not None and now - self.last_press < DEBOUNCE_S - 1e-6:
            self._log(f'ignored as contact bounce: {pressed}')
            pressed = []
        if pressed:
            self.last_press = now
        if (self.state == 'menu' and self.cursor != 0 and self.last_press is not None
                and now - self.last_press >= IDLE_TOP_S):
            self._log('idle: cursor back to the top')
            self.cursor = self.top = 0
            self._reload_and_note()
        for number in pressed:
            self._log(f'press {number} in state {self.state}')
            self._on_press(number)
        self._poll(now)
        if self.state in PUBLISHING:
            text = fit(self.screen())
            if (pressed or now < self.redraw_until or text != self.last_text or self.last_pub is None
                    or now - self.last_pub >= REPUBLISH_S):
                io.publish(text)     # after every press and release (2 clears the override), on change, every 3 s
                self.last_pub, self.last_text = now, text

    def run(self, should_stop):
        """Loop until should_stop() says so. should_stop is checked every POLL seconds."""
        self.start()
        while not should_stop():
            self.step()
            self.io.sleep(POLL)

    # ---- buttons
    def _on_press(self, number):
        state = self.state
        if state == 'menu':
            if number == 3:
                self.cursor, self.top = scroll(self.cursor, self.top, len(self.keys), -1)
            elif number == 4:
                self.cursor, self.top = scroll(self.cursor, self.top, len(self.keys), +1)
            elif number == 2:
                self.cursor = self.top = 0
            elif number == 1:
                self._select(self.keys[self.cursor])
        elif state == 'confirm':
            if number == 1:
                if self.io.now() - self.confirm_at < CONFIRM_ARM_S - 1e-6:
                    self._log('Yes ignored: the question has only just appeared or Yes was just pressed')
                    self.confirm_at = self.io.now()   # counts from the last press: tapping must not get through
                else:
                    self._confirmed()
            elif number == 2:
                self._to_menu()
        elif state in ('note', 'help'):
            self._to_menu()
        elif state == 'action':
            if number == 2:
                self._log(f'cancel {self.action}')
                self._cancel_action('Cancelled')
        elif state == 'cancelling':
            if number == 2:
                self.io.action_cancel()
        elif state == 'starting':
            if number == 2:
                self._cancel_start()
        elif state == 'loading':
            if number == 2:
                self._stop_loading()
        elif state == 'custom':
            if number == 2:
                self._custom_stop('stop')
        elif state == 'result':
            self._to_menu(keep_cursor=False)
        # state == 'mission': the mission owns the buttons; the press is only logged

    def _select(self, key):
        if key == 'trip':
            kind = self.trip_kind()
            if kind is None:
                self._note(['Waiting for', 'dock status'])
                return
            problem = self._trip_problem(kind)
            if problem:
                self._note(problem, REFUSED_S)
                return
            self.pending = kind
            self._goto('confirm')
        elif key in self.custom:
            self._select_custom(self.custom[key])
        elif key == 'power':
            self.pending = 'power'
            self._goto('confirm')
        elif key == 'help':
            self._goto('help')
        elif key == 'estop':
            self._estop(True)    # only ever sets the stop, also with no wheel status
        elif key == 'estop_release':
            self.pending = 'release'
            self._goto('confirm')
        else:
            self._begin_action(key)

    def _confirmed(self):
        what, self.pending = self.pending, None
        if what == 'release':
            if self.cancel_at is not None:   # a navigation goal may still be active: it would drive off
                self._note(list(CANCELLING_LINES))
            elif self.io.mission_poll() is None:
                self._note(['A delivery', 'is running'])
            else:
                self._estop(False)
            return
        if what == 'power':
            ok = self.io.call_power()
            self._log(f'power off requested, accepted: {ok}')
            self._note(['Powering off'] if ok else ['Power failed'])
            return
        if str(what).startswith('custom:'):
            entry = self.custom.get(what[7:])
            problem = self._custom_problem(entry) if entry else ['Entry is gone']
            if problem:
                self._note(problem, REFUSED_S)
            else:
                self._begin_custom(entry)
            return
        kind = self.trip_kind()
        if kind != what:   # the dock status changed while the question was on the screen
            self._note(['Status changed', 'try again'])
            return
        problem = self._trip_problem(kind)
        if problem:
            self._note(problem, REFUSED_S)
            return
        self._begin_trip(kind)

    # ---- trips
    def _trip_problem(self, kind):
        """Lines for a note when the trip must not start, else None. Checked at Select and again at Yes."""
        io = self.io
        if io.stop_file_exists():
            return ['STOP file is set', 'Delete ~/STOP']
        if io.mission_poll() is None:
            return ['A delivery', 'is running']
        if io.custom_poll() is None:
            return ['A program', 'is running']
        if self.cancel_at is not None:
            return list(CANCELLING_LINES)
        if self.stack_stop_at is not None:   # a trip started now would find the old stack and be lost with it
            if io.now() - self.stack_stop_at < STACK_STOP_S and not io.stack_stopped():
                return list(STOPPING_STACK_LINES)
            self.stack_stop_at = None
        if kind == 'home':
            if not io.stack_running():   # never start the stack away from the dock: AMCL would assume the dock
                return ['Not on the map', 'Use the controller', 'then Dock']
        if not io.path_exists(route_file(self.route_dir)):
            return ['No route saved', 'Map the route', 'first']
        return None

    def _begin_trip(self, kind):
        io = self.io
        self.out_path = None
        if kind == 'full' and not io.stack_running():
            self.out_path = self._new_out_path()
            self._log(f'starting the navigation stack for the trip, output {self.out_path}')
            io.start_stack(self.route_dir, self.out_path)
            self.stack_deadline = io.now() + STACK_START_TIMEOUT
            self._goto('starting')
            return
        self._spawn_mission(kind)

    def _new_out_path(self):
        return self.out_dir.rstrip('/') + '/' + out_name(self.io.wall_time())

    def _spawn_mission(self, kind):
        io = self.io
        if self.out_path is None:
            self.out_path = self._new_out_path()
        self._log(f'starting the {kind} mission, output {self.out_path}')
        io.start_mission(mission_args(self.route_dir, kind), self.out_path)
        self.stop_sent = False
        self.load_deadline = io.now() + MISSION_LOAD_S
        self.armed_check_at = io.now() + ARMED_CHECK_S
        self._goto('loading')

    def _stop_loading(self):
        """Button 2 before the mission listens to the buttons. One SIGINT: a second one could interrupt its clean-up."""
        if self.stop_sent:
            return
        sent = self.io.mission_interrupt()
        self.stop_sent = sent
        self._log(f'stop while the mission loads, SIGINT sent: {sent}')

    def _stop_stack(self):
        self.stack_stop_at = self.io.now()
        self.io.stop_stack_background()

    def _cancel_start(self):
        self._log('trip cancelled while the stack starts: stopping the stack')
        self.io.stack_cancel()
        self._stop_stack()
        self._note(['Cancelled'])

    # ---- own entries
    def _custom_problem(self, entry):
        """Lines for a note when the own program must not start, else None. Checked at Select and again at Yes."""
        io = self.io
        if io.stop_file_exists():
            return ['STOP file is set', 'Delete ~/STOP']
        if io.mission_poll() is None:
            return ['A delivery', 'is running']
        if io.custom_poll() is None:
            return ['A program', 'is running']
        if entry['moves']:
            if self.cancel_at is not None:
                return list(CANCELLING_LINES)
            docked = io.docked()
            if docked is None:
                return ['Waiting for', 'dock status']
            if docked and not entry['undocks']:
                return ['Undock first']
        path = menu_config.program_path(entry['program'], self.home)
        real = io.real_path(path)
        if real is None:
            return ['Program not found']
        root = io.real_path(self.home.rstrip('/') + '/' + menu_config.ROBOT_CODE)
        if root is None or not menu_config.inside_robot_code(real, root):
            return ['Not allowed', 'outside robot_code']
        return None

    def _select_custom(self, entry):
        problem = self._custom_problem(entry)
        if problem:
            self._note(problem, REFUSED_S)
            return
        if entry['confirm'] or entry['moves']:
            self.pending = 'custom:' + entry['id']
            self._goto('confirm')
        else:
            self._begin_custom(entry)

    def _begin_custom(self, entry):
        io = self.io
        path = menu_config.program_path(entry['program'], self.home)
        self.out_path = self.out_dir.rstrip('/') + '/' + out_name(io.wall_time()).replace('menu_', 'menu_custom_', 1)
        cmd = menu_config.command(path, entry['args'])
        self._log(f'starting own entry {entry["id"]}: {" ".join(cmd)}, output {self.out_path}, '
                  f'timeout {entry["timeout"]} s')
        io.custom_start(cmd, self.out_path)
        self.custom_entry, self.custom_stage, self.custom_why = entry, 0, None
        self.custom_deadline = io.now() + entry['timeout']
        self._goto('custom')

    def _custom_stop(self, why):
        """One SIGINT (button 2, the timeout, ~/STOP). Later the escalation in _poll sends SIGTERM and SIGKILL."""
        if self.custom_stage:
            return
        self.custom_why = why
        self.custom_stage, self.custom_stage_at = 1, self.io.now()
        sent = self.io.custom_signal('INT')
        self._log(f'stop own entry {self.custom_entry["id"]} ({why}), SIGINT sent: {sent}')

    def _custom_ended(self, code):
        entry = self.custom_entry
        self._log(f'own entry {entry["id"]} ended, exit code {code}')
        if self.custom_why == 'timeout':
            status = 'Timed out'
        elif self.custom_why:
            status = 'Stopped'
        else:
            status = 'Finished' if code == 0 else 'Ended' if code == NO_CODE else 'Failed'
        self.result_lines = [entry['label'], status, 'Exit code ' + ('?' if code == NO_CODE else str(code))]
        self.result_code, self.result_at, self.result_custom = None, self.io.now(), True
        self.custom_stage = 0
        self._goto('result')

    # ---- actions
    def _begin_action(self, kind):
        io = self.io
        if io.stop_file_exists():
            self._note(['STOP file is set', 'Delete ~/STOP'], REFUSED_S)
            return
        if kind.startswith('wall') and io.docked() is True:
            self._note(['Undock first'])
            return
        if kind == 'dock' and io.docked() is True:
            self._note(['Already docked'])
            return
        if kind == 'undock' and io.docked() is False:
            self._note(['Not docked'])
            return
        if io.mission_poll() is None:
            self._note(['A delivery', 'is running'])
            return
        if io.custom_poll() is None:
            self._note(['A program', 'is running'])
            return
        if self.cancel_at is not None:
            self._note(list(CANCELLING_LINES))
            return
        self._log(f'start {kind}')
        if not io.start_action(kind):
            self._note([ACTION_TEXT[kind][2]])
            return
        self.action = kind
        self.action_deadline = io.now() + ACTION_TIMEOUT[kind]
        self._goto('action')

    def _cancel_action(self, done_text):
        """Cancel the running action and say "Cancelling" until its goal has ended."""
        self.io.action_cancel()
        self.cancel_text, self.action_deadline = done_text, self.io.now() + ACTION_CANCEL_WAIT
        self._goto('cancelling')

    def shutdown(self):
        """The program ends: a dock, undock or wall follow it started is cancelled and waited for, a few seconds."""
        if self.state not in ('action', 'cancelling'):
            return
        self.io.action_cancel()
        end = self.io.now() + EXIT_CANCEL_WAIT
        while self.io.action_poll() is None and self.io.now() < end:
            self.io.sleep(POLL)

    def _estop(self, on):
        sent = self.io.call_estop(on)
        self._log(f'estop {"on" if on else "off"} requested, sent: {sent}')
        if not sent:
            self._note(['EStop failed' if on else 'Release failed'])
            return
        self.estop_on, self.estop_deadline = on, self.io.now() + ESTOP_WAIT
        self._goto('estop')

    def _poll_estop(self, now):
        """Report the stop only when the base's answer and /wheel_status agree."""
        reply, wheels = self.io.estop_reply(), self.io.wheels_enabled()
        if reply is False:
            self._log('estop refused by the base')
            self._note(['EStop failed' if self.estop_on else 'Release failed'], REFUSED_S)
        elif reply and wheels is not None and bool(wheels) != self.estop_on:
            self._note(['EStop ON' if self.estop_on else 'EStop off'])
        elif now >= self.estop_deadline:
            self._log(f'estop not confirmed: answer {reply}, wheels enabled {wheels}')
            self._note(['EStop sent' if self.estop_on else 'Release sent', 'not confirmed', 'check the wheels'],
                       REFUSED_S)

    # ---- polling
    def _poll(self, now):
        io = self.io
        self._poll_cancel(now)
        if self.state in ('menu', 'confirm', 'help', 'result') and io.mission_elsewhere():
            self._log('a delivery mission was started elsewhere: staying silent')
            self.out_path, self.pending, self.stop_sent = None, None, False
            self.elsewhere = True
            self._goto('mission')
            return
        if self.sweep_until is not None and (io.cancel_actions() or now >= self.sweep_until):
            self.sweep_until = None
        if self.state == 'estop':
            self._poll_estop(now)
        elif self.state == 'action':
            result = io.action_poll()
            if result is None and (now > self.action_deadline or io.stop_file_exists()):
                self._log(f'cancel {self.action}: ' + ('STOP file' if io.stop_file_exists() else 'timeout'))
                self._cancel_action(ACTION_TEXT[self.action][2])
            elif result is not None:
                self._log(f'{self.action} finished, success: {result}')
                self._note([ACTION_TEXT[self.action][1] if result else ACTION_TEXT[self.action][2]])
        elif self.state == 'cancelling':
            result = io.action_poll()
            if result is not None:
                self._log(f'{self.action} ended after the cancel, success: {result}')
                self._note([ACTION_TEXT[self.action][1] if result else self.cancel_text])
            elif now >= self.action_deadline:
                self._log(f'{self.action}: the cancel is not confirmed after {ACTION_CANCEL_WAIT:.0f} s')
                io.action_cancel()
                self._note(UNCONFIRMED_LINES, REFUSED_S)
        elif self.state == 'starting':
            code = io.stack_poll()
            if code is None:
                if now > self.stack_deadline:
                    self._log('start_stack.sh took too long')
                    io.stack_cancel()
                    self._note(['Cannot start', 'Stack too slow'], REFUSED_S)
            elif code != 0:
                reason = refusal_reason(io.read_text(self.out_path))
                self._log(f'start_stack.sh failed with {code}: {reason}')
                self._note(refusal_lines(reason or 'Stack did not start'), REFUSED_S)
            else:
                self._spawn_mission('full')
        elif self.state in ('loading', 'mission'):
            code = io.mission_poll()
            if code is not None:
                if self.stop_sent and code not in RESULT_TEXT:   # killed by the SIGINT before its own handler was set
                    code = EXIT_STOPPED
                self.stop_sent = False
                self._mission_ended(code, now)
            elif self.state == 'loading' and now >= self.armed_check_at:
                self.armed_check_at = now + ARMED_CHECK_S
                if ARMED_MARK in io.read_text(self.out_path):
                    self._goto('mission')
                elif now >= self.load_deadline:
                    self._log(f'no "{ARMED_MARK}" line after {MISSION_LOAD_S:.0f} s: leaving the screen to the mission')
                    self._goto('mission')
        elif self.state == 'custom':
            code = io.custom_poll()
            if code is not None:
                self._custom_ended(code)
            else:
                if io.stop_file_exists():
                    self._custom_stop('stopfile')
                elif now > self.custom_deadline:
                    self._custom_stop('timeout')
                if self.custom_stage == 1 and now - self.custom_stage_at >= CUSTOM_TERM_S:
                    self.custom_stage, self.custom_stage_at = 2, now
                    sent = io.custom_signal('TERM')
                    self._log(f'own entry still runs {CUSTOM_TERM_S:.0f} s after SIGINT: SIGTERM, sent: {sent}')
                elif self.custom_stage == 2 and now - self.custom_stage_at >= CUSTOM_KILL_S:
                    self.custom_stage, self.custom_stage_at = 3, now
                    sent = io.custom_signal('KILL')
                    self._log(f'own entry still runs {CUSTOM_KILL_S:.0f} s after SIGTERM: SIGKILL, sent: {sent}')
        elif self.state == 'result' and self.result_custom:
            if now - self.result_at >= CUSTOM_RESULT_S:
                self._to_menu(keep_cursor=False)
        elif self.state == 'result':
            waiting = any('food is here' in line for line in self.result_lines)   # handoff timed out: keep the message
            if (self.result_code in (EXIT_DELIVERED, EXIT_NO_FOOD) and io.docked() is True and not waiting
                    and now - self.result_at >= RESULT_RETURN_S):
                self._to_menu(keep_cursor=False)
        elif self.state == 'note' and now >= self.note_until:
            self._to_menu()
        elif self.state == 'confirm' and now - self.confirm_at >= CONFIRM_EXPIRE_S:
            self._log(f'no answer after {CONFIRM_EXPIRE_S:.0f} s: back to the menu')
            self._to_menu()

    def _mission_ended(self, code, now):
        io = self.io
        # NO_CODE: a mission this menu did not start, so how it ended is in what the mission wrote itself
        state = io.mission_state() if code == NO_CODE else None
        broke_off = state is not None and state['code'] is None
        if state is not None and not broke_off:
            code = state['code']
        self._log(f'mission ended, exit code {code}')
        self.result_code, self.result_at, self.result_custom = code, now, False
        elsewhere, self.elsewhere = self.elsewhere, False
        if io.docked() is True and not elsewhere:   # a hand-started mission's stack is its owner's to stop
            self._log('docked: stopping the navigation stack')
            self._stop_stack()
        else:
            self._log('the navigation stack keeps running (not docked, or the mission was not started here)')
        if code == EXIT_REFUSED and self.out_path:
            reason = refusal_reason(io.read_text(self.out_path))
            self._note(refusal_lines(reason), REFUSED_S)
        else:
            shown = last_shown(io.read_text(self.out_path)) if self.out_path else None
            if state is not None and state['text']:
                shown = state['text'].split('\n')
            self.result_lines = shown or RESULT_TEXT.get(code, RESULT_TEXT[NO_CODE])
            ended_itself = code in (EXIT_DELIVERED, EXIT_NO_FOOD, EXIT_ALARM, EXIT_STOPPED)
            if io.docked() is not True:   # also after Stop or an alarm: the trip's own cancel may have been lost
                self._cancel_navigation()
            if broke_off or (not ended_itself and io.docked() is not True):
                if broke_off or code != NO_CODE:   # NO_CODE without a state: how it ended is not known
                    self.result_lines = DIED_LINES   # not the dead program's last text, which still says "2 = Stop"
            self._goto('result')
