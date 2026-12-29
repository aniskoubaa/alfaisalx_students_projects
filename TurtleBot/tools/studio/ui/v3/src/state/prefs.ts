/** Studio's settings that decide what may run, and the program list that ships with Studio. */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { CatalogEntry, CatalogTemplate, Settings, SettingsAnswer } from '../../../src/api';
import { defaultFor } from '../../../src/lib/settingsForm';
import type { TextKey } from '../../../src/lib/settingsForm';
import { useStore } from './store';

interface State {
  /** null until Studio's settings have been read: unknown is not "off". */
  beginner: boolean | null;
  remoteDir: string;
  /** The folder on this computer for copying files, or ''. */
  localDir: string;
  motionFiles: string[];
  /** Everything Studio has saved, and what an empty value means. */
  settings: Settings;
  defaults: Record<string, string>;
  trusted: NonNullable<SettingsAnswer['trusted']>;
  labKey: string | null;
  /** What is typed in the robot address box. */
  hostBox: string;
  catalog: Record<string, CatalogEntry> | null;
  templates: CatalogTemplate[];
}

const initial = (): State => ({
  beginner: null,
  remoteDir: '',
  localDir: '',
  motionFiles: [],
  settings: {},
  defaults: {},
  trusted: [],
  labKey: null,
  hostBox: '',
  catalog: null,
  templates: [],
});

export const usePrefs = create<State>()(initial);

export const resetPrefs = (): void => usePrefs.setState(initial());

/** A robot name or address from the settings, else Studio's default. */
export function nameOf(
  s: Pick<State, 'settings' | 'defaults'>,
  key: TextKey | 'robot_user',
): string {
  const v = s.settings[key];
  return typeof v === 'string' && v ? v : defaultFor(s.defaults, key);
}

/** The rest of a settings answer: defaults and trusted robots. */
export function applyAnswer(a: SettingsAnswer): void {
  applySettings(a.settings);
  usePrefs.setState((s) => ({
    defaults: a.defaults ?? s.defaults,
    trusted: a.trusted ?? s.trusted,
    labKey: a.lab_host_key === undefined ? s.labKey : a.lab_host_key,
  }));
}

export function applySettings(s: Settings): void {
  usePrefs.setState({
    settings: s,
    beginner: s.beginner === true,
    remoteDir: s.remote_dir || '',
    localDir: s.local_dir || '',
    motionFiles: s.motion_files ?? [],
  });
}

export async function loadCatalog(): Promise<State['catalog']> {
  const known = usePrefs.getState().catalog;
  if (known) return known;
  const r = await api().catalog();
  if (!r.ok) return null;
  usePrefs.setState({ catalog: r.programs, templates: r.templates ?? [] });
  return r.programs;
}

/**
 * On: at once, saved as well. Off: only when Studio has saved it, so a failure never leaves this
 * window looser than the setting.
 */
export async function setBeginner(on: boolean): Promise<void> {
  if (on) usePrefs.setState({ beginner: true });
  const r = await api().saveSettings({ beginner: on });
  if (r.ok) {
    applySettings(r.settings);
    return;
  }
  useStore
    .getState()
    .notify(
      'bad',
      on
        ? `Beginner mode is on in this window, but Studio could not save it: ${r.error}`
        : `Beginner mode stays on: Studio could not save the change. ${r.error}`,
    );
}
