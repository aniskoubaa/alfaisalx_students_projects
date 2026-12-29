/**
 * Ghost drive: where a built-in motion program would go, from the arguments its form would send. Pure: nothing is
 * sent. The numbers are those of the programs in TurtleBot/examples and tools/studio/templates; ghostCases.json is
 * checked against the programs themselves (tests/offline/test_studio_ghost.py) and against this file (ghost.test.ts).
 */
import type { Point } from '../map/math';

export type Segment = ['straight', number] | ['turn', number] | ['arc', number, number];

const TURN = Math.PI * 2;
const limit = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** Why a program that moves cannot be drawn. */
export const CANNOT_DRAW: Readonly<Record<string, string>> = {
  'wall_approach.py': 'it stops where the lidar sees the wall',
  'keep_distance.py': 'it follows what the lidar sees',
  'motion_test.sh': 'it depends on the dock and on what the lidar sees',
  'campaign.sh': 'it runs the programs of a list, one after the other',
};

/** motion_shapes.py and more_shapes.py, after the shape_*.py programs have been turned into their arguments. */
const WRAPPERS: Record<string, ['motion' | 'more', string]> = {
  'shape_square.py': ['motion', 'square'],
  'shape_rectangle.py': ['motion', 'rectangle'],
  'shape_triangle.py': ['motion', 'triangle'],
  'shape_figure_eight.py': ['motion', 'figure_eight'],
  'shape_spin.py': ['motion', 'rotate'],
  'shape_hexagon.py': ['more', 'polygon'],
  'shape_star.py': ['more', 'star'],
  'shape_circle.py': ['more', 'circle'],
  'shape_spiral.py': ['more', 'square_spiral'],
  'shape_zigzag.py': ['more', 'zigzag'],
};

const FLAGS = ['--no-lidar', '--dry-run', '--yes'];

function read(args: readonly string[]) {
  const options: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith('--')) positional.push(a);
    else if (!FLAGS.includes(a)) {
      const eq = a.indexOf('=');
      if (eq > 0) options[a.slice(0, eq)] = a.slice(eq + 1);
      else options[a] = args[++i] ?? '';
    }
  }
  const num = (name: string, fallback: number) => {
    const n = Number(options[name] ?? fallback);
    return Number.isFinite(n) ? n : fallback;
  };
  return { options, positional, num };
}

const repeat = (n: number, segs: Segment[]): Segment[] =>
  Array.from({ length: n }, () => segs).flat();

/** motion_shapes.plan_segments */
function motion(shape: string, side: number, width: number): Segment[] | null {
  const straight: Segment = ['straight', side];
  switch (shape) {
    case 'rectangle':
      return repeat(2, [straight, ['turn', TURN / 4], ['straight', width], ['turn', TURN / 4]]);
    case 'square':
      return repeat(4, [straight, ['turn', TURN / 4]]);
    case 'triangle':
      return repeat(3, [straight, ['turn', TURN / 3]]);
    case 'rotate':
      return [['turn', TURN]];
    case 'back_and_forth':
      return repeat(2, [straight, ['turn', TURN / 2]]);
    case 'figure_eight':
      return [
        ['arc', TURN, 0.2],
        ['arc', -TURN, 0.2],
      ];
    default:
      return null;
  }
}

/** more_shapes.build_plan (one loop of it) */
function more(shape: string, p: ReturnType<typeof read>): Segment[] | null {
  const { num } = p;
  if (shape === 'repeatability') shape = p.options['--shape'] ?? 'square';
  const zigzag = p.positional[0] === 'zigzag';
  const side = limit(num('--side', zigzag ? 0.25 : 0.3), 0.05, 0.6);
  switch (shape) {
    case 'polygon': {
      const sides = Math.trunc(limit(num('--sides', 5), 3, 12));
      return repeat(sides, [
        ['straight', side],
        ['turn', TURN / sides],
      ]);
    }
    case 'star':
      return repeat(5, [
        ['straight', side],
        ['turn', (TURN * 2) / 5],
      ]);
    case 'circle':
      return [['arc', TURN, limit(num('--radius', 0.25), 0.15, 0.45)]];
    case 'square_spiral': {
      const step = limit(num('--step', 0.1), 0.05, 0.5);
      const maxLeg = limit(num('--max-leg', 0.5), step, 0.5);
      const legs: number[] = [];
      for (let k = 1; step * k <= maxLeg + 1e-9; k++) legs.push(step * k, step * k);
      return legs.flatMap((d, i): Segment[] =>
        i < legs.length - 1
          ? [
              ['straight', d],
              ['turn', TURN / 4],
            ]
          : [['straight', d]],
      );
    }
    case 'zigzag': {
      const legs = Math.trunc(limit(num('--legs', 4), 1, 8));
      let heading = TURN / 12;
      const segs: Segment[] = [['turn', heading]];
      for (let i = 0; i < legs; i++) {
        segs.push(['straight', side]);
        if (i < legs - 1) {
          const a = heading > 0 ? -TURN / 6 : TURN / 6;
          segs.push(['turn', a]);
          heading += a;
        }
      }
      segs.push(['turn', -heading]);
      return segs;
    }
    default:
      return motion(shape, side, 0.25);
  }
}

/** The plan of a program with these arguments, or null when it is not one that can be drawn. */
export function ghostPlan(name: string, args: readonly string[]): Segment[] | null {
  const p = read(args);
  const { num } = p;
  const wrapper = WRAPPERS[name];
  if (wrapper?.[0] === 'motion' || name === 'motion_shapes.py') {
    const shape = wrapper?.[1] ?? p.positional[0] ?? 'square';
    // shape_rectangle.py calls its long side --length.
    const long = name === 'shape_rectangle.py' ? '--length' : '--side';
    const side = limit(num(long, 0.4), 0.05, 1);
    return motion(shape, side, limit(num('--width', 0.25), 0.05, 1));
  }
  if (wrapper || name === 'more_shapes.py') {
    const shape = wrapper?.[1] ?? p.positional[0] ?? '';
    if (wrapper) p.positional[0] = shape;
    // shape_hexagon.py always drives six sides.
    if (name === 'shape_hexagon.py') p.options['--sides'] = '6';
    return more(shape, p);
  }
  switch (name) {
    case 'spin_in_place.py':
      return [['turn', TURN * limit(num('--turns', 1), -5, 5)]];
    case 'drive_circle.py':
      return [
        ['arc', TURN * limit(num('--laps', 1), -3, 3), limit(num('--radius', 0.3), 0.15, 0.5)],
      ];
    case 'drive_forward_and_back.py': {
      const d = limit(num('--distance', 0.3), 0.05, 1);
      return repeat(2, [
        ['straight', d],
        ['turn', TURN / 2],
      ]);
    }
    case 'drive_test.py': // SPEED 0.1 m/s for DRIVE_TIME 2 s
      return [['straight', 0.2]];
    default:
      return null;
  }
}

/** The path of a plan in the start frame (x ahead, y left) and its farthest distance from the start. */
export function ghostPath(segs: readonly Segment[]): { points: Point[]; far: number } {
  let x = 0;
  let y = 0;
  let h = 0;
  let far = 0;
  const points: Point[] = [{ x, y }];
  const to = (nx: number, ny: number) => {
    x = nx;
    y = ny;
    far = Math.max(far, Math.hypot(x, y));
    points.push({ x, y });
  };
  for (const s of segs) {
    if (s[0] === 'straight') to(x + s[1] * Math.cos(h), y + s[1] * Math.sin(h));
    else if (s[0] === 'turn') h += s[1];
    else {
      const [, angle, r] = s;
      const d = angle > 0 ? 1 : -1; // a left circle has its centre to the left of the robot
      const cx = x - d * r * Math.sin(h);
      const cy = y + d * r * Math.cos(h);
      const steps = Math.max(1, Math.ceil((Math.abs(angle) / TURN) * 72));
      for (let k = 1; k <= steps; k++) {
        const hk = h + (angle * k) / steps;
        to(cx + d * r * Math.sin(hk), cy - d * r * Math.cos(hk));
      }
      h += angle;
    }
  }
  return { points, far };
}

export interface Ghost {
  name: string;
  /** In the robot's frame. One point only when the program turns on the spot. */
  points: Point[];
  /** The program would refuse to start this. */
  refusal: string | null;
}

/** null: nothing to draw for this program. */
export function ghostOf(name: string, args: readonly string[]): Ghost | null {
  const segs = ghostPlan(name, args);
  if (!segs) return null;
  const { points, far } = ghostPath(segs);
  const fenced = WRAPPERS[name]?.[0] === 'more' || name === 'more_shapes.py';
  return {
    name,
    points: far > 1e-9 ? points : [{ x: 0, y: 0 }],
    refusal:
      fenced && far > 1
        ? `The program refuses this: it would go ${far.toFixed(2)} m from the start, more than 1.0 m.`
        : null,
  };
}
