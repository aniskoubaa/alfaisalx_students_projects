/** A program's form, its Run buttons and its output. Used on the Programs screen and in lessons. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CANNOT_DRAW, ghostOf } from '../../logic/ghost';
import { buildArgs, extraArgs, lists } from '../../logic/programs';
import type { Values } from '../../logic/programs';
import { useGhost } from '../../state/ghost';
import { usePrefs } from '../../state/prefs';
import { runProgram } from '../../state/programs';
import { heardRuns, useRuns } from '../../state/runs';
import { useStore } from '../../state/store';
import { ProgramForm } from './ProgramForm';
import { RunPanel } from './RunPanel';

export function useConnected(): boolean {
  return useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
}

export function ProgramRunner({ name }: { name: string }) {
  const entry = usePrefs((s) => s.catalog?.[name]);
  const beginner = usePrefs((s) => s.beginner) === true;
  const connected = useConnected();
  const starting = useRuns((s) => s.starting);
  const runs = useRuns((s) => s.runs);
  const run = useMemo(() => heardRuns(runs).find((r) => r.name === name), [runs, name]);
  const [values, setValues] = useState<Values>({});
  const [extra, setExtra] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  // Ghost drive: the path of what the form would send, while the form is open.
  const ghost = useMemo(() => {
    if (!entry) return null;
    const built = buildArgs(entry, values, beginner);
    return Object.keys(built.errors).length ? null : ghostOf(name, built.args);
  }, [name, entry, values, beginner]);
  useEffect(() => {
    if (!ghost) return;
    useGhost.setState({ ghost });
    return () => {
      if (useGhost.getState().ghost === ghost) useGhost.setState({ ghost: null });
    };
  }, [ghost]);

  const start = async (dryRun: boolean) => {
    const built = entry
      ? buildArgs(entry, values, beginner)
      : { args: extraArgs(extra), errors: {} };
    setErrors(built.errors);
    setProblem(null);
    if (Object.keys(built.errors).length) return;
    const r = await runProgram({ name, args: built.args, dryRun, panel: () => panel.current });
    if (!r.ok) setProblem(r.error);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void start(false);
  };
  const off = !connected || starting !== null;

  return (
    <div className="runner">
      <form onSubmit={submit} noValidate>
        {entry ? (
          <ProgramForm
            name={name}
            entry={entry}
            values={values}
            errors={errors}
            beginner={beginner}
            onChange={(arg, value) => setValues((v) => ({ ...v, [arg]: value }))}
          />
        ) : (
          <div className="field">
            <label htmlFor={name + '-extra'}>Extra arguments, one per line</label>
            <textarea
              id={name + '-extra'}
              rows={3}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
            />
            <span className="why">Leave empty unless the program asks for something.</span>
          </div>
        )}
        {ghost ? (
          <p className="muted">
            {ghost.points.length > 1
              ? 'The dotted line on the map is an approximate path from where the robot is drawn.'
              : 'It turns on the spot: the dotted ring on the map marks the robot (approximate).'}{' '}
            The real robot drifts, and nothing here looks for obstacles.
            {ghost.refusal ? <strong> {ghost.refusal}</strong> : null}
          </p>
        ) : entry && CANNOT_DRAW[name] ? (
          <p className="muted">No path is drawn for this program: {CANNOT_DRAW[name]}.</p>
        ) : null}
        <div className="actions">
          {lists(entry, '--dry-run') ? (
            <button type="button" className="btn" disabled={off} onClick={() => void start(true)}>
              Dry run first
            </button>
          ) : null}
          <button type="submit" className="btn primary" disabled={off}>
            Run
          </button>
        </div>
      </form>
      {problem ? (
        <p className="stale" role="alert">
          {problem}
        </p>
      ) : null}
      {/* The focus lands here after a confirmed start: not a button, so Space stops the robot. */}
      <div
        className="run-panel"
        ref={panel}
        tabIndex={-1}
        role="region"
        aria-label={`Run of ${name}`}
      >
        {starting === name ? <p role="status">Checking the robot and starting...</p> : null}
        {run ? <RunPanel run={run} /> : <p className="muted">No run to show.</p>}
      </div>
    </div>
  );
}
