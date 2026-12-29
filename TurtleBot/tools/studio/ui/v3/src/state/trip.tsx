/**
 * Delivery trips: ask the robot how things stand, start and stop. It lives outside the panel, so
 * that a stop that was not confirmed stays on screen when another task is opened.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { TripKind, TripStateAnswer } from '../../../src/api';
import { canStart, freshAnswer, KIND_WORDS, tripPhase } from '../logic/tripWords';
import { confirm } from './dialogs';
import { useStore } from './store';

export const TRIP_POLL_MS = 3000;
/* Studio gives the robot 25, 15 and 35 s; wait a little longer to get its answer. */
export const TRIP_STATE_TIMEOUT_MS = 30_000;
export const TRIP_START_TIMEOUT_MS = 60_000;
export const TRIP_STOP_TIMEOUT_MS = 45_000;

interface Data {
  kind: TripKind;
  answer: TripStateAnswer | null;
  askedAt: number;
  /** A trip may be under way: set by a start or a report, cleared only by "none" or a confirmed stop. */
  mayRun: boolean;
  /** The selected route as last told. It stays through a start or stop, so the map does not jump. */
  route: string | null;
  starting: boolean;
  stopping: boolean;
  startError: string | null;
  /** The robot's words after a confirmed stop. */
  stopNote: string | null;
  /** A stop that was not confirmed. It stays until dismissed. */
  stopAlert: string | null;
}

interface State extends Data {
  setKind(kind: TripKind): void;
  forget(): void;
  reset(): void;
}

const data = (): Data => ({
  kind: 'full',
  answer: null,
  askedAt: 0,
  mayRun: false,
  route: null,
  starting: false,
  stopping: false,
  startError: null,
  stopNote: null,
  stopAlert: null,
});

/** Raised by every start, stop and forget: an answer asked for before it is out of date. */
let epoch = 0;
/** Kept here, not in the panel: leaving and coming back must not start a second request. */
let polling = false;

export const useTripStore = create<State>()((set) => ({
  ...data(),
  setKind: (kind) => set({ kind, startError: null }),
  forget: () => {
    epoch++;
    set({ answer: null, askedAt: 0, route: null });
  },
  reset: () => {
    epoch++;
    polling = false;
    set(data());
  },
}));

const get = () => useTripStore.getState();
const set = useTripStore.setState;

export const dismissStopAlert = (): void => set({ stopAlert: null });

export async function pollTrip(): Promise<void> {
  if (polling) return;
  polling = true;
  const asked = epoch;
  const askedAt = Date.now();
  try {
    const r = await api().bridge('trip_state', {}, { timeoutMs: TRIP_STATE_TIMEOUT_MS });
    if (asked !== epoch) return;
    if (!r.ok) set({ answer: null, askedAt: 0 });
    else {
      // The words of an old stop do not belong beside a trip that runs or starts.
      const phase = tripPhase(r);
      set({
        answer: r,
        askedAt,
        route: r.route,
        ...(phase === 'unknown' ? {} : { mayRun: phase !== 'idle' }),
        ...(tripPhase(r) === 'idle' ? {} : { stopNote: null }),
      });
    }
  } finally {
    polling = false;
  }
}

/** A go, as far as this window knows right now. */
export function readyToStart(kind: TripKind, now = Date.now()): boolean {
  const s = useStore.getState();
  const t = get();
  return (
    s.sse.state === 'open' &&
    s.conn?.state === 'connected' &&
    s.stop === null &&
    s.reportedStop !== true &&
    !t.starting &&
    !t.stopping &&
    canStart(freshAnswer(t, now), kind)
  );
}

export function startFailure(error: string): string {
  if (error.startsWith('Not started.')) return error;
  return `Studio does not know whether the trip started (${error}). Watch the robot; if it moves, press Stop trip or E-stop.`;
}

export async function startTrip(): Promise<void> {
  const kind = get().kind;
  if (!readyToStart(kind)) return;
  set({ startError: null });
  const ok = await confirm({
    title:
      kind === 'full'
        ? 'Start the trip to the food court and back?'
        : 'Start the trip back to the lab?',
    body: (
      <p>
        The robot starts to drive on its own. Stay with it, and keep the way clear. Starting from
        Studio has not yet been tried on a real robot.
      </p>
    ),
    check: 'I am next to the robot',
    confirmLabel: 'Start trip',
  });
  if (!ok) return;
  if (get().kind !== kind || !readyToStart(kind)) {
    set({ startError: 'Nothing was sent: things changed while the question was open.' });
    return;
  }
  epoch++;
  const before = get().mayRun;
  set({ starting: true, mayRun: true, answer: null, askedAt: 0, stopNote: null });
  useStore.getState().note('warn', `You started a trip: ${KIND_WORDS[kind].toLowerCase()}.`);
  const r = await api().bridge(
    'trip_start',
    { trip: kind, confirm: true },
    { timeoutMs: TRIP_START_TIMEOUT_MS },
  );
  epoch++;
  // Only the robot's own refusal says nothing started; a time limit or a lost connection does not.
  const error = r.ok ? null : startFailure(r.error);
  set({ starting: false, answer: null, askedAt: 0, startError: error });
  if (error?.startsWith('Not started.')) set({ mayRun: before });
  useStore.getState().note(r.ok ? 'info' : 'bad', error ?? 'The robot accepted the start.');
}

export async function stopTrip(): Promise<void> {
  if (get().stopping) return;
  epoch++;
  set({ stopping: true, answer: null, askedAt: 0, stopNote: null });
  useStore.getState().note('warn', 'You pressed Stop trip.');
  const r = await api().bridge('trip_stop', {}, { timeoutMs: TRIP_STOP_TIMEOUT_MS });
  epoch++;
  set({ answer: null, askedAt: 0 });
  if (r.ok && r.confirmed === true) {
    set({ stopping: false, mayRun: false, stopNote: r.message, startError: null });
    useStore.getState().note('info', r.message);
  } else {
    const why = r.ok ? r.message : r.error;
    set({ stopping: false, stopAlert: why });
    useStore.getState().note('bad', `The trip stop is not confirmed. ${why}`);
  }
}
