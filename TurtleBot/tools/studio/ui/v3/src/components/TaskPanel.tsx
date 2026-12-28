import { TASKS, VIEWS, viewHref } from '../logic/tasks';
import type { Task, TaskId } from '../logic/tasks';
import { CodePanel } from './code/CodePanel';
import { FilesPanel } from './code/FilesPanel';
import { ConnectPanel } from './ConnectPanel';
import { DeliverPanel } from './deliver/DeliverPanel';
import { DrivePanel } from './drive/DrivePanel';
import { LearnPanel } from './LearnPanel';
import { MenuPanel } from './menu/MenuPanel';
import { OldLinks } from './OldLinks';
import { ProgramsPanel } from './programs/ProgramsPanel';
import { RoutesPanel } from './routes/RoutesPanel';

function Tabs({ task, view }: { task: Task; view: string }) {
  const views = VIEWS[task.id];
  if (!views) return null;
  return (
    <nav className="step-tabs" aria-label={`${task.label} screens`}>
      {views.map((v) => (
        <a
          key={v.id}
          className="btn"
          href={viewHref(task.id, v.id)}
          aria-current={v.id === view ? 'page' : undefined}
        >
          {v.label}
        </a>
      ))}
    </nav>
  );
}

/** The jobs of this task that are still in the current interface. */
function Old({ task }: { task: Task }) {
  if (!task.links.length) return null;
  return (
    <>
      <h3>In the current interface</h3>
      <OldLinks task={task} primary={false} />
    </>
  );
}

function Body({ task, view }: { task: Task; view: string }) {
  switch (task.id) {
    case 'deliver':
      return (
        <>
          <DeliverPanel />
          <p>
            <a className="btn" href="#/robot/menu">
              Robot menu
            </a>
          </p>
          <Old task={task} />
        </>
      );
    case 'maps':
      return <RoutesPanel />;
    case 'learn':
      return (
        <>
          <LearnPanel />
          <Old task={task} />
        </>
      );
    case 'code':
      return view === 'edit' ? (
        <CodePanel />
      ) : view === 'files' ? (
        <FilesPanel />
      ) : (
        <ProgramsPanel />
      );
    case 'drive':
      return (
        <>
          <DrivePanel />
          <h3>In the current interface</h3>
          <p className="muted">Readouts and charts of the robot.</p>
          <OldLinks task={task} primary={false} />
        </>
      );
    default:
      return view === 'menu' ? (
        <MenuPanel />
      ) : (
        <>
          <ConnectPanel />
          <Old task={task} />
        </>
      );
  }
}

export function TaskPanel({ task: id, view }: { task: TaskId; view: string }) {
  const task = TASKS.find((t) => t.id === id) as Task;
  return (
    <section className="panel" aria-labelledby="panel-title">
      <h2 id="panel-title">{task.label}</h2>
      <Tabs task={task} view={view} />
      <Body task={task} view={view} />
    </section>
  );
}
