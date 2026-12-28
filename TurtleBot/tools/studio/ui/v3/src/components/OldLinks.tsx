import { oldHref } from '../logic/tasks';
import type { Task } from '../logic/tasks';

/** Links open in this window: two windows would switch each other's robot data off. */
export function OldLinks({ task, primary }: { task: Task; primary: boolean }) {
  return (
    <ul className="links">
      {task.links.map((l, i) => (
        <li key={l.route}>
          <a className={primary && i === 0 ? 'btn primary' : 'btn'} href={oldHref(l.route)}>
            {l.label}
          </a>
        </li>
      ))}
    </ul>
  );
}
