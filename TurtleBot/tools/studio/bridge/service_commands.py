"""Thin Bridge commands for mapping, the map library, routes, trips and the menu. Each one checks its
arguments and calls a service; the real work is in the service modules."""
from .base import *  # bundle: skip
from .pure_helpers import *  # bundle: skip
from .mapping_helpers import *  # bundle: skip
from .stream_helpers import *  # bundle: skip
from .stack_adapters import *  # bundle: skip


class ServiceHandlersMixin:
    # ---- Studio 2.1: mapping and the map library (thin: check the arguments, call a service)
    @staticmethod
    def _svc(fn, *a, **kw):
        try:
            return fn(*a, **kw)
        except ServiceError as e:
            raise BridgeError(str(e), **e.extra)

    def h_mapping_status(self, c):
        return self.mapping.status()

    def h_mapping_start(self, c):
        kc = c.get("keep_camera", False)
        if not isinstance(kc, bool):
            raise BridgeError("keep_camera must be true or false")
        return self._svc(self.mapping.start, kc)

    def h_mapping_save(self, c):
        ow = c.get("overwrite", False)
        if not isinstance(ow, bool):
            raise BridgeError("overwrite must be true or false")
        return self._svc(self.mapping.save, c.get("name"), ow)

    def h_mapping_stop(self, c):
        return self._svc(self.mapping.stop)

    def h_mapping_reset(self, c):
        return self.mapping.reset()

    def h_maps_list(self, c):
        return {"maps": self.maps.list(), "dir": self.maps_dir}

    def h_map_preview(self, c):
        try:
            mp = clamp_int(c.get("max_px"), 64, 1024, 512)
        except ValueError:
            raise BridgeError("max_px must be a number")
        return self._svc(self.maps.preview, c.get("name"), mp)

    def h_map_rename(self, c):
        return self._svc(self.maps.rename, c.get("name"), c.get("new_name"))

    def h_map_delete(self, c):
        return self._svc(self.maps.delete, c.get("name"), c.get("confirm"))

    def h_routes_list(self, c):
        return self.routes.list()

    def h_route_set_current(self, c):
        return self._svc(self.routes.set_current, c.get("name"), c.get("confirm"))

    def h_route_check(self, c):
        return self._svc(self.routes.check, c.get("name"))

    def h_route_upload_cleanup(self, c):
        return self._svc(self.planner.cleanup, c.get("name"))

    def h_route_upload_finish(self, c):
        return self._svc(self.planner.finish, c.get("name"))

    def h_route_plan(self, c):
        return self._svc(self.planner.plan, c)

    def h_route_plan_save(self, c):
        return self._svc(self.planner.save, c.get("name"), c.get("confirm"))

    def h_route_rehearse(self, c):
        return self._svc(self.planner.rehearse, c.get("name"))

    def h_trip_status(self, c):
        try:
            n = clamp_int(c.get("lines"), 1, 200, 40)
        except ValueError:
            raise BridgeError("lines must be a number")
        return self.routes.trip_status(n)

    def h_trip_state(self, c):
        return self.trips.state()

    def h_trip_history(self, c):
        return self.trips.history()

    def moving_now(self):
        """What is already moving the robot from here (a program, a dock or undock), or None."""
        self.rediscover()
        with self.runs_lock:
            for r in self.runs.values():
                if r.motion and self.run_alive(r):
                    return r.name
        busy = self.ros.active_actions()
        return busy[0] if busy else None

    def h_relocate(self, c):
        """Tell navigation (AMCL, /initialpose) where the robot is. It never starts motion: every navigation goal is
        cancelled first, and without that nothing is published. Every refusal starts with "Position not set: "."""
        gen = self.estop_gen
        refused = REFUSAL_PREFIX["relocate"]
        self.lock_motion(refused)               # no start of motion until the position is in
        try:
            try:
                x, y, yaw, mark = self._relocate(c, gen)
            except Exception as e:
                raise BridgeError(refused + str(e))
            try:                                # it is sent: from here on nothing may say "not set"
                confirmed = self.ros.wait_amcl(mark, x, y, yaw) is True
            except Exception as e:
                log("relocate: waiting for AMCL:", repr(e))
                confirmed = False
            return {"sent": True, "confirmed": confirmed, "message":
                    "Navigation took the new position." if confirmed else
                    "The position was sent but not confirmed by AMCL (it cannot while the lidar is off, as on the "
                    "dock). Check that the lidar points match the walls on the map."}
        finally:
            self.motion_lock.release()

    def _no_trip(self):
        trips = self.trips.blockers()
        if trips is None:
            raise BridgeError("Studio cannot tell whether a delivery trip is running.")
        if trips:
            raise BridgeError("a delivery trip is running or starting. Stop the trip first.")

    def _relocate(self, c, gen):
        """All checks, then the publish. Returns (x, y, yaw, mark); raises before anything is published."""
        if c.get("confirm") is not True:
            raise BridgeError("it needs confirm:true.")
        values = [c.get(k) for k in ("x", "y", "yaw")]
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values):
            raise BridgeError("x, y and yaw must be numbers.")
        x, y, yaw = float(values[0]), float(values[1]), wrap_pi(float(values[2]))
        self.need_ros()
        self._no_trip()
        other = self.moving_now()
        if other:
            raise BridgeError("%s is still moving the robot: stop it or let it finish first." % other)
        if not self.fake and shutil.which("pgrep"):     # programs started outside Studio, from a terminal
            pids = self._motion_pids()
            if pids is None:
                raise BridgeError("Studio cannot tell whether a motion program is running.")
            if pids:
                raise BridgeError("a motion program is running. Stop it first.")
        od = self.ros.pose_data()       # anything else that drives, a gamepad for one
        if od and od["age_s"] < 1.0 and (abs(od["vx"]) > 0.02 or abs(od["wz"]) > 0.05):
            raise BridgeError("the robot is moving.")
        mapping = self.trips.mapping_running()
        if mapping is None:
            raise BridgeError("Studio cannot tell whether mapping is running.")
        if mapping or MAPPING_BUSY_TEXT.get(self.mapping.state):
            raise BridgeError("mapping is running. Stop mapping first.")
        stack = self.trips.stack_running()
        if stack is None:
            raise BridgeError("Studio cannot tell whether navigation is running.")
        if not stack:
            raise BridgeError("navigation is not running.")
        grid = self.ros.map_data()      # the live /map only: a saved or planned map may not be the one navigation loaded
        if grid is None:
            raise BridgeError("there is no live map: open the map first.")
        if map_point_cell(x, y, grid["width"], grid["height"], grid["resolution"], grid["origin"], grid["cells"]) != 0:
            raise BridgeError("that point is not on free floor of the map.")
        if not self.ros.amcl_listening():
            raise BridgeError("AMCL is not listening on /initialpose. Wait for navigation to finish starting.")
        self.teleop_disarm("the robot's position is being set")
        # a goal that is still active would drive the robot from the new position
        if self.ros.cancel_nav_goals() is not True:
            raise BridgeError("Studio could not confirm that navigation goals are cancelled, and a new position under "
                              "a live goal can make the robot drive.")
        self.trips.nav_unconfirmed = False
        self.teleop_disarm("the robot's position is being set")      # one armed while the cancel was on its way
        self._no_trip()     # again: the front-panel menu can start one while the checks above run
        with self.estop_lock:           # publishing is quick: an e-stop waits no longer than that
            if self.estop_gen != gen:
                raise BridgeError("E-stop was pressed meanwhile.")
            return x, y, yaw, self.ros.send_initial_pose(x, y, yaw)

    def h_trip_start(self, c):
        gen = self.estop_gen
        self.lock_motion("Not started. ")
        try:
            res = self._start_trip(c)
        finally:
            self.motion_lock.release()
        if self.estop_gen != gen:       # the e-stop may have looked before the trip's process was there
            if self.trips.estop().get("ok"):
                raise BridgeError("The trip was stopped: E-stop was pressed while it was starting.")
            raise BridgeError("E-stop was pressed while the trip was starting, and the trip may still be running. "
                              "Press E-stop again.")
        return res

    def _start_trip(self, c):
        other = self.moving_now()
        if other:
            raise BridgeError("Not started. %s is still moving the robot: stop it or let it finish first." % other)
        self.teleop_disarm("a trip is starting")      # one thing drives at a time
        res = self._svc(self.trips.start, c.get("trip"), c.get("confirm"))
        self.teleop_disarm("a trip has started")      # one armed while the start was on its way
        return res

    def h_trip_stop(self, c):
        return self.trips.stop()

    def h_menu_get(self, c):
        return self._svc(self.menu.get)

    def h_menu_check(self, c):
        text = c.get("text")
        if not isinstance(text, str):
            raise BridgeError("text is required and must be a string")
        return self._svc(self.menu.check, text)

    def h_menu_put(self, c):
        return self._svc(self.menu.put, c.get("text"), c.get("confirm"))

    def h_fake_trip(self, c):
        """Fake robot only (tests): mark a trip (delivery_mission.py) as running or not."""
        if not self.fake:
            raise BridgeError("only available in fake mode")
        v = c.get("running")
        if not isinstance(v, bool):
            raise BridgeError("running must be true or false")
        self.trip_probe.mission = v
        return {"running": v}
