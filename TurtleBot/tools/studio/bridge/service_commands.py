"""Thin Bridge commands for mapping, the map library, routes, trips and the menu. Each one checks its
arguments and calls a service; the real work is in the service modules."""
from .base import *  # bundle: skip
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
