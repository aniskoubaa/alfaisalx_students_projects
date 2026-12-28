/** One run: how it stands in one sentence, Stop, and the full output underneath. */
import { useEffect, useRef } from 'react';
import { runResult } from '../../logic/runResult';
import { stopRun } from '../../state/programs';
import type { Run } from '../../state/runs';

export function RunPanel({ run }: { run: Run }) {
  const result = runResult(run);
  const out = useRef<HTMLPreElement>(null);

  // Keep the newest line in view.
  useEffect(() => {
    if (out.current) out.current.scrollTop = out.current.scrollHeight;
  }, [run.lines]);

  return (
    <div className="run">
      <p role="status" className={'run-state' + (result ? ' tone-' + result.tone : '')}>
        {result ? result.text : run.dryRun ? 'Running (dry run).' : 'Running.'}
      </p>
      {run.ended ? null : (
        <button
          type="button"
          className="btn danger"
          aria-label={`Stop ${run.name}`}
          onClick={() => void stopRun(run.id)}
        >
          Stop
        </button>
      )}
      {run.own ? null : (
        <p className="muted">
          Not started from this page: earlier output may be missing. The full output is in the log
          on the robot.
        </p>
      )}
      {run.cut ? <p className="muted">Only the newest lines are shown.</p> : null}
      <pre className="output" tabIndex={0} aria-label={`Full output of ${run.name}`} ref={out}>
        {run.lines.join('\n') || 'No output yet.'}
      </pre>
    </div>
  );
}
