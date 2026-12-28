/**
 * The programs Studio knows to be running or to have run on the robot. It is fed by the server
 * events, and by the robot's own list after a reload or a reconnect. What was heard over an earlier
 * connection is not shown until the robot says it again.
 */
import { create } from 'zustand';
import type { RunSummary, StudioEvent } from '../../../src/api';

export const MAX_RUN_LINES = 2000;
export const MAX_RUNS = 30;

export interface Run {
  id: string;
  name: string;
  motion: boolean;
  lines: string[];
  /** Older lines were dropped. */
  cut: boolean;
  /** Once ended, a run stays ended. */
  ended: boolean;
  /** null: Studio did not see how it ended. */
  code: number | null;
  /** The robot spoke of it over the connection there is now. */
  heard: boolean;
  /** Started from this window, so its arguments are known. */
  own: boolean;
  /** null when another window or an earlier page started it. */
  dryRun: boolean | null;
  stopAsked: boolean;
  /** Epoch milliseconds. */
  started: number;
}

interface State {
  runs: Record<string, Run>;
  /** A program Studio is checking or sending right now. */
  starting: string | null;
  /** Dock or undock, while the robot does it. */
  action: string | null;
  /** Counts the lost connections: an answer asked for before one is out of date. */
  epoch: number;
  onEvent(ev: StudioEvent, accepted: boolean): void;
  addStarted(r: { id: string; name: string; motion: boolean; dryRun: boolean }): void;
  /** The robot's own list, asked for at `epoch`. */
  adopt(list: RunSummary[], epoch: number): void;
  markStop(ids: string[] | 'all', asked?: boolean): void;
  lost(): void;
  reset(): void;
}

const nameOf = (id: string) => id.replace(/^\d{8}T\d{6}Z_/, '').replace(/_\d+$/, '');

const blank = (id: string): Run => ({
  id,
  name: nameOf(id),
  motion: false,
  lines: [],
  cut: false,
  ended: false,
  code: null,
  heard: true,
  own: false,
  dryRun: null,
  stopAsked: false,
  started: Date.now(),
});

/** The oldest ended runs make room. */
function trim(runs: Record<string, Run>): Record<string, Run> {
  const all = Object.values(runs);
  if (all.length <= MAX_RUNS) return runs;
  const drop = all
    .filter((r) => r.ended)
    .sort((a, b) => a.started - b.started)
    .slice(0, all.length - MAX_RUNS);
  const out = { ...runs };
  for (const r of drop) delete out[r.id];
  return out;
}

function merge(
  runs: Record<string, Run>,
  list: RunSummary[],
  /** The list was asked for, so "not alive" is the robot's last word. */
  final: boolean,
): Record<string, Run> {
  let out = runs;
  for (const x of list) {
    const known = out[x.run_id];
    // The robot lists old finished programs too; only running ones are of interest.
    if (!known && !x.alive) continue;
    const r = known ?? blank(x.run_id);
    const code = x.code ?? r.code;
    const next: Run = {
      ...r,
      name: x.name ?? r.name,
      motion: r.motion || !!x.motion,
      started: x.started_wall ? x.started_wall * 1000 : r.started,
      heard: true,
      code,
      // A status can say "not alive" just before the exit arrives.
      ended: r.ended || (x.alive === false && (final || code !== null)),
    };
    if (
      known &&
      known.name === next.name &&
      known.motion === next.motion &&
      known.started === next.started &&
      known.heard === next.heard &&
      known.code === next.code &&
      known.ended === next.ended
    ) {
      continue;
    }
    if (out === runs) out = { ...runs };
    out[x.run_id] = next;
  }
  return out === runs ? runs : trim(out);
}

export const useRuns = create<State>()((set, get) => {
  const put = (id: string, patch: (r: Run) => Partial<Run>) => {
    const r = get().runs[id] ?? blank(id);
    set({ runs: trim({ ...get().runs, [id]: { ...r, ...patch(r) } }) });
  };
  return {
    runs: {},
    starting: null,
    action: null,
    epoch: 0,
    onEvent: (ev, accepted) => {
      switch (ev.ev) {
        case 'run_output':
          put(ev.run_id, (r) => {
            const lines = r.lines.concat(ev.lines ?? []);
            const extra = lines.length - MAX_RUN_LINES;
            return extra > 0
              ? { lines: lines.slice(extra), cut: true, heard: true }
              : { lines, heard: true };
          });
          break;
        case 'run_exit':
          put(ev.run_id, (r) => ({ ended: true, code: ev.code ?? r.code, heard: true }));
          break;
        case 'status':
          if (accepted && ev.runs) set({ runs: merge(get().runs, ev.runs, false) });
          break;
        case 'action':
          if (ev.name === 'dock' || ev.name === 'undock') {
            set({ action: ev.state === 'accepted' || ev.state === 'feedback' ? ev.name : null });
          }
          break;
        case 'conn':
          if (ev.state !== 'connected') get().lost();
          break;
        default:
          break;
      }
    },
    addStarted: ({ id, name, motion, dryRun }) =>
      // Output and even the exit can arrive before the answer: keep what is there.
      put(id, () => ({ name, motion, dryRun, own: true, heard: true, started: Date.now() })),
    adopt: (list, epoch) => {
      if (epoch !== get().epoch) return;
      set({ runs: merge(get().runs, list, true) });
    },
    markStop: (ids, asked = true) => {
      const runs = { ...get().runs };
      for (const r of Object.values(runs)) {
        if (!r.ended && (ids === 'all' || ids.includes(r.id))) {
          runs[r.id] = { ...r, stopAsked: asked };
        }
      }
      set({ runs });
    },
    lost: () => {
      const runs = Object.fromEntries(
        Object.entries(get().runs).map(([id, r]) => [id, { ...r, heard: false }]),
      );
      set({ runs, action: null, epoch: get().epoch + 1 });
    },
    reset: () => set({ runs: {}, starting: null, action: null, epoch: 0 }),
  };
});

/** Newest first, only what the robot spoke of over this connection. */
export const heardRuns = (runs: Record<string, Run>): Run[] =>
  Object.values(runs)
    .filter((r) => r.heard)
    .sort((a, b) => b.started - a.started || (a.id < b.id ? 1 : -1));
