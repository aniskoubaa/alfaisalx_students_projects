/** What the Deliver screen may say about a trip, and the trip log in plain sentences. */
import type { TripCheck, TripEvent, TripKind, TripRun, TripStateAnswer } from '../../../src/api';

/** An answer older than this says nothing about the robot now. It counts from when it was asked. */
export const TRIP_STALE_MS = 10_000;
export const TRIP_EVENT_LINES = 8;

export interface TripKnowledge {
  answer: TripStateAnswer | null;
  /** When the request for the answer was sent, epoch milliseconds. */
  askedAt: number;
}

export const freshAnswer = (t: TripKnowledge, now: number): TripStateAnswer | null =>
  t.answer && now - t.askedAt <= TRIP_STALE_MS ? t.answer : null;

export type TripPhase = 'running' | 'pending' | 'idle' | 'unknown';

/** "idle" only when the robot just said that no trip runs and no start waits. */
export function tripPhase(a: TripStateAnswer | null): TripPhase {
  if (a?.mission === 'running') return 'running';
  if (a?.pending === true) return 'pending';
  if (a?.mission === 'stopped' && a.pending === false) return 'idle';
  return 'unknown';
}

export const PHASE_WORDS: Record<TripPhase, string> = {
  running: 'A trip is running.',
  pending: 'A trip is being started.',
  idle: 'No trip is running.',
  unknown: 'The state of the trip is unknown.',
};

export const KIND_WORDS: Record<TripKind, string> = {
  full: 'To the food court and back',
  home: 'Back to the lab',
};

export const CHECK_WORDS: Record<TripCheck['state'], string> = {
  ok: 'OK',
  no: 'No',
  unknown: 'Unknown',
};

export const OUTCOME_WORDS: Record<TripRun['outcome'], string> = {
  delivered: 'Food delivered',
  returned: 'Back at the lab',
  no_food: 'No food was handed over',
  refused: 'Refused to start',
  stopped: 'Stopped',
  alarm: 'Failed, asked for help',
  running: 'Still running',
  unknown: 'How it ended is unknown',
};

/** One past trip in one line. */
export function runLine(r: TripRun): string {
  const when = r.time.replace('T', ' ').slice(0, 16) || 'Time unknown';
  const what = r.kind ? KIND_WORDS[r.kind] : 'Trip';
  return `${when}, ${what.toLowerCase()}: ${OUTCOME_WORDS[r.outcome] ?? OUTCOME_WORDS.unknown}`;
}

/** A reported position older than this is not drawn: the robot has driven on. */
export const POSITION_FRESH_S = 10;

export interface Reported {
  x: number;
  y: number;
  ageS: number;
}

/** Where the running trip last reported the robot, with its age now; null when it has not. */
export function reportedPosition(t: TripKnowledge, now: number): Reported | null {
  const a = freshAnswer(t, now);
  if (!a?.position || tripPhase(a) !== 'running') return null;
  const ageS = a.position.age_s + Math.max(0, now - t.askedAt) / 1000;
  return { x: a.position.x, y: a.position.y, ageS };
}

export const LEG_WORDS: Record<string, string> = {
  outbound: 'Highlighted on the map: the way out.',
  inbound: 'Highlighted on the map: the way back.',
  dock_retry: 'The robot is driving closer to the dock.',
};

export const legWords = (leg: string | null | undefined): string =>
  (leg && LEG_WORDS[leg]) || 'Studio has no current leg from the mission.';

export function positionWords(p: Reported | null): string {
  if (!p) return 'Studio has no reported position for this trip, so the robot is not drawn.';
  const s = Math.round(p.ageS);
  const ago = s < 120 ? `${s} s` : `${Math.round(s / 60)} min`;
  return p.ageS <= POSITION_FRESH_S
    ? `The ring marks where the mission last reported the robot, ${ago} ago. It is not a live position.`
    : `The mission last reported the robot's position ${ago} ago. That is too old to draw.`;
}

/** A go only with a fresh, idle answer whose list is there and every line of it is ok. */
export function canStart(a: TripStateAnswer | null, kind: TripKind): boolean {
  const checks = a?.checks?.[kind];
  return tripPhase(a) === 'idle' && !!checks?.length && checks.every((c) => c.state === 'ok');
}

const HIDDEN = new Set(['chime', 'stop_button', 'position']);

const SENTENCES: Record<string, (detail: string) => string> = {
  start: () => 'The trip started.',
  preflight_ok: () => 'The checks before the trip passed.',
  initial_pose: () => 'The robot set its position on the map.',
  nav_ready: () => 'Navigation is ready.',
  odom_steady: () => 'The wheel readings are steady.',
  undock_start: () => 'The robot is leaving the dock.',
  undocked: () => 'The robot left the dock.',
  undock: (d) => `Leaving the dock: ${d}.`,
  leg_start: (d) => `A leg of the way started: ${d}.`,
  leg_end: (d) => `A leg of the way ended: ${d}.`,
  hold: (d) => `The robot is waiting: ${d}.`,
  hold_end: (d) => `The robot goes on: ${d}.`,
  blocked: (d) => `The way is blocked: ${d}.`,
  unblocked: (d) => `The way is clear again ${d}.`,
  retry: (d) => `The robot is trying again: ${d}.`,
  show: (d) => `The robot's screen says: ${d}`,
  wait_button: (d) => `Waiting for a press on the robot: ${d}.`,
  button: (d) => `Button ${d} was pressed on the robot.`,
  other_button: (d) => `Another button was pressed on the robot: ${d}.`,
  button_timeout: (d) => `Nobody pressed button ${d} in time.`,
  dock_start: () => 'The robot is docking.',
  docked: () => 'The robot is on the dock.',
  dock_retry: () => 'Docking failed. The robot is trying once more.',
  no_food: () => 'Nobody confirmed that the food was placed.',
  handoff_timeout: () => 'Nobody confirmed that the food was received. The robot is docking.',
  home: (d) => `On the way back: ${d}.`,
  refused: (d) => `The trip was refused: ${d}.`,
  stopped: (d) => `The trip was stopped: ${d}.`,
  alarm: (d) => `The robot needs help: ${d}.`,
  error: (d) => `Something went wrong: ${d}.`,
  end: (d) => `The trip ended: ${d}.`,
  summary: (d) => `Summary: ${d}.`,
};

export function tripSentence(e: TripEvent): string | null {
  if (HIDDEN.has(e.event)) return null;
  const detail = e.detail.trim().replace(/\.+$/, '');
  const said = SENTENCES[e.event];
  if (said) return said(detail);
  const name = e.event.replace(/_/g, ' ') || 'event';
  return detail ? `${name}: ${detail}` : name;
}

export interface TripLine {
  key: string;
  /** The robot's own time of day; not converted. */
  time: string;
  text: string;
}

/** The newest lines first. */
export function tripLines(events: readonly TripEvent[]): TripLine[] {
  const out: TripLine[] = [];
  for (let i = events.length - 1; i >= 0 && out.length < TRIP_EVENT_LINES; i--) {
    const e = events[i] as TripEvent;
    const text = tripSentence(e);
    if (text) out.push({ key: `${e.run}:${i}`, time: e.time.split('T')[1] ?? e.time, text });
  }
  return out;
}
