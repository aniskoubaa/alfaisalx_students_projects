/** Which lesson steps are done. Only the robot's state or a real, successful end counts. */
import type { Run } from '../state/runs';

export type Step = 'done' | 'todo' | 'unknown';

export const STEP_WORD: Record<Step, string> = {
  done: 'Done',
  todo: 'Not done yet',
  unknown: 'Unknown',
};

export const SENSOR_FILE = 'sensor_report.py';
export const SPIN_FILE = 'shape_spin.py';
export const SPIN_NEEDS = [SPIN_FILE, 'motion_shapes.py', 'more_shapes.py', 'motion_common.py'];

/** Started here (so it is known what was sent), ended by itself with code 0. */
const succeeded = (r: Run): boolean => r.heard && r.own && r.ended && r.code === 0 && !r.stopAsked;

export function lessonSteps(
  live: boolean,
  docked: boolean | undefined,
  runs: Run[],
): { connect: Step; sensors: Step; undock: Step; spin: Step } {
  return {
    connect: live ? 'done' : 'todo',
    sensors: runs.some((r) => r.name === SENSOR_FILE && succeeded(r)) ? 'done' : 'todo',
    undock: docked === undefined ? 'unknown' : docked ? 'todo' : 'done',
    spin: runs.some((r) => r.name === SPIN_FILE && r.dryRun === false && succeeded(r))
      ? 'done'
      : 'todo',
  };
}
