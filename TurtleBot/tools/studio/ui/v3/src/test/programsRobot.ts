/** A pretend robot for the Programs and Learn tests: a small program list and every answer they ask for. */
import type { CatalogArg, CatalogEntry } from '../../../src/api';
import { installApi } from './helpers';
import type { Call } from './helpers';

const speed: CatalogArg = {
  name: '--speed',
  help: 'forward speed',
  type: 'number',
  unit: 'm/s',
  default: 0.1,
  min: 0.03,
  max: 0.15,
};
const flag = (name: string): CatalogArg => ({ name, help: name.slice(2), type: 'flag' });
const entry = (title: string, over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  title,
  moves: false,
  needs_undock: false,
  level: 'beginner',
  category: 'diagnostics',
  args: [],
  ...over,
});
const moving = (title: string, over: Partial<CatalogEntry> = {}): CatalogEntry =>
  entry(title, {
    moves: true,
    needs_undock: true,
    category: 'motion',
    args: [speed, flag('--no-lidar'), flag('--dry-run'), flag('--yes')],
    ...over,
  });

export const CATALOG: Record<string, CatalogEntry> = {
  'sensor_report.py': entry('Sensor report', {
    args: [{ name: '--seconds', help: 'time', type: 'number', unit: 's', default: 20 }],
  }),
  'shape_spin.py': moving('Spin'),
  'spin_in_place.py': moving('Spin in place', {
    args: [
      { name: '--speed', help: 'turn speed', type: 'number', unit: 'rad/s', min: 0.15, max: 1 },
      flag('--dry-run'),
      flag('--yes'),
    ],
  }),
  'drive_test.py': moving('Drive test', { level: 'advanced', args: [] }),
  'motion_shapes.py': moving('Shapes', { level: 'advanced' }),
  'motion_common.py': entry('Shared code', { category: 'helper', level: 'advanced' }),
};

export const ALL_FILES = [...Object.keys(CATALOG), 'more_shapes.py', 'mine.py', 'mine_moves.py'];

export const DESCRIBED = [
  { name: 'mine.py', moves_detected: false },
  { name: 'mine_moves.py', moves_detected: true, moves_reasons: ['cmd_vel'] },
];

export const RUN_ID = '20261228T100000Z_prog';

export const IDLE_TRIP = {
  ok: true,
  mission: 'stopped',
  pending: false,
  stack: 'stopped',
  docked: false,
  battery: 80,
  stop_file: false,
  route: null,
  checks: { full: [], home: [] },
  events: [],
};

export interface Robot {
  beginner?: boolean;
  files?: string[];
  /** Answers by bridge command; a function may hold the answer back. */
  answers?: Record<string, (c: Call) => unknown>;
  /** Answers by path, before anything else: the calls that do not go to the robot's bridge. */
  paths?: Record<string, (c: Call) => unknown>;
}

export function robot(r: Robot = {}) {
  let beginner = r.beginner ?? false;
  return installApi((c: Call) => {
    const at = Object.keys(r.paths ?? {}).find((p) => c.path.startsWith(p));
    if (at) return r.paths?.[at]?.(c);
    if (c.path.startsWith('/api/settings')) {
      if (c.method === 'POST' && 'beginner' in c.body) beginner = c.body.beginner === true;
      return { ok: true, beginner, remote_dir: '/home/u/robot_code', motion_files: [] };
    }
    if (c.path.startsWith('/api/catalog')) return { ok: true, programs: CATALOG, templates: [] };
    if (c.path.startsWith('/api/estop')) return { ok: true };
    const cmd = String(c.body.cmd ?? '');
    const own = r.answers?.[cmd];
    if (own) return own(c);
    if (cmd === 'ls') {
      return { ok: true, files: (r.files ?? ALL_FILES).map((name) => ({ name, is_dir: false })) };
    }
    if (cmd === 'describe') return { ok: true, programs: DESCRIBED };
    if (cmd === 'runs') return { ok: true, runs: [] };
    if (cmd === 'trip_state') return IDLE_TRIP;
    if (cmd === 'run') return { ok: true, run_id: RUN_ID, pid: 5 };
    return { ok: true };
  });
}

/** An answer the test lets go when it wants. */
export function held(answer: unknown) {
  let release = () => {};
  const promise = new Promise<unknown>((resolve) => {
    release = () => resolve(answer);
  });
  return { answer: () => promise, release: () => release() };
}

export const sent = (calls: Call[], cmd: string) =>
  calls.filter((c) => c.body.cmd === cmd).map((c) => c.body);
