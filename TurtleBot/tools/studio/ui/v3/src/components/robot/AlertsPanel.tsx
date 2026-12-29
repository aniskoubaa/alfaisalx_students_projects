/** The alerts Studio raised. Showing them marks them as read. */
import { useEffect, useState } from 'react';
import type { AlertSeverity } from '../../../../src/api';
import {
  SEVERITIES,
  SEVERITY_WORD,
  countBySeverity,
  filterAlerts,
  fmtAlertTime,
  latestId,
} from '../../../../src/screens/events/alerts';
import { markSeen, useSeen } from '../../state/alerts';
import { useStore } from '../../state/store';

export function AlertsPanel() {
  const alerts = useStore((s) => s.alerts);
  const [show, setShow] = useState<AlertSeverity[]>([...SEVERITIES]);
  const counts = countBySeverity(alerts);
  const rows = filterAlerts(alerts, new Set(show));
  const seen = useSeen((s) => s.seen);
  const loaded = useSeen((s) => s.loaded);
  const latest = latestId(alerts);
  // What was new when the screen opened stays marked for this visit.
  const [before, setBefore] = useState<number | null>(seen);
  if (before === null && loaded) setBefore(seen);
  useEffect(() => {
    if (loaded) markSeen(latest);
  }, [loaded, latest]);

  return (
    <>
      <div className="actions" role="group" aria-label="Show alerts of severity">
        {SEVERITIES.map((sev) => (
          <button
            key={sev}
            type="button"
            className="btn"
            aria-pressed={show.includes(sev)}
            onClick={() =>
              setShow((c) => (c.includes(sev) ? c.filter((x) => x !== sev) : [...c, sev]))
            }
          >
            {SEVERITY_WORD[sev]} {counts[sev]}
          </button>
        ))}
      </div>
      {!alerts.length ? (
        <p className="muted">
          {loaded
            ? 'No alerts yet. Studio raises one when the battery runs low, the lidar goes quiet, the e-stop is pressed or the connection drops.'
            : 'The list of alerts has not been read from Studio yet.'}
        </p>
      ) : !rows.length ? (
        <p className="muted">No alerts match the chosen severities.</p>
      ) : (
        <ol className="saved-maps" aria-label="Alerts, newest first">
          {rows.map((a) => (
            <li key={a.id}>
              <span>
                <strong>{SEVERITY_WORD[a.severity]}</strong>{' '}
                {before !== null && a.id > before && a.severity !== 'info' ? (
                  <span className="tone-warn">New </span>
                ) : null}
                <span className="muted">{fmtAlertTime(a.t)}</span> {a.text}
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
