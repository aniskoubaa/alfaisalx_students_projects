"""The Bridge class: it keeps the shared state, sends events, dispatches commands to the handlers and
starts the threads. The handlers themselves live in the *_commands.py modules, as mixin classes."""
from .base import *  # bundle: skip
from .pure_helpers import *  # bundle: skip
from .wifi_join import *  # bundle: skip
from .ros_base import *  # bundle: skip
from .run_state import *  # bundle: skip
from .stack_adapters import *  # bundle: skip
from .mapping_service import *  # bundle: skip
from .map_library import *  # bundle: skip
from .route_library import *  # bundle: skip
from .route_plan import *  # bundle: skip
from .trip_service import *  # bundle: skip
from .menu_service import *  # bundle: skip
from .commands_basic import *  # bundle: skip
from .files_commands import *  # bundle: skip
from .wifi_commands import *  # bundle: skip
from .programs_commands import *  # bundle: skip
from .estop_commands import *  # bundle: skip
from .streams_commands import *  # bundle: skip
from .teleop_commands import *  # bundle: skip
from .service_commands import *  # bundle: skip
from .system_commands import *  # bundle: skip
from .telemetry_commands import *  # bundle: skip


# Practice with no robot: what the simulated robot answers. Planning, rehearsing, looking and stopping; anything not
# listed is refused here, so nothing is run, copied, written or driven whatever window asks.
MOTION_MAX_AGE = 10.0          # s from Studio asking for the time to the motion command arriving
PRACTICE_COMMANDS = frozenset((
    "ping", "shutdown", "status_on", "status_off", "scan_on", "scan_off", "pose_on", "pose_off", "map_on", "map_off",
    "maps_list", "map_preview", "routes_list", "route_set_current", "route_check", "route_upload_cleanup", "route_plan",
    "route_plan_save", "route_rehearse", "trip_status", "trip_state", "trip_history", "runs", "topics", "watch",
    "unwatch", "health", "mapping_status", "estop", "estop_release", "stop", "cancel_action"))
PRACTICE_REFUSAL = "not available in practice, which only plans and rehearses routes on a simulated robot"


class Bridge(BasicCommandsMixin, FilesMixin, WifiMixin, ProgramsMixin, EstopMixin, StreamsMixin, TeleopMixin, ServiceHandlersMixin, SystemMixin, TelemetryMixin):
    def __init__(self, ros, writer, home, fake):
        self.ros, self.writer, self.home, self.fake = ros, writer, home, fake
        self.practice = False
        self.stop = threading.Event()
        self.runs = collections.OrderedDict()
        self.runs_lock = threading.Lock()
        self.run_counter = 0
        self.watches = {}
        self.watch_counter = 0
        self.watch_lock = threading.Lock()
        self.status_period = None
        self.status_wake = threading.Event()
        self.estop_on = None
        self.estop_app = False
        self.estop_t = 0.0
        self.unkilled_runs, self.unkilled_pkill = [], False     # programs the last e-stop could not stop
        self.estop_gen = 0                          # counts e-stops; a release or a start that sees it change gives way
        self.estop_running = 0                      # e-stops still being applied; no release meanwhile
        self.estop_lock = threading.Lock()          # the counter and the release's last step; held only briefly
        self.motion_lock = threading.Lock()         # one start of motion at a time; the e-stop never takes it
        self.release_lock = threading.Lock()        # one release at a time; the e-stop never takes it
        self.slow = {"net": {}, "clock_synced": None, "ros_service": "unknown", "throttled": None}
        self.cpu_prev = None
        self.logdir = os.path.join(home, "robot_code", "logs")
        self.stop_file = os.path.join(home, "STOP")
        self.t0 = time.monotonic()
        self.secrets = WifiSecrets()
        self.fw_lock = threading.Lock()
        self.fw = fake_wifi_state()
        # Studio 2.0: manual driving + streams
        self.tele_lock = threading.Lock()
        self.tele = {"client": None, "armed": False, "last_cmd": 0.0, "last_move": 0.0, "zeroed": True, "seq": -1,
                     "max_linear": TELEOP_MAX_LINEAR, "max_angular": TELEOP_MAX_ANGULAR, "armed_t": 0.0}
        self.status_estop = None            # estop.on of the newest status (None = unknown)
        self.streams = {"scan": None, "pose": None, "map": None}      # name -> {"period", "next", "max_points", "last_seq"} while on
        self.stream_lock = threading.Lock()
        self.map_seq = 0
        # Studio 2.1: mapping (the delivery scripts, or timers in fake mode) and the map library
        self.maps_dir = os.path.join(home, "robot_code", "maps")
        if fake:
            self.runner = FakeStackRunner(ros)
            self.probe = FakeProcessProbe(self.runner)
        else:
            self.runner = RealStackRunner(home)
            self.probe = RealProcessProbe()
        self.mapping = MappingService(self.runner, self.probe, self.maps_dir, self.emit,
                                      disarm=lambda why: self.teleop_disarm(why), map_reset=self._map_reset)
        self.maps = MapLibrary(self.maps_dir, self.mapping.busy_name)
        if fake:
            self.trip_probe = FakeTripProbe()
            self.routes = RouteLibrary(home, True, self.trip_probe)
            try:
                self.routes.seed_fake()
            except OSError as e:
                log("cannot seed the sample routes:", e)
        else:
            self.trip_probe = None
            self.routes = RouteLibrary(home, False, self.probe)
        self.planner = RoutePlanner(home, fake, self.routes, self.maps)
        self.trips = TripService(ros, home, fake, self.routes, self.probe, self.stop_file)
        self.menu = MenuService(home, MenuChecker(home))
        if fake:
            try:
                self.maps.seed_demo()
            except OSError as e:
                log("cannot seed the sample map:", e)

    # ---- infrastructure
    def emit(self, obj, droppable=False, key=None):
        if key is None:
            self.writer.emit(obj, droppable)
        else:
            self.writer.emit(obj, droppable, key)

    def _map_reset(self):
        """A mapping session starts or ended: forget the old map and let the next new map be sent."""
        self.ros.map_reset()
        with self.stream_lock:
            v = self.streams.get("map")
            if v is not None:
                v["last_seq"] = None

    def start_threads(self):
        try:
            os.makedirs(self.logdir, exist_ok=True)
        except OSError as e:
            log("cannot create", self.logdir, e)
        self.rediscover()
        self.mapping.start_probe()
        for fn, name in ((self._status_loop, "status"), (self._slow_loop, "slow"), (self._run_monitor, "runmon"),
                         (self._teleop_loop, "teleop"), (self._stream_loop, "streams")):
            threading.Thread(target=fn, name=name, daemon=True).start()

    def reply(self, cid, ok, **kw):
        d = {"ev": "reply", "id": cid, "ok": bool(ok)}
        d.update(kw)
        self.emit(d)

    def handle(self, cmd):
        """Run one command (called in its own thread so a slow command never blocks e-stop)."""
        cid = cmd.get("id")
        name = str(cmd.get("cmd", ""))
        fn = getattr(self, "h_" + name, None) if re.fullmatch(r"[a-z_]+", name) else None
        if fn is None:
            self.reply(cid, False, error="unknown command: %s" % name[:40])
            return
        disarm = name == "teleop_arm" and cmd.get("on") is not True
        if self.practice and name not in PRACTICE_COMMANDS and not disarm:
            motion = name in ("run", "dock", "undock", "trip_start")
            # the pages look for these first words to say that nothing was started
            prefix = REFUSAL_PREFIX.get(name, "not started: ") if motion or name == "relocate" else ""
            self.reply(cid, False, error=prefix + PRACTICE_REFUSAL)
            return
        # A command that moves the robot or lets it move (and relocate) carries the time this bridge reported just
        # before it was sent. One that was held up on a bad link must not act long after Studio gave up on it.
        sent = cmd.get("as_of")
        stop = disarm or name in STOP_COMMANDS
        if not stop and isinstance(sent, (int, float)) and not -1.0 <= time.monotonic() - sent <= MOTION_MAX_AGE:
            self.reply(cid, False, error=REFUSAL_PREFIX.get(name, "not started: ") +
                       "the command took too long to reach the robot. Check the link, then try again.")
            return
        try:
            res = fn(cmd) or {}
            self.reply(cid, True, **res)
        except BridgeError as e:
            extra = dict(e.extra)
            self.reply(cid, False, error=str(e), **extra)
        except RosError as e:
            self.reply(cid, False, error=str(e))
        except Exception as e:
            log("command", name, "failed:", repr(e))
            self.reply(cid, False, error="internal error: %s: %s" % (type(e).__name__, e))

    def need_ros(self):
        if not self.ros.available:
            raise BridgeError("ROS not available: %s" % (self.ros.error or "not started"))
