import { OctagonX } from 'lucide-react';
import { useEffect } from 'react';
import { isEstopKey } from '../logic/estopKeys';
import { triggerEstop } from '../state/actions';

/** Always in the top right corner. Escape, Space and Ctrl+Shift+E do the same. */
export function EStopButton() {
  return (
    <button
      type="button"
      className="estop"
      onClick={() => void triggerEstop()}
      aria-label="E-stop: emergency stop. Shortcut: Escape or Space, or Control Shift E anywhere."
      title="Emergency stop. Esc or Space; Ctrl+Shift+E also works while typing."
    >
      <OctagonX size={24} aria-hidden="true" />
      <span className="estop-text">
        <span className="estop-label">E-stop</span>
        <span className="estop-hint">Esc or Space</span>
      </span>
    </button>
  );
}

/** Listens for the E-stop keys on the whole page. Mounted once. */
export function EStopKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isEstopKey(e)) return;
      e.preventDefault();
      void triggerEstop();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return null;
}
