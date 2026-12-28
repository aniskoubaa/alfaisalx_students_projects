/** Studio's settings that decide what may run, and the program list that ships with Studio. */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { CatalogEntry, CatalogTemplate, Settings } from '../../../src/api';
import { useStore } from './store';

interface State {
  /** null until Studio's settings have been read: unknown is not "off". */
  beginner: boolean | null;
  remoteDir: string;
  /** The folder on this computer for copying files, or ''. */
  localDir: string;
  motionFiles: string[];
  catalog: Record<string, CatalogEntry> | null;
  templates: CatalogTemplate[];
}

const initial = (): State => ({
  beginner: null,
  remoteDir: '',
  localDir: '',
  motionFiles: [],
  catalog: null,
  templates: [],
});

export const usePrefs = create<State>()(initial);

export const resetPrefs = (): void => usePrefs.setState(initial());

export function applySettings(s: Settings): void {
  usePrefs.setState({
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
