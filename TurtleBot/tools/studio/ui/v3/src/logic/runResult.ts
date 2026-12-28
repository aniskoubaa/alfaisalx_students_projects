/** How a program ended, as one sentence with what to do. The full output stays underneath. */
import table from './runErrors.json';

export interface RunFacts {
  name: string;
  ended: boolean;
  code: number | null;
  /** The person asked for it to stop, with Stop or the E-stop. */
  stopAsked: boolean;
  lines: string[];
  dryRun: boolean | null;
}

export type ResultTone = 'ok' | 'info' | 'warn' | 'bad';

export interface Result {
  tone: ResultTone;
  text: string;
}

const PREFIXED = /ABORTED: |SETUP FAILED: |REFUSING: /;
/** Exit codes of Ctrl+C and of a stop signal, from Python and from a shell. */
const STOPPED = [-2, -15, 130, 143];

/** The sentence for the program's own message: from the line that says why, else from any line. */
function fromProgram(lines: string[]): string | null {
  const why = [...lines].reverse().find((l) => PREFIXED.test(l));
  const where = why ? [why] : lines;
  const row = table.programs.find((p) => where.some((l) => l.includes(p.match)));
  return row?.say ?? null;
}

export function runResult(r: RunFacts): Result | null {
  if (!r.ended) return null;
  // Said first: a program stopped by force can end with any code.
  if (r.stopAsked) {
    return {
      tone: 'info',
      text:
        r.code === 0 ? 'It ended after you asked it to stop.' : 'Stopped: you asked it to stop.',
    };
  }
  // Stopped from somewhere else (the 2.x interface, a terminal): a signal, often with a traceback, is not a crash.
  if (r.code !== null && STOPPED.includes(r.code)) return { tone: 'info', text: 'Stopped.' };
  if (r.code === -9 || r.code === 137) {
    return { tone: 'warn', text: 'It was ended by force. Check that the robot has stopped.' };
  }
  if (r.code === null) {
    return {
      tone: 'warn',
      text: 'Result unknown: Studio did not see how it ended. Check the robot and the output.',
    };
  }
  const has = (s: string) => r.lines.some((l) => l.includes(s));
  if (r.code !== 0) {
    if (has('ModuleNotFoundError:')) {
      return {
        tone: 'bad',
        text: 'A file or package it needs is not on the robot. Copy the missing file next to it (the examples need motion_shapes.py and motion_common.py), then run again.',
      };
    }
    if (has('SyntaxError:')) {
      return {
        tone: 'bad',
        text: 'The program has a typing mistake. Open it in Code, fix the line named below, then run again.',
      };
    }
    if (has('Traceback (most recent call last)')) {
      return {
        tone: 'bad',
        text: 'The program crashed. Read the last lines of the output to see why.',
      };
    }
    if (has('usage: ') && has(': error: ')) {
      return {
        tone: 'bad',
        text: 'The program did not accept the arguments. Correct the value named after "error:" below, then run again.',
      };
    }
  }
  const base = r.name.split('/').pop();
  const answer = table.answers.find((a) => a.file === base && a.code === r.code && has(a.match));
  if (answer) return { tone: answer.tone as ResultTone, text: answer.say };
  if (r.code === 0) {
    return {
      tone: 'ok',
      text: r.dryRun ? 'Dry run finished. It did not send the robot anywhere.' : 'Finished.',
    };
  }
  const said = fromProgram(r.lines);
  return { tone: 'bad', text: said ?? `It ended with code ${r.code}. Read the output below.` };
}
