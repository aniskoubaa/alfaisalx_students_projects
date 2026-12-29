import { useEffect, useRef } from 'react';
import { Banners } from './components/Banners';
import { Dialogs } from './components/Dialogs';
import { EStopKeys } from './components/EStop';
import { useCloseGuard, useGuardedHash } from './components/LeaveGuard';
import { Rail } from './components/Rail';
import { TaskPanel } from './components/TaskPanel';
import { Timeline } from './components/Timeline';
import { TopBar } from './components/TopBar';
import { taskFromHash, viewFromHash } from './logic/tasks';
import { MapStage } from './map/MapStage';
import { useStreams } from './map/useStreams';
import { useDialogs } from './state/dialogs';
import { startRuntime } from './state/runtime';
import { useStore } from './state/store';

export function App({ runtime = true }: { runtime?: boolean }) {
  const stopped = useStore((s) => s.stopped);
  const hash = useGuardedHash();
  const task = taskFromHash(hash);
  const view = viewFromHash(hash);
  const asking = useDialogs((s) => s.stack.length > 0);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => (runtime ? startRuntime() : undefined), [runtime]);
  useStreams();
  useCloseGuard();

  // While a question is open, only it and the top bar can be used.
  useEffect(() => {
    content.current?.toggleAttribute('inert', asking);
  }, [asking]);

  if (stopped) {
    return (
      <main className="stopped">
        <h1>Studio has stopped</h1>
        <p>
          The connection to the robot is closed. You can close this window. To use Studio again,
          start it from its shortcut.
        </p>
      </main>
    );
  }
  return (
    <div className="app">
      <EStopKeys />
      <TopBar />
      <div className="below">
        <div className="content" ref={content}>
          <Banners />
          <div className="workspace">
            <Rail current={task} />
            {/* Code, files and the menu need more room than the other screens. */}
            <main className={view && task !== 'maps' ? 'wide' : undefined}>
              <MapStage task={task} view={view} />
              <TaskPanel task={task} view={view} />
            </main>
            <Timeline />
          </div>
        </div>
        <Dialogs />
      </div>
    </div>
  );
}
