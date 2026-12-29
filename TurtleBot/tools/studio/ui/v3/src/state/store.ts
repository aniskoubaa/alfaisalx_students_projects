/** What the screen knows, fed by the server events. */
import { create } from 'zustand';
import type {
  Alert,
  Candidate,
  ConnEvent,
  HelloEvent,
  SseStatus,
  StatusEvent,
  StudioEvent,
} from '../../../src/api';
import { mergeAlerts } from '../../../src/screens/events/alerts';
import type { StopRequest } from '../logic/robot';
import { alertEntry, eventSentences, mergeEntries } from '../logic/timeline';
import type { Entry, EntryTone } from '../logic/timeline';

export interface State {
  sse: SseStatus;
  /** True after Studio said it is quitting. */
  stopped: boolean;
  /** Studio was started again and refuses this window. */
  refused: boolean;
  /** null until Studio says. */
  conn: ConnEvent | null;
  /** Epoch milliseconds when this window saw the connection come up, 0 when not connected. */
  connectedAt: number;
  hello: HelloEvent | null;
  status: StatusEvent | null;
  statusAt: number;
  /** The first report on a new event stream can be a replay of an old one, so it is not trusted. */
  skipStatus: boolean;
  /** Epoch milliseconds of the next automatic reconnect try. */
  reconnectAt: number;
  /** The e-stop as pressed here. */
  stop: StopRequest;
  /** The last e-stop state the robot itself reported. */
  reportedStop: boolean | null;
  hotspot: { ssid: string; addr: string } | undefined;
  candidates: Candidate[];
  searched: boolean;
  search: { done: number; total: number } | null;
  /** A connect, search or disconnect request is on its way. */
  busy: boolean;
  /** Why the last request failed, when no event says it. */
  requestError: string | null;
  notice: { tone: EntryTone; text: string } | null;
  entries: Entry[];
  /** What Studio itself has logged, newest last. */
  applog: Array<{ at: number; level: string; text: string }>;
  /** The alerts Studio raised, oldest first. */
  alerts: Alert[];
}

export interface Actions {
  dispatch(ev: StudioEvent, now?: number): void;
  setSse(s: SseStatus, now?: number): void;
  addAlerts(list: Alert[]): void;
  note(tone: EntryTone, text: string, now?: number): void;
  notify(tone: EntryTone, text: string): void;
  reset(): void;
}

export const initialState = (): State => ({
  sse: { state: 'connecting', attempt: 0, retryAt: null },
  stopped: false,
  refused: false,
  conn: null,
  connectedAt: 0,
  hello: null,
  status: null,
  statusAt: 0,
  skipStatus: true,
  reconnectAt: 0,
  stop: null,
  reportedStop: null,
  hotspot: undefined,
  candidates: [],
  searched: false,
  search: null,
  busy: false,
  requestError: null,
  notice: null,
  entries: [],
  applog: [],
  alerts: [],
});

let seq = 0;

export function reduce(s: State, ev: StudioEvent, now: number): Partial<State> {
  const said = eventSentences({ conn: s.conn, hazards: s.status?.hazards ?? [] }, ev);
  const add = (patch: Partial<State>): Partial<State> =>
    said.length && !(ev.ev === 'status' && s.skipStatus)
      ? {
          ...patch,
          entries: mergeEntries(
            s.entries,
            said.map((x) => ({ ...x, key: `ui:${++seq}`, at: now })),
          ),
        }
      : patch;

  switch (ev.ev) {
    case 'conn': {
      const patch: Partial<State> = { conn: ev };
      if (ev.state !== 'connected') {
        patch.status = null;
        patch.statusAt = 0;
      } else {
        patch.requestError = null;
        if (s.conn?.state !== 'connected' || !s.connectedAt) patch.connectedAt = now;
      }
      if (ev.state !== 'connected' && ev.state !== 'reconnecting') patch.connectedAt = 0;
      if (ev.state === 'disconnected') patch.hello = null;
      patch.reconnectAt = ev.state === 'reconnecting' ? now + (ev.next_in ?? 0) * 1000 : 0;
      return add(patch);
    }
    case 'hello':
      return { hello: ev };
    case 'status': {
      if (s.skipStatus) {
        // Too cautious is fine for a latched e-stop, so keep that part.
        return ev.estop?.on === true
          ? { skipStatus: false, reportedStop: true }
          : { skipStatus: false };
      }
      // A report kept from an earlier connection says nothing about the robot now.
      if (s.conn?.state !== 'connected') return {};
      const patch: Partial<State> = { status: ev, statusAt: now };
      const on = ev.estop?.on;
      if (on === true || on === false) {
        patch.reportedStop = on;
        // Only "on" replaces what was pressed here. "Off" never takes a warning away by itself.
        if (on && s.stop && s.stop.phase !== 'sending') patch.stop = null;
      }
      return add(patch);
    }
    case 'discover':
      return { candidates: ev.candidates ?? [], searched: true };
    case 'deep_progress':
      return { search: { done: ev.done, total: ev.total } };
    case 'alert':
      return {
        entries: mergeEntries(s.entries, [alertEntry(ev)]),
        alerts: mergeAlerts(s.alerts, [ev]),
      };
    case 'log':
      return {
        applog: s.applog
          .concat({ at: now, level: ev.level ?? 'info', text: ev.text ?? '' })
          .slice(-300),
      };
    case 'quit':
      return { stopped: true };
    default:
      return add({});
  }
}

export const useStore = create<State & Actions>()((set, get) => ({
  ...initialState(),
  dispatch: (ev, now = Date.now()) => set(reduce(get(), ev, now)),
  setSse: (sse, now = Date.now()) => {
    const was = get().sse.state;
    set({ sse });
    if (sse.state === 'open' && was !== 'open')
      set({ skipStatus: true, refused: false, applog: [] });
    if (sse.state === 'down') {
      set({ conn: null, connectedAt: 0, status: null, statusAt: 0 });
      if (sse.attempt === 1)
        get().note('bad', 'Lost the link between this window and Studio.', now);
    }
  },
  addAlerts: (list) =>
    set({
      entries: mergeEntries(get().entries, list.map(alertEntry)),
      alerts: mergeAlerts(get().alerts, list),
    }),
  note: (tone, text, now = Date.now()) =>
    set({ entries: mergeEntries(get().entries, [{ key: `ui:${++seq}`, at: now, tone, text }]) }),
  notify: (tone, text) => {
    set({ notice: { tone, text } });
    get().note(tone, text);
  },
  reset: () => set(initialState()),
}));
