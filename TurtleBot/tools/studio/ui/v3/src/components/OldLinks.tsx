import { oldHref } from '../logic/tasks';
import type { Task } from '../logic/tasks';
import { usePrefs } from '../state/prefs';

/** Links open in this window: two windows would switch each other's robot data off. */
export function OldLinks({ task, primary }: { task: Task; primary: boolean }) {
  const beginner = usePrefs((s) => s.beginner) === true;
  return (
    <>
      <ul className="links">
        {task.links.map((l, i) => (
          <li key={l.route}>
            <a className={primary && i === 0 ? 'btn primary' : 'btn'} href={oldHref(l.route)}>
              {l.label}
            </a>
          </li>
        ))}
      </ul>
      {beginner ? (
        <p className="muted">The current interface does not follow beginner mode.</p>
      ) : null}
    </>
  );
}
