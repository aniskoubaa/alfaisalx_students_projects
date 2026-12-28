/** Copying files between this computer and the robot, with the two folders side by side. */
import { useEffect, useMemo, useRef } from 'react';
import type { FormEvent } from 'react';
import { compareFiles, countByStatus, isRunnable } from '../../../../src/lib/files';
import type { CompareStatus } from '../../../../src/lib/files';
import { fmtSize } from '../../../../src/lib/format';
import { loadSettings } from '../../state/actions';
import { usePrefs } from '../../state/prefs';
import { useRuns } from '../../state/runs';
import {
  applyFolders,
  browseFolder,
  compare,
  localDir,
  runSync,
  setFolder,
  syncAndRun,
  useSync,
} from '../../state/sync';
import type { Transfer } from '../../state/sync';
import { useConnected } from '../programs/ProgramRunner';
import { useRobotFiles } from '../programs/ProgramsPanel';
import { RunPanel } from '../programs/RunPanel';

const STATUS: Record<CompareStatus, { word: string; tone: string }> = {
  same: { word: 'Same', tone: 'tone-ok' },
  changed: { word: 'Changed', tone: 'tone-warn' },
  new: { word: 'New (only here)', tone: 'tone-warn' },
  'robot only': { word: 'Robot only', tone: 'muted' },
};

function TransferResult({ t, earlier }: { t: Transfer; earlier: boolean }) {
  const preview = t.state === 'preview';
  return (
    <section className="sheet" aria-label="Last transfer">
      <h3>Last transfer</h3>
      {earlier ? <p className="muted">This was over an earlier connection.</p> : null}
      {t.state === 'running' ? (
        <p role="status" className="tone-warn">
          Working...
        </p>
      ) : t.state === 'error' ? (
        <p role="alert" className="stale">
          Something went wrong. {t.error}
        </p>
      ) : (
        <>
          <p role="status" className="tone-ok">
            {preview ? 'Preview, nothing changed' : 'Done'}
          </p>
          <p>
            {preview ? 'Would transfer' : t.direction === 'down' ? 'Downloaded' : 'Uploaded'}:{' '}
            <strong>{t.up.length}</strong> file{t.up.length === 1 ? '' : 's'}. Skipped because they
            are the same: <strong>{t.skipped}</strong>
            {t.del.length ? (
              <>
                . {preview ? 'Would delete' : 'Deleted'}: <strong>{t.del.length}</strong>
              </>
            ) : null}
            .
          </p>
          {t.up.length ? <pre className="output">{t.up.join('\n')}</pre> : null}
          {t.del.length ? (
            <pre className="output" aria-label={preview ? 'Would delete' : 'Deleted'}>
              {t.del.join('\n')}
            </pre>
          ) : null}
          {t.linked.length ? (
            <p className="stale">
              {t.linked.length} file{t.linked.length === 1 ? '' : 's'} left out: the robot has a
              link there. Deploy the delivery with deploy.py. {t.linked.join(', ')}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

export function FilesPanel() {
  useRobotFiles();
  const connected = useConnected();
  const link = useRuns((s) => s.epoch);
  const s = useSync();
  const settingsLoaded = usePrefs((p) => p.beginner !== null);
  const savedLocal = usePrefs((p) => p.localDir);
  const savedRemote = usePrefs((p) => p.remoteDir);
  const runs = useRuns((r) => r.runs);
  const panel = useRef<HTMLDivElement>(null);
  const run = s.runId ? runs[s.runId] : undefined;

  useEffect(() => {
    void loadSettings();
  }, []);

  // Compare when the screen opens with a saved folder, and again for every new connection.
  useEffect(() => {
    if (settingsLoaded && localDir()) void compare();
  }, [settingsLoaded, connected, link]);

  const robot = connected && s.robotLink === link ? s.robot : null;
  const rows = useMemo(() => compareFiles(s.local, robot), [s.local, robot]);
  const known = s.local !== null && robot !== null;
  const counts = countByStatus(rows);
  const busy = s.busy;
  const off = !connected || busy;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void applyFolders();
  };

  return (
    <div className="files-view">
      <form className="folders" onSubmit={submit}>
        <div className="field">
          <label htmlFor="local-dir">Folder on this computer</label>
          <div className="row">
            <input
              id="local-dir"
              className="mono"
              value={s.localEdit ?? savedLocal}
              placeholder={'C:\\Users\\you\\robot_code'}
              disabled={busy}
              onChange={(e) => setFolder('local', e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void browseFolder()}
            >
              Browse
            </button>
          </div>
        </div>
        <div className="field">
          <label htmlFor="remote-dir">Folder on the robot</label>
          <input
            id="remote-dir"
            className="mono"
            value={s.remoteEdit ?? (savedRemote || '~/robot_code')}
            disabled={busy}
            onChange={(e) => setFolder('remote', e.target.value)}
          />
        </div>
        <div className="actions">
          <button type="submit" className="btn" disabled={busy}>
            Use these folders
          </button>
          <button
            type="button"
            className="btn"
            disabled={s.comparing || busy}
            onClick={() => {
              useSync.setState({ problem: null });
              void compare();
            }}
          >
            Refresh comparison
          </button>
        </div>
      </form>
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={off}
          onClick={() => void runSync('up', true)}
        >
          Preview upload (dry run)
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={off}
          onClick={() => void runSync('up', false)}
        >
          Upload changes
        </button>
        <button
          type="button"
          className="btn"
          disabled={off}
          onClick={() => void runSync('down', false)}
        >
          Download from robot
        </button>
        <button
          type="button"
          className="btn"
          disabled={off || !s.selected}
          onClick={() => void syncAndRun(() => panel.current)}
        >
          Sync and run selected
        </button>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={s.withDelete}
          disabled={busy}
          onChange={(e) => useSync.setState({ withDelete: e.target.checked })}
        />
        When I upload, also delete files on the robot that are not in my folder (asks first)
      </label>
      <p className="muted">
        {s.withDelete
          ? 'Deleting is on. You will see the list of files before anything is removed.'
          : 'Nothing is ever deleted from the robot unless you tick the box above.'}
      </p>
      {s.problem ? (
        <p className="stale" role="alert">
          {s.problem}
        </p>
      ) : null}
      {s.last ? <TransferResult t={s.last} earlier={s.last.link !== link} /> : null}
      {/* The focus lands here after a confirmed start: not a button, so Space stops the robot. */}
      <div className="run-panel" ref={panel} tabIndex={-1} role="region" aria-label="Output">
        {run?.heard ? (
          <>
            <h3 className="mono">{run.name}</h3>
            <RunPanel run={run} />
          </>
        ) : null}
      </div>
      <h3>Comparison</h3>
      {s.compareError ? <p className="stale">{s.compareError}</p> : null}
      {s.comparing ? <p role="status">Comparing...</p> : null}
      {known && rows.length ? (
        <p className="muted">
          {counts.same} same, {counts.changed} changed, {counts.new} new, {counts['robot only']}{' '}
          robot only
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="muted">
          {s.comparing
            ? ''
            : known
              ? 'Both folders are empty.'
              : 'Nothing compared. Enter a folder on this computer and press Refresh comparison.'}
        </p>
      ) : (
        <div className="scroll table-box" tabIndex={0} role="region" aria-label="Comparison">
          <table className="scenarios" aria-label="Files on this computer and on the robot">
            <thead>
              <tr>
                <th>File</th>
                <th>Status</th>
                <th>Size here</th>
                <th>Size on robot</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td className="mono">
                    {isRunnable(r.name) ? (
                      <label className="pick-file">
                        <input
                          type="radio"
                          name="select-file"
                          checked={s.selected === r.name}
                          aria-label={`Select ${r.name} for Sync and run`}
                          onChange={() => useSync.setState({ selected: r.name })}
                        />
                        {r.name}
                      </label>
                    ) : (
                      r.name
                    )}
                  </td>
                  <td className={known ? STATUS[r.status].tone : 'muted'}>
                    {known ? STATUS[r.status].word : 'Not compared'}
                  </td>
                  <td>{fmtSize(r.local?.size)}</td>
                  <td>{fmtSize(r.robot?.size)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
