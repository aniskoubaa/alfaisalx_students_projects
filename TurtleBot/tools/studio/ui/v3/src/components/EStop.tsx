import { OctagonX } from 'lucide-react';
import { useEffect } from 'react';
import { isEstopKey } from '../logic/estopKeys';
import { isPlacing, useRelocate } from '../map/relocate';
import { triggerEstop } from '../state/actions';
import { useDrive } from '../state/drive';
import { useRuns } from '../state/runs';
import { useTripStore } from '../state/trip';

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

/**
 * Driving, docking, a moving program or a trip started or seen from here. Also while the robot's
 * position is being placed on the map, so that Space stops there whatever has the focus.
 */
function robotMayMove(): boolean {
  const { action, runs } = useRuns.getState();
  const trip = useTripStore.getState();
  return (
    useDrive.getState().phase !== 'off' ||
    action !== null ||
    Object.values(runs).some((r) => r.motion && !r.ended) ||
    trip.mayRun ||
    trip.stopping ||
    isPlacing(useRelocate.getState().phase)
  );
}

/** Listens for the E-stop keys on the whole page. Mounted once. */
export function EStopKeys() {
  useEffect(() => {
    // A Space that stopped must not also press the button that has the focus when it is let go.
    let swallow = false;
    const onKey = (e: KeyboardEvent) => {
      if (!isEstopKey(e, robotMayMove())) return;
      e.preventDefault();
      swallow = e.key === ' ';
      void triggerEstop();
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key !== ' ' || !swallow) return;
      swallow = false;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onUp);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onUp);
    };
  }, []);
  return null;
}
