import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Banners } from './components/Banners';
import { Dialogs } from './components/Dialogs';
import { EStopKeys } from './components/EStop';
import { Rail } from './components/Rail';
import { TaskPanel } from './components/TaskPanel';
import { Timeline } from './components/Timeline';
import { TopBar } from './components/TopBar';
import { taskFromHash } from './logic/tasks';
import { MapView } from './map/MapView';
import { useRouteMap } from './map/routeOverlays';
import { useStreams } from './map/useStreams';
import { useDialogs } from './state/dialogs';
import { startRuntime } from './state/runtime';
import { useStore } from './state/store';

function subscribeHash(cb: () => void): () => void {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}

export function App({ runtime = true }: { runtime?: boolean }) {
  const stopped = useStore((s) => s.stopped);
  const task = taskFromHash(useSyncExternalStore(subscribeHash, () => window.location.hash));
  const asking = useDialogs((s) => s.stack.length > 0);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => (runtime ? startRuntime() : undefined), [runtime]);
  useStreams();
  const routeMap = useRouteMap(task === 'maps');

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
            <main>
              <MapView {...routeMap} />
              <TaskPanel task={task} />
            </main>
            <Timeline />
          </div>
        </div>
        <Dialogs />
      </div>
    </div>
  );
}
