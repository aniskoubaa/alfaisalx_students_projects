/** What the lidar and the wheels say right now. Anything old is "unknown". */
import { fmtNearest } from '../../../../src/screens/live/scan';
import { UNKNOWN } from '../../logic/robot';
import { useNow } from '../../logic/useNow';
import { POSE_STALE_MS, SCAN_STALE_MS } from '../../map/notes';
import { useMap } from '../../map/store';

export function Readouts() {
  const odom = useMap((s) => s.odom);
  const poseAt = useMap((s) => s.poseAt);
  const scan = useMap((s) => s.scan);
  const points = useMap((s) => s.trail.length / 2);
  const now = useNow(500);
  // The clock ticks twice a second, so a reading that just arrived can be a little ahead of it.
  const p = odom && now - poseAt <= POSE_STALE_MS ? odom : null;
  const sc = scan && now - scan.at <= SCAN_STALE_MS ? scan : null;
  const rows: Array<[string, string]> = [
    ['Nearest obstacle', sc ? fmtNearest(sc.nearest) : UNKNOWN],
    ['Lidar', sc ? `${sc.count} points, ${sc.hz.toFixed(1)} scans/s` : 'no data'],
    ['Position', p ? `${p.x.toFixed(2)} m, ${p.y.toFixed(2)} m` : UNKNOWN],
    ['Heading', p ? `${(((p.yaw * 180) / Math.PI + 360) % 360).toFixed(0)}°` : UNKNOWN],
    ['Speed', p ? `${p.vx.toFixed(2)} m/s, ${p.wz.toFixed(2)} rad/s` : UNKNOWN],
    ['Path', `${points} ${points === 1 ? 'point' : 'points'}`],
  ];
  return (
    <>
      <h3>Readouts</h3>
      <dl className="rows readouts" aria-label="Readouts">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="actions">
        <button type="button" className="btn" onClick={() => useMap.getState().clearTrail()}>
          Clear trail
        </button>
      </div>
    </>
  );
}
