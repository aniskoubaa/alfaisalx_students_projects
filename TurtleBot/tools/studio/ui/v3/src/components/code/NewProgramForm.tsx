/** A new program from a template, or an empty one. An existing file is replaced only on request. */
import { useState } from 'react';
import type { FormEvent } from 'react';
import { NEW_NAME_RE } from '../../../../src/lib/files';
import { nameFromTemplate, templateList } from '../../../../src/lib/templates';
import { createProgram, useEditor } from '../../state/editor';
import { usePrefs } from '../../state/prefs';
import { useFiles } from '../../state/programs';

const EMPTY = '__empty__';

export function NewProgramForm({ onDone }: { onDone: () => void }) {
  const templates = usePrefs((s) => s.templates);
  const catalog = usePrefs((s) => s.catalog);
  const files = useFiles((s) => s.files);
  const busy = useEditor((s) => s.busy !== null);
  const list = templateList(templates, catalog ?? {});
  // null until the person chooses: the list can arrive after the form is opened.
  const [chosen, setChosen] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const [creating, setCreating] = useState(false);

  const tmpl = chosen ?? list[0]?.name ?? EMPTY;
  const current = list.find((t) => t.name === tmpl);
  const file = typed ?? nameFromTemplate(current);
  const valid = NEW_NAME_RE.test(file.trim());
  const exists = !!files?.some((f) => f.name === file.trim());
  const blocked = !valid || (exists && !replace) || busy || creating;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    setCreating(true);
    const ok = await createProgram({
      template: tmpl === EMPTY ? null : tmpl,
      file: file.trim(),
      replace: exists && replace,
    });
    setCreating(false);
    if (ok) onDone();
  };

  return (
    <form className="sheet" aria-label="New program" onSubmit={(e) => void create(e)}>
      <h3>New program</h3>
      <div className="field">
        <label htmlFor="new-from">Start from</label>
        <select
          id="new-from"
          value={tmpl}
          onChange={(e) => {
            setChosen(e.target.value);
            setTyped(null);
            setReplace(false);
          }}
        >
          {list.map((t) => (
            <option key={t.name} value={t.name}>
              {t.entry.title ?? t.name}
            </option>
          ))}
          <option value={EMPTY}>Empty program</option>
        </select>
        <span className="why">
          {current
            ? (current.entry.summary ?? '')
            : 'A tiny file that only prints a line. Good for starting from scratch.'}
        </span>
      </div>
      <div className="field">
        <label htmlFor="new-name">File name</label>
        <input
          id="new-name"
          className="mono"
          value={file}
          aria-invalid={valid ? undefined : true}
          onChange={(e) => {
            setTyped(e.target.value);
            setReplace(false);
          }}
        />
        <span className="why">
          {valid
            ? 'Letters, digits, - and _, ending in .py'
            : 'The name needs letters, digits, - or _, then .py. For example my_spin.py.'}
        </span>
      </div>
      {valid && exists && !creating ? (
        <div className="stale">
          <p>
            <strong>{file.trim()}</strong> already exists on the robot.
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={replace}
              onChange={(e) => setReplace(e.target.checked)}
            />
            Replace it (the old version is kept as a .bak copy)
          </label>
        </div>
      ) : null}
      <div className="actions">
        <button type="submit" className="btn primary" disabled={blocked}>
          Create program
        </button>
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
