"""RoutePlanner: plans a route drawn on a saved map, publishes it and rehearses it, by running the delivery tools
(plan_route.py, route_check.py, rehearse.py) as subprocesses. It only reads and writes files: it starts no ROS process
and never moves the robot."""
from .base import *  # bundle: skip
from .pure_helpers import *  # bundle: skip
from .stream_helpers import *  # bundle: skip
from .mapping_helpers import *  # bundle: skip
from .stack_adapters import *  # bundle: skip
from .route_library import *  # bundle: skip


PLAN_TIMEOUT = 240.0            # s, plan_route.py (pure Python; a large map takes a while on the robot)
REHEARSE_TIMEOUT = 60.0         # s, rehearse.py
PLAN_MAX_CELLS = 4_000_000      # map cells plan_route.py is asked to work on
PLAN_MAX_POINTS = 50            # points of one drawn way (out or back)
PLAN_MAX_PATH = 500             # points of a path in an answer
PLAN_MAX_COORD = 10000.0        # m
PLAN_MAX_LINES, PLAN_MAX_POLYGONS, PLAN_MAX_ZONES, PLAN_MAX_VERTICES = 20, 10, 10, 30
PLAN_SPEC = "route_spec.yaml"
PLAN_MARKER = "studio_plan.json"    # written last, so a cut-off plan has none
PLAN_NAME_RE = re.compile(r"[A-Za-z0-9 _-]{1,40}")
PLAN_KEYS = ("name", "map", "dock_pose", "outbound", "inbound", "keepout_lines", "keepout_polygons", "slow_zones")


# ---------------------------------------------------------------- input checks (pure)
def plan_number(value, what, lo, hi):
    """value as a float with 3 decimals, when it is a number from lo to hi (NaN, infinity and booleans are not)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not lo <= value <= hi:
        raise ServiceError("%s must be a number from %g to %g." % (what, lo, hi))
    return round(float(value), 3)


def plan_object(value, what, required, optional=()):
    """value, when it is an object with every `required` key and no key outside required + optional."""
    if not isinstance(value, dict):
        raise ServiceError("%s must be an object." % what)
    missing = [k for k in required if k not in value]
    if missing:
        raise ServiceError("%s is missing %s." % (what, ", ".join(missing)))
    extra = [k for k in value if k not in required and k not in optional]
    if extra:
        raise ServiceError("%s has an unknown key: %s" % (what, str(extra[0])[:40]))
    return value


def plan_point(value, what, yaw=False):
    """{x, y} (and yaw in degrees: "required" or True = optional) -> a new object with only those keys."""
    plan_object(value, what, ("x", "y", "yaw") if yaw == "required" else ("x", "y"), ("yaw",) if yaw else ())
    out = {k: plan_number(value[k], "%s.%s" % (what, k), -PLAN_MAX_COORD, PLAN_MAX_COORD) for k in ("x", "y")}
    if "yaw" in value:
        out["yaw"] = plan_number(value["yaw"], what + ".yaw", -360.0, 360.0)
    return out


def plan_list(value, what, lo, hi):
    if not isinstance(value, list) or not lo <= len(value) <= hi:
        raise ServiceError("%s must be a list of %d to %d items." % (what, lo, hi))
    return value


def plan_area(value, what, required, optional=()):
    """One keepout or slow zone: the object with its optional `name` checked, as (given object, new object)."""
    plan_object(value, what, required, ("name",) + tuple(optional))
    out = {}
    if "name" in value:
        name = value["name"]
        if not isinstance(name, str) or not PLAN_NAME_RE.fullmatch(name):
            raise ServiceError("%s.name must be 1 to 40 letters, digits, spaces, _ or -." % what)
        out["name"] = name
    return value, out


def plan_vertices(value, what):
    return [plan_point(p, "%s[%d]" % (what, i))
            for i, p in enumerate(plan_list(value, what, 3, PLAN_MAX_VERTICES))]


def plan_spec(cmd):
    """The route spec of plan_route.py (a JSON object, which is also valid YAML) from a route_plan command. Every value
    is checked and copied; nothing else of the command reaches the planner."""
    unknown = [k for k in cmd if k not in PLAN_KEYS and k not in ("id", "cmd")]
    if unknown:
        raise ServiceError("route_plan has an unknown key: %s" % str(unknown[0])[:40])
    dock = plan_point(cmd.get("dock_pose"), "dock_pose", yaw="required")
    out = [plan_point(p, "outbound[%d]" % i, yaw=True)
           for i, p in enumerate(plan_list(cmd.get("outbound"), "outbound", 1, PLAN_MAX_POINTS))]
    back = cmd.get("inbound")
    back = [plan_point(p, "inbound[%d]" % i, yaw=True)
            for i, p in enumerate(plan_list([] if back is None else back, "inbound", 0, PLAN_MAX_POINTS))]

    def xy(p):
        return {"x": p["x"], "y": p["y"]}
    spec = {"dock_pose": dock, "goal": out[-1], "via": [xy(p) for p in out[:-1]]}
    if back:
        spec["return_via"] = [xy(p) for p in back]

    def areas(key, limit):
        value = cmd.get(key)
        return enumerate(plan_list([] if value is None else value, key, 0, limit))

    lines, polygons, zones = [], [], []
    for i, v in areas("keepout_lines", PLAN_MAX_LINES):
        what = "keepout_lines[%d]" % i
        v, a = plan_area(v, what, ("from", "to"), ("width_m",))
        a["from"], a["to"] = plan_point(v["from"], what + ".from"), plan_point(v["to"], what + ".to")
        if "width_m" in v:
            a["width_m"] = plan_number(v["width_m"], what + ".width_m", 0.02, 5.0)
        lines.append(a)
    for i, v in areas("keepout_polygons", PLAN_MAX_POLYGONS):
        what = "keepout_polygons[%d]" % i
        v, a = plan_area(v, what, ("points",))
        a["points"] = plan_vertices(v["points"], what + ".points")
        polygons.append(a)
    for i, v in areas("slow_zones", PLAN_MAX_ZONES):
        what = "slow_zones[%d]" % i
        v, a = plan_area(v, what, ("speed_percent",), ("points", "center", "radius_m"))
        a["speed_percent"] = plan_number(v["speed_percent"], what + ".speed_percent", 10, 100)
        circle = [k for k in ("center", "radius_m") if k in v]
        if "points" in v and not circle:
            a["points"] = plan_vertices(v["points"], what + ".points")
        elif len(circle) == 2 and "points" not in v:
            a["center"] = plan_point(v["center"], what + ".center")
            a["radius_m"] = plan_number(v["radius_m"], what + ".radius_m", 0.05, 100.0)
        else:
            raise ServiceError("%s needs either points, or center and radius_m." % what)
        zones.append(a)
    for key, value in (("keepout_lines", lines), ("keepout_polygons", polygons), ("slow_zones", zones)):
        if value:
            spec[key] = value
    return spec


# ---------------------------------------------------------------- answers (pure)
def thin_points(points, limit=PLAN_MAX_PATH):
    """At most `limit` points, evenly picked, always with the first and the last."""
    if len(points) <= limit:
        return points
    step = (len(points) - 1) / (limit - 1)
    return [points[int(round(i * step))] for i in range(limit)]


def bounded_check(d):
    """The answer of route_check.py --json with at most 100 findings and short texts."""
    findings = [{k: str(f.get(k, ""))[:300] for k in ("level", "code", "message")}
                for f in d["findings"][:100] if isinstance(f, dict)]
    return {"ok": d["ok"], "errors": d.get("errors"), "warnings": d.get("warnings"), "findings": findings}


def planner_message(text):
    """An error of plan_route.py in the words of the command: its via points are the drawn outbound and inbound ones."""
    text = re.sub(r"\breturn_via\[", "inbound[", str(text))
    return re.sub(r"\bvia\[", "outbound[", text)[:400]


# ---------------------------------------------------------------- the service
class RoutePlanner:
    """One plan at a time, in the hidden folder routes/.upload-<name>; save renames it into place with
    RouteLibrary.upload_finish. While a name is planned, nothing else may touch its folder."""

    def __init__(self, home, fake, routes, maps):
        self.home, self.fake, self.routes, self.maps = home, fake, routes, maps
        self.mutex = threading.Lock()
        self.planning = None
        self.proc_lock = threading.Lock()
        self.procs, self.closed = set(), False      # the running tools

    def close(self):
        """The bridge is ending: kill a running tool. Nothing would enforce its time limit any more, and it could write
        into a folder that a new bridge has planned again."""
        with self.proc_lock:
            self.closed = True
            for p in self.procs:
                try:
                    p.kill()
                except OSError:
                    pass

    def _free(self, name):
        if self.planning is not None and self.planning == name:
            raise ServiceError("The route %s is being planned; wait for it to finish." % name)

    def cleanup(self, name):
        with self.mutex:
            self._free(name)
            return self.routes.upload_cleanup(name)

    def finish(self, name):
        with self.mutex:
            self._free(name)
            return self.routes.upload_finish(name)

    def _tool(self, filename, what):
        """A delivery tool: the robot's deployed one. The fake robot without it uses the repository's."""
        if filename == "route_check.py":
            path = route_checker_path(self.home)
        else:
            path = os.path.join(self.home, "robot_code", "delivery", "tools", filename)
        here = globals().get("__file__")        # not set when the bridge is streamed over ssh
        if not os.path.isfile(path) and self.fake and here:
            repo = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(here)), "..", "..", "delivery",
                                                 "tools", filename))
            if os.path.isfile(repo):
                return repo
        if not os.path.isfile(path):
            raise ServiceError("%s not found at %s; deploy the delivery package to the robot "
                               "(delivery/tools/deploy.py)" % (what, path))
        return path

    def _no_trip(self):
        if self.routes.trip_running()[0]:
            raise ServiceError("A trip is running; plan and rehearse after it ends.")

    def _run(self, argv, what, timeout, cwd):
        """Run one tool without a shell -> (exit code, stdout, last error line)."""
        try:
            with self.proc_lock:
                if self.closed:
                    raise ServiceError("%s failed: the connection is closing" % what)
                p = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     cwd=cwd, env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"))
                self.procs.add(p)
        except OSError as e:
            raise ServiceError("%s failed: %s" % (what, e))
        try:
            stdout, stderr = p.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            raise ServiceError("%s failed: timed out after %g s" % (what, timeout))
        finally:
            if p.poll() is None:
                p.kill()
                p.communicate()
            with self.proc_lock:
                self.procs.discard(p)
        err = tail_lines(stderr.decode("utf-8", "replace"), 1)
        err = err[0] if err else "exit code %s" % p.returncode
        if "unrecognized arguments" in err:
            raise ServiceError("The %s on the robot is too old; deploy the delivery package again "
                               "(delivery/tools/deploy.py)" % what)
        return p.returncode, stdout.decode("utf-8", "replace"), err

    def _map_yaml(self, name):
        """The yaml of a saved map that plan_route.py may read: its image is in the maps folder and not too large."""
        path = self.maps._path(name, ".yaml")      # refuses a bad name
        if not os.path.isfile(path):
            raise ServiceError("There is no map named %s." % name)
        if self.maps.busy() == name:
            raise ServiceError("The map %s is being saved right now." % name)
        meta = self.maps._meta(name)
        image = meta and safe_join(self.maps.dir, meta["image"])
        if not image or os.path.isabs(meta["image"]) or os.path.dirname(image) != os.path.realpath(self.maps.dir):
            raise ServiceError("The map %s cannot be read, or its image is not in the maps folder." % name)
        try:
            with open(image, "rb") as f:
                _, w, h, _, _ = pgm_header(f.read(512))
        except (OSError, ValueError) as e:
            raise ServiceError("The map %s cannot be read: %s" % (name, e))
        if w * h > PLAN_MAX_CELLS:
            raise ServiceError("The map %s is too large to plan on (%d x %d cells, at most %d in all)."
                               % (name, w, h, PLAN_MAX_CELLS))
        return path

    def plan(self, cmd):
        name, map_name = cmd.get("name"), cmd.get("map")
        target, up = self.routes._upload_paths(name)
        spec = plan_spec(cmd)
        map_yaml = self._map_yaml(map_name)
        planner = self._tool("plan_route.py", "route planner")
        checker = self._tool("route_check.py", "route checker")
        self._no_trip()
        with self.mutex:
            if self.planning is not None:
                raise ServiceError("Another route is being planned; wait for it to finish.")
            if os.path.lexists(target):
                raise ServiceError("A route named %s already exists." % name, exists=True)
            self.routes.upload_cleanup(name)        # a plan or upload that was cut off
            self.planning = name
        done = False
        try:
            try:
                os.makedirs(up)
                with open(os.path.join(up, PLAN_SPEC), "w", encoding="utf-8", newline="\n") as f:
                    json.dump(spec, f, indent=1)
            except OSError as e:
                raise ServiceError("Cannot write the route folder: %s" % e)
            res = self._plan_in(name, map_name, up, map_yaml, planner, checker)
            done = True
            return res
        finally:
            if not done:
                shutil.rmtree(up, ignore_errors=True)
            with self.mutex:
                self.planning = None

    def _plan_in(self, name, map_name, up, map_yaml, planner, checker):
        argv = [sys.executable, planner, "--map", map_yaml, "--spec", os.path.join(up, PLAN_SPEC), "--out", up,
                "--json"]
        code, out, err = self._run(argv, "route planner", PLAN_TIMEOUT, up)
        if code in (2, 3) and err.startswith("ERROR: "):
            raise ServiceError(planner_message(err[7:]), **({"no_path": True} if code == 3 else {}))
        if code:
            raise ServiceError("route planner failed: %s" % err)
        try:
            d = json.loads(out)
            path = {"outbound": thin_points(d["outbound_path"]), "inbound": thin_points(d["inbound_path"])}
            waypoints = {"outbound": thin_points(d["outbound"]), "inbound": thin_points(d["inbound"])}
            length = {"outbound": d["length_m"], "inbound": d["return_length_m"]}
            notes = [planner_message(w) for w in d["warnings"][:20]]
        except (ValueError, KeyError, TypeError):
            raise ServiceError("route planner failed: its answer was not valid JSON")
        missing = route_missing(os.listdir(up), up)
        if missing:
            raise ServiceError("route planner failed: the folder is missing %s" % ", ".join(missing))
        check = bounded_check(self.routes.run_checker(checker, up))
        marker = os.path.join(up, PLAN_MARKER)
        try:
            with open(marker + ".tmp", "w", encoding="utf-8", newline="\n") as f:
                json.dump({"version": 1, "map": map_name}, f)
            os.replace(marker + ".tmp", marker)
        except OSError as e:
            raise ServiceError("Cannot write the route folder: %s" % e)
        return {"name": name, "map": map_name, "check": check, "path": path, "waypoints": waypoints,
                "length_m": length, "notes": notes}

    def _planned(self, up):
        return not os.path.islink(up) and os.path.isfile(os.path.join(up, PLAN_MARKER))

    def save(self, name, confirm):
        if confirm is not True:
            raise ServiceError("Saving a route needs confirm:true.")
        target, up = self.routes._upload_paths(name)
        with self.mutex:
            self._free(name)
            if os.path.lexists(target):
                raise ServiceError("A route named %s already exists." % name, exists=True)
            if not self._planned(up):
                raise ServiceError("There is no finished plan for %s; plan it again." % name)
            missing = route_missing(os.listdir(up), up)
            if missing:
                raise ServiceError("The planned route %s is incomplete (missing %s); plan it again."
                                   % (name, ", ".join(missing)))
            check = bounded_check(self.routes.run_checker(self._tool("route_check.py", "route checker"), up))
            if not check["ok"]:
                raise ServiceError("The route check found errors, so the route was not saved. Change it and plan again.",
                                   check=check)
            return self.routes.upload_finish(name)

    def rehearse(self, name):
        target, up = self.routes._upload_paths(name)
        planned = not os.path.lexists(target) and self._planned(up)
        with self.mutex:
            self._free(name)
        folder = up if planned else self.routes._folder(name)
        tool = self._tool("rehearse.py", "rehearsal tool")
        self._no_trip()
        code, out, err = self._run([sys.executable, tool, "--route", folder, "--json"], "rehearsal tool",
                                   REHEARSE_TIMEOUT, folder)
        if code not in (0, 1):
            raise ServiceError("rehearsal failed: %s" % err[:400])
        try:
            d = json.loads(out)
            rows = [{"name": str(s["name"])[:60], "description": str(s["description"])[:200], "ok": bool(s["ok"]),
                     "code": s["code"], "outcome": str(s["outcome"])[:40], "duration_s": s["duration_s"],
                     "reason": str(s["reason"])[:300], "problems": [str(p)[:300] for p in s["problems"][:10]]}
                    for s in d["scenarios"][:50]]
            summary = {k: d[k] for k in ("ok", "passed", "failed", "outbound_m", "inbound_m", "check_errors",
                                         "check_warnings", "short_route")}
        except (ValueError, KeyError, TypeError):
            raise ServiceError("rehearsal failed: %s" % err[:400])
        return {"name": name, "planned": planned, "rehearsal": dict(summary, scenarios=rows)}
