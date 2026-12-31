/**
 * "Set robot position": the person says on the live map where the robot really is. It only corrects
 * navigation's estimate and never moves the robot.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { ApiResult, BridgeAnswers } from '../../../src/api';
import { confirm, inform } from '../state/dialogs';
import { useStore } from '../state/store';
import type { Point, Pose } from './math';
import { useMap } from './store';

/** off → point → heading → confirm → sending → off */
export type Phase = 'off' | 'point' | 'heading' | 'confirm' | 'sending';

interface Placement {
  phase: Phase;
  /** Map metres. */
  at: Point | null;
  /** Radians in the map frame, counter-clockwise from +x. */
  yaw: number;
}

const OFF: Placement = { phase: 'off', at: null, yaw: 0 };
export const useRelocate = create<Placement>(() => OFF);

export const TURN_STEP = (10 * Math.PI) / 180;

export const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
export const headingTo = (from: Point, to: Point): number =>
  Math.atan2(to.y - from.y, to.x - from.x);

/** Placement is open: the next clicks on the map are for it. */
export const isPlacing = (phase: Phase): boolean =>
  phase === 'point' || phase === 'heading' || phase === 'confirm';

export function startPlacing(): void {
  if (useRelocate.getState().phase === 'off') useRelocate.setState({ ...OFF, phase: 'point' });
}

export function placeAt(at: Point, yaw: number): void {
  useRelocate.setState({ phase: 'heading', at, yaw: wrapAngle(yaw) });
}

export function setHeading(yaw: number): void {
  useRelocate.setState({ yaw: wrapAngle(yaw) });
}

let question: AbortController | null = null;

/** Takes back the placement and any open question. A request already sent cannot be taken back. */
export function cancelPlacing(): void {
  question?.abort();
  question = null;
  if (isPlacing(useRelocate.getState().phase)) useRelocate.setState(OFF);
}

export async function askRelocate(): Promise<void> {
  const { phase, at, yaw } = useRelocate.getState();
  if (phase !== 'heading' || !at) return;
  useRelocate.setState({ phase: 'confirm' });
  const mine = new AbortController();
  question = mine;
  const yes = await confirm({
    title: 'Set the robot position here?',
    body: (
      <>
        <p>This only tells navigation where the robot is. Nothing moves.</p>
        <p>
          x {at.x.toFixed(2)} m, y {at.y.toFixed(2)} m, facing the way of the arrow (
          {Math.round((yaw * 180) / Math.PI)}° from the map's x axis).
        </p>
      </>
    ),
    confirmLabel: 'Set position',
    signal: mine.signal,
  });
  if (mine.signal.aborted) return;
  question = null;
  if (!yes) {
    useRelocate.setState(OFF);
    return;
  }
  await send({ ...at, yaw });
}

export interface Outcome {
  tone: 'info' | 'warn' | 'bad';
  title: string;
  text: string;
  /** false only when the robot said it did not take the position. */
  mayBeApplied: boolean;
}

const CHECK = 'Check that the lidar points match the walls on the map.';

/** Success is only said for an answer that says so. */
export function relocateOutcome(r: ApiResult<BridgeAnswers['relocate']>): Outcome {
  if (!r.ok && r.error.startsWith('Position not set: ')) {
    return { tone: 'bad', title: 'Position not set', text: r.error, mayBeApplied: false };
  }
  if (r.ok && r.sent === true) {
    const said = r.message ? ` The robot said: ${r.message}` : '';
    return r.confirmed === true
      ? {
          tone: 'info',
          title: 'Robot position set',
          text: 'Navigation confirmed the new position.' + said,
          mayBeApplied: true,
        }
      : {
          tone: 'warn',
          title: 'Position sent, not confirmed',
          text: `The position was sent but not confirmed. ${CHECK}${said}`,
          mayBeApplied: true,
        };
  }
  const why = r.ok ? r.message || 'the answer could not be understood' : r.error;
  return {
    tone: 'warn',
    title: 'The position may not be set',
    text: `Studio does not know whether the position was applied: it may or may not have been. ${CHECK} (${why})`,
    mayBeApplied: true,
  };
}

async function send(pose: Pose): Promise<void> {
  useRelocate.setState({ ...OFF, phase: 'sending' });
  let out: Outcome;
  try {
    out = relocateOutcome(
      await api().bridge('relocate', { ...pose, confirm: true }, { timeoutMs: 55_000 }),
    );
  } finally {
    useRelocate.setState(OFF);
  }
  // The position jumps: a path drawn across the jump would be one the robot never drove.
  if (out.mayBeApplied) useMap.setState({ trail: [] });
  useStore.getState().note(out.tone, `${out.title}. ${out.text}`);
  void inform({
    key: 'relocate-result',
    title: out.title,
    danger: out.tone === 'bad',
    body: <p>{out.text}</p>,
  });
}
