/**
 * The code editor: the file open in it, saving it to the robot, and running it. A save the robot did
 * not answer is read back; until then it is never shown as done. Runs go through runProgram.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import { splitArgs } from '../../../src/lib/args';
import { missingArgsMessage, requiredArgNames, safeExample } from '../../../src/lib/requiredArgs';
import { SKELETON } from '../../../src/lib/templates';
import { confirm } from './dialogs';
import { applySettings, usePrefs } from './prefs';
import { connected, loadFiles, runProgram, watch } from './programs';
import { useRuns } from './runs';
import { useStore } from './store';

interface Editor {
  /** File open in the editor, or null. */
  name: string | null;
  /** The robot folder it was opened from. */
  dir: string;
  /** Text the robot is known to have had. */
  orig: string;
  /** Text in the editor now. */
  text: string;
  sha1: string | null;
  /** The connection the robot's copy was last heard over (useRuns epoch). */
  link: number;
  status: string;
  busy: 'opening' | 'saving' | null;
  /** Arguments typed for each program. */
  args: Record<string, string>;
  /** The program whose output is shown: the last one started here. */
  ran: string | null;
  problem: string | null;
}

const initial = (): Editor => ({
  name: null,
  dir: '',
  orig: '',
  text: '',
  sha1: null,
  link: 0,
  status: '',
  busy: null,
  args: {},
  ran: null,
  problem: null,
});

export const useEditor = create<Editor>()(initial);

export const resetEditor = (): void => useEditor.setState(initial());

export const isDirty = (s: Pick<Editor, 'name' | 'orig' | 'text'>): boolean =>
  s.name !== null && s.text !== s.orig;

export const setText = (text: string): void => {
  if (useEditor.getState().text !== text) useEditor.setState({ text });
};

export const setArgs = (name: string, value: string): void =>
  useEditor.setState((s) => ({ args: { ...s.args, [name]: value } }));

const get = useEditor.getState;
const set = useEditor.setState;
const epoch = () => useRuns.getState().epoch;
const clock = () => new Date().toTimeString().slice(0, 8);
/** Robot scripts need Unix line endings, and the editor would turn others into them anyway. */
const unix = (text: string) => text.replace(/\r\n?/g, '\n');

/** The robot's own refusals: nothing was written. After any other failure it may have been. */
const NOT_SAVED = [
  'changed on the robot',
  'file exists',
  'text is larger',
  'a folder with that name',
  'cannot write',
  'bad file name',
  'path leaves',
  'text must be',
];

/** Open a file from the robot. Asks first when the editor has unsaved changes. */
export async function openFile(name: string, again = false): Promise<boolean> {
  const s = get();
  if (s.busy) return false;
  // Reading again keeps the folder the file came from.
  const dir = again ? s.dir : usePrefs.getState().remoteDir;
  const same = name === s.name && dir === s.dir;
  if (same && !again && (isDirty(s) || s.link === epoch())) return true;
  if (!connected()) {
    set({ problem: 'Connect to the robot first.' });
    return false;
  }
  const changed = watch();
  if (!same && isDirty(s)) {
    const ok = await confirm({
      title: 'Leave without saving?',
      body: (
        <p>
          You have unsaved changes in <strong>{s.name}</strong>. If you open another file they are
          lost.
        </p>
      ),
      confirmLabel: 'Discard changes',
      danger: true,
    });
    if (!ok) return false;
    const why = changed();
    if (why) {
      set({ problem: why });
      return false;
    }
  }
  // Reading again is not something the person started: a warning still on the screen stays.
  set(again ? { busy: 'opening' } : { busy: 'opening', problem: null });
  const link = epoch();
  const r = await api().bridge('read_file', { path: name, dir });
  if (link !== epoch() || !r.ok) {
    const why = r.ok ? 'The connection changed.' : r.error;
    const problem = (again && get().problem) || `${name} could not be opened. ${why}`;
    set({ busy: null, problem });
    return false;
  }
  const raw = r.text ?? '';
  const text = unix(raw);
  set({
    name,
    dir,
    orig: text,
    text,
    sha1: r.sha1 ?? null,
    link,
    busy: null,
    status:
      raw === text
        ? 'Opened from the robot'
        : 'Opened from the robot. Saving writes Unix line endings.',
    ran: same ? s.ran : null,
  });
  return true;
}

export async function revert(): Promise<void> {
  if (!isDirty(get())) return;
  const ok = await confirm({
    title: 'Throw away your changes?',
    body: <p>The editor goes back to the last version read from or saved to the robot.</p>,
    confirmLabel: 'Revert',
    danger: true,
  });
  if (ok) set({ text: get().orig, status: 'Changes reverted', problem: null });
}

/** True when the robot is known to have the editor's text afterwards. */
export async function saveFile(forRun = false): Promise<boolean> {
  const { name, dir, text, sha1, busy } = get();
  if (!name || busy || !connected()) return false;
  const changed = watch();
  const link = epoch();
  const saved = (now: string | null | undefined, status: string) =>
    set({ orig: text, sha1: now ?? null, link, status, problem: null });
  const failed = (status: string, problem: string) => {
    set({ status, problem });
    useStore.getState().note('bad', `${name}: ${problem}`);
    return false;
  };
  set({ busy: 'saving', problem: null, status: 'Saving...' });
  try {
    const base = { path: name, dir, text, overwrite: true };
    let r = await api().bridge('write_file', { ...base, expect_sha1: sha1 ?? undefined });
    if (!r.ok && /changed on the robot/i.test(r.error)) {
      const ok = await confirm({
        title: 'This file changed on the robot',
        body: (
          <p>
            <strong>{name}</strong> was changed on the robot after you opened it. Saving now
            replaces that newer version. The newer version is kept as a <code>.bak</code> copy.
          </p>
        ),
        confirmLabel: 'Save anyway',
        danger: true,
      });
      const why = ok ? changed() : null;
      if (!ok || why) {
        set({ status: 'Not saved', problem: why });
        return false;
      }
      r = await api().bridge('write_file', base);
    }
    if (!r.ok) {
      const error = r.error;
      if (NOT_SAVED.some((x) => error.includes(x)))
        return failed('Not saved', `Not saved: ${error}`);
      const back = await api().bridge('read_file', { path: name, dir });
      if (back.ok && back.text === text) {
        saved(back.sha1, 'Saved to the robot at ' + clock());
        return true;
      }
      return failed(
        'Save not confirmed',
        back.ok
          ? `Not confirmed as saved: the robot does not have your text. ${error}`
          : `Studio does not know whether the robot has your text. ${error}`,
      );
    }
    if (r.unchanged) {
      saved(r.sha1 ?? sha1, forRun ? 'The robot already has this text' : 'No changes to save');
      return true;
    }
    saved(r.sha1 ?? sha1, 'Saved to the robot at ' + clock());
    void loadFiles();
    return true;
  } finally {
    set({ busy: null });
  }
}

export interface NewProgram {
  /** Template file name, or null for an empty program. */
  template: string | null;
  file: string;
  /** The person ticked "Replace": only then is an existing file written over. */
  replace: boolean;
}

export async function createProgram(req: NewProgram): Promise<boolean> {
  if (get().busy) return false;
  if (!connected()) {
    set({ problem: 'Connect to the robot first.' });
    return false;
  }
  const changed = watch();
  let text = SKELETON;
  if (req.template) {
    const t = await api().template(req.template);
    if (!t.ok) {
      set({ problem: `The template could not be read. ${t.error}` });
      return false;
    }
    text = unix(t.text);
  }
  const isOpen = get().name === req.file;
  if (isOpen && isDirty(get())) {
    const ok = await confirm({
      title: 'Replace the open program?',
      body: (
        <p>
          You have unsaved changes in <strong>{req.file}</strong>. Replacing it loses them.
        </p>
      ),
      confirmLabel: 'Replace',
      danger: true,
    });
    if (!ok) return false;
  }
  const why = changed();
  if (why) {
    set({ problem: why });
    return false;
  }
  const dir = usePrefs.getState().remoteDir;
  set({ busy: 'saving', problem: null });
  try {
    const r = await api().bridge('write_file', {
      path: req.file,
      dir,
      text,
      overwrite: req.replace,
    });
    if (!r.ok) {
      if (r.error.includes('file exists')) {
        set({ problem: `${req.file} already exists on the robot. Tick Replace to write over it.` });
        void loadFiles();
        return false;
      }
      const back = NOT_SAVED.some((x) => r.error.includes(x))
        ? null
        : await api().bridge('read_file', { path: req.file, dir });
      if (!back || !back.ok || back.text !== text) {
        set({ problem: `${req.file} is not confirmed as created. ${r.error}` });
        void loadFiles();
        return false;
      }
    }
  } finally {
    set({ busy: null });
  }
  useStore.getState().note('info', `You created ${req.file} on the robot.`);
  await loadFiles();
  // The open file was replaced: forget the old text, or opening would keep showing it.
  if (isOpen) set({ name: null, orig: '', text: '' });
  // Opening asks first when the editor has unsaved changes, like opening any other file.
  await openFile(req.file);
  return true;
}

export interface RunOptions {
  /** Save the open file first, and run nothing if that fails. */
  save: boolean;
  dryRun: boolean;
  /** Where the focus goes once confirmed: not a button, so that Space stops. */
  panel: () => HTMLElement | null;
}

export async function runFile(name: string, opts: RunOptions): Promise<void> {
  set({ problem: null });
  // Taken before the save: an E-stop or a lost connection during it must stop the run too.
  const changed = watch();
  let args: string[];
  try {
    args = splitArgs(get().args[name] ?? '');
  } catch (e) {
    set({ problem: e instanceof Error ? e.message : 'The arguments could not be read.' });
    return;
  }
  if (opts.save) {
    const from = get().dir;
    if (!(await saveFile(true))) return;
    const settings = await api().settings();
    if (settings.ok) applySettings(settings.settings);
    if (usePrefs.getState().remoteDir !== from) {
      set({
        problem:
          'Nothing was started: the robot folder in the settings is not the one this file was opened from. Open the file again.',
      });
      return;
    }
  }
  const why = changed();
  if (why) {
    set({ problem: why });
    return;
  }
  set({ ran: name });
  const r = await runProgram({ name, args, dryRun: opts.dryRun, panel: opts.panel });
  if (!r.ok) set({ problem: r.error });
  else opts.panel()?.scrollIntoView?.({ block: 'nearest' });
}

/** The Run button in the file list: a program that needs arguments gets a safe example first. */
export async function runFromList(name: string, panel: RunOptions['panel']): Promise<void> {
  const s = get();
  if (name === s.name && isDirty(s)) {
    // The editor holds changes the robot does not have yet: run what you see, so save first.
    await runFile(name, { save: true, dryRun: false, panel });
    return;
  }
  const entry = usePrefs.getState().catalog?.[name];
  const required = requiredArgNames(entry);
  if (required.length && !(s.args[name] ?? '').trim()) {
    const example = safeExample(entry);
    if (example) setArgs(name, example);
    set({ problem: missingArgsMessage(name, required, !!example) });
    return;
  }
  await runFile(name, { save: false, dryRun: false, panel });
}

export async function openVsCode(): Promise<void> {
  const { notify } = useStore.getState();
  let r = await api().openVscode();
  if (!r.ok && r.needs_confirm) {
    const block = r.preview ?? '';
    const ok = await confirm({
      title: 'Add a block to your ssh config?',
      body: (
        <>
          <p>
            VS Code needs this block in your ssh config file. Only Studio&apos;s own marked block is
            added or brought up to date; the rest of the file is not changed, and a copy of the old
            file is kept.
          </p>
          <pre className="output">{block}</pre>
        </>
      ),
      confirmLabel: 'Add and open',
    });
    if (!ok) return;
    r = await api().openVscode(true);
  }
  if (!r.ok) {
    notify(
      'bad',
      r.network ? `Studio does not know whether VS Code opened. ${r.error}` : `VS Code: ${r.error}`,
    );
    return;
  }
  notify('info', 'Opening VS Code.');
}
