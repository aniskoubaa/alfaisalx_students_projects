import { describe, expect, it } from 'vitest';
import { CANNOT_DRAW, ghostOf, ghostPath, ghostPlan } from './ghost';
import cases from './ghostCases.json';

const round = (v: number) => Math.round(v * 1e6) / 1e6 + 0;

describe('ghost drive plans', () => {
  // The same cases are checked against the Python programs by tests/offline/test_studio_ghost.py.
  it.each(cases.map((c) => [`${c.program} ${c.args.join(' ')}`, c] as const))('%s', (_, c) => {
    const segs = ghostPlan(c.program, c.args) ?? [];
    const short = segs.map(([kind, ...v]) => [kind, ...v.map(round)]);
    expect(short).toEqual(c.segments);
    const { points, far } = ghostPath(segs);
    const end = points[points.length - 1]!;
    expect(end.x).toBeCloseTo(c.end[0]!, 3);
    expect(end.y).toBeCloseTo(c.end[1]!, 3);
    expect(far).toBeCloseTo(c.far, 3);
  });

  it('draws a left square ahead and to the left', () => {
    const { points } = ghostPath(ghostPlan('shape_square.py', ['--side', '0.5'])!);
    expect(points[1]).toEqual({ x: 0.5, y: 0 });
    expect(points[2]!.y).toBeCloseTo(0.5);
  });

  it('reads an option written with =, and ignores flags', () => {
    expect(ghostPlan('drive_circle.py', ['--radius=0.2', '--dry-run'])).toEqual([
      ['arc', Math.PI * 2, 0.2],
    ]);
  });

  it('gives a turn on the spot a single point', () => {
    expect(ghostOf('shape_spin.py', [])!.points).toEqual([{ x: 0, y: 0 }]);
  });

  it('says when the program would refuse the path', () => {
    const args = ['polygon', '--sides', '12', '--side', '0.6'];
    expect(ghostOf('more_shapes.py', args)!.refusal).toMatch(/refuses/);
    expect(ghostOf('more_shapes.py', ['polygon'])!.refusal).toBeNull();
  });

  it('draws nothing for programs that depend on sensors, or that it does not know', () => {
    for (const name of Object.keys(CANNOT_DRAW)) expect(ghostOf(name, [])).toBeNull();
    expect(ghostOf('my_program.py', [])).toBeNull();
    expect(ghostOf('more_shapes.py', [])).toBeNull();
  });
});
