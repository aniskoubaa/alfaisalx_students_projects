/** What a program accepts and what beginner mode allows. Pure: no requests, no React. */
import type { CatalogArg, CatalogEntry, ProgramDescription } from '../../../src/api';
import { MOTION_DEFAULT } from '../../../src/lib/motion';

/** Beginner mode's limit for forward speeds. Turn speeds (rad/s) are the program's own business. */
export const BEGINNER_MAX_SPEED = 0.15;

export type Values = Record<string, string | boolean | undefined>;

/**
 * - moves: listed as moving (catalog, built-in list or settings)
 * - code: the list says no, but its code mentions motion words
 * - unknown: neither the list nor the robot could say, so it is treated as moving
 * - still: does not move
 */
export type Moving = 'moves' | 'code' | 'unknown' | 'still';

export function movingKind(
  name: string,
  entry: CatalogEntry | undefined,
  desc: ProgramDescription | undefined,
  motionFiles: readonly string[],
): Moving {
  if (entry?.moves || MOTION_DEFAULT.includes(name) || motionFiles.includes(name)) return 'moves';
  if (desc?.moves_detected) return 'code';
  return entry || desc ? 'still' : 'unknown';
}

/** Advanced programs, and the person's own files that move or cannot be checked. */
export function hiddenInBeginner(entry: CatalogEntry | undefined, kind: Moving): boolean {
  return entry ? entry.level === 'advanced' : kind !== 'still';
}

export const lists = (entry: CatalogEntry | undefined, name: string): boolean =>
  !!entry?.args?.some((a) => a.name === name);

const isSpeed = (a: CatalogArg): boolean => a.unit === 'm/s';

export function maxOf(a: CatalogArg, beginner: boolean): number | undefined {
  if (!beginner || !isSpeed(a)) return a.max;
  return Math.min(a.max ?? BEGINNER_MAX_SPEED, BEGINNER_MAX_SPEED);
}

function chosenShape(entry: CatalogEntry | undefined, values: Values): string | undefined {
  const shape = entry?.args?.find((a) => a.name === 'shape');
  if (!shape) return undefined;
  return String(values.shape || shape.default || '');
}

/** The fields of the form. --yes and --dry-run are never fields: Studio adds them itself. */
export function shownArgs(
  entry: CatalogEntry | undefined,
  values: Values,
  beginner: boolean,
): CatalogArg[] {
  const shape = chosenShape(entry, values);
  return (entry?.args ?? []).filter(
    (a) =>
      a.name !== '--yes' &&
      a.name !== '--dry-run' &&
      !(beginner && a.name === '--no-lidar') &&
      (!a.shapes || (shape !== undefined && a.shapes.includes(shape))),
  );
}

export function argLabel(a: CatalogArg): string {
  if (a.name === '--no-lidar') return 'Do not use the lidar (NO obstacle stop)';
  const words = a.name.replace(/^--/, '').replace(/[-_]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1) + (a.unit ? ` (${a.unit})` : '');
}

/** The argument list from the form, as separate items. An empty box leaves the program's default. */
export function buildArgs(
  entry: CatalogEntry | undefined,
  values: Values,
  beginner: boolean,
): { args: string[]; errors: Record<string, string> } {
  const positional: string[] = [];
  const options: string[] = [];
  const errors: Record<string, string> = {};
  for (const a of shownArgs(entry, values, beginner)) {
    const isOption = a.name.startsWith('-');
    const raw = values[a.name];
    if (a.type === 'flag') {
      if (raw === true) options.push(a.name);
      continue;
    }
    let text = typeof raw === 'string' ? raw.trim() : '';
    // The shape decides which fields are shown, so it is always sent.
    if (a.name === 'shape') text = chosenShape(entry, values) ?? '';
    if (!text) {
      if (a.required) errors[a.name] = 'Needed: the program cannot start without it.';
      continue;
    }
    if (a.type === 'number' || a.type === 'integer') {
      const n = Number(text);
      const max = maxOf(a, beginner);
      if (!Number.isFinite(n)) errors[a.name] = 'Type a number.';
      else if (a.type === 'integer' && !Number.isInteger(n))
        errors[a.name] = 'Type a whole number.';
      else if (a.min !== undefined && n < a.min) errors[a.name] = `The smallest is ${a.min}.`;
      else if (max !== undefined && n > max) errors[a.name] = `The largest is ${max}.`;
      if (errors[a.name]) continue;
      text = String(n);
    }
    if (!isOption) positional.push(text);
    // Text that starts with a dash would be read as an option.
    else if (a.type === 'text') options.push(`${a.name}=${text}`);
    else options.push(a.name, text);
  }
  return { args: [...positional, ...options], errors };
}

/** One argument per line, so that nothing has to be split or quoted. */
export const extraArgs = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Why beginner mode does not send these arguments, or null. */
export function beginnerArgsRefusal(
  entry: CatalogEntry | undefined,
  args: string[],
): string | null {
  if (args.some((a) => a.startsWith('--no-l'))) {
    return 'Beginner mode does not turn the lidar off.';
  }
  const speeds = (entry?.args ?? []).filter(isSpeed).map((a) => a.name);
  for (let i = 0; i < args.length; i++) {
    const [name, joined] = (args[i] as string).split('=', 2);
    if (!speeds.includes(name as string)) continue;
    if (Number(joined ?? args[i + 1]) > BEGINNER_MAX_SPEED) {
      return `Beginner mode keeps speeds at ${BEGINNER_MAX_SPEED} m/s or less.`;
    }
  }
  return null;
}
