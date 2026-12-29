import { StudioClient, setApi } from '../../../src/api';
import { useMap } from '../map/store';
import { resetSeen } from '../state/alerts';
import { useDialogs } from '../state/dialogs';
import { resetDrive } from '../state/drive';
import { resetEditor } from '../state/editor';
import { resetMappingStore } from '../state/mapping';
import { resetMenu } from '../state/menu';
import { resetPrefs } from '../state/prefs';
import { resetPrograms } from '../state/programs';
import { useRuns } from '../state/runs';
import { useRouteStore } from '../state/routes';
import { resetSettings } from '../state/settings';
import { closeSetup } from '../state/setup';
import { useStore } from '../state/store';
import { resetSync } from '../state/sync';
import { resetHistory } from '../state/charts';
import { resetTopics } from '../state/topics';
import { useTripStore } from '../state/trip';
import { resetWifi } from '../state/wifi';

export interface Call {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

type Handler = (call: Call) => unknown | Promise<unknown>;

/** Install a client whose fetch is a function: records every call and answers with JSON. */
export function installApi(handler: Handler = () => ({ ok: true })) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      path: String(url),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    };
    calls.push(call);
    const out = await handler(call);
    return new Response(JSON.stringify(out ?? { ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const client = new StudioClient({ token: 'tok', fetchImpl });
  setApi(client);
  return { client, calls };
}

export function resetStores(): void {
  useStore.getState().reset();
  useDialogs.setState({ stack: [] });
  useRouteStore.getState().reset();
  useTripStore.getState().reset();
  useRuns.getState().reset();
  resetPrefs();
  resetPrograms();
  resetDrive();
  resetEditor();
  resetSync();
  resetMenu();
  resetMappingStore();
  resetWifi();
  resetSettings();
  resetTopics();
  resetHistory();
  closeSetup();
  resetSeen();
  sessionStorage.clear();
  useMap.getState().clear();
  useMap.setState({ bridgePid: null, mapping: null });
}

/** A live, connected robot: stream open, connected, and a trusted status report. */
export function connectedStatus(extra: Record<string, unknown> = {}): void {
  const s = useStore.getState();
  s.setSse({ state: 'open', attempt: 0, retryAt: null });
  s.dispatch({ ev: 'conn', state: 'connected', host: 'turtlebot4', via: 'cable' });
  const status = {
    ev: 'status' as const,
    battery: { percent: 76 },
    dock: { is_docked: false },
    estop: { on: false },
    ...extra,
  };
  s.dispatch(status); // the first one on a new stream is not trusted
  s.dispatch(status);
}
