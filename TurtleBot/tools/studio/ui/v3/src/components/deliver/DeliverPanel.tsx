/** The "Deliver" task: the go / no-go list, start a trip, watch it and stop it. */
import { useEffect } from 'react';
import type { TripKind } from '../../../../src/api';
import { CHECK_WORDS, freshAnswer, KIND_WORDS, PHASE_WORDS } from '../../logic/tripWords';
import { tripLines, tripPhase } from '../../logic/tripWords';
import { legWords, positionWords, reportedPosition } from '../../logic/tripWords';
import { useTripMapStore } from '../../map/tripOverlays';
import { PhonePage } from '../PhonePage';
import { TripHistory } from './TripHistory';
import { useNow } from '../../logic/useNow';
import { useStore } from '../../state/store';
import { pollTrip, readyToStart, startTrip, stopTrip } from '../../state/trip';
import { TRIP_POLL_MS, useTripStore } from '../../state/trip';

const KINDS: readonly TripKind[] = ['full', 'home'];
const CHECK_TONE = { ok: 'tone-ok', no: 'tone-bad', unknown: 'tone-warn' } as const;

/** Ask about every 3 s while this screen is shown and visible; the next one after the answer. */
function usePolling(connected: boolean): void {
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (document.visibilityState !== 'hidden') await pollTrip();
      if (alive) timer = setTimeout(() => void tick(), TRIP_POLL_MS);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
      useTripStore.getState().forget();
    };
  }, [connected]);
}

export function DeliverPanel() {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const stopPressed = useStore((s) => s.stop !== null || s.reportedStop === true);
  const trip = useTripStore();
  const now = useNow(500);
  usePolling(connected);

  // A new answer can be newer than the clock of the last tick.
  const at = Math.max(now, trip.askedAt);
  const answer = connected ? freshAnswer(trip, at) : null;
  const phase = tripPhase(answer);
  const drawn = useTripMapStore();
  const busy = trip.starting || trip.stopping;
  const checks = answer?.checks?.[trip.kind] ?? [];
  const lines = tripLines(answer?.events ?? []);
  // Only a robot that just said "nothing is running" takes the stop button away.
  const offerStop = busy || phase !== 'idle';
  const offerStart = !busy && (phase === 'idle' || phase === 'unknown');

  return (
    <>
      <p className="muted">
        Starting and stopping a trip from Studio has not yet been tried on a real robot.
      </p>
      <p className="trip-state" role="status">
        {trip.stopping
          ? 'Stopping the trip. Waiting for the robot to answer.'
          : trip.starting
            ? 'Starting the trip. Waiting for the robot to answer.'
            : PHASE_WORDS[phase]}
      </p>
      {!connected ? (
        <p>
          Not connected to the robot. <a href="#/robot">Connect first</a>. If it may be driving,
          press E-stop.
        </p>
      ) : null}
      {offerStop ? (
        <button
          type="button"
          className="btn primary big"
          disabled={trip.stopping}
          onClick={() => void stopTrip()}
        >
          Stop trip
        </button>
      ) : null}
      {trip.stopNote ? <p className="done-note">{trip.stopNote}</p> : null}
      {trip.startError ? (
        <p className="stale" role="alert">
          {trip.startError}
        </p>
      ) : null}

      {drawn.why ? <p className="stale">{drawn.why}</p> : null}
      {drawn.drawing && connected ? (
        <div className="muted trip-map-words">
          <p>
            The map shows the route {drawn.route}. Its lines join the route&apos;s points; they are
            not the exact path the robot drives.
          </p>
          {phase === 'running' ? (
            <>
              <p>{legWords(answer?.leg)}</p>
              <p>{positionWords(reportedPosition(trip, at))}</p>
            </>
          ) : null}
        </div>
      ) : null}

      {offerStart ? (
        <>
          <fieldset className="choice">
            <legend>Which trip</legend>
            {KINDS.map((k) => (
              <label key={k}>
                <input
                  type="radio"
                  name="trip-kind"
                  checked={trip.kind === k}
                  onChange={() => trip.setKind(k)}
                />
                {KIND_WORDS[k]}
              </label>
            ))}
          </fieldset>
          <h3>Go / no-go</h3>
          {checks.length ? (
            <ul className="checks" aria-label="Go / no-go list">
              {checks.map((c) => (
                <li key={c.id}>
                  <span className={'check-word ' + CHECK_TONE[c.state]}>
                    {CHECK_WORDS[c.state]}
                  </span>
                  <span>
                    {c.label}
                    {c.detail ? <span className="why">{c.detail}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p>Unknown: the robot has not answered.</p>
          )}
          {stopPressed ? <p className="stale">Release the e-stop before starting.</p> : null}
          {/* Beside Stop trip it is not the primary action. */}
          <button
            type="button"
            className={offerStop ? 'btn big' : 'btn primary big'}
            disabled={!readyToStart(trip.kind, at)}
            onClick={() => void startTrip()}
          >
            Start trip
          </button>
        </>
      ) : null}

      {lines.length ? (
        <>
          <h3>{phase === 'pending' ? 'Events of the last trip' : 'Latest events'}</h3>
          <ol className="events" aria-label="Trip events, newest first">
            {lines.map((l) => (
              <li key={l.key}>
                <time>{l.time}</time>
                {l.text}
              </li>
            ))}
          </ol>
        </>
      ) : null}

      {/* Gone while disconnected, so another robot never shows the last one's trips. */}
      {connected ? <TripHistory phase={phase} starting={trip.starting} /> : null}
      <PhonePage />
    </>
  );
}
