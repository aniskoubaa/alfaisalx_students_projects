/** The menu on the robot's front panel: what it shows, changing it, checking and saving it. */
import { useEffect } from 'react';
import {
  BUILTINS,
  MAX_ENTRIES,
  buildPreview,
  builtinLabel,
  displayLine,
  newEntry,
  removeEntry,
  setHidden,
  toYaml,
  validateDoc,
} from '../../../../src/features/menu/model';
import { confirm } from '../../state/dialogs';
import {
  checkWithRobot,
  currentCheck,
  menuChanged,
  menuUnsaved,
  openForm,
  reloadMenu,
  saveMenu,
  setDoc,
  startStandard,
  syncMenu,
  useMenuDoc,
} from '../../state/menu';
import { useRuns } from '../../state/runs';
import { useConnected } from '../programs/ProgramRunner';
import { EntryForm } from './EntryForm';

/** What happens on the robot when an entry is chosen. */
const STEPS = [
  'Select. The robot refuses with a note when a stop file is there, a delivery is running, the program is missing or outside ~/robot_code, or a moving program is chosen while docked (unless it undocks itself).',
  'If the entry asks first, or moves the robot, the screen asks "1 = Yes / 2 = No". A moving program also shows "Robot will move".',
  'The program runs on its own. The screen shows its name and "2 = Stop". Button 2 stops it politely first and forcefully if it keeps running. The same happens at the time limit.',
  'The result screen says Finished, Failed, Stopped or Timed out, with the exit code. Any button returns to the menu, and it returns by itself after 30 seconds.',
];

function Entries() {
  const doc = useMenuDoc((s) => s.doc);
  const form = useMenuDoc((s) => s.form);
  const saving = useMenuDoc((s) => s.saving);
  const off = saving || form !== null;
  const full = doc.entries.length >= MAX_ENTRIES;
  const placeName = (id: string): string => {
    const own = doc.entries.find((e) => e.id === id);
    return own ? own.label || own.id : builtinLabel(id);
  };

  const remove = async (index: number) => {
    const gone = useMenuDoc.getState().doc.entries[index];
    if (!gone) return;
    const ok = await confirm({
      title: `Remove ${gone.label}?`,
      body: (
        <p>
          It leaves the menu when you save to the robot. The program file on the robot is not
          deleted.
        </p>
      ),
      confirmLabel: 'Remove entry',
      danger: true,
    });
    const now = useMenuDoc.getState().doc;
    if (ok && now.entries[index] === gone) setDoc(removeEntry(now, index));
  };

  return (
    <>
      <h3>The robot&apos;s own entries</h3>
      <p className="muted">Their names and order are fixed. You can hide the ones not locked.</p>
      <ul className="menu-list">
        {BUILTINS.map((b) => (
          <li key={b.id}>
            <span>{b.label}</span>
            {b.hideable ? (
              <label className="check">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`Show ${b.label} on the robot`}
                  checked={!doc.hide.includes(b.id)}
                  disabled={saving}
                  onChange={(e) => setDoc(setHidden(doc, b.id, !e.target.checked))}
                />
                Show on the robot
              </label>
            ) : (
              <span className="muted">Locked</span>
            )}
          </li>
        ))}
      </ul>
      <div className="list-head">
        <h3>Your own entries</h3>
        <button
          type="button"
          className="btn"
          disabled={off || full}
          onClick={() => openForm(-1, newEntry())}
        >
          Add entry
        </button>
      </div>
      {doc.entries.length === 0 ? (
        <p className="muted">None yet. Add one to start a program from the robot&apos;s screen.</p>
      ) : (
        <ul className="menu-list" aria-label="Your own entries">
          {doc.entries.map((e, i) => (
            <li key={e.id || i}>
              <span className="menu-entry">
                <strong>{e.label}</strong>
                <span className="mono why">{e.program}</span>
                <span className="why">
                  After {placeName(e.after)}, time limit {e.timeout} s
                  {e.moves ? ', moves the robot' : e.confirm ? ', asks first' : ''}
                  {e.undocks ? ', undocks by itself' : ''}
                </span>
              </span>
              <span className="actions">
                <button
                  type="button"
                  className="btn"
                  aria-label={`Edit ${e.label}`}
                  disabled={off}
                  onClick={() => openForm(i, e)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Remove ${e.label}`}
                  disabled={off}
                  onClick={() => void remove(i)}
                >
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        {full
          ? `That is the most: ${MAX_ENTRIES} entries of your own. Remove one to add another.`
          : `Up to ${MAX_ENTRIES} entries of your own (${doc.entries.length} now).`}
      </p>
      {form ? <EntryForm key={form.index} form={form} /> : null}
    </>
  );
}

export function MenuPanel() {
  const connected = useConnected();
  const link = useRuns((s) => s.epoch);
  const s = useMenuDoc();

  // Read the robot's file when the screen opens and after a new connection.
  useEffect(() => {
    if (connected) void syncMenu();
  }, [connected, link]);

  const live = connected && s.robot !== null && s.link === link;
  const robot = live ? s.robot : null;
  const changed = menuChanged(s);
  const editing = !s.blocked && (live || menuUnsaved(s));
  const check = live ? currentCheck(s) : null;
  const valid = validateDoc(s.doc);
  const checker = robot?.checker_ok === true;
  const preview = buildPreview(s.doc, check);
  const text = toYaml(s.doc);
  const why = !connected
    ? 'Not connected to the robot.'
    : !live
      ? 'The menu on the robot has not been read.'
      : !checker
        ? 'The robot has no menu checker yet.'
        : !valid.ok
          ? 'Fix the problems above first.'
          : s.form
            ? 'Finish or cancel the entry first.'
            : '';

  return (
    <div className="menu-view">
      {!connected ? (
        <p>
          <a href="#/robot">Connect to the robot</a> to read and change its menu.
        </p>
      ) : null}
      {connected && s.error ? (
        <p className="stale" role="alert">
          Could not read the menu from the robot. {s.error}
        </p>
      ) : null}
      {connected && !live && !s.error ? (
        <p role="status">Reading the menu from the robot...</p>
      ) : null}
      {s.moved && live ? (
        <p className="stale">
          The menu on the robot changed since you began these changes. Saving replaces it; Reload
          shows what the robot has.
        </p>
      ) : null}
      {robot && !robot.checker_ok ? (
        <p className="stale" role="alert">
          The robot does not have the menu checker yet. Deploy the delivery package
          (delivery/tools/deploy.py) before saving a menu.
        </p>
      ) : null}
      {robot && !robot.exists ? <p role="status">The robot shows the standard menu.</p> : null}
      {robot && s.blocked ? (
        <section className="sheet" aria-label="The robot's menu file is not valid">
          <h3>The robot&apos;s menu file is not valid</h3>
          <p>The robot shows the standard menu until the file is fixed. It found these problems.</p>
          <ul className="problems">
            {(robot.check?.errors ?? []).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
            {robot.check === null ? <li>The checker could not read the file.</li> : null}
          </ul>
          <div className="field">
            <label htmlFor="menu-current">The file on the robot (read only)</label>
            <textarea id="menu-current" className="mono" readOnly rows={8} value={robot.text} />
          </div>
          <div className="actions">
            <button type="button" className="btn primary" onClick={startStandard}>
              Start from the standard menu
            </button>
          </div>
        </section>
      ) : null}
      {editing ? (
        <>
          <section className="sheet" aria-label="What the robot shows">
            <h3>What the robot shows</h3>
            <p className="muted">{check ? 'Checked by the robot.' : 'Not checked yet.'}</p>
            <ol className="menu-screen mono" aria-label="Robot display, top to bottom">
              {preview.lines.map((l, i) => (
                <li key={l.id} data-testid={`menu-line-${l.id}`}>
                  {displayLine(l.label, i === 0)}
                </li>
              ))}
            </ol>
            <p className="muted">
              The display fits 18 characters per line; the first is the cursor. The trip entry reads
              &quot;Back to the lab&quot; on the way back.
              {preview.hidden.length
                ? ` Hidden: ${preview.hidden.map((h) => h.label).join(', ')}.`
                : ''}
            </p>
          </section>
          <Entries />
        </>
      ) : null}
      <section className="sheet" aria-label="Check and save">
        <div className="list-head">
          <h3>Check and save</h3>
          <span className={changed ? 'tone-warn' : 'muted'}>
            {changed ? 'Not saved yet' : live && !s.blocked ? 'Saved' : ''}
          </span>
        </div>
        {!valid.ok && editing ? (
          <ul className="problems" aria-label="Problems to fix">
            {valid.messages.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        ) : null}
        <div className="actions">
          <button
            type="button"
            className="btn"
            disabled={!live || !checker || s.checking || s.blocked}
            onClick={() => void checkWithRobot()}
          >
            Check with the robot
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={why !== '' || s.blocked || s.saving}
            onClick={() => void saveMenu()}
          >
            Save to the robot
          </button>
          <button
            type="button"
            className="btn"
            disabled={!connected || s.saving}
            onClick={() => void reloadMenu()}
          >
            Reload from the robot
          </button>
        </div>
        {why ? <p className="muted">{why}</p> : null}
        {s.saving ? <p role="status">Saving...</p> : null}
        {s.checkError ? (
          <p className="stale" role="alert">
            Could not ask the robot to check. {s.checkError}
          </p>
        ) : null}
        {s.saveError ? (
          <p className="stale" role="alert">
            {s.saveError}
          </p>
        ) : null}
        {live && s.lastCheck ? (
          check ? (
            <div data-testid="menu-check-result">
              <p role="status" className={check.ok ? 'tone-ok' : 'tone-bad'}>
                {check.ok ? 'The robot accepts this menu' : 'The robot does not accept this menu'}
              </p>
              <ul className="problems">
                {[...check.errors, ...check.warnings].map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="muted">
              The menu changed since the robot last checked it. Check again to see its answer.
            </p>
          )
        ) : null}
        <details>
          <summary>Show the file</summary>
          <label className="sr-only" htmlFor="menu-yaml">
            The menu file Studio will write (read only)
          </label>
          <textarea
            id="menu-yaml"
            className="mono"
            readOnly
            rows={Math.min(18, text.split('\n').length + 1)}
            value={text}
          />
        </details>
      </section>
      <h3>What happens when an entry starts</h3>
      <ol className="notes">
        {STEPS.map((step) => (
          <li key={step.slice(0, 12)}>{step}</li>
        ))}
      </ol>
    </div>
  );
}
