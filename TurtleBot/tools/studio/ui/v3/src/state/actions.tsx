/** Everything the screen asks Studio to do. */
import { api } from '../../../src/api';
import { latestId } from '../../../src/screens/events/alerts';
import { EstopSteps } from '../components/EstopSteps';
import { alertsLoaded } from './alerts';
import { cancelPendingConfirms, confirm, inform } from './dialogs';
import { applyAnswer } from './prefs';
import { useRuns } from './runs';
import { useStore } from './store';
import { useTripStore } from './trip';

const st = () => useStore.getState();
const set = useStore.setState;

/* ---------- e-stop ---------- */

let estopBusy = false;
/** Counts the presses, so that a release started earlier cannot clear a newer stop. */
let presses = 0;

/** For checks that must not outlive a press. */
export const estopPresses = (): number => presses;

export async function triggerEstop(): Promise<void> {
  // Every press answers an open question "no", also one made while an answer is still awaited.
  presses++;
  cancelPendingConfirms();
  // A go / no-go list from before the press says nothing any more.
  useTripStore.getState().forget();
  // The stop ends every program: their ends are a stop, not a failure.
  useRuns.getState().markStop('all');
  if (estopBusy) return;
  estopBusy = true;
  set({ stop: { phase: 'sending' } });
  st().note('warn', 'You pressed E-stop.');
  try {
    const r = await api().estop();
    if (r.ok) {
      set({ stop: { phase: 'sent' } });
      st().note('info', 'The e-stop request was accepted.');
    } else {
      set({ stop: { phase: 'failed', error: r.error } });
      st().note('bad', 'The e-stop may have failed: ' + r.error);
    }
    void inform({
      key: 'estop-result',
      title: r.ok ? 'E-stop sent' : 'The e-stop may have failed',
      danger: !r.ok,
      body: r.ok ? (
        <>
          <p>Drive motors should be off. Check that the robot has stopped.</p>
          <EstopSteps steps={r} />
        </>
      ) : (
        <p>{r.error} Hold the robot or switch off its power if it still moves.</p>
      ),
    });
  } finally {
    estopBusy = false;
  }
}

export async function releaseEstop(): Promise<void> {
  const ok = await confirm({
    title: 'Release the e-stop?',
    body: (
      <p>
        This turns drive power back on. Release only when the area around the robot is clear and the
        cause is fixed.
      </p>
    ),
    confirmLabel: 'Release e-stop',
    danger: true,
  });
  if (!ok) return;
  // Sent now, the release could overtake the stop.
  if (estopBusy) {
    st().notify('bad', 'The E-stop is still being sent. Try again when it has answered.');
    return;
  }
  const before = presses;
  const r = await api().bridge('estop_release');
  if (!r.ok) {
    st().notify('bad', 'Release e-stop: ' + r.error);
    return;
  }
  if (presses !== before) return;
  // No timeline line from here: Studio's own alert writes it when the robot reports the release.
  set({ stop: null, reportedStop: null, notice: { tone: 'info', text: 'E-stop released.' } });
}

/* ---------- connection ---------- */

async function request(call: () => Promise<{ ok: true } | { ok: false; error: string }>) {
  set({ busy: true, requestError: null });
  try {
    const r = await call();
    if (!r.ok) set({ requestError: r.error });
    return r;
  } finally {
    set({ busy: false });
  }
}

/** True when Studio accepted the connection. */
export async function connect(host?: string): Promise<boolean> {
  return (await request(() => api().connect(host?.trim() || undefined))).ok;
}

export async function disconnect(): Promise<void> {
  await request(() => api().disconnect());
}

/** A simulated robot for planning and rehearsing. Leaving it is an ordinary disconnect. */
export async function startPractice(): Promise<void> {
  await request(() => api().post('/api/practice', {}, { timeoutMs: 40_000 }));
}

export async function stopReconnecting(): Promise<void> {
  await request(() => api().reconnectCancel());
}

export async function findRobot(): Promise<void> {
  const r = await request(() => api().discover());
  if (r.ok && 'candidates' in r) {
    set({ candidates: r.candidates as ReturnType<typeof st>['candidates'], searched: true });
  }
}

export async function searchNetwork(): Promise<void> {
  if (st().search) return;
  set({ search: { done: 0, total: 0 } });
  const r = await request(() => api().deepDiscover());
  set({ search: null });
  if (r.ok && 'candidates' in r) {
    set({ candidates: r.candidates as ReturnType<typeof st>['candidates'], searched: true });
  }
}

export async function setupKeyLogin(): Promise<void> {
  const ok = await confirm({
    title: 'Set up key login',
    body: (
      <p>
        A terminal window opens and asks for the <strong>robot password</strong>. Type it{' '}
        <strong>in that terminal window</strong>. This app never sees or stores it.
      </p>
    ),
    confirmLabel: 'Open terminal window',
  });
  if (!ok) return;
  const r = await api().setupKey();
  if (r.ok) {
    st().notify('info', 'Terminal opened. Finish the key setup there, then press Connect.');
  } else st().notify('bad', 'Key setup: ' + r.error);
}

/* ---------- loading ---------- */

export async function loadSettings(): Promise<void> {
  const r = await api().settings();
  if (!r.ok) return;
  applyAnswer(r);
  const { hotspot_ssid: ssid, hotspot_addr: addr } = r.settings;
  if (ssid && addr) set({ hotspot: { ssid, addr } });
}

/** Alerts are not replayed on the event stream, so they are fetched when it opens. */
export async function loadAlerts(): Promise<void> {
  const r = await api().alerts();
  if (r.ok && Array.isArray(r.alerts)) {
    st().addAlerts(r.alerts);
    alertsLoaded(latestId(r.alerts));
  }
}
