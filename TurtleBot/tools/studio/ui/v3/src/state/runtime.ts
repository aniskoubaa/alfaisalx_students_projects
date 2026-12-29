/** Listens to Studio and keeps the stores up to date. */
import { BAD_TOKEN, api, createSseClient } from '../../../src/api';
import type { SseClient, StudioEvent } from '../../../src/api';
import { parseUrlOptions, shouldAutoOpenWizard } from '../../../src/lib/urlOptions';
import { fmtAlertTime } from '../../../src/screens/events/alerts';
import { useMap } from '../map/store';
import { loadAlerts, loadSettings } from './actions';
import { useSeen } from './alerts';
import { startHistoryFeed } from './charts';
import { onDriveEvent } from './drive';
import { onMappingEvent } from './mapping';
import { usePrefs } from './prefs';
import { forgetFiles, refreshRuns } from './programs';
import { useRuns } from './runs';
import { useRouteStore } from './routes';
import { loadUpdateStatus, setUpdate } from './settings';
import { useStore } from './store';
import { forgetTopics, loadTopics, onTopicEvent, rewatch, useTopics } from './topics';
import { useTripStore } from './trip';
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
  if (ev.ev === 'alert' && ev.severity === 'critical') {
    const text = `Critical at ${fmtAlertTime(ev.t)}: ${ev.text}`;
    useStore.setState({ notice: { tone: 'bad', text } });
  }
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
  let wasPractice = useStore.getState().conn?.practice === true;
  const unsubscribe = useStore.subscribe((s) => {
    // Nothing drawn, planned or stopped carries over between practice and a robot.
    const practice = s.conn ? s.conn.practice === true : wasPractice;
    if (practice !== wasPractice) {
      const left = wasPractice;
      wasPractice = practice;
      useRouteStore.getState().reset();
      useTripStore.getState().reset();
      if (left) {
        useMap.getState().clear();
        useStore.setState({ stop: null, reportedStop: null });
      }
    }
    const connected = s.conn?.state === 'connected';
    if (connected && !wasConnected) {
      void api().bridge('status_on', { period: 1.0 });
      // After a reload or a lost link: what is running, as the robot says it.
      void refreshRuns();
      // A network change cuts the link: the result is asked for once it is back.
      if (!practice) void checkPendingWifiJob();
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
        useSeen.setState({ loaded: false });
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
  // The first run on this computer opens the setup wizard (?wizard=1 and ?nowizard too).
  const options = parseUrlOptions(window.location.search, window.location.hash);
  void loadSettings().then(() => {
    if (shouldAutoOpenWizard(options, usePrefs.getState().settings.setup_done)) {
      window.location.hash = '#/robot/setup';
    }
  });
  void loadUpdateStatus();

  return () => {
    sse?.stop();
    sse = null;
    unsubscribe();
    stopHistory();
  };
}
