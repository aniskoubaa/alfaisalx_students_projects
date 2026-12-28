/** The fields of a program, built from the program list. Nothing is typed as a flag. */
import type { CatalogEntry } from '../../../../src/api';
import { argLabel, maxOf, shownArgs } from '../../logic/programs';
import type { Values } from '../../logic/programs';

export function ProgramForm({
  name,
  entry,
  values,
  errors,
  beginner,
  onChange,
}: {
  name: string;
  entry: CatalogEntry;
  values: Values;
  errors: Record<string, string>;
  beginner: boolean;
  onChange: (arg: string, value: string | boolean) => void;
}) {
  return (
    <>
      {shownArgs(entry, values, beginner).map((a) => {
        const id = `${name}-${a.name}`;
        const error = errors[a.name];
        const max = maxOf(a, beginner);
        const range =
          a.min !== undefined && max !== undefined
            ? `${a.min} to ${max}. `
            : max !== undefined
              ? `At most ${max}. `
              : '';
        const described = { 'aria-describedby': id + '-help', 'aria-invalid': !!error };
        return (
          <div className="field" key={a.name}>
            {a.type === 'flag' ? (
              <label className="dialog-check">
                <input
                  type="checkbox"
                  checked={values[a.name] === true}
                  onChange={(e) => onChange(a.name, e.target.checked)}
                />
                {argLabel(a)}
              </label>
            ) : (
              <>
                <label htmlFor={id}>{argLabel(a)}</label>
                {a.type === 'choice' ? (
                  <select
                    id={id}
                    value={String(values[a.name] ?? a.default ?? '')}
                    onChange={(e) => onChange(a.name, e.target.value)}
                    {...described}
                  >
                    {(a.choices ?? []).map((c) => (
                      <option key={c} value={c}>
                        {c.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={id}
                    type="text"
                    inputMode={a.type === 'text' ? 'text' : 'decimal'}
                    autoComplete="off"
                    placeholder={a.default === undefined ? '' : String(a.default)}
                    value={String(values[a.name] ?? '')}
                    onChange={(e) => onChange(a.name, e.target.value)}
                    {...described}
                  />
                )}
              </>
            )}
            <span className="why" id={id + '-help'}>
              {range}
              {a.help}
            </span>
            {error ? (
              <span className="tone-warn" role="alert">
                {argLabel(a)}: {error}
              </span>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
