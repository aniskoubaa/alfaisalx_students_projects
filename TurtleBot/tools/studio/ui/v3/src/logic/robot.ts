/**
 * What Studio knows about the robot right now. Anything it has not been told recently is
 * "unknown": the screen never guesses.
 */
import type { ConnEvent, SseStatus, StatusEvent } from '../../../src/api';

export const STALE_AFTER_MS = 3000;
export const UNKNOWN = 'unknown';

export type StopRequest =
  { phase: 'sending' } | { phase: 'sent' } | { phase: 'failed'; error: string } | null;

export interface RobotFacts {
  sse: SseStatus;
  conn: ConnEvent | null;
  status: StatusEvent | null;
  statusAt: number;
}

/** True only when a status report arrived in the last 3 s over a working connection. */
export function isLive(s: RobotFacts, now: number): boolean {
  if (s.sse.state !== 'open' || s.conn?.state !== 'connected') return false;
  if (!s.status || !s.statusAt) return false;
  return now - s.statusAt <= STALE_AFTER_MS;
}

export interface Vitals {
  battery: string;
  batteryLow: boolean;
  dock: string;
}

export function vitals(s: RobotFacts, now: number): Vitals {
  const live = isLive(s, now) ? s.status : null;
  const pct = live?.battery?.percent;
  const docked = live?.dock?.is_docked;
  const known = typeof pct === 'number' && Number.isFinite(pct);
  return {
    battery: known
      ? `${Math.round(pct)}%${live?.battery?.charging === true ? ', charging' : ''}`
      : UNKNOWN,
    batteryLow: known && pct < 20,
    dock: docked === true ? 'docked' : docked === false ? 'not docked' : UNKNOWN,
  };
}

/**
 * What to say about the e-stop.
 * - on: the robot reports it now.
 * - sending / sent / failed: it was pressed here and the robot has not reported it.
 * - was-on: the robot reported it, then the reports stopped.
 * null means there is nothing to say (it never means "confirmed off").
 */
export type StopView =
  | { kind: 'on' }
  | { kind: 'sending' }
  | { kind: 'sent' }
  | { kind: 'failed'; error: string }
  | { kind: 'was-on' }
  | null;

export function stopView(
  s: RobotFacts & { stop: StopRequest; reportedStop: boolean | null },
  now: number,
): StopView {
  if (isLive(s, now) && s.status?.estop?.on === true) return { kind: 'on' };
  if (s.stop?.phase === 'failed') return { kind: 'failed', error: s.stop.error };
  if (s.stop) return { kind: s.stop.phase };
  if (s.reportedStop === true) return { kind: 'was-on' };
  return null;
}
