/**
 * Manual driving: arming, the send loop, and every reason to stop. The speed and send-rate rules
 * are the TeleopController of the 2.x interface; this file connects it to the 3.0 screen.
 * Nothing is sent before driving is armed, and every way out of driving goes through endDrive.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { StudioEvent } from '../../../src/api';
import {
  PAGE_ID,
  getTeleopLimits,
  putTeleopLimits,
  teleopArm,
  teleopSend,
} from '../../../src/api/live';
import {
  DEFAULT_LIMITS,
  DRIVE_KEYS,
  HARD_LIMITS,
  TeleopController,
  axesFromKeys,
  clampLimits,
} from '../../../src/features/teleop/controller';
import type { DriveDir, Limits, TeleopCommand } from '../../../src/features/teleop/controller';
import { isBusy } from '../../../src/features/mapping/model';
import { isLive } from '../logic/robot';
import { confirm, useDialogs } from './dialogs';
import { currentInfo, useMapping } from './mapping';
import { applySettings, usePrefs } from './prefs';
import { alone, connected, dockedNow, motionBlocker, refuse, robotBusy, watch } from './programs';
import type { Outcome } from './programs';
import { useStore } from './store';

export const BEGINNER_MAX_LINEAR = 0.15;
const TICK_MS = 50;
/** Three sends in a row with no answer from Studio end driving. */
const MAX_FAILS = 3;
/** While armed, Studio's settings are read again: another window can switch beginner mode on. */
const SETTINGS_MS = 2000;
const LIMITS_SAVE_MS = 400;

export type DrivePhase = 'off' | 'arming' | 'armed';

interface DriveState {
  phase: DrivePhase;
  /** Why driving stopped by itself or was switched off. */
  reason: string | null;
  /** The speeds chosen with the sliders, as saved in Studio. */
  limits: Limits;
  caps: Limits;
  /** What the robot was last told, as the robot's program answered. */
  echo: { vx: number; wz: number } | null;
  moving: boolean;
  armedAt: number;
  /** Changes at every stop, so that a finger still on the stick drops it. */
  stickKey: number;
}

const initial = (): DriveState => ({
  phase: 'off',
  reason: null,
  limits: DEFAULT_LIMITS,
  caps: HARD_LIMITS,
  echo: null,
  moving: false,
  armedAt: 0,
  stickKey: 0,
});

export const useDrive = create<DriveState>()(initial);

const controller = new TeleopController(DEFAULT_LIMITS);
const keys = new Set<DriveDir>();
let stick = { forward: 0, turn: 0 };
let timer: ReturnType<typeof setInterval> | null = null;
let settingsTimer: ReturnType<typeof setInterval> | null = null;
let inflight = false;
let fails = 0;
/** Counts the stops: an arm request started before one is out of date. */
let stops = 0;
let lastStop = '';
/** Counts the arms: an answer to an older one says nothing now. */
let session = 0;
let limitsTimer: ReturnType<typeof setTimeout> | null = null;
let limitsChanged = 0;

/* ---------- speed limits ---------- */

/** The highest forward speed allowed. Beginner mode not known counts as on. */
export const linearCap = (beginner: boolean | null, cap: number): number =>
  beginner === false ? cap : Math.min(cap, BEGINNER_MAX_LINEAR);

export function effectiveLimits(s: { limits: Limits; caps: Limits }, beginner: boolean | null) {
  return {
    linear: Math.min(s.limits.linear, linearCap(beginner, s.caps.linear)),
    angular: Math.min(s.limits.angular, s.caps.angular),
  };
}

function applyLimits(): void {
  controller.setLimits(effectiveLimits(useDrive.getState(), usePrefs.getState().beginner));
}

export async function loadLimits(): Promise<void> {
  const asked = limitsChanged;
  const r = await getTeleopLimits();
  if (!r.ok || asked !== limitsChanged) return;
  const caps = clampLimits({ linear: r.max_linear, angular: r.max_angular });
  useDrive.setState({
    caps,
    limits: clampLimits({ linear: r.linear, angular: r.angular }, caps),
  });
  applyLimits();
}

function stopTimers(): void {
  if (timer) clearInterval(timer);
  if (settingsTimer) clearInterval(settingsTimer);
  timer = null;
  settingsTimer = null;
}

async function readSettings(): Promise<void> {
  const mine = session;
  const r = await api().settings();
  if (r.ok && mine === session && controller.armed) applySettings(r.settings);
}

/** A slider moved: used at once, and saved in Studio shortly after. */
export function changeLimits(next: Limits): void {
  const limits = clampLimits(next, useDrive.getState().caps);
  limitsChanged++;
  useDrive.setState({ limits });
  applyLimits();
  if (limitsTimer) clearTimeout(limitsTimer);
  limitsTimer = setTimeout(() => {
    void putTeleopLimits(limits.linear, limits.angular).then((r) => {
      if (!r.ok) useStore.getState().notify('bad', 'Could not save the speed limits: ' + r.error);
    });
  }, LIMITS_SAVE_MS);
}

/* ---------- stopping ---------- */

/**
 * Stop driving. Sends zero through `teleop_arm off`; `remote` false when the robot's program has
 * already switched driving off (sending it then could switch another window off).
 */
export function endDrive(reason: string, remote = true): void {
  stops++;
  lastStop = reason;
  const { phase, stickKey } = useDrive.getState();
  if (phase === 'off') return;
  controller.disarm();
  keys.clear();
  stick = { forward: 0, turn: 0 };
  stopTimers();
  useDrive.setState({ phase: 'off', reason, echo: null, moving: false, stickKey: stickKey + 1 });
  if (remote) void teleopArm(false, reason.slice(0, 60));
}

const REASONS: Record<string, string> = {
  'e-stop': 'The E-stop was pressed.',
  disarmed: 'Driving was switched off.',
  'bridge shutting down': 'The robot link ended.',
  'bridge ended': 'The robot link ended.',
};

/** The arm state as the robot's program reports it. */
export function onDriveEvent(ev: StudioEvent): void {
  if (ev.ev !== 'teleop' || useDrive.getState().phase === 'off') return;
  if (ev.armed) {
    if (ev.client && ev.client !== PAGE_ID) {
      endDrive('Driving was taken over by another window.', false);
    }
    return;
  }
  const why = ev.reason ?? 'disarmed';
  endDrive(REASONS[why] ?? why, false);
}

/* ---------- sending ---------- */

async function send(cmd: TeleopCommand): Promise<void> {
  const zero = cmd.vx === 0 && cmd.wz === 0;
  // A zero always goes out. A moving command is dropped while the last one is unanswered.
  if (inflight && !zero) return;
  inflight = true;
  const mine = session;
  try {
    const r = await teleopSend(cmd.vx, cmd.wz, cmd.seq);
    if (mine !== session || !controller.armed) return;
    if (r.ok) {
      fails = 0;
      if (r.ignored) return;
      const vx = r.vx ?? cmd.vx;
      const wz = r.wz ?? cmd.wz;
      useDrive.setState({ echo: { vx, wz }, moving: vx !== 0 || wz !== 0 });
    } else if (r.network) {
      if (++fails >= MAX_FAILS) endDrive('Lost contact with Studio while driving.');
    } else {
      endDrive(r.error, !r.error.includes('another window'));
    }
  } finally {
    inflight = false;
  }
}

function pump(): void {
  if (!controller.armed) return;
  // No event says that the reports stopped, so it is asked for here.
  if (!isLive(useStore.getState(), Date.now())) {
    endDrive('Studio has not heard from the robot for a few seconds.');
    return;
  }
  const cmd = controller.tick(performance.now());
  if (cmd) void send(cmd);
}

/** The keys and the stick together: the stick wins while it is away from the centre. */
function apply(): void {
  if (!controller.armed) return;
  const from = stick.forward !== 0 || stick.turn !== 0 ? stick : axesFromKeys(keys);
  const zero = controller.setInput(from.forward, from.turn, performance.now());
  if (zero) void send(zero);
  else pump();
}

export function setStick(forward: number, turn: number): void {
  if (!controller.armed) return;
  stick = { forward, turn };
  apply();
}

function releaseAll(): void {
  keys.clear();
  stick = { forward: 0, turn: 0 };
  apply();
}

/* ---------- arming ---------- */

/** Why driving cannot be armed right now, or null. */
export function armBlocker(now = Date.now()): string | null {
  if (!connected()) return 'Connect to the robot first.';
  if (!isLive(useStore.getState(), now)) {
    return 'Studio has not heard from the robot for a few seconds.';
  }
  const docked = dockedNow(now);
  if (docked === undefined) return 'Studio does not know whether the robot is on the dock.';
  if (docked) return 'The robot is on the dock. Undock it first.';
  return mappingBlocker() ?? motionBlocker();
}

const MAPPING_BUSY = 'Driving is off while the robot starts, saves or stops mapping.';

/** New robot processes can stall the base, so nothing is driven while mapping changes state. */
function mappingBlocker(): string | null {
  const { pending } = useMapping.getState();
  const asking = pending !== null && pending !== 'reset';
  return asking || isBusy(currentInfo()) ? MAPPING_BUSY : null;
}

async function checkedArm(pad: () => HTMLElement | null): Promise<Outcome> {
  if (useDrive.getState().phase !== 'off') return refuse(null);
  const changed = watch();
  const before = stops;
  let why = armBlocker();
  if (why) return refuse(why);
  useDrive.setState({ reason: null, echo: null });
  const settings = await api().settings();
  if (!settings.ok) {
    return refuse(`Studio could not read its settings, so driving is off. ${settings.error}`);
  }
  applySettings(settings.settings);

  const blocked = (): string | null =>
    changed() ?? (stops === before ? null : `Driving was not armed. ${lastStop}`) ?? armBlocker();
  why = blocked();
  if (why) return refuse(why);
  const yes = await confirm({
    title: 'Arm driving? The robot will move when you use the keys or the stick',
    body: (
      <>
        <p>
          While driving is armed, W, A, S, D, the arrow keys and the stick move the robot. Letting
          go stops it. Space, Escape or the E-stop button stops it.
        </p>
        <p>
          <strong>Nothing stops it for obstacles.</strong> Keep about 1 m clear around it.
        </p>
      </>
    ),
    check: 'I am next to the robot and the way is clear',
    confirmLabel: 'Arm driving',
    after: pad,
  });
  if (!yes) return refuse(changed());
  why = blocked();
  if (why) return refuse(why);

  useDrive.setState({ phase: 'arming' });
  pad()?.focus({ preventScroll: true });
  /** A stop while arming has already set the screen to off. */
  const giveUp = (error: string): Outcome => {
    useDrive.setState({ phase: 'off' });
    return refuse(error);
  };
  const other = await robotBusy();
  why = blocked() ?? other;
  if (why) return giveUp(why);
  const r = await teleopArm(true);
  if (!r.ok) {
    // With no answer the robot may be armed: switch it off.
    if (r.network) void teleopArm(false, 'arm not answered');
    return giveUp(r.error);
  }
  why = blocked();
  if (why) {
    void teleopArm(false, 'cancelled');
    return giveUp(why);
  }
  session++;
  keys.clear();
  stick = { forward: 0, turn: 0 };
  fails = 0;
  inflight = false;
  controller.arm();
  applyLimits();
  useDrive.setState({ phase: 'armed', reason: null, moving: false, armedAt: Date.now() });
  timer = setInterval(pump, TICK_MS);
  settingsTimer = setInterval(() => void readSettings(), SETTINGS_MS);
  pad()?.focus({ preventScroll: true });
  return { ok: true, runId: 'driving' };
}

export const armDrive = (pad: () => HTMLElement | null): Promise<Outcome> =>
  alone('driving', () => checkedArm(pad));

/* ---------- the Drive screen ---------- */

/** Keys that belong to something else: typing, a slider, an open question. */
const NOT_FOR_DRIVING =
  'input:not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable="true"],[contenteditable=""],[role=dialog]';

function onKeyDown(e: KeyboardEvent): void {
  if (!controller.armed || e.ctrlKey || e.metaKey || e.altKey) return;
  const dir = DRIVE_KEYS[e.key.toLowerCase()];
  if (!dir || (e.target instanceof Element && e.target.closest(NOT_FOR_DRIVING))) return;
  // Only for driving: the map must not move with the same key.
  e.preventDefault();
  e.stopPropagation();
  // A key that was held before arming must be pressed again.
  if (e.repeat) return;
  keys.add(dir);
  apply();
}

function onKeyUp(e: KeyboardEvent): void {
  const dir = DRIVE_KEYS[e.key.toLowerCase()];
  if (dir && keys.delete(dir)) apply();
}

/**
 * Listens while the Drive screen is open and ends driving whenever the page cannot be trusted to
 * see a key being let go. The function it returns ends driving and stops listening.
 */
export function watchDrive(): () => void {
  const onBlur = () => endDrive('The window lost focus.');
  const onHidden = () => {
    if (document.visibilityState === 'hidden') endDrive('The window was hidden.');
  };
  const onLeave = () => endDrive('You left the page.');
  const unsubscribe = [
    useStore.subscribe((s) => {
      if (s.stop !== null || s.reportedStop === true || s.status?.estop?.on === true) {
        endDrive('The E-stop was pressed.');
      } else if (s.sse.state !== 'open') endDrive('The link to Studio was lost.');
      else if (s.conn?.state !== 'connected') endDrive('The robot connection was lost.');
      else if (
        useDrive.getState().phase === 'armed' &&
        s.status?.teleop?.armed === false &&
        s.statusAt > useDrive.getState().armedAt + 1500
      ) {
        endDrive('Studio reports that driving is off.', false);
      }
    }),
    useDialogs.subscribe((s) => {
      if (s.stack.length && useDrive.getState().phase !== 'off') endDrive('A message opened.');
    }),
    usePrefs.subscribe(applyLimits),
    useMapping.subscribe(() => {
      if (mappingBlocker()) endDrive(MAPPING_BUSY);
    }),
  ];
  window.addEventListener('blur', onBlur);
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('contextmenu', releaseAll);
  document.addEventListener('visibilitychange', onHidden);
  // Before the page's own handlers, so that none of them can act on a drive key or hide its end.
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  return () => {
    endDrive('You left the Drive screen.');
    for (const off of unsubscribe) off();
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('pagehide', onLeave);
    window.removeEventListener('contextmenu', releaseAll);
    document.removeEventListener('visibilitychange', onHidden);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('keyup', onKeyUp, true);
  };
}

/** For tests: a clean start. */
export function resetDrive(): void {
  stopTimers();
  if (limitsTimer) clearTimeout(limitsTimer);
  limitsTimer = null;
  controller.disarm();
  keys.clear();
  stick = { forward: 0, turn: 0 };
  inflight = false;
  fails = 0;
  useDrive.setState(initial());
}
