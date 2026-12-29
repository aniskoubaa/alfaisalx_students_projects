import { Info, OctagonAlert, TriangleAlert, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { BAD_TOKEN } from '../../../src/api';
import { isUpdatePage } from '../../../src/lib/update';
import { stopView } from '../logic/robot';
import type { StopView } from '../logic/robot';
import { useNow } from '../logic/useNow';
import { releaseEstop, stopReconnecting } from '../state/actions';
import { usePrefs } from '../state/prefs';
import { dismissUpdate, useSettings } from '../state/settings';
import { retryEventStream } from '../state/runtime';
import { useStore } from '../state/store';
import { dismissStopAlert, useTripStore } from '../state/trip';

function Banner({
  tone,
  icon,
  children,
  actions,
  role = 'alert',
}: {
  tone: 'bad' | 'warn' | 'info';
  icon: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  role?: 'status' | 'alert';
}) {
  return (
    <div className={`banner banner-${tone}`} role={role}>
      <span aria-hidden="true">{icon}</span>
      <p>{children}</p>
      {actions}
    </div>
  );
}

function stopWords(v: NonNullable<StopView>): [string, string] {
  switch (v.kind) {
    case 'on':
      return ['E-stop is on.', 'Drive motors are off.'];
    case 'sending':
      return ['E-stop is being sent.', 'Not confirmed yet.'];
    case 'sent':
      return ['E-stop sent.', 'The robot has not reported it as on. Check that it has stopped.'];
    case 'failed':
      return [
        'The e-stop may have failed.',
        `${v.error} Hold the robot or switch off its power if it still moves.`,
      ];
    case 'was-on':
      return ['E-stop was on in the last report.', 'Its state now is unknown.'];
  }
}

const secondsTo = (at: number, now: number) => Math.max(0, Math.ceil((at - now) / 1000));

export function Banners() {
  const s = useStore();
  const stopAlert = useTripStore((t) => t.stopAlert);
  const now = useNow(500);
  const update = useSettings((u) => u.update);
  const dismissed = usePrefs((p) => p.settings.update_dismissed);
  const newer = update?.latest && update.newer !== false && dismissed !== update.latest;
  const stop = stopView(s, now);
  const retryIn = s.sse.retryAt ? secondsTo(s.sse.retryAt, now) : 0;
  const nextIn = secondsTo(s.reconnectAt, now);

  return (
    <div className="banners">
      {s.refused || s.sse.state === 'down' ? (
        <Banner
          tone="warn"
          icon={<TriangleAlert size={18} />}
          actions={
            <button type="button" className="btn" onClick={retryEventStream}>
              Retry now
            </button>
          }
        >
          {s.refused ? (
            <>
              <strong>This window is out of date.</strong> {BAD_TOKEN} Its values are old and its
              E-stop does not reach the robot. Hold the robot if it moves.
            </>
          ) : (
            <>
              <strong>Lost connection to Studio.</strong> Trying again
              {retryIn ? ` in ${retryIn} s` : ' now'}. The E-stop may not reach the robot. Hold the
              robot if it moves.
            </>
          )}
        </Banner>
      ) : null}
      {stop ? (
        <Banner
          tone="bad"
          icon={<OctagonAlert size={18} />}
          actions={
            <>
              <button type="button" className="btn danger" onClick={() => void releaseEstop()}>
                Release e-stop
              </button>
              {stop.kind === 'sent' || stop.kind === 'failed' || stop.kind === 'was-on' ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => useStore.setState({ stop: null, reportedStop: null })}
                >
                  Dismiss
                </button>
              ) : null}
            </>
          }
        >
          <strong>{stopWords(stop)[0]}</strong> {stopWords(stop)[1]}
        </Banner>
      ) : null}
      {stopAlert ? (
        <Banner
          tone="bad"
          icon={<OctagonAlert size={18} />}
          actions={
            <button type="button" className="btn" onClick={dismissStopAlert}>
              Dismiss
            </button>
          }
        >
          <strong>The trip stop is not confirmed. Press E-stop.</strong> {stopAlert}
        </Banner>
      ) : null}
      {s.conn?.state === 'reconnecting' ? (
        <Banner
          tone="warn"
          icon={<TriangleAlert size={18} />}
          actions={
            <button type="button" className="btn" onClick={() => void stopReconnecting()}>
              Stop reconnecting
            </button>
          }
        >
          <strong>Connection lost.</strong> Reconnecting (attempt {s.conn.attempt ?? 1},{' '}
          {nextIn ? `next in ${nextIn} s` : 'trying now'}).
        </Banner>
      ) : null}
      {newer && update ? (
        <Banner
          tone="info"
          role="status"
          icon={<Info size={18} />}
          actions={
            <>
              {isUpdatePage(update.page) ? (
                <a className="btn" href={update.page} target="_blank" rel="noopener noreferrer">
                  How to update
                </a>
              ) : null}
              <button type="button" className="btn" onClick={() => void dismissUpdate()}>
                Dismiss
              </button>
            </>
          }
        >
          <strong>A new version of Studio is out:</strong> {update.latest}.
        </Banner>
      ) : null}
      {s.notice ? (
        <Banner
          tone={s.notice.tone}
          role={s.notice.tone === 'bad' ? 'alert' : 'status'}
          icon={<Info size={18} />}
          actions={
            <button
              type="button"
              className="btn icon"
              aria-label="Dismiss message"
              onClick={() => useStore.setState({ notice: null })}
            >
              <X size={16} aria-hidden="true" />
            </button>
          }
        >
          {s.notice.text}
        </Banner>
      ) : null}
    </div>
  );
}
