import { estopLines } from '../logic/estopSteps';

/** What the e-stop switched off, cancelled and stopped. */
export function EstopSteps({ steps }: { steps: unknown }) {
  const lines = estopLines(steps);
  if (!lines.length) return null;
  return (
    <ul className="checklist">
      {lines.map((l) => (
        <li key={l.label}>
          {l.label}
          {l.ok === null ? null : (
            <span className={l.ok ? 'tone-ok' : 'tone-bad'}>{l.ok ? 'Done' : 'Failed'}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
