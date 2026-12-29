/** Charts of the robot's values over the last minutes, and the alerts Studio raised. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AlertSeverity } from '../../../../src/api';
import { UPlotChart, readChartColors } from '../../../../src/screens/charts/UPlotChart';
import type { ChartColors } from '../../../../src/screens/charts/UPlotChart';
import {
  CHARTS,
  WINDOWS,
  fmtValue,
  sampleFromStatus,
} from '../../../../src/screens/charts/history';
import type { WindowMinutes } from '../../../../src/screens/charts/history';
import {
  SEVERITIES,
  SEVERITY_WORD,
  countBySeverity,
  filterAlerts,
  fmtAlertTime,
  latestId,
} from '../../../../src/screens/events/alerts';
import { useNow } from '../../logic/useNow';
import { getBuffer, getVersion, loadHistory, subscribeHistory } from '../../state/charts';
import { useStore } from '../../state/store';

/** Re-read the colours whenever the theme changes. */
function useChartColors(): ChartColors {
  const [colors, setColors] = useState(readChartColors);
  useEffect(() => {
    const mo = new MutationObserver(() => setColors(readChartColors()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);
  return colors;
}

// The current interface keeps the last alert looked at under the same name.
const SEEN_KEY = 'studio_alerts_seen';

function readSeen(): number | null {
  try {
    const v = window.localStorage.getItem(SEEN_KEY);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** The alerts that came since the list was last looked at stay marked for this visit. */
function useSeen(latest: number): number {
  const [seen, setSeen] = useState(readSeen);
  // The first time on this computer, what is already there counts as read.
  if (seen === null && latest > 0) setSeen(latest);
  useEffect(() => {
    if (latest <= (readSeen() ?? 0)) return;
    try {
      window.localStorage.setItem(SEEN_KEY, String(latest));
    } catch {
      /* storage blocked: the marks start over on reload */
    }
  }, [latest]);
  return seen ?? latest;
}

function Events() {
  const alerts = useStore((s) => s.alerts);
  const [show, setShow] = useState<AlertSeverity[]>([...SEVERITIES]);
  const counts = countBySeverity(alerts);
  const rows = filterAlerts(alerts, new Set(show));
  const seen = useSeen(latestId(alerts));
  return (
    <>
      <h3>Events</h3>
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
          No alerts yet. Studio raises one when the battery runs low, the lidar goes quiet, the
          e-stop is pressed or the connection drops.
        </p>
      ) : !rows.length ? (
        <p className="muted">No alerts match the chosen severities.</p>
      ) : (
        <ol className="saved-maps" aria-label="Alerts, newest first">
          {rows.map((a) => (
            <li key={a.id}>
              <span>
                <strong>{SEVERITY_WORD[a.severity]}</strong>{' '}
                {a.id > seen && a.severity !== 'info' ? (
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

export function ChartsPanel() {
  const [minutes, setMinutes] = useState<WindowMinutes>(15);
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const colors = useChartColors();
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const now = useNow(1000);
  const version = useSyncExternalStore(subscribeHistory, getVersion);
  const buffer = getBuffer();
  // "Now" is only what this connection reported, never the last recorded value.
  const status = useStore((s) => s.status);
  const sample = connected && status ? sampleFromStatus(status) : null;

  const load = () =>
    loadHistory().then((why) => {
      setError(why);
      setLoading(false);
    });
  useEffect(() => {
    void load();
  }, []);

  const anchor = pausedAt ?? Math.floor(now / 1000);
  return (
    <>
      <div className="actions" role="group" aria-label="Time window">
        {WINDOWS.map((w) => (
          <button
            key={w}
            type="button"
            className="btn"
            aria-pressed={minutes === w}
            onClick={() => setMinutes(w)}
          >
            {w} min
          </button>
        ))}
        <button
          type="button"
          className="btn"
          aria-pressed={pausedAt !== null}
          onClick={() => setPausedAt(pausedAt === null ? Math.floor(Date.now() / 1000) : null)}
        >
          {pausedAt === null ? 'Pause' : 'Resume'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            void load();
          }}
        >
          Reload history
        </button>
      </div>
      {error ? (
        <p className="failure" role="alert">
          Could not load the history. {error} The charts fill in from now on.
        </p>
      ) : null}
      {!connected ? (
        <p className="stale" role="status">
          Not connected to the robot. The charts show what was recorded until now.
        </p>
      ) : null}
      {pausedAt !== null ? (
        <p role="status">Paused. New values are still recorded and show when you resume.</p>
      ) : null}
      {CHARTS.map((def) => (
        <section key={def.id} className="chart" aria-label={def.title}>
          <h3>{def.title}</h3>
          <ul className="chart-legend" aria-label={`${def.title} now`}>
            {def.series.map((s) => (
              <li key={s.key}>
                <span
                  className={'chart-swatch' + (s.dashed ? ' is-dashed' : '')}
                  style={{ ['--sw' as string]: colors[s.color] }}
                  aria-hidden="true"
                />
                {s.label} <strong>{fmtValue(sample?.[s.key], s)}</strong>
              </li>
            ))}
          </ul>
          {buffer.t.length ? (
            <UPlotChart
              def={def}
              buffer={buffer}
              version={version}
              minutes={minutes}
              anchor={anchor}
              colors={colors}
              height={170}
            />
          ) : (
            <p className="muted">
              {loading ? 'Loading history.' : 'No values recorded yet. Connect to the robot.'}
            </p>
          )}
          {def.hint ? <p className="muted">{def.hint}</p> : null}
        </section>
      ))}
      <Events />
    </>
  );
}
