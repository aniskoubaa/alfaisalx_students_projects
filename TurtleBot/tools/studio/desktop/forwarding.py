"""Sends page commands on to the bridge: teleop limits and the emergency stop.
"""


from .config import *  # bundle: skip
from .helpers import *  # bundle: skip
from .network_parse import *  # bundle: skip
from .notices import *  # bundle: skip
from .sync_helpers import *  # bundle: skip
from .window import *  # bundle: skip
from .wifi_scripts import *  # bundle: skip
from .laptop_network import *  # bundle: skip
from .programs import *  # bundle: skip
from .events import *  # bundle: skip
from .alerts import *  # bundle: skip
from .mapping import *  # bundle: skip
from .bridge_process import *  # bundle: skip
from .connection import *  # bundle: skip


def _estop_reason(bridge, fallback):
    """Why both ways to stop the robot failed, as one sentence for the e-stop dialog."""
    over = 'the robot connection said: %s' % (bridge.get('error') or 'no confirmation')
    if fallback.get('error'):
        ssh = 'the ssh fallback failed: %s' % fallback['error']
    elif fallback.get('reached'):
        ssh = 'ssh reached the robot, but the e-stop service did not confirm'
    else:
        ssh = 'ssh could not reach the robot'
    return 'Nothing confirmed the stop (%s; %s).' % (over.rstrip('.'), ssh.rstrip('.'))


# Planning and rehearsing run tools on the robot: longer than the bridge's own limits for them (plan 240 s plus check
# 20 s; save re-checks; rehearse 60 s).
SLOW_COMMANDS = {'route_plan': 300, 'route_plan_save': 45, 'route_rehearse': 90, 'trip_state': 25, 'trip_history': 30, 'trip_start': 45, 'trip_stop': 35, 'relocate': 45}


class ForwardingMixin:
    # ---------------------------------------------------------------- bridge forwarding
    def forward(self, req):
        cmd = dict(req)
        name = cmd.get('cmd')
        if not isinstance(name, str) or not name:
            return {'ok': False, 'error': 'missing cmd'}
        if name == 'estop':     # always the checked path, with the ssh fallback
            return self.estop()
        reasons = None
        if name == 'run':
            reasons = self.motion_for_run(cmd)
        if name in ('teleop_arm', 'teleop'):
            # the limits always come from Studio's settings, whatever the page sent; the bridge caps them again
            cmd['max_linear'] = self.settings.get('teleop_linear', TELEOP_DEFAULT_LINEAR)
            cmd['max_angular'] = self.settings.get('teleop_angular', TELEOP_DEFAULT_ANGULAR)
        if name == 'stop':      # before the request: the program's exit event can arrive before the answer
            if cmd.get('run_id') == 'all':
                self.estop_until = time.time() + 12.0
            elif cmd.get('run_id'):
                self.run_stopped.add(str(cmd.get('run_id')))
        if name == 'teleop' and (not self.tele_armed or self.tele_gen != self.bridge.gen):
            # never send motion unless this very bridge process was armed (no resend after a reconnect)
            return {'ok': False, 'error': 'Manual driving is not armed.', 'armed': False}
        try:
            r = self.bridge.request(cmd, 8 if name == 'estop' else 2 if name == 'teleop'
                                else 25 if name in ('menu_check', 'menu_put') else SLOW_COMMANDS.get(name, 15))
        except BridgeError as e:
            return {'ok': False, 'error': str(e)}
        if name.startswith('mapping_') and isinstance(r, dict) and r.get('ok'):
            self.maps.set_info(r)
        if reasons is not None and isinstance(r, dict):
            r['motion_decision'] = {'motion': bool(cmd.get('motion')), 'reasons': reasons}
        if name == 'teleop_arm' and isinstance(r, dict) and r.get('ok'):
            if cmd.get('on') is True:
                self.tele_armed, self.tele_gen = True, self.bridge.gen
            else:
                self.tele_armed = False
        if name == 'run' and isinstance(r, dict) and r.get('ok') and r.get('run_id'):
            pname = os.path.basename(str(cmd.get('path', ''))) or 'program'
            self.run_names[r['run_id']] = pname
            self.alerts.raise_alert('program_started', 'info', 'Started %s.' % pname)
        return r

    def teleop_off(self, reason, wait=2.0):
        """Disarm manual driving (the bridge publishes zero velocity). Safe to call at any time and from any thread."""
        was = self.tele_armed
        self.tele_armed = False
        confirmed = False
        if self.bridge.connected:
            try:
                r = self.bridge.request({'cmd': 'teleop_arm', 'on': False, 'reason': reason}, wait)
                confirmed = bool(r.get('ok'))
            except BridgeError:
                pass
        if was and not confirmed:   # the bridge could not say it: tell the page ourselves
            self.bus.publish({'ev': 'teleop', 'armed': False, 'reason': reason})
        return was

    def client_gone(self):
        """An event stream (page) closed. When it was the last one nobody is watching the robot: stop manual driving."""
        if self.closing or self.bus.count() > 0:
            return
        if self.tele_armed or self.bridge.connected:
            threading.Thread(target=self.teleop_off, args=('The last Studio page was closed.',), daemon=True,
                             name='teleop-off').start()

    def teleop_limits(self, req=None):
        if req is not None:
            upd = {}
            for key, setting, lo, hi, unit in (('linear', 'teleop_linear', TELEOP_MIN_LINEAR, TELEOP_MAX_LINEAR, 'm/s'),
                                               ('angular', 'teleop_angular', TELEOP_MIN_ANGULAR, TELEOP_MAX_ANGULAR, 'rad/s')):
                if key not in req:
                    continue
                n = finite_num(req[key])
                if n is None or n <= 0:
                    return {'ok': False, 'error': '%s must be a number above 0 (%s, at most %.2f)' % (key, unit, hi)}
                upd[setting] = round(min(hi, max(lo, n)), 3)
            if not upd:
                return {'ok': False, 'error': 'give linear and/or angular'}
            with self.set_lock:
                self.settings.update(upd)
                self.save_settings()
        return {'ok': True, 'linear': self.settings['teleop_linear'], 'angular': self.settings['teleop_angular'],
                'max_linear': TELEOP_MAX_LINEAR, 'max_angular': TELEOP_MAX_ANGULAR}

    def estop(self):
        self.tele_armed = False     # the bridge disarms manual driving first thing; Studio stops sending at once
        self.estop_until = time.time() + 15.0
        out = {'ok': False}
        try:
            r = self.bridge.request({'cmd': 'estop'}, 8)
            out['bridge'] = r
            # "ok" only says that the bridge answered: a stop is real when the motors' e-stop step succeeded
            steps = r.get('steps')
            service = steps.get('e_stop_service') if isinstance(steps, dict) else None
            out['ok'] = bool(r.get('ok')) and isinstance(service, dict) and service.get('success') is True
        except BridgeError as e:
            out['bridge'] = {'ok': False, 'error': str(e)}
        if not out['ok']:
            out['fallback'] = self._estop_fallback()
            out['ok'] = bool(out['fallback'].get('ok'))
            if not out['ok']:
                out['error'] = _estop_reason(out['bridge'], out['fallback'])
        self.log('warn' if out['ok'] else 'error', 'E-stop requested: %s' % ('sent' if out['ok'] else 'FAILED, check the robot!'))
        return out

    def _estop_fallback(self):
        if self.bridge.practice:    # ssh must never reach a real robot from practice
            return {'ok': False, 'error': 'no real robot in practice'}
        if self.fake:
            return {'ok': False, 'error': 'no robot in fake mode'}
        host = self.bridge.host or self.settings.get('last_host') or self.args.host_override
        ssh = find_exe('ssh')
        if not host or not ssh or not valid_host(host):
            return {'ok': False, 'error': 'no known robot address or no ssh'}
        # The Create 3 can answer success=False although it stopped (bridge/estop_commands.py), so then ask the wheels.
        cmd = ("touch ~/STOP; pkill -INT -f '%s'; pkill -INT -f '[d]elivery_mission[.]py'; source /etc/turtlebot4/setup.bash >/dev/null 2>&1; "
               "out=$(timeout 5 ros2 service call /e_stop irobot_create_msgs/srv/EStop '{e_stop_on: true}'); echo \"$out\"; "
               "case $out in *success=True*) ;; *) timeout 4 ros2 topic echo --once /wheel_status "
               "irobot_create_msgs/msg/WheelStatus ;; esac" % MOTION_PKILL_REGEX)
        try:
            argv = build_ssh_argv(ssh, host, self.key_path(create=False), self.known_hosts, cmd, connect_timeout=5,
                                  user=self.user())
            r = subprocess.run(argv, capture_output=True, text=True, timeout=15, **({'creationflags': subprocess.CREATE_NO_WINDOW} if IS_WIN else {}))
        except (OSError, subprocess.TimeoutExpired, BridgeError) as e:
            return {'ok': False, 'error': str(e)}
        # pkill finds nothing -> exit 1 is normal; success means ssh reached the robot and the service call ran.
        reached = r.returncode != 255
        said = r.stdout or ''
        stopped = 'success=True' in said or 'wheels_enabled: false' in said
        return {'ok': reached and stopped, 'reached': reached, 'exit': r.returncode,
                'stdout': (r.stdout or '')[-400:], 'stderr': (r.stderr or '')[-300:]}
