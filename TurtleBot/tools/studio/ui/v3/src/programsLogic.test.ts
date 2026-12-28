import { beforeEach, describe, expect, it } from 'vitest';
import { lessonSteps } from './logic/lessons';
import {
  beginnerArgsRefusal,
  buildArgs,
  extraArgs,
  hiddenInBeginner,
  maxOf,
  movingKind,
  shownArgs,
} from './logic/programs';
import { runResult } from './logic/runResult';
import type { RunFacts } from './logic/runResult';
import { heardRuns, MAX_RUN_LINES, useRuns } from './state/runs';
import { CATALOG } from './test/programsRobot';
import type { CatalogEntry, StudioEvent } from '../../src/api';

const shapes: CatalogEntry = {
  args: [
    { name: 'shape', help: '', type: 'choice', default: 'square', choices: ['square', 'rotate'] },
    { name: '--side', help: '', type: 'number', unit: 'm', max: 1, shapes: ['square'] },
    { name: '--legs', help: '', type: 'integer', min: 1, max: 8 },
    { name: '--csv', help: '', type: 'text' },
    { name: '--no-lidar', help: '', type: 'flag' },
    { name: '--dry-run', help: '', type: 'flag' },
    { name: '--yes', help: '', type: 'flag' },
  ],
};

describe('the argument list', () => {
  it('is separate items, the shape first, and blanks left to the program', () => {
    const values = { '--side': ' 0.5 ', '--legs': '', '--csv': '-my file.csv', '--no-lidar': true };
    expect(buildArgs(shapes, values, false)).toEqual({
      args: ['square', '--side', '0.5', '--csv=-my file.csv', '--no-lidar'],
      errors: {},
    });
  });

  it('leaves out what the shape does not use, and never offers --yes or --dry-run', () => {
    expect(buildArgs(shapes, { shape: 'rotate', '--side': '0.5' }, false).args).toEqual(['rotate']);
    expect(shownArgs(shapes, {}, false).map((a) => a.name)).not.toContain('--yes');
    expect(shownArgs(shapes, {}, false).map((a) => a.name)).not.toContain('--dry-run');
  });

  it('refuses what is not a number, not whole, or past a limit', () => {
    const errors = (v: Record<string, string>) => buildArgs(shapes, v, false).errors;
    expect(errors({ '--side': 'abc' })['--side']).toBe('Type a number.');
    expect(errors({ '--side': '2' })['--side']).toBe('The largest is 1.');
    expect(errors({ '--legs': '1.5' })['--legs']).toBe('Type a whole number.');
    expect(errors({ '--legs': '0' })['--legs']).toBe('The smallest is 1.');
  });

  it('keeps forward speeds at 0.15 m/s in beginner mode, and leaves turn speeds alone', () => {
    const fast: CatalogEntry = {
      args: [{ name: '--speed', help: '', type: 'number', unit: 'm/s', max: 0.5 }],
    };
    expect(maxOf(fast.args![0]!, true)).toBe(0.15);
    expect(buildArgs(fast, { '--speed': '0.2' }, true).errors['--speed']).toBe(
      'The largest is 0.15.',
    );
    expect(buildArgs(fast, { '--speed': '0.2' }, false).args).toEqual(['--speed', '0.2']);
    expect(beginnerArgsRefusal(fast, ['--speed', '0.2'])).toContain('0.15');
    expect(beginnerArgsRefusal(fast, ['--speed=0.2'])).toContain('0.15');
    const turn = CATALOG['spin_in_place.py'];
    expect(maxOf(turn!.args![0]!, true)).toBe(1);
    expect(beginnerArgsRefusal(turn, ['--speed', '0.8'])).toBeNull();
  });

  it('drops --no-lidar in beginner mode, even when it was ticked before', () => {
    expect(buildArgs(shapes, { '--no-lidar': true }, true).args).toEqual(['square']);
    expect(beginnerArgsRefusal(shapes, ['--no-lidar'])).toContain('lidar');
  });

  it('takes extra arguments one per line, without splitting them', () => {
    expect(extraArgs('--name\n my file \n\n')).toEqual(['--name', 'my file']);
  });
});

describe('what moves and what beginner mode hides', () => {
  it('treats a file nothing is known about as moving', () => {
    expect(movingKind('x.py', undefined, undefined, [])).toBe('unknown');
    expect(movingKind('x.py', undefined, { name: 'x.py' }, [])).toBe('still');
    expect(movingKind('x.py', undefined, { name: 'x.py', moves_detected: true }, [])).toBe('code');
    expect(movingKind('x.py', undefined, { name: 'x.py' }, ['x.py'])).toBe('moves');
    expect(movingKind('drive_test.py', undefined, { name: 'drive_test.py' }, [])).toBe('moves');
  });

  it('hides advanced programs and own files that move or are unknown', () => {
    expect(hiddenInBeginner(CATALOG['drive_test.py'], 'moves')).toBe(true);
    expect(hiddenInBeginner(CATALOG['shape_spin.py'], 'moves')).toBe(false);
    expect(hiddenInBeginner(undefined, 'unknown')).toBe(true);
    expect(hiddenInBeginner(undefined, 'code')).toBe(true);
    expect(hiddenInBeginner(undefined, 'still')).toBe(false);
  });
});

const ended = (over: Partial<RunFacts>): RunFacts => ({
  name: 'motion_shapes.py',
  ended: true,
  code: 1,
  stopAsked: false,
  lines: [],
  dryRun: false,
  ...over,
});
const words = (over: Partial<RunFacts>) => runResult(ended(over))?.text;

describe('how a run ended, in one sentence', () => {
  it('says nothing while it runs, and never calls an unseen end a success', () => {
    expect(runResult(ended({ ended: false }))).toBeNull();
    const unknown = runResult(ended({ code: null }));
    expect(unknown?.tone).toBe('warn');
    expect(unknown?.text).toContain('Result unknown');
  });

  it('does not call a stop by the person a failure', () => {
    for (const code of [-2, -15, 1, 130, null]) {
      expect(runResult(ended({ code, stopAsked: true }))).toEqual({
        tone: 'info',
        text: 'Stopped: you asked it to stop.',
      });
    }
    expect(words({ code: 130 })).toBe('Stopped.');
    expect(words({ code: 0, stopAsked: true })).toContain('after you asked');
  });

  it('does not call a stop from somewhere else a crash', () => {
    const lines = ['Traceback (most recent call last):', 'KeyboardInterrupt'];
    for (const code of [-2, -15, 130, 143]) {
      expect(runResult(ended({ code, lines }))).toEqual({ tone: 'info', text: 'Stopped.' });
    }
    expect(words({ code: -9 })).toContain('ended by force');
  });

  it("reads clearance_check's exit codes as answers, unless it crashed", () => {
    const say = 'lidar frame offset 90 deg, nearest in front: 0.20 m (limit 0.60 m)';
    const clear = { name: 'clearance_check.py' };
    expect(runResult(ended({ ...clear, code: 1, lines: [say] }))?.tone).toBe('warn');
    expect(words({ ...clear, code: 1, lines: [say] })).toContain('Answer: something is close');
    expect(words({ ...clear, code: 2, lines: ['NO SCAN: the lidar is not publishing'] })).toContain(
      'no lidar scan',
    );
    expect(
      words({ ...clear, code: 1, lines: ['Traceback (most recent call last):', 'ValueError'] }),
    ).toContain('crashed');
  });

  it('takes the reason from the line that gives it', () => {
    const lines = [
      '10:00:00 starting. To stop: Ctrl+C, or "touch ~/STOP"',
      '10:00:01 ABORTED: obstacle 0.20 m ahead (limit 0.25 m)',
    ];
    expect(words({ lines })).toContain('something close in front');
    expect(
      words({ lines: ['10:00 SETUP FAILED: the robot is on the dock. Undock it first'] }),
    ).toBe('The robot is on the dock. Undock it, then run again.');
  });

  it('names a missing file and arguments that were not accepted', () => {
    expect(words({ lines: ['ModuleNotFoundError: No module named "motion_shapes"'] })).toContain(
      'not on the robot',
    );
    expect(words({ code: 2, lines: ['usage: x.py [-h]', 'x.py: error: unrecognized'] })).toContain(
      'did not accept the arguments',
    );
  });

  it('falls back to the code, and says a dry run for what it was', () => {
    expect(words({ code: 7 })).toBe('It ended with code 7. Read the output below.');
    expect(words({ code: 0 })).toBe('Finished.');
    expect(words({ code: 0, dryRun: true })).toContain('Dry run finished');
  });
});

const take = (ev: StudioEvent, accepted = true) => useRuns.getState().onEvent(ev, accepted);
const run = (id = 'r1') => useRuns.getState().runs[id];
const info = (over: Record<string, unknown> = {}) => ({
  run_id: 'r1',
  name: 'shape_spin.py',
  alive: true,
  motion: true,
  ...over,
});

describe('the runs store', () => {
  beforeEach(() => useRuns.getState().reset());

  it('keeps output and an exit that arrive before the answer to run', () => {
    take({ ev: 'run_output', run_id: 'r1', lines: ['a'] });
    take({ ev: 'run_exit', run_id: 'r1', code: 0 });
    useRuns.getState().addStarted({ id: 'r1', name: 'x.py', motion: false, dryRun: false });
    expect(run()).toMatchObject({ name: 'x.py', lines: ['a'], ended: true, code: 0, own: true });
  });

  it('never replaces a known code by none', () => {
    take({ ev: 'run_exit', run_id: 'r1', code: 1 });
    take({ ev: 'run_exit', run_id: 'r1', code: null });
    useRuns.getState().adopt([info({ alive: false, code: null })], 0);
    expect(run()?.code).toBe(1);
  });

  it('waits for the exit when a status only says "not alive"', () => {
    take({ ev: 'run_output', run_id: 'r1', lines: [] });
    take({ ev: 'status', runs: [info({ alive: false, code: null })] });
    expect(run()?.ended).toBe(false);
    take({ ev: 'status', runs: [info({ alive: false, code: 2 })] });
    expect(run()).toMatchObject({ ended: true, code: 2 });
  });

  it('ignores a status the screen did not accept, and old finished runs', () => {
    take({ ev: 'status', runs: [info()] }, false);
    expect(run()).toBeUndefined();
    useRuns.getState().adopt([info({ alive: false, code: 0 })], 0);
    expect(run()).toBeUndefined();
  });

  it('hides what it knew when the connection drops, until the robot says it again', () => {
    useRuns.getState().adopt([info()], 0);
    take({ ev: 'conn', state: 'reconnecting' });
    expect(heardRuns(useRuns.getState().runs)).toEqual([]);
    useRuns.getState().adopt([info()], 0); // asked before the drop
    expect(heardRuns(useRuns.getState().runs)).toEqual([]);
    useRuns.getState().adopt([info({ alive: false })], useRuns.getState().epoch);
    expect(heardRuns(useRuns.getState().runs)[0]).toMatchObject({ ended: true, code: null });
  });

  it('keeps only the newest lines', () => {
    const lines = Array.from({ length: MAX_RUN_LINES + 5 }, (_, i) => 'l' + i);
    take({ ev: 'run_output', run_id: 'r1', lines });
    expect(run()?.lines).toHaveLength(MAX_RUN_LINES);
    expect(run()?.cut).toBe(true);
  });
});

describe('lesson ticks', () => {
  const ran = (name: string, over: Record<string, unknown> = {}) => ({
    id: name,
    name,
    motion: false,
    lines: [],
    cut: false,
    ended: true,
    code: 0 as number | null,
    heard: true,
    own: true,
    dryRun: false as boolean | null,
    stopAsked: false,
    started: 1,
    ...over,
  });

  it('ticks from the robot and from real successful ends only', () => {
    expect(lessonSteps(false, undefined, [])).toEqual({
      connect: 'todo',
      sensors: 'todo',
      undock: 'unknown',
      spin: 'todo',
    });
    expect(lessonSteps(true, false, [ran('sensor_report.py'), ran('shape_spin.py')])).toEqual({
      connect: 'done',
      sensors: 'done',
      undock: 'done',
      spin: 'done',
    });
  });

  it('does not tick a dry run, a stop, a failure, or what cannot be told apart', () => {
    for (const over of [
      { dryRun: true },
      { dryRun: null, own: false },
      { stopAsked: true },
      { code: 1 },
      { code: null },
      { ended: false },
      { heard: false },
    ]) {
      expect(lessonSteps(true, true, [ran('shape_spin.py', over)]).spin).toBe('todo');
    }
  });
});
