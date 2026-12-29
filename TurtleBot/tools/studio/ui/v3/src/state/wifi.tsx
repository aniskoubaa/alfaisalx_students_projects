/**
 * The Wi-Fi screen: this computer and the robot, the hotspot, saved networks and adding one.
 * The rules and the job's memory are the current interface's. Changing the network can cut the
 * link to the robot, so every change asks first. The Wi-Fi password is sent once and never kept.
 */
import { setupApi } from '../../../src/api/setup';
import type { SavedWifi } from '../../../src/api/setup-types';
import { POLL_EVERY_MS, pollStep, wifiView } from '../../../src/lib/wifi';
import type { PollState, WifiJob } from '../../../src/lib/wifi';
import { initialWifi, loadJob, saveJob, useWifi } from '../../../src/state/wifiStore';
import { confirm } from './dialogs';
import { usePrefs } from './prefs';
import { connected, watch } from './programs';
import { useRuns } from './runs';
import { useStore } from './store';

export { useWifi };

const say = (tone: 'info' | 'bad', text: string) => useStore.getState().notify(tone, text);
const epoch = () => useRuns.getState().epoch;
const clearJob = () => {
  useWifi.setState({ job: null });
  saveJob(null);
};

/** Counts the polling loops: only the newest one goes on. */
let polls = 0;
let polling = false;

export function resetWifi(): void {
  polls++;
  polling = false;
  useWifi.setState(initialWifi());
}

/** The connection is gone: what the robot said about its networks is no longer current. */
export function forgetRobotWifi(): void {
  useWifi.setState({ robot: null, robotErr: null, robotLoading: false });
}

/* ---------- reading ---------- */

export async function loadLaptop(): Promise<void> {
  useWifi.setState({ laptopLoading: true });
  const r = await setupApi.laptopNet();
  if (r.ok) {
    const { ok: _ok, ...net } = r;
    void _ok;
    useWifi.setState({ laptop: net, laptopErr: null, laptopLoading: false });
  } else useWifi.setState({ laptop: null, laptopErr: r.error, laptopLoading: false });
}

export async function loadRobotWifi(): Promise<void> {
  if (!connected()) {
    forgetRobotWifi();
    return;
  }
  const link = epoch();
  useWifi.setState({ robotLoading: true });
  const r = await setupApi.wifiInfo();
  if (link !== epoch()) return;
  if (r.ok) {
    const { ok: _ok, ...info } = r;
    void _ok;
    useWifi.setState({ robot: info, robotErr: null, robotLoading: false });
  } else useWifi.setState({ robot: null, robotErr: r.error, robotLoading: false });
}

export async function loadWifi(): Promise<void> {
  await Promise.all([loadLaptop(), loadRobotWifi()]);
}

/* ---------- hotspot ---------- */

export async function openWifiSettings(): Promise<void> {
  const r = await setupApi.laptopWifiSettings();
  if (!r.ok) say('bad', `Wi-Fi settings: ${r.error}`);
}

export async function joinHotspot(ssid: string): Promise<void> {
  const ok = await confirm({
    title: `Join ${ssid} with this computer?`,
    body: (
      <p>
        This computer leaves the network it is on now. If Studio reaches the robot over that
        network, the connection is cut. While on the hotspot this computer has no internet.
      </p>
    ),
    confirmLabel: `Join ${ssid}`,
  });
  if (!ok) return;
  const r = await setupApi.joinHotspot();
  if (!r.ok && r.needs_settings) {
    const open = await confirm({
      title: `Join ${ssid} yourself`,
      body: (
        <p>
          Studio cannot join the network for you on this computer. Open the Wi-Fi settings, pick{' '}
          <strong>{ssid}</strong> and enter its password (in the TurtleBot 4 manual, or ask whoever
          set up the robot).
        </p>
      ),
      confirmLabel: 'Open Wi-Fi settings',
    });
    if (open) await openWifiSettings();
    return;
  }
  if (!r.ok) {
    say('bad', `Join hotspot: ${r.error}`);
    return;
  }
  say(
    'info',
    r.warning ||
      r.message ||
      `Joining ${ssid}. This computer has no internet while it is on the hotspot.`,
  );
  setTimeout(() => void loadWifi(), 4000);
}

/* ---------- removing a saved network ---------- */

export async function removeWifi(x: SavedWifi): Promise<void> {
  const changed = watch();
  const ok = await confirm({
    title: `Remove “${x.name}” from the robot?`,
    body: (
      <p>
        A terminal window opens and asks for the robot&apos;s password to delete this saved network.
        The robot will no longer join it by itself. If the robot is on this network now, the
        connection can be cut.
      </p>
    ),
    confirmLabel: 'Open terminal',
    danger: true,
  });
  if (!ok) return;
  const why = changed();
  if (why) {
    say('bad', why);
    return;
  }
  const r = await setupApi.wifiRemove(x.name);
  if (!r.ok) say('bad', `Remove Wi-Fi was not confirmed: ${r.error}`);
  else say('info', 'Terminal opened. Finish there, then press Refresh.');
}

/* ---------- adding a network ---------- */

/** `takePsk` reads the password box and clears it, whether or not the question was confirmed. */
export async function addWifi(opts: {
  ssid: string;
  now: boolean;
  takePsk: () => string;
}): Promise<void> {
  const { ssid, now } = opts;
  const changed = watch();
  const ok = await confirm({
    title: `Add “${ssid}” to the robot?`,
    body: (
      <>
        <p>
          A terminal window opens. In it you type <strong>one password</strong>: the robot&apos;s
          own password (sudo asks for it before it changes system settings). Type it only in that
          window.
        </p>
        <p>
          The Wi-Fi password was typed here in Studio. Studio sends it once, through the secure
          link, to the robot&apos;s memory for at most 3 minutes. It is used to save the network and
          is never stored by Studio.
        </p>
        <p>
          Check the network name: it must match the Wi-Fi exactly, including capitals. The robot
          keeps its own hotspot as a backup. To undo it later, use Remove in the saved networks.
        </p>
        {now ? (
          <p className="stale">
            <strong>The robot will switch to this network now and test it.</strong> If it fails, it
            removes the entry and goes back to its current network. You may lose the connection for
            a moment. Join <strong>{ssid}</strong> on this computer too, then press Connect.
          </p>
        ) : (
          <p className="muted">
            The robot will use it the next time it starts, or when its current network is out of
            range.
          </p>
        )}
      </>
    ),
    confirmLabel: 'Open terminal',
  });
  const typed = opts.takePsk();
  if (!ok) return;
  const why = changed();
  if (why) {
    say('bad', why);
    return;
  }
  const r = await setupApi.wifiAdd(ssid, typed, now);
  if (!r.ok) {
    say('bad', `Add Wi-Fi was not confirmed: ${r.error}`);
    return;
  }
  if (!r.nonce) {
    say('info', 'Terminal opened. Finish there, then press Refresh.');
    return;
  }
  const job: WifiJob = { nonce: r.nonce, ssid, now, t: Date.now(), fake: !!r.fake };
  useWifi.setState({ job, jobAsked: false });
  saveJob(job);
  showJob(job, wifiView(job, null, false));
  void pollJob(job);
}

/* ---------- following the result ---------- */

function showJob(job: WifiJob, view: ReturnType<typeof wifiView>): void {
  useWifi.setState({ shown: job, jobView: view, jobFlag: null, jobErr: null, jobOpen: true });
}

export function closeJob(): void {
  polls++;
  polling = false;
  useWifi.setState({ shown: null, jobOpen: false });
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Ask for the result every 2 s until it is known, the robot is lost, or 150 s pass. */
export async function pollJob(first: WifiJob, sleep = defaultSleep): Promise<void> {
  const mine = ++polls;
  polling = true;
  const t0 = Date.now();
  let job = first;
  let state: PollState = { last: null, fails: 0 };
  for (;;) {
    const r = await setupApi.wifiStatus(job.nonce);
    if (mine !== polls) return;
    const answer = r.ok
      ? ({ ok: true, data: r } as const)
      : ({ ok: false, error: r.error } as const);
    const step = pollStep(job, state, answer, {
      connected: connected(),
      elapsedMs: Date.now() - t0,
    });
    state = step.state;
    if (step.base !== undefined) {
      job = { ...job, base: step.base };
      useWifi.setState({ job });
      saveJob(job);
    }
    useWifi.setState({ jobView: step.view, jobFlag: step.flag, jobErr: step.error ?? null });
    if (step.view.done) {
      polling = false;
      clearJob();
      if (connected()) void loadWifi();
      return;
    }
    if (step.stop) {
      polling = false;
      return;
    }
    await sleep(POLL_EVERY_MS);
    if (mine !== polls) return;
  }
}

/** After a new connection: ask once for the stored result of the last add. */
export async function checkPendingWifiJob(): Promise<void> {
  const s = useWifi.getState();
  const job = s.job ?? loadJob();
  if (!job || s.jobAsked || polling) return;
  if (Date.now() - job.t > 3600e3) {
    clearJob();
    return;
  }
  useWifi.setState({ job, jobAsked: true });
  const r = await setupApi.wifiStatus(job.nonce);
  if (!r.ok) {
    useWifi.setState({ jobAsked: false });
    return;
  }
  const v = wifiView(job, r, false);
  if (v.done) {
    clearJob();
    showJob(job, v);
    say(
      v.result === 'failed' || v.result === 'expired' ? 'bad' : 'info',
      `Adding “${job.ssid}” has a result: see Robot, Wi-Fi.`,
    );
  } else if (r.secret === 'none' && !r.join) clearJob();
  // Still joining: ask again at the next connection.
  else useWifi.setState({ jobAsked: false });
}

/** The address the robot got on the new network, put into the address box. */
export function fillAddress(ip: string): void {
  closeJob();
  usePrefs.setState({ hostBox: ip });
  window.location.hash = '#/robot';
  say('info', 'Address filled in. Press Connect.');
}
