/**
 * Studio's settings, trusted robots, updates and quitting. Edits are kept while the window is open
 * until they are saved or discarded; only the changed values are sent.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { Settings, UpdateInfo } from '../../../src/api';
import { setupApi } from '../../../src/api/setup';
import type { TrustedEntry } from '../../../src/api/setup-types';
import {
  LIMIT_CAPS,
  buildPatch,
  formFromSettings,
  limitsPatch,
  limitsToText,
} from '../../../src/lib/settingsForm';
import type { LimitsText, SettingsForm } from '../../../src/lib/settingsForm';
import { loadSettings } from './actions';
import { confirm } from './dialogs';
import { applySettings, usePrefs } from './prefs';
import { connected, loadFiles } from './programs';
import { useStore } from './store';
import { useSync } from './sync';

interface Caps {
  linear: number;
  angular: number;
}

interface State {
  edit: Partial<SettingsForm>;
  limEdit: Partial<LimitsText>;
  limSaved: Caps | null;
  caps: Caps;
  limError: string | null;
  saving: boolean;
  saveError: string | null;
  update: UpdateInfo | null;
}

const initial = (): State => ({
  edit: {},
  limEdit: {},
  limSaved: null,
  caps: LIMIT_CAPS,
  limError: null,
  saving: false,
  saveError: null,
  update: null,
});

export const useSettings = create<State>()(initial);

const get = useSettings.getState;
const set = useSettings.setState;
const say = (tone: 'info' | 'bad', text: string) => useStore.getState().notify(tone, text);

export const resetSettings = (): void => set(initial());

/** The saved values, the values on screen, and what differs. */
export function formOf(
  s: Pick<State, 'edit'>,
  p: { settings: Settings; defaults: Record<string, string> },
) {
  const saved = formFromSettings(p.settings, p.defaults);
  const form: SettingsForm = { ...saved, ...s.edit };
  return { saved, form, patch: buildPatch(form, saved, p.defaults) };
}

export const limitsText = (s: Pick<State, 'limEdit' | 'limSaved'>): LimitsText => ({
  ...(s.limSaved ? limitsToText(s.limSaved) : { linear: '', angular: '' }),
  ...s.limEdit,
});

/** Something typed here differs from what is saved. */
export function settingsUnsaved(s: State = get()): boolean {
  return (
    Object.keys(formOf(s, usePrefs.getState()).patch).length > 0 ||
    (s.limSaved !== null && Object.keys(limitsPatch(limitsText(s), s.limSaved)).length > 0)
  );
}

export const editSettings = (patch: Partial<SettingsForm>): void =>
  set((s) => ({ edit: { ...s.edit, ...patch }, saveError: null }));
export const editLimits = (patch: Partial<LimitsText>): void =>
  set((s) => ({ limEdit: { ...s.limEdit, ...patch }, saveError: null }));
export const discardSettings = (): void => set({ edit: {}, limEdit: {}, saveError: null });

export async function loadDrivingLimits(): Promise<void> {
  const r = await setupApi.teleopLimits();
  if (!r.ok) {
    set({ limError: r.error });
    return;
  }
  set({
    limSaved: { linear: r.linear, angular: r.angular },
    caps: { linear: r.max_linear, angular: r.max_angular },
    limError: null,
  });
}

export async function saveAll(): Promise<void> {
  const s = get();
  if (s.saving) return;
  const { patch } = formOf(s, usePrefs.getState());
  const lim = s.limSaved ? limitsPatch(limitsText(s), s.limSaved) : {};
  set({ saving: true, saveError: null });
  try {
    if (Object.keys(patch).length) {
      const r = await api().saveSettings(patch);
      if (!r.ok) {
        set({ saveError: `Not saved, or not confirmed: ${r.error}` });
        return;
      }
      applySettings(r.settings);
      set({ edit: {} });
      if ('local_dir' in patch || 'remote_dir' in patch) {
        useSync.setState({ local: null, robot: null, selected: null });
        if (connected()) void loadFiles();
      }
    }
    if (Object.keys(lim).length) {
      const r = await setupApi.saveTeleopLimits(lim);
      if (!r.ok) {
        set({ saveError: `The driving limits were not confirmed as saved: ${r.error}` });
        return;
      }
      set({
        limSaved: { linear: r.linear, angular: r.angular },
        caps: { linear: r.max_linear, angular: r.max_angular },
        limEdit: {},
      });
    }
    const later = 'window_mode' in patch || 'ui' in patch;
    say(
      'info',
      'Settings saved.' + (later ? ' The way Studio opens changes the next time it starts.' : ''),
    );
  } finally {
    set({ saving: false });
  }
}

/* ---------- trusted robots ---------- */

export const trustedLabel = (t: TrustedEntry): string =>
  t.label || (t.builtin ? 'Built-in key' : 'Unnamed robot');

export async function untrustRobot(t: TrustedEntry): Promise<void> {
  const key = t.key || (t.builtin ? usePrefs.getState().labKey : null);
  const label = trustedLabel(t);
  if (!key) {
    say('bad', 'This entry has no key to remove.');
    return;
  }
  const ok = await confirm({
    title: 'Stop trusting this robot?',
    body: (
      <>
        <p>
          Studio will refuse to connect to <strong>{label}</strong> until you trust it again.
        </p>
        {t.fingerprint ? <p className="mono">{t.fingerprint}</p> : null}
      </>
    ),
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return;
  const r = await setupApi.untrustHostKey(key);
  if (!r.ok) say('bad', `Removing ${label} was not confirmed: ${r.error}`);
  else say('info', `Removed ${label}.`);
  await loadSettings();
}

export async function trustBuiltInAgain(): Promise<void> {
  const r = await api().saveSettings({ builtin_host_key: true });
  if (!r.ok) say('bad', `The built-in key was not confirmed as trusted: ${r.error}`);
  await loadSettings();
}

/** True when the key was added. */
export async function trustPasted(key: string, label: string): Promise<boolean> {
  const k = key.trim();
  const name = label.trim() || 'My robot';
  if (!k) return false;
  const ok = await confirm({
    title: 'Trust this robot key?',
    body: (
      <p className="stale">
        Only do this for a TurtleBot that you own. If the key is wrong, someone else could pose as
        the robot and see everything you send. Compare its fingerprint with the one shown on the
        robot first.
      </p>
    ),
    confirmLabel: 'Trust this key',
    danger: true,
  });
  if (!ok) return false;
  const r = await setupApi.trustHostKey(k, name);
  if (!r.ok) say('bad', `Trusting ${name} was not confirmed: ${r.error}`);
  else say('info', `Trusted ${name}.`);
  await loadSettings();
  return r.ok;
}

/* ---------- updates and quitting ---------- */

export async function loadUpdateStatus(): Promise<void> {
  const r = await api().updateStatus();
  if (r.ok && r.newer) {
    const { ok: _ok, ...info } = r;
    void _ok;
    set({ update: info });
  }
}

export const setUpdate = (update: UpdateInfo): void => set({ update });

export async function dismissUpdate(): Promise<void> {
  const latest = get().update?.latest;
  if (!latest) return;
  const r = await api().saveSettings({ update_dismissed: latest });
  if (r.ok) applySettings(r.settings);
  else say('bad', `That was not saved: ${r.error}`);
}

/** Ask GitHub for the newest version, in words. */
export async function checkForUpdates(): Promise<string> {
  const failed = 'Could not check. Try again later.';
  const r = await api().checkUpdates();
  if (!r.ok || r.result === 'failed') return failed;
  if (r.result === 'latest' || !r.latest || r.newer === false)
    return 'You have the latest version.';
  const { ok: _ok, result: _result, ...info } = r;
  void _ok;
  void _result;
  set({ update: info });
  // A newer one also brings the banner back.
  if (usePrefs.getState().settings.update_dismissed) {
    const s = await api().saveSettings({ update_dismissed: '' });
    if (s.ok) applySettings(s.settings);
  }
  return `Version ${r.latest} is available.`;
}

export async function quitStudio(): Promise<void> {
  const ok = await confirm({
    title: 'Quit Studio?',
    body: (
      <p>
        Studio closes its connection to the robot and stops. Stop any robot program that is running
        first.
      </p>
    ),
    confirmLabel: 'Quit Studio',
    danger: true,
  });
  if (!ok) return;
  const r = await api().quit();
  if (r.ok) useStore.getState().dispatch({ ev: 'quit' });
  else say('bad', `Studio did not confirm that it quit: ${r.error}`);
}
