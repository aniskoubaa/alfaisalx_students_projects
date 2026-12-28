/** Programs and code: what is on the robot, a form for each, and what is running. */
import { useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { hiddenInBeginner, movingKind } from '../../logic/programs';
import type { Moving } from '../../logic/programs';
import { usePrefs } from '../../state/prefs';
import { loadFiles, stopAllRuns, stopRun, useFiles } from '../../state/programs';
import { heardRuns, useRuns } from '../../state/runs';
import { ProgramRunner, useConnected } from './ProgramRunner';
import { RunPanel } from './RunPanel';

const KIND_WORDS: Record<Moving, string> = {
  moves: 'moves the robot',
  code: 'may move the robot',
  unknown: 'unknown: treated as moving',
  still: 'does not move',
};

/** The files are listed again for every connection. */
export function useRobotFiles(): void {
  const connected = useConnected();
  useEffect(() => {
    if (connected) void loadFiles();
  }, [connected]);
}

/** The open program sits under its button; a long list must not leave it off the screen. */
function Open({ name, children }: { name: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  // A block body: newer browsers return a value here, which React would take for a clean-up.
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [name]);
  return (
    <section ref={ref} className="program-open" aria-label={name}>
      {children}
    </section>
  );
}

export function ProgramsPanel() {
  useRobotFiles();
  const connected = useConnected();
  const { files, desc, error, loading, selected } = useFiles();
  const catalog = usePrefs((s) => s.catalog);
  const motionFiles = usePrefs((s) => s.motionFiles);
  const beginner = usePrefs((s) => s.beginner) === true;
  const runs = useRuns((s) => s.runs);
  const heard = useMemo(() => heardRuns(runs), [runs]);
  const running = heard.filter((r) => !r.ended);

  const programs = (files ?? [])
    .filter((f) => catalog?.[f.name]?.category !== 'helper')
    .map((f) => {
      const entry = catalog?.[f.name];
      const kind = movingKind(f.name, entry, desc[f.name], motionFiles);
      return { name: f.name, entry, kind, hidden: beginner && hiddenInBeginner(entry, kind) };
    });
  const shown = programs.filter((p) => !p.hidden);
  const advanced = programs.filter((p) => p.hidden && p.entry).length;
  const own = programs.filter((p) => p.hidden && !p.entry).length;
  // A run whose program is not in the list, for example one hidden by beginner mode.
  const otherRun = shown.some((p) => p.name === selected)
    ? undefined
    : heard.find((r) => r.name === selected);

  if (!connected) {
    return (
      <p>
        <a href="#/robot">Connect to the robot</a> to see its programs.
      </p>
    );
  }
  return (
    <>
      <div className="actions">
        <button type="button" className="btn danger" onClick={() => void stopAllRuns()}>
          Stop all programs
        </button>
        <button type="button" className="btn" disabled={loading} onClick={() => void loadFiles()}>
          Refresh the list
        </button>
      </div>
      {running.length ? (
        <>
          <h3>Running now</h3>
          <ul className="pick" aria-label="Running now">
            {running.map((r) => (
              <li key={r.id}>
                <span>
                  {r.name} <span className="muted">{r.motion ? 'moves the robot' : ''}</span>
                </span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => useFiles.setState({ selected: r.name })}
                >
                  Show {r.name}
                </button>
                <button type="button" className="btn danger" onClick={() => void stopRun(r.id)}>
                  Stop {r.name} now
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {error ? (
        <p className="stale" role="alert">
          The programs could not be listed. {error}
        </p>
      ) : null}
      {beginner ? (
        <p className="muted" data-testid="hidden-count">
          Beginner mode is on (switch it in <a href="#/learn">Learn</a>). Hidden: {advanced}{' '}
          advanced program(s), and {own} of your own that move or cannot be checked.
        </p>
      ) : null}
      {otherRun ? (
        <Open name={otherRun.name}>
          <h3>{otherRun.name}</h3>
          <RunPanel run={otherRun} />
        </Open>
      ) : null}
      <h3>On the robot</h3>
      {files === null ? (
        <p className="muted">{loading ? 'Asking the robot...' : 'Not known.'}</p>
      ) : shown.length === 0 ? (
        <p className="muted">No programs to show.</p>
      ) : (
        <ul className="programs" aria-label="Programs on the robot">
          {shown.map((p) => (
            <li key={p.name}>
              <button
                type="button"
                className="program"
                aria-pressed={p.name === selected}
                onClick={() => useFiles.setState({ selected: p.name })}
              >
                <span>{p.entry?.title ?? p.name}</span>
                <span className="why">
                  {p.name}, {KIND_WORDS[p.kind]}
                </span>
              </button>
              {p.name === selected ? (
                <Open name={p.name}>
                  {p.entry?.summary ? <p>{p.entry.summary}</p> : null}
                  <ProgramRunner key={p.name} name={p.name} />
                </Open>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
