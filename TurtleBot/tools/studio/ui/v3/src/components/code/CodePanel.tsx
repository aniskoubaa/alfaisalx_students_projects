/** The code screen: the robot's files, the editor, running what was written and its output. */
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { argsPlaceholder } from '../../../../src/lib/requiredArgs';
import { lists } from '../../logic/programs';
import {
  isDirty,
  openFile,
  openVsCode,
  revert,
  runFile,
  runFromList,
  saveFile,
  setArgs,
  setText,
  useEditor,
} from '../../state/editor';
import { usePrefs } from '../../state/prefs';
import { loadFiles, stopRun, useFiles } from '../../state/programs';
import { heardRuns, useRuns } from '../../state/runs';
import { useConnected } from '../programs/ProgramRunner';
import { useRobotFiles } from '../programs/ProgramsPanel';
import { RunPanel } from '../programs/RunPanel';
import { NewProgramForm } from './NewProgramForm';

// CodeMirror is large, so it loads only when this screen opens.
const CodeEditor = lazy(() =>
  import('../../../../src/components/CodeEditor').then((m) => ({ default: m.CodeEditor })),
);

function HowItWorks() {
  return (
    <details>
      <summary>How robot code works</summary>
      <ul className="notes">
        <li>
          A robot program is a small Python file. It runs on the robot, in a folder called{' '}
          <code>~/robot_code</code>.
        </li>
        <li>
          In ROS 2 a program is a <em>node</em>. Nodes talk through <em>topics</em>.
        </li>
        <li>
          <strong>To read a sensor, subscribe to a topic.</strong> <code>/odom</code> is where the
          robot thinks it is, <code>/scan</code> is the lidar, <code>/battery_state</code> is the
          battery, <code>/dock_status</code> says whether it sits on the dock.
        </li>
        <li>
          <strong>To move, publish a speed on </strong>
          <code>/cmd_vel</code>. It is a TwistStamped message: <code>linear.x</code> is metres per
          second forward, <code>angular.z</code> is radians per second turning left. Send it 10 to
          20 times per second.
        </li>
        <li>
          <strong>Always finish by publishing zeros.</strong> Otherwise the robot may keep rolling.
          The templates already do this for you.
        </li>
        <li>The robot cannot drive while docked. Undock it first on the Drive screen.</li>
        <li>
          Safety: the E-stop button always works. In the editor Esc and Space just type, so use the
          button or <strong>Ctrl+Shift+E</strong>.
        </li>
        <li>
          Editor keys: Tab indents, Ctrl+S saves to the robot, Ctrl+F searches, and Ctrl+M lets Tab
          move focus out of the editor.
        </li>
        <li>
          Run a file here with <em>Save and run</em>, or in a terminal on the robot:{' '}
          <code>python3 my_file.py</code>.
        </li>
        <li>
          Start from <em>New program</em>. Each template has the safety parts built in: speed
          limits, a time limit, and stopping for obstacles.
        </li>
      </ul>
    </details>
  );
}

export function CodePanel() {
  useRobotFiles();
  const connected = useConnected();
  const link = useRuns((s) => s.epoch);
  const { files, error, loading, desc } = useFiles();
  const catalog = usePrefs((s) => s.catalog);
  const { name, text, orig, status, busy, args, ran, problem, link: fileLink } = useEditor();
  const starting = useRuns((s) => s.starting);
  const runs = useRuns((s) => s.runs);
  const [adding, setAdding] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const target = () => panel.current;

  const dirty = isDirty({ name, orig, text });
  const stale = name !== null && (!connected || fileLink !== link);
  const heard = useMemo(() => heardRuns(runs), [runs]);
  const outName = ran ?? name;
  const output = heard.filter((r) => r.name === outName);
  const alive = output.filter((r) => !r.ended);
  const shown = alive.length ? alive : output.slice(0, 1);
  const running = heard.filter((r) => r.name === name && !r.ended);
  const off = !name || !connected || busy !== null || starting !== null;
  const entry = name ? catalog?.[name] : undefined;

  // A new connection: a file with no changes is read again, so that the editor shows what is there.
  const readFor = useRef(-1);
  useEffect(() => {
    if (connected && name && !dirty && !busy && fileLink !== link && readFor.current !== link) {
      readFor.current = link;
      void openFile(name, true);
    }
  }, [connected, name, dirty, busy, fileLink, link]);

  return (
    <div className="code-view">
      <HowItWorks />
      {!connected ? (
        <p>
          <a href="#/robot">Connect to the robot</a> to open and edit its programs.
        </p>
      ) : null}
      <div className="code-cols">
        <section className="file-col" aria-label="Files">
          <div className="actions">
            <button
              type="button"
              className="btn primary"
              disabled={!connected || adding}
              onClick={() => setAdding(true)}
            >
              New program
            </button>
            <button
              type="button"
              className="btn"
              disabled={!connected || loading}
              onClick={() => void loadFiles()}
            >
              Refresh the list
            </button>
          </div>
          {adding && connected ? <NewProgramForm onDone={() => setAdding(false)} /> : null}
          {connected && error ? (
            <p className="stale" role="alert">
              The files could not be listed. {error}
            </p>
          ) : null}
          {!connected ? null : files === null ? (
            <p className="muted">{loading ? 'Asking the robot...' : 'Not known.'}</p>
          ) : files.length === 0 ? (
            <p className="muted">No .py or .sh files yet. Press New program.</p>
          ) : (
            <ul className="file-list" aria-label="Files on the robot">
              {files.map((f) => (
                <li key={f.name}>
                  <button
                    type="button"
                    className="program mono"
                    aria-current={f.name === name ? 'true' : undefined}
                    disabled={busy !== null}
                    onClick={() => void openFile(f.name)}
                  >
                    {f.name}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Run ${f.name}`}
                    disabled={
                      busy !== null || starting !== null || catalog?.[f.name]?.category === 'helper'
                    }
                    onClick={() => void runFromList(f.name, target)}
                  >
                    Run
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="editor-col" aria-label="Editor">
          <p className="editor-head">
            <strong className="mono">{name ?? 'No file open'}</strong>
            {dirty ? <span className="tone-warn">Unsaved changes</span> : null}
            <span className="muted" role="status">
              {stale ? '' : status}
            </span>
          </p>
          {stale ? (
            <p className="stale">
              {connected
                ? 'This text was read over an earlier connection. Studio does not know whether the robot still has it. Saving asks if its copy differs, and creates the file if it is gone.'
                : 'Not connected: Studio does not know what the robot has now.'}
            </p>
          ) : null}
          <div className="editor-box">
            <Suspense fallback={<p className="muted">Loading the editor.</p>}>
              <CodeEditor
                key={name ?? ''}
                value={text}
                onChange={setText}
                onSave={() => void saveFile()}
                disabled={!name || busy === 'opening'}
                label={name ? `Code of ${name}` : 'Code editor'}
                emptyText="Pick a file in the list, or choose New program."
              />
            </Suspense>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn primary"
              disabled={!name || !connected || busy !== null}
              title="Save to the robot (Ctrl+S)"
              onClick={() => void saveFile()}
            >
              Save to robot
            </button>
            <button
              type="button"
              className="btn"
              disabled={off}
              onClick={() =>
                name && void runFile(name, { save: true, dryRun: false, panel: target })
              }
            >
              Save and run
            </button>
            {lists(entry, '--dry-run') ? (
              <button
                type="button"
                className="btn"
                disabled={off}
                onClick={() =>
                  name && void runFile(name, { save: true, dryRun: true, panel: target })
                }
              >
                Save and dry run
              </button>
            ) : null}
            <button
              type="button"
              className="btn danger"
              disabled={running.length === 0}
              onClick={() => running.forEach((r) => void stopRun(r.id))}
            >
              Stop
            </button>
            <button type="button" className="btn" disabled={!dirty} onClick={() => void revert()}>
              Revert
            </button>
            <button type="button" className="btn" onClick={() => void openVsCode()}>
              Open in VS Code
            </button>
          </div>
          <div className="field">
            <label htmlFor="editor-args">Arguments for Save and run</label>
            <input
              id="editor-args"
              className="mono"
              disabled={!name}
              placeholder={name ? argsPlaceholder(entry, desc[name]) : 'Optional'}
              value={name ? (args[name] ?? '') : ''}
              onChange={(e) => name && setArgs(name, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.repeat && name && !off) {
                  e.preventDefault();
                  void runFile(name, { save: true, dryRun: false, panel: target });
                }
              }}
            />
            <span className="why">
              Leave it empty if the program needs nothing. Press Enter to save and run.
            </span>
          </div>
          {problem ? (
            <p className="stale" role="alert">
              {problem}
            </p>
          ) : null}
          {/* The focus lands here after a confirmed start: not a button, so Space stops the robot. */}
          <div className="run-panel" ref={panel} tabIndex={-1} role="region" aria-label="Output">
            <h3>
              Output
              {outName ? <span className="muted mono"> {outName}</span> : null}
            </h3>
            {starting !== null && starting === outName ? (
              <p role="status">Checking the robot and starting...</p>
            ) : null}
            {shown.length ? (
              shown.map((r) => <RunPanel key={r.id} run={r} />)
            ) : (
              <p className="muted">Output appears here when you run the program.</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
