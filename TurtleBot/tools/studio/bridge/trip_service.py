"""TripService: start, stop and watch one delivery trip from Studio.

Safety rules (design section 8): a start needs confirm:true and every check must pass; a check whose answer is not
known refuses the start. The navigation stack is only started with the robot on the dock. Stop sends the running mission
one SIGINT, waits for it to end and then cancels navigation goals; it never claims a stop it did not see. The e-stop
also cancels a start that is still waiting for the navigation stack."""
from .base import *  # bundle: skip
from .pure_helpers import *  # bundle: skip
from .stream_helpers import *  # bundle: skip
from .mapping_helpers import *  # bundle: skip
from .stack_adapters import *  # bundle: skip
from .route_library import *  # bundle: skip


TRIP_KINDS = ("full", "home")
TRIP_LAUNCHER = "studio-trip-launcher"      # $0 of the shell that waits for the navigation stack, so it can be found
TRIP_STOP_WAIT = 15.0                       # s for the mission to end after SIGINT
TRIP_CANCEL_WAIT = 5.0                      # s for a waiting launcher to end after SIGTERM
TRIP_EVENTS = 40
TRIP_TAIL_LINES = 4000                      # how far back the current leg and position are looked for
TRIP_TAIL_BYTES = 512 * 1024
TRIP_LEG_OVER = ("leg_end", "alarm", "stopped", "refused")
TRIP_MIN_BATTERY = 0.3                      # fraction, when the route file does not say
# $1 start_stack.sh, $2 route folder, $3 delivery_mission.py, $4 "stack" or "nostack", the rest: mission options.
# The STOP file and other missions are checked again after the stack start: it may have taken a minute, and the
# front-panel menu does not count a start that is still waiting. The ^ keeps this shell from matching itself.
TRIP_SCRIPT = ('set -e; if [ "$4" = stack ]; then bash "$1" nav --route-dir "$2"; fi; test ! -e "$HOME/STOP"; '
               'if pgrep -f "^[^ ]*python[0-9.]* .*[d]elivery_mission[.]py" >/dev/null; then '
               'echo "another trip is already running"; exit 1; fi; '
               'exec python3 "$3" --route "$2/route.yaml" --yes "${@:5}"')


# ---------------------------------------------------------------- pure
def trip_is_mission(cmdline):
    """True for a mission that can drive: python running delivery_mission.py without --dry-run (the same rule as the
    front-panel menu), not an editor or a waiting shell that only names the file."""
    args = cmdline.split()
    return (bool(args) and os.path.basename(args[0]).startswith("python") and "--dry-run" not in args
            and any(os.path.basename(a) == ROUTE_MISSION_PATTERN for a in args[1:]))


def trip_min_battery(text):
    """settings.min_battery_start of a route file, as a fraction."""
    m = re.search(r"\bmin_battery_start\s*:\s*([0-9.]+)", text or "")
    try:
        value = float(m.group(1)) if m else TRIP_MIN_BATTERY
    except ValueError:
        return TRIP_MIN_BATTERY
    return value if 0.0 <= value <= 1.0 else TRIP_MIN_BATTERY


def trip_check(ident, label, state, detail=""):
    return {"id": ident, "label": label, "state": state, "detail": detail}


def trip_checks(kind, facts):
    """The go / no-go list for one kind of trip. Every entry is "ok", "no" or "unknown"; only all "ok" is a go."""
    def known(value, good, bad_detail, good_detail=""):
        if value is None:
            return "unknown", "Studio does not know"
        return ("ok", good_detail) if value == good else ("no", bad_detail)

    out = [
        trip_check("mission", "No trip is running", *known(facts["mission"], False, "A trip is running")),
        trip_check("pending", "No start is waiting", *known(facts["pending"], False, "A trip is being started")),
        trip_check("mapping", "Mapping is not running", *known(facts["mapping"], False, "Stop mapping first")),
        trip_check("stopfile", "No STOP file", *known(facts["stop_file"], False, "Release the e-stop first")),
        trip_check("estop", "E-stop is released", *known(facts["wheels"], True, "The drive motors are off")),
        trip_check("route", "A complete route is selected",
                   *known(facts["route_ok"], True, "Choose a route under Maps and routes", facts["route"] or "")),
    ]
    if kind == "full":
        out.append(trip_check("dock", "Robot is on the dock",
                              *known(facts["docked"], True, "Put the robot on the dock")))
    else:
        out.append(trip_check("dock", "Robot is away from the dock",
                              *known(facts["docked"], False, "The robot is already on the dock")))
        out.append(trip_check("stack", "Navigation is running",
                              *known(facts["stack"], True, "It can only be started on the dock")))
    pct, need = facts["battery"], facts["min_battery"] * 100.0
    if pct is None:
        out.append(trip_check("battery", "Battery is charged enough", "unknown", "Studio does not know"))
    else:
        out.append(trip_check("battery", "Battery is charged enough", "ok" if pct >= need else "no",
                              "%.0f %%, at least %.0f %% needed" % (pct, need)))
    return out


def trip_log_events(lines):
    """The lines of a trip log as events; a broken or cut line is left out."""
    out = []
    for line in lines:
        try:
            d = json.loads(line)
            out.append({k: str(d.get(k, ""))[:300] for k in ("run", "time", "event", "detail")})
        except (ValueError, AttributeError):
            continue
    return out


def trip_progress(events, now):
    """(leg, position) of the run that wrote the last line. leg: the name of the leg being driven, or None. position:
    {x, y, age_s} as the mission last reported it, or None. A run that has ended has neither."""
    if not events:
        return None, None
    run = events[-1]["run"]
    leg = position = None
    for e in events:
        if e["run"] != run:
            continue
        if e["event"] in ("end", "summary"):
            return None, None
        if e["event"] == "leg_start":
            leg = e["detail"].partition(":")[0].strip() or None
        elif e["event"] in TRIP_LEG_OVER:
            leg = None
        elif e["event"] == "position":
            position = None
            try:
                x, y = (float(v) for v in e["detail"].split())
                age = now - time.mktime(time.strptime(e["time"], "%Y-%m-%dT%H:%M:%S"))
            except (ValueError, OverflowError):
                continue
            if abs(x) < 1e5 and abs(y) < 1e5 and age > -2.0:
                position = {"x": x, "y": y, "age_s": round(max(0.0, age), 1)}
    return leg, position


# ---------------------------------------------------------------- the service
class TripService:
    def __init__(self, ros, home, fake, routes, probe, stop_file):
        self.ros, self.home, self.fake, self.routes, self.probe = ros, home, fake, routes, probe
        self.stop_file = stop_file
        self.log_dir = os.path.join(home, "robot_code", "logs", "delivery")
        self.delivery = os.path.join(home, "robot_code", "delivery")
        self.lock = threading.Lock()        # one start or stop at a time
        self.fake_events = []

    # ---- what is running (None = cannot tell)
    def processes(self, pattern):
        """[(pid, command line)] of the processes that match, or None when that cannot be found out."""
        try:
            r = subprocess.run(["pgrep", "-af", "[" + pattern[0] + "]" + pattern[1:]], stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=4)
        except (OSError, subprocess.TimeoutExpired):
            return None
        if r.returncode not in (0, 1):
            return None
        out = []
        for line in r.stdout.decode("utf-8", "replace").splitlines():
            pid, _, cmdline = line.partition(" ")
            if pid.isdigit():
                out.append((int(pid), cmdline))
        return out

    def missions(self):
        if self.fake:
            return [(0, "fake mission")] if self.routes.probe.mission else []
        found = self.processes(ROUTE_MISSION_PATTERN)
        return None if found is None else [(p, c) for p, c in found if trip_is_mission(c)]

    def launchers(self):
        return [] if self.fake else self.processes(TRIP_LAUNCHER)

    def stack_running(self):
        if self.fake:
            return True
        results = []
        for pattern in ROUTE_STACK_PATTERNS:
            found = self.processes(pattern)
            if found is None:
                return None
            results.append(any("ros2 launch" in c for _, c in found))
        return any(results)

    def facts(self):
        snap = {}
        if self.ros.available:
            try:
                snap = self.ros.snapshot()
            except Exception as e:      # a reading that fails is "unknown", never "ok"
                log("trip: no snapshot:", e)
        missions, launchers = self.missions(), self.launchers()
        try:
            name, ok = read_current(self.routes.dir)
        except OSError:
            name, ok = None, False
        route_ok, need = False, TRIP_MIN_BATTERY
        if ok and name:
            folder = os.path.join(self.routes.dir, name)
            try:
                route_ok = not route_missing(os.listdir(folder), folder)
                with open(os.path.join(folder, "route.yaml"), encoding="utf-8", errors="replace") as f:
                    need = trip_min_battery(f.read(64 * 1024))
            except OSError:
                route_ok = False
        return {"mission": None if missions is None else bool(missions),
                "pending": None if launchers is None else bool(launchers) and not missions,
                "stack": self.stack_running(),
                "mapping": self.mapping_running(),
                "docked": (snap.get("dock") or {}).get("is_docked"),
                "wheels": snap.get("wheels_enabled"),
                "battery": (snap.get("battery") or {}).get("percent"),
                "stop_file": os.path.exists(self.stop_file),
                "route": name if ok else None, "route_ok": route_ok, "min_battery": need}

    def mapping_running(self):
        if self.fake:
            return bool(self.probe.running(SLAM_PATTERN))
        found = self.processes(SLAM_PATTERN)
        return None if found is None else any("ros2 launch" in c for _, c in found)

    # ---- the log of the newest trip
    def trip_log(self):
        """(events, time of the last write) of the newest trip log (delivery_<date>_<time>.jsonl). The mission writes
        to robot_code/logs unless told otherwise; logs/delivery is looked at too."""
        if self.fake:
            return list(self.fake_events), None
        found = []
        for folder in (os.path.dirname(self.log_dir), self.log_dir):
            try:
                found += [(n, os.path.join(folder, n)) for n in os.listdir(folder)
                          if n.startswith("delivery_") and n.endswith(".jsonl")]
            except OSError:
                continue
        if not found:
            return [], None
        path = max(found)[1]
        try:
            written = os.path.getmtime(path)
        except OSError:
            written = None
        return trip_log_events(tail_text_lines(path, TRIP_TAIL_LINES, TRIP_TAIL_BYTES)), written

    def mission_started(self):
        """When the newest running mission process started (epoch seconds), or None when that cannot be told."""
        starts = []
        for pid, _ in self.missions() or []:
            try:
                r = subprocess.run(["ps", "-o", "etimes=", "-p", str(pid)], stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=4)
                starts.append(time.time() - int(r.stdout.decode("ascii", "replace").strip()))
            except (OSError, ValueError, subprocess.TimeoutExpired):
                return None
        return max(starts) if starts else None

    def state(self):
        facts = self.facts()
        words = {True: "running", False: "stopped", None: "unknown"}
        events, written = self.trip_log()
        leg = position = None
        if facts["mission"]:
            # A new mission opens its log late: until then the newest one belongs to an earlier trip.
            started = None if self.fake else self.mission_started()
            if self.fake or (started is not None and written is not None and written >= started - 2.0):
                leg, position = trip_progress(events, time.time())
            elif started is not None:
                events = []         # an earlier trip's events must not read as this one's
        return {"mission": words[facts["mission"]], "stack": words[facts["stack"]], "pending": facts["pending"],
                "docked": facts["docked"], "battery": facts["battery"], "stop_file": facts["stop_file"],
                "route": facts["route"],
                "checks": {kind: trip_checks(kind, facts) for kind in TRIP_KINDS},
                "events": events[-TRIP_EVENTS:], "leg": leg, "position": position}

    # ---- start
    def start(self, kind, confirm):
        """Every refusal starts with "Not started.": the screen treats any other failure as "it may have started"."""
        try:
            return self._start(kind, confirm)
        except ServiceError as e:
            raise ServiceError("Not started. %s" % e, **e.extra)

    def _start(self, kind, confirm):
        if confirm is not True:
            raise ServiceError("Starting a trip needs confirm:true: a person must be next to the robot.")
        if kind not in TRIP_KINDS:
            raise ServiceError("trip must be full or home.")
        if not self.lock.acquire(blocking=False):
            raise ServiceError("Another start or stop is in progress.")
        try:
            facts = self.facts()
            checks = trip_checks(kind, facts)
            bad = [c for c in checks if c["state"] != "ok"]
            if bad:
                raise ServiceError("The trip was not started: %s." % "; ".join(
                    "%s (%s)" % (c["label"].lower(), c["detail"]) for c in bad), checks=checks)
            if self.fake:
                self.routes.probe.mission = True
                self.fake_events = [{"run": "fake", "time": time.strftime("%Y-%m-%dT%H:%M:%S"), "event": "start",
                                     "detail": "simulated %s trip" % kind}]
                self._fake_progress(kind)
                return {"started": True, "trip": kind, "stack_started": False}
            return self._spawn(kind, facts)
        finally:
            self.lock.release()

    def _fake_progress(self, kind):
        """The events a mission writes as it sets off: only the way home reports a position."""
        first = self.fake_events[0]
        if kind == "home":
            self.fake_events.append(dict(first, event="position", detail="-0.88 0.67"))
        self.fake_events.append(dict(first, event="leg_start", detail="%s: 2 of 2 poses, failures 0, holds 0"
                                     % ("inbound" if kind == "home" else "outbound")))

    def _spawn(self, kind, facts):
        mission = os.path.join(self.delivery, "delivery_mission.py")
        stack = os.path.join(self.delivery, "robot", "start_stack.sh")
        if not os.path.isfile(mission) or not os.path.isfile(stack):
            raise ServiceError("The delivery package is not on the robot; deploy it (delivery/tools/deploy.py).")
        need_stack = not facts["stack"]
        if need_stack and facts["docked"] is not True:
            raise ServiceError("Navigation can only be started with the robot on the dock.")
        folder = os.path.join(self.routes.dir, facts["route"])
        extra = ["--trip", "home", "--allow-undocked"] if kind == "home" else []
        argv = ["bash", "-c", TRIP_SCRIPT, TRIP_LAUNCHER, stack, folder, mission,
                "stack" if need_stack else "nostack"] + extra
        env = dict(os.environ)
        env.pop("DELIVERY_PAUSE", None)     # it shortens the pauses that protect the base (TB-25)
        try:
            os.makedirs(self.log_dir, exist_ok=True)
            out_path = os.path.join(self.log_dir, "studio_trip_%s.out" % time.strftime("%Y%m%d_%H%M%S"))
            with open(out_path, "ab") as out:   # its own session: the trip goes on if the connection to Studio drops
                subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, env=env,
                                 cwd=self.delivery, start_new_session=True)
        except OSError as e:
            raise ServiceError("Cannot start the trip: %s" % e)
        return {"started": True, "trip": kind, "stack_started": need_stack, "out": out_path}

    # ---- stop
    def abort_pending(self):
        """Cancel a start that is still waiting for the navigation stack (the e-stop calls this). The launcher is its
        own session, so its pid is its process group; a mission it has already become gets the signal too."""
        ended = True
        found = self.launchers()
        for pid, _ in found or []:
            try:
                os.killpg(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            except OSError as e:
                log("trip: cannot cancel the start:", e)
                ended = False
        return ended and found is not None

    def _wait_gone(self, getter, seconds):
        end = time.monotonic() + seconds
        while True:
            left = getter()
            if left == []:
                return True
            if time.monotonic() >= end:
                return False
            time.sleep(0.25)

    def stop(self):
        """Stop the trip. confirmed is True only when nothing that could drive the trip is left running."""
        with self.lock:
            missions, launchers = self.missions(), self.launchers()
            if missions is None or launchers is None:
                return {"confirmed": False, "message": "Studio cannot tell whether a trip is running. Press E-stop."}
            if not missions and not launchers:
                return {"confirmed": True, "message": "No trip was running."}
            if self.fake:
                self.routes.probe.mission = False
                self.fake_events.append({"run": "fake", "time": time.strftime("%Y-%m-%dT%H:%M:%S"),
                                         "event": "summary", "detail": "simulated trip stopped"})
                return {"confirmed": True, "message": "The trip was stopped."}
            self.abort_pending()        # first: the front-panel menu may have a trip running while a start still waits
            for pid, _ in missions:     # one SIGINT: the mission stops the robot and ends by itself
                try:
                    os.kill(pid, signal.SIGINT)
                except ProcessLookupError:
                    pass
                except OSError as e:
                    log("trip: cannot signal the mission:", e)

            def left():
                running, waiting = self.missions(), self.launchers()
                return None if running is None or waiting is None else running + waiting

            if not self._wait_gone(left, TRIP_STOP_WAIT if missions else TRIP_CANCEL_WAIT):
                what = "The trip did not end." if missions else "The start was not cancelled."
                return {"confirmed": False, "message": what + " Press E-stop."}
            if not missions:
                return {"confirmed": True, "message": "The start was cancelled before the robot moved."}
            cancelled = False
            try:
                cancelled = bool(self.ros.available and self.ros.cancel_nav_goals())
            except Exception as e:
                log("trip: cannot cancel navigation goals:", e)
            if not cancelled:
                return {"confirmed": False, "message": "The trip program ended, but Studio could not confirm that its "
                                                       "navigation goal is cancelled. Press E-stop."}
            return {"confirmed": True, "message": "The trip was stopped."}
