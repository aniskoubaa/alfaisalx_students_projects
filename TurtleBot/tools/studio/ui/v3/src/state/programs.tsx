/**
 * Running programs. runProgram is the only way this interface starts one, from a form or from a
 * lesson, and dock and undock go through the same checks. A check that says no sends nothing. The
 * Drive screen arms through the same checks.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { CatalogEntry, ProgramDescription, RemoteFile } from '../../../src/api';
import { beginnerArgsRefusal, hiddenInBeginner, lists, movingKind } from '../logic/programs';
import type { Moving } from '../logic/programs';
import { isLive } from '../logic/robot';
import { tripPhase } from '../logic/tripWords';
import { estopPresses } from './actions';
import { confirm } from './dialogs';
import { applySettings, loadCatalog, usePrefs } from './prefs';
import { useRuns } from './runs';
import { useStore } from './store';
import { TRIP_STATE_TIMEOUT_MS } from './trip';

/* ---------- the files on the robot ---------- */

interface Files {
  /** null until the robot has listed them. */
  files: RemoteFile[] | null;
  desc: Record<string, ProgramDescription>;
  error: string | null;
  loading: boolean;
  /** The program open on the Programs screen. */
  selected: string | null;
}

const noFiles = (): Files => ({
  files: null,
  desc: {},
  error: null,
  loading: false,
  selected: null,
});

export const useFiles = create<Files>()(noFiles);

let filesAsk = 0;

export async function loadFiles(): Promise<void> {
  const asked = ++filesAsk;
  const link = useRuns.getState().epoch;
  useFiles.setState({ loading: true, error: null });
  const settings = await api().settings();
  if (settings.ok) applySettings(settings.settings);
  const catalog = await loadCatalog();
  const dir = usePrefs.getState().remoteDir;
  const [ls, described] = await Promise.all([
    api().bridge('ls', { dir }),
    api().bridge('describe', { dir }),
  ]);
  if (asked !== filesAsk || link !== useRuns.getState().epoch) return;
  if (!ls.ok) {
    useFiles.setState({ files: null, desc: {}, error: ls.error, loading: false });
    return;
  }
  useFiles.setState({
    files: (ls.files ?? [])
      .filter((f) => !f.is_dir && /\.(py|sh)$/.test(f.name))
      .sort((a, b) => a.name.localeCompare(b.name)),
    desc: described.ok
      ? Object.fromEntries((described.programs ?? []).map((p) => [p.name, p]))
      : {},
    error: catalog ? null : 'Studio could not read its program list.',
    loading: false,
  });
}

export function forgetFiles(): void {
  filesAsk++;
  useFiles.setState({ files: null, desc: {}, error: null, loading: false });
}

/** The robot's own list of runs, for what was started before this page or during a lost link. */
export async function refreshRuns(): Promise<boolean> {
  const link = useRuns.getState().epoch;
  const r = await api().bridge('runs');
  if (!r.ok || !Array.isArray(r.runs)) return false;
  useRuns.getState().adopt(r.runs, link);
  return true;
}

/* ---------- the checks ---------- */

export const connected = (): boolean => {
  const s = useStore.getState();
  return s.sse.state === 'open' && s.conn?.state === 'connected';
};

/** true, false, or undefined when Studio does not know. */
export function dockedNow(now = Date.now()): boolean | undefined {
  const s = useStore.getState();
  const docked = isLive(s, now) ? s.status?.dock?.is_docked : undefined;
  return typeof docked === 'boolean' ? docked : undefined;
}

/** Remembers how things stood, so that nothing is sent after an E-stop or a lost connection. */
export function watch(): () => string | null {
  const presses = estopPresses();
  const link = useRuns.getState().epoch;
  return () => {
    if (estopPresses() !== presses) return 'The E-stop was pressed, so nothing was sent.';
    if (useRuns.getState().epoch !== link || !connected()) {
      return 'The connection changed, so nothing was sent.';
    }
    return null;
  };
}

/** Why nothing that moves may start right now. */
export function motionBlocker(): string | null {
  const s = useStore.getState();
  if (s.conn?.practice) return 'Practice only plans and rehearses: nothing is started.';
  if (s.stop !== null || s.reportedStop === true || s.status?.estop?.on === true) {
    return 'The E-stop is on or being sent. Release it first.';
  }
  const { runs, action } = useRuns.getState();
  const other = Object.values(runs).find((r) => r.heard && !r.ended && r.motion);
  if (other) return `${other.name} is still running and moves the robot. Stop it first.`;
  if (action) return `The robot is busy with ${action}. Wait for it to finish.`;
  return null;
}

/** Ask the robot what is running now; the screens may not have heard. */
export async function robotBusy(): Promise<string | null> {
  const [runs, trip] = await Promise.all([
    refreshRuns(),
    api().bridge('trip_state', {}, { timeoutMs: TRIP_STATE_TIMEOUT_MS }),
  ]);
  if (!runs) return 'Studio could not ask the robot what is running, so nothing was started.';
  const phase = trip.ok ? tripPhase(trip) : 'unknown';
  if (phase === 'idle') return null;
  return phase === 'unknown'
    ? 'Studio cannot tell whether a delivery trip is running, so nothing was started.'
    : 'A delivery trip is running. Stop the trip first.';
}

/** One start at a time: two quick clicks must not both pass the checks. */
let busy = false;

export function resetPrograms(): void {
  busy = false;
  forgetFiles();
  useFiles.setState(noFiles());
}

export type Outcome =
  | { ok: true; runId: string }
  /** error is null when the person said no. */
  | { ok: false; error: string | null };

export const refuse = (error: string | null): Outcome => ({ ok: false, error });

/* ---------- run ---------- */

export interface RunRequest {
  name: string;
  /** Without --yes and --dry-run. */
  args: string[];
  dryRun: boolean;
  /** Where the focus goes once confirmed: not a button, so that Space stops. */
  panel?: () => HTMLElement | null;
}

/** The robot's own refusals; any other failure may mean that the program did start. */
const NOT_STARTED = [
  'motion needs confirmation',
  'e-stop/STOP file present',
  'file not found in',
  'only .py and .sh files',
  'cannot start:',
  'args must be',
  'not started:',
  'not connected',
];

function beginnerRefusal(
  req: RunRequest,
  entry: CatalogEntry | undefined,
  kind: Moving,
): string | null {
  if (usePrefs.getState().beginner !== true) return null;
  if (hiddenInBeginner(entry, kind)) return 'Beginner mode does not run this program.';
  const args = beginnerArgsRefusal(entry, req.args);
  if (args) return args;
  if (kind === 'still') return null;
  const docked = dockedNow();
  if (docked === false) return null;
  return docked
    ? 'The robot is on the dock. Beginner mode starts nothing that moves there: undock first.'
    : 'Studio does not know whether the robot is on the dock, so beginner mode does not start it.';
}

function question(
  req: RunRequest,
  kind: Moving,
  desc: ProgramDescription | undefined,
): Promise<boolean> {
  const docked = dockedNow();
  const sure = kind === 'moves';
  return confirm({
    title: req.dryRun
      ? `Dry run of ${req.name}: the robot should not move`
      : `Run ${req.name}? The robot ${sure ? 'will' : 'may'} move`,
    body: (
      <>
        {kind === 'code' ? (
          <p>
            The program list says it does not move the robot, but its code mentions motion (
            {(desc?.moves_reasons ?? []).join(', ')}), so Studio asks as if it could.
          </p>
        ) : null}
        {kind === 'unknown' ? (
          <p>Studio does not know this file, so it is treated as moving.</p>
        ) : null}
        {req.dryRun ? (
          <p>A dry run checks the robot and prints the plan. The robot should not move.</p>
        ) : null}
        <p>
          Arguments: <code>{req.args.join(' ') || 'none'}</code>
        </p>
        <p>Dock: {docked === true ? 'docked' : docked === false ? 'not docked' : 'unknown'}.</p>
        {req.args.includes('--no-lidar') ? (
          <p className="tone-bad">
            <strong>No obstacle stop: the lidar is turned off for this run.</strong>
          </p>
        ) : null}
        <p>Stay next to the robot. Space, Escape or the E-stop button stops it.</p>
      </>
    ),
    check: req.dryRun ? undefined : 'I am next to the robot and the way is clear',
    confirmLabel: req.dryRun ? 'Dry run' : 'Run',
    after: req.panel,
  });
}

async function checkedRun(req: RunRequest): Promise<Outcome> {
  if (!connected()) return refuse('Connect to the robot first.');
  const changed = watch();

  const settings = await api().settings();
  if (!settings.ok) {
    return refuse(`Studio could not read its settings, so nothing was started. ${settings.error}`);
  }
  applySettings(settings.settings);
  const catalog = await loadCatalog();
  if (!catalog) return refuse('Studio could not read its program list, so nothing was started.');
  const { remoteDir: dir, motionFiles } = usePrefs.getState();
  const described = await api().bridge('describe', { dir });
  let why = changed();
  if (why) return refuse(why);

  const entry = catalog[req.name];
  const desc = described.ok ? described.programs?.find((p) => p.name === req.name) : undefined;
  const kind = movingKind(req.name, entry, desc, motionFiles);
  const moving = kind !== 'still';
  if (req.args.includes('--yes')) return refuse('Leave --yes out: Studio asks you itself.');
  if (req.dryRun && !lists(entry, '--dry-run')) return refuse(`${req.name} has no dry run.`);
  const dryRun = req.dryRun || (lists(entry, '--dry-run') && req.args.includes('--dry-run'));

  const blocked = (): string | null => {
    const beginner = beginnerRefusal(req, entry, kind);
    if (beginner) return beginner;
    if (!moving) return null;
    if (!dryRun && entry?.needs_undock && dockedNow() === true) {
      return 'The robot is on the dock. Undock it first.';
    }
    return motionBlocker();
  };
  why = blocked();
  if (why) return refuse(why);

  if (moving) {
    const yes = await question({ ...req, dryRun }, kind, desc);
    if (!yes) return refuse(changed());
    req.panel?.()?.focus({ preventScroll: true });
    const other = await robotBusy();
    why = changed() ?? other ?? blocked();
    if (why) return refuse(why);
  }

  const args = [...req.args];
  if (req.dryRun) args.push('--dry-run');
  if (moving && !dryRun && lists(entry, '--yes')) args.push('--yes');
  const presses = estopPresses();
  const r = await api().bridge('run', {
    path: req.name,
    dir,
    args,
    motion: moving,
    confirmed: moving,
  });
  if (!r.ok) {
    if (NOT_STARTED.some((s) => r.error.includes(s))) return refuse(`Not started: ${r.error}`);
    void refreshRuns();
    return refuse(
      `Studio does not know whether it started (${r.error}). Watch the robot; if it moves, press E-stop.`,
    );
  }
  useRuns.getState().addStarted({ id: r.run_id, name: req.name, motion: moving, dryRun });
  useStore
    .getState()
    .note(moving ? 'warn' : 'info', `You started ${req.name}${dryRun ? ' (dry run)' : ''}.`);
  // Pressed while the request was on its way: the stop may have been before the program.
  if (estopPresses() !== presses) void stopRun(r.run_id);
  return { ok: true, runId: r.run_id };
}

export async function alone(name: string, job: () => Promise<Outcome>): Promise<Outcome> {
  if (busy) return refuse('Studio is still starting something else.');
  busy = true;
  useRuns.setState({ starting: name });
  try {
    return await job();
  } finally {
    busy = false;
    useRuns.setState({ starting: null });
  }
}

export const runProgram = (req: RunRequest): Promise<Outcome> =>
  alone(req.name, () => checkedRun(req));

/* ---------- stop ---------- */

async function sendStop(ids: string[] | 'all', what: string): Promise<void> {
  // Marked first: the exit can arrive before the answer.
  useRuns.getState().markStop(ids);
  const r = await api().bridge('stop', { run_id: ids === 'all' ? 'all' : (ids[0] as string) });
  if (!r.ok) {
    useRuns.getState().markStop(ids, false);
    useStore.getState().notify('bad', `${what} failed: ${r.error} Press E-stop if it still moves.`);
  }
}

export const stopRun = (id: string): Promise<void> => sendStop([id], 'Stop');
export const stopAllRuns = (): Promise<void> => sendStop('all', 'Stop all');

/* ---------- dock and undock ---------- */

interface Move {
  name: 'dock' | 'undock';
  title: string;
  confirmLabel: string;
  words: string;
  /** Why the dock state does not allow it, or null. */
  docked: (docked: boolean | undefined) => string | null;
}

const UNKNOWN_DOCK = 'Studio does not know whether the robot is on the dock.';

const UNDOCK: Move = {
  name: 'undock',
  title: 'Undock? The robot will move',
  confirmLabel: 'Undock',
  words: 'The robot backs off the dock and turns. Keep about half a metre clear around it.',
  docked: (d) =>
    d === false ? 'The robot is already off the dock.' : d === undefined ? UNKNOWN_DOCK : null,
};

const DOCK: Move = {
  name: 'dock',
  title: 'Dock? The robot will move',
  confirmLabel: 'Dock',
  words: 'The robot drives onto its dock by itself. Keep the way to the dock clear.',
  docked: (d) =>
    d === true ? 'The robot is already on the dock.' : d === undefined ? UNKNOWN_DOCK : null,
};

async function checkedMove(move: Move, panel: () => HTMLElement | null): Promise<Outcome> {
  if (!connected()) return refuse('Connect to the robot first.');
  const changed = watch();
  const blocked = (): string | null => move.docked(dockedNow()) ?? motionBlocker();
  let why = blocked();
  if (why) return refuse(why);
  const yes = await confirm({
    title: move.title,
    body: <p>{move.words} Space, Escape or the E-stop button stops it.</p>,
    check: 'I am next to the robot and the way is clear',
    confirmLabel: move.confirmLabel,
    after: panel,
  });
  if (!yes) return refuse(changed());
  panel()?.focus({ preventScroll: true });
  const other = await robotBusy();
  why = changed() ?? other ?? blocked();
  if (why) return refuse(why);
  const presses = estopPresses();
  const r = await api().bridge(move.name, { confirmed: true });
  if (!r.ok) {
    return refuse(
      r.error.startsWith('not started:')
        ? `${move.confirmLabel} ${r.error}`
        : `${move.confirmLabel} may not have started (${r.error}). Watch the robot; if it moves, press E-stop.`,
    );
  }
  useStore.getState().note('warn', `You asked the robot to ${move.name}.`);
  if (estopPresses() !== presses) void api().bridge('cancel_action', { name: move.name });
  return { ok: true, runId: move.name };
}

export const undock = (panel: () => HTMLElement | null): Promise<Outcome> =>
  alone(UNDOCK.name, () => checkedMove(UNDOCK, panel));

export const dock = (panel: () => HTMLElement | null): Promise<Outcome> =>
  alone(DOCK.name, () => checkedMove(DOCK, panel));
