"""The emergency stop: stop everything that can move the robot, and release the stop afterwards.
Each step is a separate method so one failing step does not skip the others."""
from .base import *  # bundle: skip
from .stream_helpers import *  # bundle: skip


class EstopMixin:
    # ---- e-stop
    def _parallel(self, funcs, deadline):
        res, threads = {}, {}
        for k, fn in funcs.items():
            def work(k=k, fn=fn):
                try:
                    res[k] = fn()
                except Exception as e:
                    res[k] = {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}
            t = threading.Thread(target=work, daemon=True, name="estop-" + k)
            t.start()
            threads[k] = t
        end = time.monotonic() + deadline
        for k, t in threads.items():
            t.join(max(0.0, end - time.monotonic()))
            if k not in res:
                res[k] = {"ok": False, "error": "timeout"}
        return res

    def _estop_zero(self):
        if not self.ros.available:
            return {"ok": False, "error": "ROS not available: %s" % self.ros.error}
        n = self.ros.zero_burst(10, 20.0)
        return {"ok": n >= 10, "published": n}

    def _estop_stopfile(self):
        try:
            with open(self.stop_file, "a"):
                os.utime(self.stop_file, None)
            return {"ok": True, "path": self.stop_file}
        except OSError as e:
            return {"ok": False, "error": str(e)}

    def _motion_pids(self):
        """pids of the motion programs, or None when that cannot be told (pgrep failed or took too long)."""
        out = run_cmd(["pgrep", "-f", MOTION_REGEX])
        return None if out is None else out.split()

    def _pkill_motion(self):
        if self.fake or not shutil.which("pkill"):
            return {"ok": None, "note": "pkill skipped" + (" (fake)" if self.fake else " (not installed)")}
        found = self._motion_pids()
        if found == []:
            return {"ok": True, "matched": []}
        used = None
        for sig, wait in (("INT", 3.0), ("TERM", 2.0), ("KILL", 1.0)):
            run_cmd(["pkill", "-" + sig, "-f", MOTION_REGEX])
            used = sig
            end = time.monotonic() + wait
            while time.monotonic() < end:
                if self._motion_pids() == []:
                    return {"ok": True, "matched": found, "signal": used}
                time.sleep(0.1)
        return {"ok": self._motion_pids() == [], "matched": found, "signal": used}

    def _estop_programs(self):
        with self.runs_lock:
            targets = [r for r in self.runs.values() if self.run_alive(r)]
        self.unkilled_runs, self.unkilled_pkill = targets, True     # until they are seen to be gone
        out = {"app_runs": {}, "pkill": None}
        res = self._parallel({"app": lambda: self.stop_many(targets), "pkill": self._pkill_motion}, 8.0)
        out["app_runs"], out["pkill"] = res["app"], res["pkill"]
        how = res["app"]
        left = [r for r in targets if how.get("ok") is False or how.get(r.run_id) in (None, "SIGKILL_failed")]
        pkill_ok = res["pkill"].get("ok") is not False
        self.unkilled_runs, self.unkilled_pkill = left, not pkill_ok
        out["ok"] = not left and pkill_ok
        return out

    def _programs_left(self):
        """True when a program that the e-stop could not stop is, or may be, still alive."""
        if any(self.run_alive(r) for r in self.unkilled_runs):
            return True
        return self.unkilled_pkill and self._motion_pids() != []

    def _estop_service(self, on):
        try:
            if self.ros.available:
                ok, msg = self.ros.call_estop(on, 3.0)
                # The Create 3 (firmware I.0.0) answered success=False with an empty message on 2026-10-24
                # although the e-stop worked, so confirm it from /wheel_status (wheels_enabled) instead.
                confirmed, end = False, time.monotonic() + 1.5
                while time.monotonic() < end:
                    we = self.ros.snapshot().get("wheels_enabled")
                    if we is not None and we == (not on):
                        confirmed = True
                        break
                    time.sleep(0.1)
                return {"success": bool(ok) or confirmed, "service_reply": bool(ok), "confirmed_by_wheels": confirmed,
                        "message": msg}
            if shutil.which("ros2") and not self.fake:
                out = run_cmd(["timeout", "5", "ros2", "service", "call", "/e_stop", "irobot_create_msgs/srv/EStop",
                               "{e_stop_on: %s}" % ("true" if on else "false")], 7.0)
                return {"success": bool(out and "success=True" in out.replace(" ", "")) , "message": (out or "")[-200:]}
            return {"success": False, "message": "ROS not available: %s" % self.ros.error, "error": True}
        except Exception as e:
            return {"success": False, "message": str(e), "error": True}

    def _estop_cancel(self):
        if not self.ros.available:
            return {"ok": True, "cancelled": []}
        names = self.ros.active_actions()
        cancelled = self.ros.cancel_all_actions()
        still = self.ros.active_actions()       # one that ended by itself in between needs no cancel
        return {"ok": not any(n in still and n not in cancelled for n in names), "cancelled": cancelled}

    def _estop_nav(self):
        """A trip mission sends its own navigation, dock and undock goals: cancel those of anyone."""
        running = self.trips.stack_running()            # None (cannot tell) counts as running
        wait = 0.5 if running is False else 2.0
        if self.ros.available and self.ros.cancel_nav_goals(wait):
            return {"ok": True}
        if running is False:
            return {"ok": None, "note": "navigation is not running"}
        return {"ok": False, "error": "navigation goals may still be active: the cancel was not confirmed"}

    estop_pressed = 0.0         # when the newest e-stop arrived (time.monotonic)

    def h_estop(self, c):
        with self.estop_lock:           # first of all: a Release that is running now must see this and give way
            self.estop_pressed = time.monotonic()
            self.estop_gen += 1
            self.estop_running += 1
        try:
            return self._estop_all()
        finally:
            with self.estop_lock:
                self.estop_running -= 1

    def _estop_all(self):
        self.teleop_disarm("e-stop")        # manual driving ends first; the zero burst below follows at once
        # step 1 starts first and immediately; the other steps never wait for it or for each other
        res = self._parallel({"zero_cmd_vel": self._estop_zero, "stop_file": self._estop_stopfile,
                              "programs": self._estop_programs, "e_stop_service": lambda: self._estop_service(True),
                              "cancel_goals": self._estop_cancel, "trip": self.trips.estop,
                              "nav_goals": self._estop_nav}, 7.0)
        svc = res["e_stop_service"]
        if svc.get("success"):
            self.estop_on = True
        self.estop_app, self.estop_t = True, time.monotonic()
        self.status_wake.set()
        out = {"steps": res, "fake": self.fake, "all_ok": all(
            (v.get("ok") is not False and v.get("success") is not False) for v in res.values())}
        return out

    def h_estop_release(self, c):
        with self.estop_lock:
            gen, busy = self.estop_gen, self.estop_running     # an e-stop pressed from here on wins over this release
        if busy:    # from another window: it is older than this release, so the counter would not show it
            self._release_failed("Not released: E-stop is still being applied. Wait for it to finish, then release "
                                 "again.", {})
        # An e-stop is sent at once, a release only after asking for the time: the e-stop can overtake it
        asked = c.get("as_of")
        # estop_t: one that was still being applied then, and has finished since
        if isinstance(asked, (int, float)) and max(self.estop_pressed, self.estop_t) > asked:
            self._release_failed("E-stop NOT released: it was pressed after this release was asked for. Release "
                                 "again if that is still wanted.", {})
        with self.release_lock:
            self.trips.abort_pending()      # releasing the stop must not let an old start through
            # the mission looks at the STOP file only early on: releasing under a live one would let it drive
            if not self.trips._wait_gone(self.trips.blockers, 2.0):
                self._release_failed("E-stop NOT released: a delivery trip is still running, or Studio cannot check. "
                                     "The STOP file is kept. End it on the robot with: pkill -INT -f "
                                     "delivery_mission.py  then release again.", {})
            if self._programs_left():
                self._release_failed("E-stop NOT released: a program could not be stopped, or Studio cannot check. "
                                     "The STOP file is kept. End it on the robot with: pkill -KILL -f '%s'  then "
                                     "release again." % MOTION_REGEX, {})
            # one the e-stop never knew of: started before the bridge restarted and stopped over ssh, or ignoring STOP
            self.rediscover()
            with self.runs_lock:
                alive = [r.name for r in self.runs.values() if r.motion and self.run_alive(r)]
            if alive:
                self._release_failed("E-stop NOT released: %s is still running and can move the robot. The STOP file "
                                     "is kept. Stop it under Programs (Stop all programs), then release again."
                                     % ", ".join(alive), {})
            # a navigation goal that is still active would drive as soon as the motors are back
            # base goals (undock, rotate, drive, wall follow) need cancelling with or without navigation
            nav = self.trips.stack_running() is not False
            if (self.ros.available or nav) and not (self.ros.available and self.ros.cancel_nav_goals(nav=nav)):
                self._release_failed("E-stop NOT released: Studio could not confirm that the motion goal is "
                                     "cancelled. The STOP file is kept. Release again, or stop navigation on the robot "
                                     "with: pkill -INT -f '(delivery_stack|localization|nav2).launch.py'", {})
            with self.estop_lock:
                pressed = self.estop_gen != gen
            if pressed:         # during the checks above: the motors must not be released at all
                self._release_failed("Not released: E-stop was pressed during the release.",
                                     {"stop_file": self._estop_stopfile()})
            svc = self._estop_service(False)
            with self.estop_lock:           # never held across a service call: the e-stop must not wait
                if self.estop_gen == gen:
                    if not svc.get("success"):
                        self._release_failed("E-stop NOT released: the robot did not confirm it (%s). The STOP file "
                                             "is kept." % (svc.get("message") or "no reason given"),
                                             {"e_stop_service": svc})
                    rm = {"ok": True}
                    try:
                        if os.path.exists(self.stop_file):
                            os.remove(self.stop_file)
                    except OSError as e:
                        rm = {"ok": False, "error": str(e)}
                    self.estop_on = False
                    self.estop_app = False
                    self.status_estop = False
                    self.status_wake.set()
                    steps = {"e_stop_service": svc, "stop_file": rm}
                    if not rm["ok"]:
                        self._release_failed("The STOP file could not be removed: %s" % rm["error"], steps)
                    return {"steps": steps, "fake": self.fake, "all_ok": True}
            # an e-stop arrived meanwhile, and our "release" may have reached the motors after its "stop"
            again, stopfile = self._estop_service(True), self._estop_stopfile()
            if again.get("success"):
                self.estop_on = True
            self.status_wake.set()
            self._release_failed("Not released: E-stop was pressed during the release." +
                                 ("" if again.get("success") else " The motors may be on: press E-stop again."),
                                 {"e_stop_service": again, "stop_file": stopfile})

    def _release_failed(self, message, steps):
        self.status_wake.set()
        raise BridgeError(message, steps=steps, fake=self.fake, all_ok=False)
