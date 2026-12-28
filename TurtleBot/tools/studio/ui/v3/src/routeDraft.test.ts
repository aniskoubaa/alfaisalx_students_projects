import { describe, expect, it } from 'vitest';
import {
  bearing,
  buildPayload,
  emptyDraft,
  nameProblem,
  noHistory,
  outOfDate,
  parseNum,
  remember,
  snapshotOf,
  startPoint,
  undo,
} from './logic/routeDraft';
import type { Draft } from './logic/routeDraft';
import { cannotUse, explainFailure, plainFinding, plainPlanner } from './logic/routeWords';
import { stamp } from './logic/timeline';

const good = (): Draft => ({
  ...emptyDraft(),
  mapName: 'demo_room',
  name: 'lab_run',
  dock: { x: '-2', y: '-1.2', yaw: '180' },
  out: [
    { x: '2', y: '-1.2' },
    { x: '2', y: '1.0' },
  ],
});

const payloadOf = (d: Draft) => {
  const p = buildPayload(d);
  if (!p.ok) throw new Error(p.problems.join(' '));
  return p.payload;
};

describe('payload', () => {
  it('has only what the robot accepts', () => {
    expect(payloadOf(good())).toEqual({
      name: 'lab_run',
      map: 'demo_room',
      dock_pose: { x: -2, y: -1.2, yaw: 180 },
      outbound: [
        { x: 2, y: -1.2 },
        { x: 2, y: 1 },
      ],
    });
  });

  it('gives the facing direction to the pickup only, and adds the optional parts', () => {
    const p = payloadOf({
      ...good(),
      pickupYaw: '90',
      back: [{ x: '0', y: '0' }],
      lines: [{ x1: '0', y1: '1', x2: '0', y2: '2' }],
      zones: [{ x: '1', y: '1', radius: '0.5', speed: '40' }],
    });
    expect(p.outbound).toEqual([
      { x: 2, y: -1.2 },
      { x: 2, y: 1, yaw: 90 },
    ]);
    expect(p.inbound).toEqual([{ x: 0, y: 0 }]);
    expect(p.keepout_lines).toEqual([{ from: { x: 0, y: 1 }, to: { x: 0, y: 2 } }]);
    expect(p.slow_zones).toEqual([{ center: { x: 1, y: 1 }, radius_m: 0.5, speed_percent: 40 }]);
  });

  it('says what is missing or wrong', () => {
    const problems = (d: Draft) => {
      const p = buildPayload(d);
      return p.ok ? '' : p.problems.join(' ');
    };
    expect(problems(emptyDraft())).toMatch(/saved map.*dock position.*facing.*pickup/);
    expect(problems({ ...good(), out: [{ x: '1', y: '-' }] })).toMatch('Way out, point 1');
    expect(problems({ ...good(), pickupYaw: '900' })).toMatch('pickup facing');
    expect(problems({ ...good(), zones: [{ x: '1', y: '1', radius: '0', speed: '5' }] })).toMatch(
      /radius.*speed/,
    );
    expect(problems({ ...good(), out: Array(51).fill({ x: '1', y: '1' }) })).toMatch(
      'more than 50',
    );
  });

  it('reads numbers strictly', () => {
    expect([' 1.5 ', '-.5', '2.', '+3'].map((t) => parseNum(t))).toEqual([1.5, -0.5, 2, 3]);
    expect(['', '1,5', '1e3', 'NaN', '0x10', '20000'].map((t) => parseNum(t))).toEqual(
      Array(6).fill(null),
    );
  });

  it('refuses names the robot refuses', () => {
    expect(nameProblem('lab_run-2')).toBeNull();
    for (const bad of ['', '_a', 'a b', '../x', 'current', 'a'.repeat(49)]) {
      expect(nameProblem(bad), bad).not.toBeNull();
    }
    expect(nameProblem('home', ['home'])).toMatch('already exists');
  });

  it('starts the route behind the docked robot, which faces the dock', () => {
    const s = startPoint({ x: '1', y: '1', yaw: '180' });
    expect(s?.x).toBeCloseTo(1.7);
    expect(s?.y).toBeCloseTo(1);
    expect(bearing({ x: 0, y: 0 }, { x: 0, y: -1 })).toBe(-90);
  });
});

describe('undo and out of date', () => {
  it('takes back one change at a time, and typing in one field as one', () => {
    let history = noHistory();
    let draft = good();
    const change = (next: Partial<Draft>, key: string | null = null) => {
      history = remember(history, draft, key);
      draft = { ...draft, ...next };
    };
    change({ out: [...draft.out, { x: '0', y: '0' }] });
    change({ dock: { ...draft.dock, x: '1' } }, 'dock.x');
    change({ dock: { ...draft.dock, x: '12' } }, 'dock.x');
    draft = { ...draft, name: 'other' };

    ({ history, draft } = undo(history, draft));
    expect(draft.dock.x).toBe('-2');
    expect(draft.out).toHaveLength(3);
    ({ history, draft } = undo(history, draft));
    expect(draft.out).toHaveLength(2);
    expect(draft.name).toBe('other'); // the name is not part of the drawing
    expect(undo(history, draft).draft).toBe(draft);
  });

  it('marks a plan as out of date after any change, and not after undoing it', () => {
    const snapshot = snapshotOf(payloadOf(good()));
    expect(outOfDate(snapshot, good())).toBe(false);
    expect(outOfDate(snapshot, { ...good(), dock: { x: '-2.00', y: '-1.2', yaw: '180' } })).toBe(
      false,
    );
    const moved = good();
    moved.out = [{ x: '2.1', y: '-1.2' }, ...moved.out.slice(1)];
    expect(outOfDate(snapshot, moved)).toBe(true);
    expect(outOfDate(snapshot, { ...good(), name: 'x' })).toBe(true);
    expect(outOfDate(snapshot, { ...good(), out: [] })).toBe(true);
    expect(outOfDate(snapshot, { ...good(), pickupYaw: '10' })).toBe(true);
  });
});

describe('words', () => {
  const fail = (error: string, extra = {}) => ({ ok: false as const, error, ...extra });

  it('turns refusals into sentences', () => {
    expect(explainFailure('plan', fail('not connected'))).toMatch('not connected to the robot');
    expect(explainFailure('plan', fail('x', { exists: true }), 'lab')).toBe(
      'A route named lab already exists on the robot. Choose another name.',
    );
    expect(
      explainFailure('plan', fail('no path from (1.70, 0.70) to (18.00, 0.70). Likely cause: x')),
    ).toMatch('The path is blocked: no way was found from (1.70, 0.70) to (18.00, 0.70).');
    expect(
      explainFailure('plan', fail('A trip is running; plan and rehearse after it ends.')),
    ).toBe('A trip is running; plan and rehearse after it ends.');
    expect(explainFailure('save', fail('timeout after 45 s waiting for the robot'))).toMatch(
      'not known whether the route was saved',
    );
  });

  it('says only to try again when reading a list timed out', () => {
    expect(explainFailure('read', fail('timeout after 15 s waiting for the robot'))).toBe(
      'No answer came back in time. Try again.',
    );
  });

  it('names drawn points the way the screen does', () => {
    expect(
      plainPlanner('outbound[0] (30.00, 0.70) is outside the map. Check them (use --info).'),
    ).toBe('Way-out point 1 (30.00, 0.70) is outside the map. Check them.');
    expect(
      plainPlanner(
        'goal (1.00, 2.00) is only 0.10 m from an obstacle, closer than clearance_m=0.3, and no free ' +
          'cell is within 0.5 m. Move the point away from the wall or keepout, or lower clearance_m.',
      ),
    ).toMatch(/^The pickup .*closer than the 0\.3 m safety distance.*keepout\.$/);
  });

  it('gives every finding its level and plain names', () => {
    expect(
      plainFinding({ level: 'error', code: 'pose-occupied', message: 'dock_pose is on a wall' }),
    ).toBe('Error: The dock is on a wall.');
    expect(
      plainFinding({ level: 'warning', code: 'x', message: 'inbound[1] and inbound[2] are close' }),
    ).toBe('Warning: Way-back waypoint 2 and way-back waypoint 3 are close.');
  });

  it('says why a route cannot be used now', () => {
    const route = { name: 'a', valid: true, missing: [], mtime: 0 };
    const idle = { mission_running: false, stack_running: false };
    expect(cannotUse(route, 'b', idle)).toBeNull();
    expect(cannotUse(route, 'a', idle)).toMatch('current route');
    expect(cannotUse(route, 'b', { ...idle, mission_running: true })).toMatch('trip is running');
    expect(cannotUse(route, 'b', { ...idle, stack_running: true })).toMatch('navigation stack');
    expect(cannotUse({ ...route, valid: false, missing: ['map.yaml'] }, 'b', idle)).toMatch(
      'map.yaml',
    );
  });
});

describe('timeline dates', () => {
  const at = (...a: [number, number, number, number, number]) => new Date(...a).getTime();

  it('shows only the time today, and the date on any other day', () => {
    const now = at(2026, 11, 28, 0, 5);
    expect(stamp(at(2026, 11, 28, 0, 1), now)).toBe('00:01:00');
    expect(stamp(at(2026, 11, 27, 23, 59), now)).toBe('27 Dec, 23:59:00');
    expect(stamp(at(2025, 11, 28, 0, 1), now)).toBe('28 Dec 2025, 00:01:00');
  });
});
