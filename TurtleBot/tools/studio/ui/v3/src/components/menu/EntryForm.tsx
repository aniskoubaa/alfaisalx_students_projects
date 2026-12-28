/** Adding or changing one of the person's own menu entries. The rules are the robot menu's model. */
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  MAX_LABEL,
  labelCounter,
  normalizeFlags,
  placeOptions,
  upsertEntry,
  validateEntry,
} from '../../../../src/features/menu/model';
import type { EntryErrors, OwnEntry } from '../../../../src/features/menu/model';
import { closeForm, patchForm, setDoc, useMenuDoc } from '../../state/menu';
import type { EntryForm as Form } from '../../state/menu';

/** Arguments are typed one per line; empty lines are dropped. */
const parseArgs = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.trim() !== '');

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint ? <span className="why">{hint}</span> : null}
      {error ? <span className="tone-bad">{error}</span> : null}
    </div>
  );
}

export function EntryForm({ form }: { form: Form }) {
  const doc = useMenuDoc((s) => s.doc);
  const [attempted, setAttempted] = useState(false);
  const others = doc.entries.filter((_, i) => i !== form.index);
  const { draft } = form;
  const timeout = form.timeout.trim() === '' ? Number.NaN : Number(form.timeout);
  const entry = normalizeFlags({ ...draft, args: parseArgs(form.args), timeout });
  const errors = validateEntry(entry, others);
  const show = (f: keyof EntryErrors, changed: boolean) =>
    attempted || changed ? errors[f] : undefined;
  const patch = (p: Partial<OwnEntry>) => patchForm({ draft: { ...draft, ...p } });
  const forced = entry.moves || entry.undocks;
  const isNew = form.index < 0;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAttempted(true);
    if (Object.keys(errors).length) return;
    setDoc(upsertEntry(doc, form.index, entry));
    closeForm();
  };
  const text = (f: 'label' | 'id' | 'program') => ({
    id: 'entry-' + f,
    value: draft[f],
    onChange: (e: { target: { value: string } }) => patch({ [f]: e.target.value }),
  });
  const flag = (
    f: 'confirm' | 'moves' | 'undocks',
    label: string,
    disabled: boolean,
  ): ReactNode => (
    <label className="check">
      <input
        type="checkbox"
        checked={entry[f]}
        disabled={disabled}
        onChange={(e) => patch({ [f]: e.target.checked })}
      />
      {label}
    </label>
  );
  const title = isNew ? 'Add an entry' : 'Change entry';

  return (
    <form className="sheet" aria-label={title} onSubmit={submit} noValidate>
      <h3>{title}</h3>
      <Field
        id="entry-label"
        label="Name on the display"
        hint={`${labelCounter(draft.label)} (at most ${MAX_LABEL})`}
        error={show('label', draft.label !== form.initial.label)}
      >
        <input {...text('label')} autoFocus />
      </Field>
      <Field
        id="entry-id"
        label="Id"
        hint="Letters a-z, digits and _ , starting with a letter. Other entries use it to find this one."
        error={show('id', draft.id !== form.initial.id)}
      >
        <input {...text('id')} />
      </Field>
      <Field
        id="entry-program"
        label="Program"
        hint="A .py or .sh file on the robot, as ~/robot_code/... or relative to ~/robot_code."
        error={show('program', draft.program !== form.initial.program)}
      >
        <input {...text('program')} className="mono" />
      </Field>
      <Field
        id="entry-args"
        label="Arguments"
        hint="One per line. Passed as they are, no shell."
        error={show('args', form.args !== form.initial.args.join('\n'))}
      >
        <textarea
          id="entry-args"
          className="mono"
          rows={3}
          spellCheck={false}
          value={form.args}
          onChange={(e) => patchForm({ args: e.target.value })}
        />
      </Field>
      <div>
        {flag('confirm', 'Ask before starting', forced)}
        {flag('moves', 'Moves the robot', entry.undocks)}
        {flag('undocks', 'Undocks by itself', false)}
      </div>
      {forced ? (
        <p className="muted">
          {entry.undocks
            ? 'A program that undocks the robot also moves it, and a moving program always asks first, so those two stay on.'
            : 'A program that moves the robot always asks first, so that stays on.'}
        </p>
      ) : null}
      <Field
        id="entry-timeout"
        label="Time limit in seconds"
        hint="The program is stopped when the time is up."
        error={show('timeout', form.timeout !== String(form.initial.timeout))}
      >
        <input
          id="entry-timeout"
          inputMode="numeric"
          value={form.timeout}
          onChange={(e) => patchForm({ timeout: e.target.value })}
        />
      </Field>
      <Field
        id="entry-after"
        label="Place after"
        hint="The entry goes right below this one. A hidden built-in entry still marks the place."
        error={show('after', draft.after !== form.initial.after)}
      >
        <select
          id="entry-after"
          value={draft.after}
          onChange={(e) => patch({ after: e.target.value })}
        >
          {placeOptions(others, draft.id).map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      <div className="actions">
        <button type="submit" className="btn primary">
          {isNew ? 'Add entry' : 'Save entry'}
        </button>
        <button type="button" className="btn" onClick={closeForm}>
          Cancel
        </button>
      </div>
    </form>
  );
}
