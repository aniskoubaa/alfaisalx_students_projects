/** The connection as named steps, what failed and the next thing to try. */
import type { ConnEvent, HelloEvent, SseStatus } from '../../../src/api';

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';
export type StepState = 'done' | 'working' | 'failed' | 'waiting' | 'unknown';

export const STEP_WORDS: Record<StepState, string> = {
  done: 'Done',
  working: 'In progress',
  failed: 'Failed',
  waiting: 'Not started',
  unknown: 'Unknown',
};

export const STEP_NAMES = [
  'Studio is running on this computer',
  'Find the robot on the network',
  'Sign in to the robot with ssh',
  'Start the robot program',
  'Receive data from the robot',
] as const;

export interface Step {
  name: string;
  state: StepState;
}

export type FailureKind =
  | 'studio'
  | 'no_ssh'
  | 'unreachable'
  | 'no_answer'
  | 'key_not_set_up'
  | 'key_missing'
  | 'host_key'
  | 'gave_up'
  | 'no_ros'
  | 'other';

export interface Failure {
  kind: FailureKind;
  what: string;
  next: string;
}

export interface ConnReport {
  label: string;
  tone: Tone;
  steps: Step[];
  failure: Failure | null;
}

export interface ConnInput {
  sse: SseStatus;
  conn: ConnEvent | null;
  hello: HelloEvent | null;
  /** A status report arrived in the last 3 s. */
  live: boolean;
  /** Studio was started again and refuses this window. */
  refused: boolean;
  hotspot?: { ssid: string; addr: string };
}

const HOTSPOT = { ssid: 'Turtlebot4', addr: '10.42.0.1' };

function steps(...states: StepState[]): Step[] {
  return STEP_NAMES.map((name, i) => ({ name, state: states[i] ?? 'waiting' }));
}

function errorKind(c: ConnEvent): FailureKind {
  const e = c.error ?? '';
  if (/robot did not answer/i.test(e)) return 'no_answer';
  switch (c.kind) {
    case 'no_ssh':
    case 'unreachable':
    case 'key_not_set_up':
    case 'key_missing':
    case 'host_key':
    case 'gave_up':
      return c.kind;
    default:
      return 'other';
  }
}

export function nextStep(kind: FailureKind, hotspot = HOTSPOT): string {
  switch (kind) {
    case 'studio':
      return 'Check that Studio is still running, then press Retry. If it was closed, open it again from its shortcut.';
    case 'no_ssh':
      return 'Install the OpenSSH client on this computer, then start Studio again. The setup steps in the current interface show how.';
    case 'unreachable':
      return `Check that the robot is on. Read its address from the screen on its front panel, type it in the address box and press Connect. With no known Wi-Fi in range the robot starts its own hotspot: join "${hotspot.ssid}" on this computer and connect to ${hotspot.addr}.`;
    case 'no_answer':
      return 'Wait a minute, because the robot may still be starting, then press Connect again. If it fails the same way, restart the robot.';
    case 'key_not_set_up':
      return 'Press Set up key login. A terminal window opens and you type the robot password there, never in Studio.';
    case 'key_missing':
      return 'This computer has no key for the robot yet. Run the setup steps in the current interface.';
    case 'host_key':
      return "The robot's identity key is not one you trusted, or it changed. Ask the person who looks after the robot, then compare and trust it in the setup steps of the current interface.";
    case 'gave_up':
      return 'Check that the robot is on and on the same network as this computer, then press Connect.';
    case 'no_ros':
      return 'Restart the robot, wait for its start-up chime, then connect again. The health check in the current interface says more.';
    default:
      return 'Press Connect again. If it fails the same way, run the diagnostics under Settings and help in the current interface.';
  }
}

export function connectionReport(input: ConnInput): ConnReport {
  const { sse, conn, hello, live, refused } = input;
  const fail = (kind: FailureKind, what: string): Failure => ({
    kind,
    what,
    next: nextStep(kind, input.hotspot),
  });

  if (refused) {
    return {
      label: 'Window out of date',
      tone: 'bad',
      steps: steps('failed', 'unknown', 'unknown', 'unknown', 'unknown'),
      failure: {
        kind: 'studio',
        what: 'Studio was started again and does not accept this window.',
        next: 'Close this window and open Studio again from its own shortcut.',
      },
    };
  }
  if (sse.state === 'down') {
    return {
      label: 'Studio not responding',
      tone: 'bad',
      steps: steps('failed', 'unknown', 'unknown', 'unknown', 'unknown'),
      failure: fail('studio', 'This window lost its link to Studio.'),
    };
  }
  if (sse.state !== 'open' || !conn) {
    return {
      label: 'Unknown',
      tone: 'neutral',
      steps: steps('working', 'unknown', 'unknown', 'unknown', 'unknown'),
      failure: null,
    };
  }

  const report = (label: string, tone: Tone, s: Step[], failure: Failure | null = null) => ({
    label,
    tone,
    steps: s,
    failure,
  });

  switch (conn.state) {
    case 'discovering':
      return report('Searching for the robot', 'warn', steps('done', 'working'));
    case 'connecting':
      return report('Connecting', 'warn', steps('done', 'done', 'working'));
    case 'connected': {
      // The simulated robot has no ROS by design.
      if (hello?.ros === false && !hello.fake) {
        return report(
          'Connected, ROS not available',
          'bad',
          steps('done', 'done', 'done', 'failed', 'waiting'),
          fail('no_ros', 'The robot program started, but ROS 2 is not available on the robot.'),
        );
      }
      return report(
        'Connected',
        live ? 'ok' : 'warn',
        steps('done', 'done', 'done', 'done', live ? 'done' : 'working'),
      );
    }
    case 'reconnecting':
      return report('Reconnecting', 'warn', steps('done', 'working'), {
        kind: 'unreachable',
        what: `The connection was lost${conn.error ? ': ' + conn.error : ''}.`,
        next: 'Studio tries again by itself. Check that the robot is on and in range, or press Try again now.',
      });
    case 'disconnected':
      if (conn.kind === 'gave_up') {
        return report(
          'Not connected',
          'bad',
          steps('done', 'failed'),
          fail('gave_up', conn.error || 'Studio stopped trying to reconnect.'),
        );
      }
      return report('Not connected', 'neutral', steps('done'));
    default: {
      const kind = errorKind(conn);
      const what = conn.error || 'The connection failed and Studio gave no reason.';
      let s: Step[];
      if (kind === 'no_ssh') s = steps('failed');
      else if (kind === 'unreachable') s = steps('done', 'failed');
      else if (kind === 'no_answer') s = steps('done', 'done', 'unknown', 'failed');
      else if (kind === 'key_not_set_up' || kind === 'key_missing' || kind === 'host_key')
        s = steps('done', 'done', 'failed');
      else if (/^connection lost/i.test(what)) s = steps('done', 'done', 'done', 'done', 'failed');
      else s = steps('done', conn.host ? 'done' : 'unknown', 'unknown', 'failed');
      return report('Connection problem', 'bad', s, fail(kind, what));
    }
  }
}
