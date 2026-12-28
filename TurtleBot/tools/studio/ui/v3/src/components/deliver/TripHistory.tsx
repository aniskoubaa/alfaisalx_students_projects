/** Past trips and what went wrong. Read when the screen opens and when a trip has ended. */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../../../src/api';
import type { TripRun } from '../../../../src/api';
import { runLine, tripSentence } from '../../logic/tripWords';
import type { TripPhase } from '../../logic/tripWords';

export const TRIP_HISTORY_TIMEOUT_MS = 35_000;

/** Counts the trips seen to end. An unknown phase in between changes nothing. */
function useEnded(phase: TripPhase, starting: boolean): number {
  const [ended, setEnded] = useState(0);
  const busy = useRef(false);
  useEffect(() => {
    if (starting || phase === 'running' || phase === 'pending') busy.current = true;
    else if (phase === 'idle' && busy.current) {
      busy.current = false;
      setEnded((n) => n + 1);
    }
  }, [phase, starting]);
  return ended;
}

interface Props {
  phase: TripPhase;
  starting: boolean;
}

export function TripHistory({ phase, starting }: Props) {
  const ended = useEnded(phase, starting);
  const [retry, setRetry] = useState(0);
  const [runs, setRuns] = useState<TripRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void api()
      .bridge('trip_history', {}, { timeoutMs: TRIP_HISTORY_TIMEOUT_MS })
      .then((r) => {
        if (!alive) return;
        setError(r.ok ? null : r.error);
        if (r.ok) setRuns(r.runs ?? []);
      });
    return () => {
      alive = false;
    };
  }, [ended, retry]);

  return (
    <>
      <h3>Past trips</h3>
      {error ? (
        <p className="stale">
          Past trips could not be read. {error}{' '}
          <button type="button" className="btn" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : null}
      {runs === null ? (
        error ? null : (
          <p className="muted">Reading the trip logs.</p>
        )
      ) : runs.length === 0 ? (
        <p>No trip log on the robot yet.</p>
      ) : (
        <ul className="history" aria-label="Past trips, newest first">
          {runs.map((r) => (
            <li key={r.id}>
              <details>
                <summary>{runLine(r)}</summary>
                {r.route ? <p>Route: {r.route}</p> : null}
                {r.more ? <p>{r.more} earlier problems are not shown.</p> : null}
                {r.problems.length ? (
                  <ol className="problems">
                    {r.problems.map((e, i) => (
                      <li key={i}>
                        <time>{e.time.split('T')[1] ?? e.time}</time>
                        {tripSentence(e)}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No problem is written in the log.</p>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
