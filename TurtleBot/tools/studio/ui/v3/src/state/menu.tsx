/**
 * The robot's front-panel menu: the robot's file, the menu being edited, and the entry form. The
 * rules of the file are the pure model of the current interface; the robot's own checker decides.
 * Changes survive leaving the screen and a lost connection; what the robot said does not.
 */
import { create } from 'zustand';
import type { MenuCheck, MenuGetAnswer } from '../../../src/api';
import { checkMenu, getMenu, putMenu } from '../../../src/features/menu/api';
import { docFromCheck, emptyDoc, toYaml } from '../../../src/features/menu/model';
import type { MenuDoc, OwnEntry } from '../../../src/features/menu/model';
import { confirm } from './dialogs';
import { watch } from './programs';
import { useRuns } from './runs';
import { useStore } from './store';

export interface EntryForm {
  /** -1 for a new entry. */
  index: number;
  initial: OwnEntry;
  draft: OwnEntry;
  /** Arguments, one per line, and the time limit as typed. */
  args: string;
  timeout: string;
}

interface Menu {
  /** null until the robot has answered. */
  robot: MenuGetAnswer | null;
  /** The connection that answer came over. */
  link: number;
  error: string | null;
  doc: MenuDoc;
  /** The generated text of the menu as read; the screen is "changed" when the document differs. */
  baseText: string;
  /** The robot's file is there but invalid, and the standard menu was not chosen yet. */
  blocked: boolean;
  lastCheck: { text: string; check: MenuCheck; link: number } | null;
  checkError: string | null;
  checking: boolean;
  saving: boolean;
  saveError: string | null;
  /** The robot's file is not what it was when the changes here were begun. */
  moved: boolean;
  form: EntryForm | null;
}

const initial = (): Menu => ({
  robot: null,
  link: 0,
  error: null,
  doc: emptyDoc(),
  baseText: toYaml(emptyDoc()),
  blocked: false,
  lastCheck: null,
  checkError: null,
  checking: false,
  saving: false,
  saveError: null,
  moved: false,
  form: null,
});

export const useMenuDoc = create<Menu>()(initial);

const get = useMenuDoc.getState;
const set = useMenuDoc.setState;
const epoch = () => useRuns.getState().epoch;

let asks = 0;

export function resetMenu(): void {
  asks++;
  set(initial());
}

export const menuChanged = (s: Pick<Menu, 'doc' | 'baseText'>): boolean =>
  toYaml(s.doc) !== s.baseText;

export const formChanged = (f: EntryForm | null): boolean =>
  !!f &&
  (JSON.stringify(f.draft) !== JSON.stringify(f.initial) ||
    f.args !== f.initial.args.join('\n') ||
    f.timeout !== String(f.initial.timeout));

/** Something here would be lost with the window. */
export const menuUnsaved = (s: Pick<Menu, 'doc' | 'baseText' | 'form'>): boolean =>
  menuChanged(s) || formChanged(s.form);

/** The robot's last check when it describes exactly this document, over this connection. */
export function currentCheck(s: Pick<Menu, 'lastCheck' | 'doc'>): MenuCheck | null {
  const c = s.lastCheck;
  return c && c.link === epoch() && c.text === toYaml(s.doc) ? c.check : null;
}

export const setDoc = (doc: MenuDoc): void => set({ doc, saveError: null });
/** The robot's file is still the invalid one, so the standard menu counts as a change until saved. */
export const startStandard = (): void =>
  set({ blocked: false, doc: emptyDoc(), baseText: '', lastCheck: null, checkError: null });

export const openForm = (index: number, entry: OwnEntry): void =>
  set({
    form: {
      index,
      initial: entry,
      draft: entry,
      args: entry.args.join('\n'),
      timeout: String(entry.timeout),
    },
  });
export const patchForm = (patch: Partial<EntryForm>): void =>
  set((s) => (s.form ? { form: { ...s.form, ...patch } } : {}));
export const closeForm = (): void => set({ form: null });

const stateOf = (r: MenuGetAnswer) => {
  const good = r.check !== null && r.check.ok;
  return { good, doc: good && r.check ? docFromCheck(r.check) : emptyDoc() };
};

/** Read the robot's menu. It replaces what is being edited. */
export async function loadMenu(): Promise<void> {
  const asked = ++asks;
  const link = epoch();
  const r = await getMenu();
  if (asked !== asks || link !== epoch()) return;
  if (!r.ok) {
    set({ robot: null, link, error: r.error });
    return;
  }
  const { good, doc } = stateOf(r);
  const text = toYaml(doc);
  set({
    robot: r,
    link,
    error: null,
    doc,
    baseText: text,
    blocked: r.exists && !good,
    lastCheck: good && r.check ? { text, check: r.check, link } : null,
    checkError: null,
    saveError: null,
    moved: false,
    form: null,
  });
}

/** After a new connection with changes on the screen: read the robot's state, keep the changes. */
async function rereadKeepingChanges(): Promise<void> {
  const asked = ++asks;
  const link = epoch();
  const was = get().robot?.text;
  const r = await getMenu();
  if (asked !== asks || link !== epoch()) return;
  if (!r.ok) {
    set({ error: r.error, lastCheck: null });
    return;
  }
  set({ robot: r, link, error: null, lastCheck: null, checkError: null });
  // A save that got no answer may have arrived after all. Otherwise its warning stays.
  if (r.text === toYaml(get().doc)) set({ baseText: r.text, moved: false, saveError: null });
  else set({ moved: get().moved || r.text !== was });
}

/** When the screen opens and when the connection comes back. */
export async function syncMenu(): Promise<void> {
  const s = get();
  if (s.saving) return;
  if (!menuUnsaved(s)) await loadMenu();
  else if (s.link !== epoch() || !s.robot) await rereadKeepingChanges();
}

export async function checkWithRobot(): Promise<void> {
  const text = toYaml(get().doc);
  const link = epoch();
  set({ checking: true, checkError: null });
  const r = await checkMenu(text);
  if (r.ok) set({ lastCheck: { text, check: r.check, link }, checking: false });
  else set({ checkError: r.error, checking: false });
}

export const SAVE_TEXT =
  'The robot keeps the old file as menu.yaml.bak and shows the new menu the next time it returns to the top menu. Nothing moves now.';

export async function saveMenu(): Promise<void> {
  const s = get();
  if (s.saving || !s.robot) return;
  const text = toYaml(s.doc);
  const changed = watch();
  const ok = await confirm({
    title: 'Save the menu to the robot?',
    body: (
      <>
        <p>{SAVE_TEXT}</p>
        {s.moved ? (
          <p className="tone-warn">
            The menu on the robot changed since you read it. Saving replaces it.
          </p>
        ) : null}
      </>
    ),
    confirmLabel: 'Save to the robot',
  });
  if (!ok) return;
  const why = changed();
  if (why) {
    set({ saveError: why });
    return;
  }
  set({ saving: true, saveError: null });
  const done = async () => {
    set({ baseText: text, moved: false, form: null });
    await loadMenu();
    useStore.getState().notify('info', 'The menu is saved on the robot.');
  };
  try {
    const r = await putMenu(text);
    if (r.ok) {
      await done();
      return;
    }
    const back = await getMenu();
    if (back.ok && back.text === text) {
      await done();
      return;
    }
    const error = back.ok
      ? `The menu was not confirmed as saved. ${r.error}`
      : `Studio does not know whether the robot saved the menu. Reload from the robot to see. ${r.error}`;
    set({ saveError: error });
    useStore.getState().note('bad', error);
  } finally {
    set({ saving: false });
  }
}

export async function reloadMenu(): Promise<void> {
  if (menuUnsaved(get())) {
    const ok = await confirm({
      title: 'Drop your changes?',
      body: (
        <p>
          Reloading brings back the menu that is on the robot and discards what you changed here.
        </p>
      ),
      confirmLabel: 'Reload',
      danger: true,
    });
    if (!ok) return;
  }
  await loadMenu();
}
