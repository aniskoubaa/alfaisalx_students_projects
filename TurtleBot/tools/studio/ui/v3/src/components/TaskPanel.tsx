import { TASKS } from '../logic/tasks';
import type { Task, TaskId } from '../logic/tasks';
import { ConnectPanel } from './ConnectPanel';
import { DeliverPanel } from './deliver/DeliverPanel';
import { LearnPanel } from './LearnPanel';
import { OldLinks } from './OldLinks';
import { ProgramsPanel } from './programs/ProgramsPanel';
import { RoutesPanel } from './routes/RoutesPanel';

export function TaskPanel({ task: id }: { task: TaskId }) {
  const task = TASKS.find((t) => t.id === id) as Task;
  return (
    <section className="panel" aria-labelledby="panel-title">
      <h2 id="panel-title">{task.label}</h2>
      {id === 'deliver' ? (
        <>
          <DeliverPanel />
          <h3>In the current interface</h3>
          <OldLinks task={task} primary={false} />
        </>
      ) : id === 'maps' ? (
        <RoutesPanel />
      ) : id === 'learn' || id === 'code' ? (
        <>
          {id === 'learn' ? <LearnPanel /> : <ProgramsPanel />}
          <h3>In the current interface</h3>
          <OldLinks task={task} primary={false} />
        </>
      ) : id === 'robot' ? (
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
