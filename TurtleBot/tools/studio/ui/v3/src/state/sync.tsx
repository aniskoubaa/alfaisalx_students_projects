/**
 * Copying files between a folder on this computer and the robot. The result shown is the answer to
 * this window's own request; a copy that failed is never shown as done.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { RemoteFile } from '../../../src/api';
import { splitArgs } from '../../../src/lib/args';
import { confirm } from './dialogs';
import { useEditor } from './editor';
import { applySettings, usePrefs } from './prefs';
import { connected, loadFiles, runProgram, watch } from './programs';
import { useRuns } from './runs';
import { useStore } from './store';

export interface Transfer {
  state: 'running' | 'preview' | 'done' | 'error';
  direction: 'up' | 'down';
  up: string[];
  del: string[];
  skipped: number;
  linked: string[];
  error: string | null;
  /** The connection it happened over. */
  link: number;
}

interface Sync {
  /** What was typed; null means the saved folder. */
  localEdit: string | null;
  remoteEdit: string | null;
  /** null when a side has not been read: then nothing is claimed about the difference. */
  local: RemoteFile[] | null;
  robot: RemoteFile[] | null;
  /** The connection the robot list came over. */
  robotLink: number;
  compareError: string | null;
  comparing: boolean;
  last: Transfer | null;
  busy: boolean;
  selected: string | null;
  withDelete: boolean;
  /** The run started by "Sync and run". */
  runId: string | null;
  problem: string | null;
}

const initial = (): Sync => ({
  localEdit: null,
  remoteEdit: null,
  local: null,
  robot: null,
  robotLink: 0,
  compareError: null,
  comparing: false,
  last: null,
  busy: false,
  selected: null,
  withDelete: false,
  runId: null,
  problem: null,
});

export const useSync = create<Sync>()(initial);

const get = useSync.getState;
const set = useSync.setState;
const epoch = () => useRuns.getState().epoch;
const HOME_DIR = '~/robot_code';

let asks = 0;

export function resetSync(): void {
  asks++;
  set(initial());
}

export const localDir = (): string => (get().localEdit ?? usePrefs.getState().localDir).trim();
export const remoteDir = (): string =>
  (get().remoteEdit ?? usePrefs.getState().remoteDir).trim() ||
  usePrefs.getState().remoteDir ||
  HOME_DIR;

/** A folder was typed or picked: the old comparison described another one. */
export function setFolder(side: 'local' | 'remote', value: string): void {
  asks++;
  set({
    ...(side === 'local' ? { localEdit: value } : { remoteEdit: value }),
    local: null,
    robot: null,
    compareError: null,
    comparing: false,
    selected: null,
  });
}

export async function browseFolder(): Promise<void> {
  const r = await api().browseFolder(localDir());
  if (!r.ok) set({ problem: `The folder window could not be opened. ${r.error}` });
  else if (r.path) setFolder('local', r.path);
}

export async function compare(): Promise<void> {
  const dir = localDir();
  if (!dir) {
    set({ problem: 'Enter a folder on this computer first.' });
    return;
  }
  const asked = ++asks;
  const link = epoch();
  const online = connected();
  set({ comparing: true, compareError: null });
  const [l, r] = await Promise.all([
    api().localFiles(dir),
    online ? api().bridge('ls', { dir: remoteDir(), recursive: true }) : null,
  ]);
  if (asked !== asks) return;
  const errors = [
    l.ok ? null : `This computer: ${l.error}`,
    r && !r.ok ? `The robot: ${r.error}` : null,
    online ? null : 'Not connected, so the files on the robot are not known.',
  ].filter(Boolean);
  set({
    local: l.ok ? (l.files ?? []).filter((f) => !f.is_dir) : null,
    robot:
      r && r.ok && link === epoch() ? (r.files ?? []).filter((f) => !f.is_dir && !f.link) : null,
    robotLink: link,
    compareError: errors.join(' ') || null,
    comparing: false,
  });
}

export async function applyFolders(): Promise<void> {
  set({ problem: null });
  const patch = { local_dir: localDir(), remote_dir: get().remoteEdit?.trim() || remoteDir() };
  const r = await api().saveSettings(patch);
  if (!r.ok) {
    set({ problem: `The folders were not saved. ${r.error}` });
    return;
  }
  applySettings(r.settings);
  set({ localEdit: null, remoteEdit: null });
  void loadFiles();
  await compare();
}

/** Failures that happen before the first file is touched. */
const NOTHING_COPIED = [
  'choose a local folder',
  'local folder does not exist',
  'another sync is running',
  'delete needs confirmation',
  'direction must',
];

/** True only when the robot or this computer has what was asked for. */
export async function runSync(direction: 'up' | 'down', dry: boolean): Promise<boolean> {
  if (get().busy) return false;
  const local_dir = localDir();
  if (!local_dir) {
    set({ problem: 'Enter a folder on this computer first.' });
    return false;
  }
  if (!connected()) {
    set({ problem: 'Connect to the robot first.' });
    return false;
  }
  const changed = watch();
  const remote_dir = remoteDir();
  let del = get().withDelete && direction === 'up';
  set({ busy: true, problem: null });
  try {
    if (direction === 'down' && !dry) {
      const ok = await confirm({
        title: 'Download from the robot?',
        body: (
          <>
            <p>
              Files from <code>{remote_dir}</code> replace files with the same name in{' '}
              <code>{local_dir}</code>.
            </p>
            <p>Use Refresh comparison first if you are not sure.</p>
          </>
        ),
        confirmLabel: 'Download',
      });
      if (!ok) return false;
    }
    if (del && !dry) {
      const p = await api().sync({ local_dir, remote_dir, direction, delete: true, dry_run: true });
      if (!p.ok) {
        set({
          problem: `Nothing was copied or deleted: Studio could not list what would be deleted. ${p.error}`,
        });
        return false;
      }
      const list = p.would_delete ?? p.deleted ?? [];
      const ok = await confirm({
        title: list.length
          ? `Delete ${list.length} file${list.length === 1 ? '' : 's'} on the robot?`
          : 'Upload and delete?',
        danger: true,
        confirmLabel: list.length ? 'Delete and upload' : 'Upload',
        body: list.length ? (
          <>
            <p>
              These files are on the robot but not in your folder. They are deleted from the robot,
              and the robot keeps no copy.
            </p>
            <pre className="output">{list.join('\n')}</pre>
          </>
        ) : (
          <p>No file would be deleted, so nothing is deleted.</p>
        ),
      });
      if (!ok) return false;
      // Nothing was listed, so nothing may be deleted, even if a file has appeared since.
      del = list.length > 0;
    }
    const why = changed();
    if (why) {
      set({ problem: why });
      return false;
    }
    const link = epoch();
    const last: Transfer = {
      state: 'running',
      direction,
      up: [],
      del: [],
      skipped: 0,
      linked: [],
      error: null,
      link,
    };
    set({ last });
    const r = await api().sync({
      local_dir,
      remote_dir,
      direction,
      delete: del,
      dry_run: dry,
      ...(del && !dry ? { confirm_delete: true } : {}),
    });
    const after = () => {
      if (dry) return;
      void compare();
      void loadFiles();
    };
    if (!r.ok) {
      const nothing = dry || NOTHING_COPIED.some((x) => r.error.includes(x));
      const error = nothing
        ? r.error
        : `Not finished, or not confirmed: some files may already have been copied or deleted. ${r.error}`;
      set({ last: { ...last, state: 'error', error } });
      useStore.getState().note('bad', `Copying files failed. ${error}`);
      after();
      return false;
    }
    set({
      last: {
        ...last,
        state: dry ? 'preview' : 'done',
        up: (dry ? (r.would_transfer ?? r.would_upload) : r.uploaded) ?? [],
        del: (dry ? r.would_delete : r.deleted) ?? [],
        skipped: r.skipped ?? 0,
        linked: r.linked ?? [],
      },
    });
    after();
    return true;
  } finally {
    set({ busy: false });
  }
}

export async function syncAndRun(panel: () => HTMLElement | null): Promise<void> {
  const name = get().selected;
  if (!name) {
    set({ problem: 'Select a file in the table first.' });
    return;
  }
  set({ problem: null, runId: null });
  if (remoteDir() !== (usePrefs.getState().remoteDir || HOME_DIR)) {
    set({ problem: 'Press "Use these folders" first: programs run from the saved robot folder.' });
    return;
  }
  let args: string[];
  try {
    args = splitArgs(useEditor.getState().args[name.split('/').pop() ?? name] ?? '');
  } catch (e) {
    set({ problem: e instanceof Error ? e.message : 'The arguments could not be read.' });
    return;
  }
  // Taken before the upload: an E-stop or a lost connection during it must stop the run too.
  const changed = watch();
  if (!(await runSync('up', false))) return;
  if (get().last?.linked.includes(name)) {
    set({ problem: `Nothing was started: ${name} was not uploaded, the robot has a link there.` });
    return;
  }
  const why = changed();
  if (why) {
    set({ problem: why });
    return;
  }
  const r = await runProgram({ name, args, dryRun: false, panel });
  if (!r.ok) set({ problem: r.error });
  else {
    set({ runId: r.runId });
    panel()?.scrollIntoView?.({ block: 'nearest' });
  }
}
