/** Listens to Studio and keeps the stores up to date. */
import { BAD_TOKEN, api, createSseClient } from '../../../src/api';
import type { SseClient, StudioEvent } from '../../../src/api';
import { useMap } from '../map/store';
import { loadAlerts, loadSettings } from './actions';
import { onDriveEvent } from './drive';
import { forgetFiles, refreshRuns } from './programs';
import { useRuns } from './runs';
import { useStore } from './store';

let sse: SseClient | null = null;

export function handleEvent(ev: StudioEvent): void {
  useStore.getState().dispatch(ev);
  // A status the main store did not take (a replay, or no connection) says nothing about runs.
  useRuns.getState().onEvent(ev, useStore.getState().status === ev);
  useMap.getState().onEvent(ev);
  onDriveEvent(ev);
  if (ev.ev === 'quit') sse?.stop();
}

export function retryEventStream(): void {
  sse?.retryNow();
}

export function startRuntime(): () => void {
  const client = api();

  let wasConnected = useStore.getState().conn?.state === 'connected';
  const unsubscribe = useStore.subscribe((s) => {
    const connected = s.conn?.state === 'connected';
    if (connected && !wasConnected) {
      void api().bridge('status_on', { period: 1.0 });
      // After a reload or a lost link: what is running, as the robot says it.
      void refreshRuns();
    }
    if (!connected && wasConnected) forgetFiles();
    wasConnected = connected;
  });

  sse = createSseClient({
    url: () => client.eventsUrl(),
    onEvent: handleEvent,
    onStatus: (status) => {
      useStore.getState().setSse(status);
      if (status.state === 'open') void loadAlerts();
      if (status.state === 'down') {
        useMap.getState().clearRobot();
        useRuns.getState().lost();
        forgetFiles();
        // A Studio that was started again has a new token; the event stream cannot say so.
        void api()
          .settings()
          .then((r) => {
            if (!r.ok && r.error === BAD_TOKEN) useStore.setState({ refused: true });
          });
      }
    },
  });
  sse.start();
  void loadSettings();

  return () => {
    sse?.stop();
    sse = null;
    unsubscribe();
  };
}
