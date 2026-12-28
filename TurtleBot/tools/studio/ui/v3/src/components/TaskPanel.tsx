import { TASKS, oldHref } from '../logic/tasks';
import type { Task, TaskId } from '../logic/tasks';
import { ConnectPanel } from './ConnectPanel';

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

export function TaskPanel({ task: id }: { task: TaskId }) {
  const task = TASKS.find((t) => t.id === id) as Task;
  return (
    <section className="panel" aria-labelledby="panel-title">
      <h2 id="panel-title">{task.label}</h2>
      {id === 'robot' ? (
        <>
          <ConnectPanel />
          <h3>In the current interface</h3>
          <OldLinks task={task} primary={false} />
        </>
      ) : (
        <>
          <p>{task.blurb}</p>
          <p className="muted">
            This screen is not built in the new interface yet. Do this job in the current interface.
          </p>
          <OldLinks task={task} primary />
        </>
      )}
    </section>
  );
}
