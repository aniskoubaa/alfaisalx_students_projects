/**
 * The robot's readings, the health check and the lidar motor. A value the robot has not reported
 * in the last 3 s is "unknown".
 */
import { useRef, useState } from 'react';
import { api } from '../../../../src/api';
import type { BatteryStatus, HealthCheck } from '../../../../src/api';
import { MINUS, fmtNum, fmtUptime } from '../../../../src/lib/format';
import { isLive, UNKNOWN } from '../../logic/robot';
import { useNow } from '../../logic/useNow';
import { useRuns } from '../../state/runs';
import { useStore } from '../../state/store';
import { DockControls } from '../drive/DockControls';

type Row = [string, string, ('warn' | 'bad')?];

function Rows({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <>
      <h3>{title}</h3>
      <dl className="rows readouts" aria-label={title}>
        {rows.map(([name, value, tone]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd className={tone ? 'tone-' + tone : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

const num = (v: number | null | undefined, digits: number, unit: string): string =>
  typeof v === 'number' && Number.isFinite(v) ? `${fmtNum(v, digits)} ${unit}`.trim() : UNKNOWN;

const yesNo = (v: boolean | null | undefined, yes: string, no: string): string =>
  v === true ? yes : v === false ? no : UNKNOWN;

function power(b: BatteryStatus): string {
  const cur = b.current_a;
  const amps = cur == null ? '' : ` (${cur < 0 ? MINUS : ''}${Math.abs(cur).toFixed(2)} A)`;
  if (b.full) return 'full';
  if (b.charging === true) return 'charging' + amps;
  if (cur != null && cur < 0) return 'on battery' + amps;
  if (b.charging === false) return 'not charging' + amps;
  return UNKNOWN;
}

function Health({ connected }: { connected: boolean }) {
  const link = useRuns((s) => s.epoch);
  const [result, setResult] = useState<{
    link: number;
    checks: HealthCheck[] | null;
    error: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  // A result from an earlier connection says nothing about the robot now.
  const shown = connected && result?.link === link ? result : null;
  const run = async () => {
    setBusy(true);
    setResult(null);
    const asked = useRuns.getState().epoch;
    const r = await api().bridge('health');
    setResult({
      link: asked,
      checks: r.ok ? (r.checks ?? []) : null,
      error: r.ok ? '' : r.error,
    });
    setBusy(false);
  };
  return (
    <>
      <h3>Health check</h3>
      <p className="muted">
        Read-only checks of ROS, topics, the clock and the sensors. Nothing moves.
      </p>
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={!connected || busy}
          onClick={() => void run()}
        >
          Run health check
        </button>
      </div>
      {busy ? <p role="status">Checking.</p> : null}
      {shown && !shown.checks ? (
        <p className="failure" role="alert">
          The health check failed. {shown.error}
        </p>
      ) : null}
      {shown?.checks ? (
        shown.checks.length ? (
          <ul className="saved-maps" aria-label="Health check results">
            {shown.checks.map((c) => (
              <li key={c.name}>
                <span>
                  <strong
                    className={
                      c.ok === true ? 'tone-ok' : c.ok === false ? 'tone-bad' : 'tone-warn'
                    }
                  >
                    {c.ok === true ? 'OK' : c.ok === false ? 'Problem' : 'Unknown'}
                  </strong>{' '}
                  {c.name} <span className="muted">{c.detail ?? ''}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">The robot reported no checks.</p>
        )
      ) : null}
    </>
  );
}

export function StatusPanel() {
  const s = useStore();
  const now = useNow(500);
  const panel = useRef<HTMLDivElement>(null);
  const connected = s.sse.state === 'open' && s.conn?.state === 'connected';
  const live = isLive(s, now) ? s.status : null;
  const b = live?.battery ?? {};
  const d = live?.dock ?? {};
  const o = live?.odom ?? {};
  const sc = live?.scan;
  const n = live?.net ?? {};
  const sy = live?.system ?? {};
  const cl = live?.clock ?? {};
  const age = o.age_s;
  const temp = sy.temp_c;
  const addresses = Object.entries(n.addresses ?? {});
  const hazards = live?.hazards;
  const lidarSilent = !!sc && sc.rate_hz == null;

  const startLidar = async () => {
    const r = await api().bridge('lidar', { on: true });
    const { notify } = useStore.getState();
    if (r.ok) notify('info', 'Lidar motor start sent.');
    else notify('bad', `The lidar motor start was not confirmed: ${r.error}`);
  };

  return (
    <div ref={panel} tabIndex={-1} className="status-panel">
      {!live ? (
        <p className="stale" role="status">
          {connected
            ? 'No status report from the robot in the last 3 s: its values are not known.'
            : 'Not connected to the robot: its values are not known.'}
        </p>
      ) : null}
      <Rows
        title="Battery"
        rows={[
          [
            'Charge',
            b.percent == null
              ? UNKNOWN
              : `${Math.round(b.percent)}%${b.percent < 20 ? ', low' : ''}`,
            b.percent != null && b.percent < 20 ? 'warn' : undefined,
          ],
          ['Voltage', num(b.voltage, 2, 'V')],
          ['Power', power(b)],
          ['Current', num(b.current_a, 2, 'A')],
        ]}
      />
      <Rows
        title="Dock and E-stop"
        rows={[
          ['Docked', yesNo(d.is_docked, 'docked', 'not docked')],
          ['Dock visible', yesNo(d.dock_visible, 'yes', 'no')],
          ['E-stop', yesNo(live?.estop?.on, 'on', 'off'), live?.estop?.on ? 'bad' : undefined],
        ]}
      />
      <DockControls panel={() => panel.current} />
      <Rows
        title="Motion and odometry"
        rows={[
          [
            'Position x / y',
            o.x == null || o.y == null ? UNKNOWN : `${fmtNum(o.x, 2)} / ${fmtNum(o.y, 2)} m`,
          ],
          ['Heading', o.yaw_deg == null ? UNKNOWN : `${fmtNum(o.yaw_deg, 0)}°`],
          [
            'Speed',
            o.vx == null || o.wz == null
              ? UNKNOWN
              : `${fmtNum(o.vx, 2)} m/s, ${fmtNum(o.wz, 2)} rad/s`,
          ],
          ['Odometry rate', num(o.rate_hz, 1, 'Hz')],
          [
            'Odometry age',
            age == null ? UNKNOWN : `${age.toFixed(2)} s${age > 0.5 ? ' old' : ''}`,
            age != null && age > 0.5 ? 'bad' : undefined,
          ],
        ]}
      />
      <Rows
        title="Lidar and hazards"
        rows={[
          ['Nearest ahead', num(sc?.front_m, 2, 'm')],
          ['Nearest any', num(sc?.min_m, 2, 'm')],
          ['Lidar rate', !sc ? UNKNOWN : lidarSilent ? 'off (no scans)' : num(sc.rate_hz, 1, 'Hz')],
          [
            'Hazards',
            !hazards ? UNKNOWN : hazards.length ? hazards.join(', ') : 'none',
            hazards?.length ? 'bad' : undefined,
          ],
        ]}
      />
      {lidarSilent && d.is_docked === false ? (
        <>
          <p className="stale">
            <strong>The lidar is off.</strong> There is no scan data while the robot is undocked.
          </p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => void startLidar()}>
              Start lidar motor
            </button>
          </div>
        </>
      ) : lidarSilent && d.is_docked === true ? (
        <p className="muted">The lidar is off while the robot is docked. This is normal.</p>
      ) : null}
      <Rows
        title="Network"
        rows={[
          ['Mode', n.wifi_mode ?? UNKNOWN, n.wifi_mode === 'down' ? 'bad' : undefined],
          ['Network name', n.ssid || UNKNOWN],
          [
            'Signal',
            n.signal_dbm == null
              ? UNKNOWN
              : `${n.signal_dbm} dBm${n.link_quality != null ? ` (${n.link_quality})` : ''}`,
          ],
          ['Addresses', addresses.map(([k, v]) => `${k} ${String(v)}`).join(', ') || UNKNOWN],
          ['Wi-Fi power save', String(n.powersave ?? n.powersave_students ?? UNKNOWN)],
        ]}
      />
      <Rows
        title="Robot system"
        rows={[
          [
            'CPU',
            sy.cpu_pct == null
              ? UNKNOWN
              : `${fmtNum(sy.cpu_pct, 0)} % (load ${fmtNum(sy.load1, 2)})`,
          ],
          [
            'Temperature',
            num(temp, 1, '°C'),
            temp != null && temp > 75 ? 'bad' : temp != null && temp > 65 ? 'warn' : undefined,
          ],
          [
            'Throttled',
            sy.throttled == null ? UNKNOWN : sy.throttled === '0x0' ? 'no' : sy.throttled,
            sy.throttled != null && sy.throttled !== '0x0' ? 'warn' : undefined,
          ],
          [
            'Memory',
            sy.mem_total_mb
              ? `${Math.round(sy.mem_used_mb ?? 0)} / ${Math.round(sy.mem_total_mb)} MB`
              : UNKNOWN,
          ],
          ['Disk free', num(sy.disk_free_gb, 1, 'GB')],
          ['Uptime', sy.uptime_s == null ? UNKNOWN : fmtUptime(sy.uptime_s)],
          [
            'ROS service',
            live?.ros_service ?? UNKNOWN,
            live?.ros_service && live.ros_service !== 'active' ? 'bad' : undefined,
          ],
        ]}
      />
      {cl.synced === false || (cl.year != null && cl.year < 2026) ? (
        <p className="stale">
          <strong>The robot clock looks wrong</strong> (
          {cl.synced === false ? 'not synced' : 'synced'}, year {cl.year ?? UNKNOWN}). Log times and
          file times will be off.
        </p>
      ) : null}
      <Health connected={connected} />
    </div>
  );
}
