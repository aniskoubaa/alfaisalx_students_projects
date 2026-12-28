import { useEffect } from 'react';

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  target: EventTarget | null;
}

const TYPING =
  'input:not([type=checkbox]):not([type=radio]):not([type=range]),textarea,[contenteditable="true"],[contenteditable=""]';
const ACTIVATES_ON_SPACE =
  'button,a,summary,select,input:not([type=range]),[role=tab],[role=menuitem],[role=option],[role=radio],[role=checkbox],[role=switch],[role=button]';

/**
 * Should this key press fire the E-STOP?
 * Ctrl+Shift+E works everywhere, also inside the code editor. Esc and Space work
 * everywhere except while typing, and Space is left alone on things it activates.
 */
export function isEstopKey(e: KeyLike): boolean {
  if (e.repeat) return false;
  if (e.ctrlKey && e.shiftKey && (e.key === 'E' || e.key === 'e')) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const t = e.target instanceof Element ? e.target : null;
  if (t?.closest(TYPING)) return false;
  if (e.key === 'Escape') return true;
  const control = t?.closest(ACTIVATES_ON_SPACE);
  // A greyed-out control does nothing with Space, and a button that greys out when clicked keeps the focus for a
  // moment: Space must still stop then.
  if (e.key === ' ' && (!control || control.matches(':disabled,[aria-disabled="true"]'))) return true;
  return false;
}

/** Listen for the E-STOP keys on the whole page. */
export function useEstopKeys(fire: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isEstopKey(e)) return;
      e.preventDefault();
      fire();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [fire]);
}
