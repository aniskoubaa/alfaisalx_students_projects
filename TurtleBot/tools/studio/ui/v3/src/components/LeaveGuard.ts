/**
 * Unsaved changes. Leaving the code or menu screen asks first, and so does closing or reloading the
 * window. The text is kept while the window is open either way.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { taskFromHash, viewFromHash } from '../logic/tasks';
import { confirm } from '../state/dialogs';
import { isDirty, useEditor } from '../state/editor';
import { menuUnsaved, useMenuDoc } from '../state/menu';
import { usePrefs } from '../state/prefs';
import { settingsUnsaved, useSettings } from '../state/settings';

function subscribeHash(cb: () => void): () => void {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}

const screenOf = (hash: string): string => taskFromHash(hash) + '/' + viewFromHash(hash);

/** What would be lost by leaving for good, in words, or null. */
function unsavedOn(screen: string): string | null {
  const editor = useEditor.getState();
  if (screen === 'code/edit' && isDirty(editor)) return `Your changes in ${editor.name}`;
  if (screen === 'robot/menu' && menuUnsaved(useMenuDoc.getState())) return 'Your menu changes';
  if (screen === 'robot/settings' && settingsUnsaved()) return 'Your settings changes';
  return null;
}

/** The address to show: the old one while the question is open or after "no". */
export function useGuardedHash(): string {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);
  const [held, setHeld] = useState(hash);
  /** Takes back the open question. */
  const asking = useRef<AbortController | null>(null);
  const what = screenOf(hash) === screenOf(held) ? null : unsavedOn(screenOf(held));
  const blocked = what !== null;
  if (!blocked && held !== hash) setHeld(hash);

  useEffect(() => {
    if (!blocked) {
      // Back on the screen with the changes, for example by the browser's Back.
      asking.current?.abort();
      asking.current = null;
      return;
    }
    if (asking.current) return;
    const question = new AbortController();
    asking.current = question;
    void confirm({
      title: 'Leave without saving?',
      body: `${what} are not saved on the robot. Studio keeps them while this window is open.`,
      confirmLabel: 'Leave',
      signal: question.signal,
    }).then((ok) => {
      if (question.signal.aborted) return;
      asking.current = null;
      if (ok) setHeld(window.location.hash);
      else window.location.hash = held;
    });
  }, [blocked, what, held]);

  return blocked ? held : hash;
}

/** The browser asks before the window is closed or reloaded. */
export function useCloseGuard(): void {
  const editor = useEditor(isDirty);
  const menu = useMenuDoc(menuUnsaved);
  usePrefs((s) => s.settings);
  const settings = useSettings(settingsUnsaved);
  const dirty = editor || menu || settings;
  useEffect(() => {
    if (!dirty) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
}
