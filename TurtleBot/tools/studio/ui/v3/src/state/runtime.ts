/** Listens to Studio and keeps the stores up to date. */
import { BAD_TOKEN, api, createSseClient } from '../../../src/api';
import type { SseClient, StudioEvent } from '../../../src/api';
import { useMap } from '../map/store';
import { loadAlerts, loadSettings } from './actions';
import { useStore } from './store';

let sse: SseClient | null = null;

export function handleEvent(ev: StudioEvent): void {
  useStore.getState().dispatch(ev);
  useMap.getState().onEvent(ev);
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
    if (connected && !wasConnected) void api().bridge('status_on', { period: 1.0 });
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
