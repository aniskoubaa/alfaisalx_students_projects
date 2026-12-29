/** Listens to Studio and keeps the stores up to date. */
import { BAD_TOKEN, api, createSseClient } from '../../../src/api';
import type { SseClient, StudioEvent } from '../../../src/api';
import { useMap } from '../map/store';
import { loadAlerts, loadSettings } from './actions';
import { startHistoryFeed } from './charts';
import { onDriveEvent } from './drive';
import { onMappingEvent } from './mapping';
import { forgetFiles, refreshRuns } from './programs';
import { useRuns } from './runs';
import { loadUpdateStatus, setUpdate } from './settings';
import { useStore } from './store';
import { forgetTopics, loadTopics, onTopicEvent, rewatch, useTopics } from './topics';
import { checkPendingWifiJob, forgetRobotWifi } from './wifi';

let sse: SseClient | null = null;

export function handleEvent(ev: StudioEvent): void {
  useStore.getState().dispatch(ev);
  // A status the main store did not take (a replay, or no connection) says nothing about runs.
  useRuns.getState().onEvent(ev, useStore.getState().status === ev);
  useMap.getState().onEvent(ev);
  onDriveEvent(ev);
  onMappingEvent(ev);
  onTopicEvent(ev);
  if (ev.ev === 'update') {
    const { ev: _ev, ...info } = ev;
    void _ev;
    setUpdate(info);
  }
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
      // A network change cuts the link: the result is asked for once it is back.
      void checkPendingWifiJob();
      void rewatch().then(() => (useTopics.getState().loaded ? undefined : loadTopics()));
    }
    if (!connected && wasConnected) {
      forgetFiles();
      forgetRobotWifi();
      forgetTopics();
    }
    wasConnected = connected;
  });

  const stopHistory = startHistoryFeed();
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
        forgetRobotWifi();
        forgetTopics();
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
  void loadUpdateStatus();

  return () => {
    sse?.stop();
    sse = null;
    unsubscribe();
    stopHistory();
  };
}
