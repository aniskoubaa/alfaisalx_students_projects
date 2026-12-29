/** Dock and undock, with the same checks as every motion. */
import { useState } from 'react';
import { dock, dockedNow, undock } from '../../state/programs';
import type { Outcome } from '../../state/programs';
import { useRuns } from '../../state/runs';

/** `panel` gets the focus after a confirmed start: not a button, so Space stops the robot. */
export function DockControls({ panel }: { panel: () => HTMLElement | null }) {
  const action = useRuns((s) => s.action);
  const starting = useRuns((s) => s.starting);
  const [refused, setRefused] = useState<string | null>(null);
  const docked = dockedNow();
  const run = async (job: (p: () => HTMLElement | null) => Promise<Outcome>) => {
    setRefused(null);
    const r = await job(panel);
    if (!r.ok) setRefused(r.error);
  };
  return (
    <>
      <h3>Dock</h3>
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={docked !== true || action !== null || starting !== null}
          onClick={() => void run(undock)}
        >
          Undock
        </button>
        <button
          type="button"
          className="btn"
          disabled={docked !== false || action !== null || starting !== null}
          onClick={() => void run(dock)}
        >
          Dock
        </button>
      </div>
      {refused ? (
        <p className="stale" role="alert">
          {refused}
        </p>
      ) : null}
      <p className="muted" role="status">
        {action === 'dock' || action === 'undock'
          ? `The robot is ${action}ing. Space, Escape or E-stop stops it.`
          : docked === undefined
            ? 'Dock state: unknown.'
            : docked
              ? 'The robot is on the dock.'
              : 'The robot is off the dock.'}
      </p>
    </>
  );
}
