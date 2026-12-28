import { TASKS } from '../logic/tasks';
import type { Task, TaskId } from '../logic/tasks';
import { ConnectPanel } from './ConnectPanel';
import { DeliverPanel } from './deliver/DeliverPanel';
import { DrivePanel } from './drive/DrivePanel';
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
      ) : id === 'drive' ? (
        <>
          <DrivePanel />
          <h3>In the current interface</h3>
          <p className="muted">Readouts and charts of the robot.</p>
          <OldLinks task={task} primary={false} />
        </>
      ) : (
        <>
          <ConnectPanel />
          <h3>In the current interface</h3>
          <OldLinks task={task} primary={false} />
        </>
      )}
    </section>
  );
}
