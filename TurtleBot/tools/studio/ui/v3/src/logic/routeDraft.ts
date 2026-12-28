/**
 * The route a person is drawing. Fields are kept as typed, so that half-written numbers are not
 * lost; the payload for the robot is built from them. Limits are those of the robot's
 * route_plan command.
 */
import type { RoutePlanArgs, RoutePoint } from '../../../src/api';

export const MAX_POINTS = 50;
export const MAX_LINES = 20;
export const MAX_ZONES = 10;
export const MAX_COORD = 10000;
/** The route starts this far behind the docked robot (the planner's own default). */
export const START_AHEAD_M = 0.7;
const MAX_UNDO = 100;

export interface XY {
  x: string;
  y: string;
}
export interface LineDraft {
  x1: string;
  y1: string;
  x2: string;
  y2: string;
}
export interface ZoneDraft {
  x: string;
  y: string;
  radius: string;
  speed: string;
}

export interface Drawing {
  dock: { x: string; y: string; yaw: string };
  /** The way out. The last point is the pickup. */
  out: XY[];
  back: XY[];
  /** Optional: empty means the direction of travel. */
  pickupYaw: string;
  lines: LineDraft[];
  zones: ZoneDraft[];
}

export interface Draft extends Drawing {
  mapName: string | null;
  name: string;
}

export const emptyDrawing = (): Drawing => ({
  dock: { x: '', y: '', yaw: '' },
  out: [],
  back: [],
  pickupYaw: '',
  lines: [],
  zones: [],
});

export const emptyDraft = (): Draft => ({ ...emptyDrawing(), mapName: null, name: '' });

export function hasDrawing(d: Drawing): boolean {
  return !!(
    d.dock.x ||
    d.dock.y ||
    d.dock.yaw ||
    d.out.length ||
    d.back.length ||
    d.lines.length ||
    d.zones.length
  );
}

/* ---------- undo ---------- */

export interface History {
  past: Drawing[];
  /** Edits with the same key (typing in one field) are undone together. */
  key: string | null;
}

export const noHistory = (): History => ({ past: [], key: null });

const drawingOf = (d: Drawing): Drawing => ({
  dock: d.dock,
  out: d.out,
  back: d.back,
  pickupYaw: d.pickupYaw,
  lines: d.lines,
  zones: d.zones,
});

/** Remember the drawing as it is now, before it changes. */
export function remember(h: History, d: Drawing, key: string | null = null): History {
  if (key !== null && key === h.key) return h;
  return { past: [...h.past, drawingOf(d)].slice(-MAX_UNDO), key };
}

export function undo(h: History, d: Draft): { history: History; draft: Draft } {
  const last = h.past[h.past.length - 1];
  if (!last) return { history: h, draft: d };
  return { history: { past: h.past.slice(0, -1), key: null }, draft: { ...d, ...last } };
}

/* ---------- numbers ---------- */

const NUMBER = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)\s*$/;

/** The number in a field, or null when it is not one from lo to hi. */
export function parseNum(text: string, lo = -MAX_COORD, hi = MAX_COORD): number | null {
  if (!NUMBER.test(text)) return null;
  const v = Number(text);
  return v >= lo && v <= hi ? v : null;
}

export const fixed = (v: number): string => (Math.round(v * 100) / 100 + 0).toFixed(2);

/** The point of two fields, or null while one of them is not a number. */
export function point(p: XY): { x: number; y: number } | null {
  const x = parseNum(p.x);
  const y = parseNum(p.y);
  return x === null || y === null ? null : { x, y };
}

/** Degrees counter-clockwise from the map's +x, pointing from one place to another. */
export function bearing(from: { x: number; y: number }, to: { x: number; y: number }): number {
  return Math.round((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI) + 0;
}

/** Where the route begins: behind the docked robot, which faces the dock. */
export function startPoint(dock: Drawing['dock']): { x: number; y: number } | null {
  const p = point(dock);
  const yaw = parseNum(dock.yaw, -360, 360);
  if (!p || yaw === null) return null;
  const a = ((yaw + 180) * Math.PI) / 180;
  return { x: p.x + START_AHEAD_M * Math.cos(a), y: p.y + START_AHEAD_M * Math.sin(a) };
}

/* ---------- names ---------- */

/** Why a route name cannot be used, or null. The same rule as on the robot. */
export function nameProblem(name: string, taken: readonly string[] = []): string | null {
  if (!name) return 'Type a name for the route.';
  if (name.length > 48) return 'Use 48 characters or fewer.';
  if (!/^[A-Za-z0-9]/.test(name)) return 'Start the name with a letter or a digit.';
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    return 'Use only letters, digits, hyphens and underscores. No spaces.';
  }
  if (name === 'current') return 'current is a reserved name on the robot. Choose another name.';
  if (taken.includes(name)) return `A route named ${name} already exists on the robot.`;
  return null;
}

/* ---------- payload ---------- */

export type Payload = { ok: true; payload: RoutePlanArgs } | { ok: false; problems: string[] };

export function buildPayload(d: Draft): Payload {
  const problems: string[] = [];
  if (!d.mapName) problems.push('Choose a saved map.');

  const dockAt = point(d.dock);
  const dockYaw = parseNum(d.dock.yaw, -360, 360);
  if (!dockAt) problems.push('Give the dock position (x and y in metres).');
  if (dockYaw === null) problems.push('Give the facing direction of the dock (-360 to 360).');

  const way = (list: XY[], what: string): RoutePoint[] =>
    list.map((p, i) => {
      const n = point(p);
      if (!n) problems.push(`${what}, point ${i + 1}: x and y must be numbers.`);
      return n ?? { x: 0, y: 0 };
    });
  if (!d.out.length) problems.push('Add at least one point: the pickup.');
  if (d.out.length > MAX_POINTS) problems.push(`The way out has more than ${MAX_POINTS} points.`);
  if (d.back.length > MAX_POINTS) problems.push(`The way back has more than ${MAX_POINTS} points.`);
  const outbound = way(d.out, 'Way out');
  const inbound = way(d.back, 'Way back');

  if (d.pickupYaw.trim()) {
    const yaw = parseNum(d.pickupYaw, -360, 360);
    const last = outbound[outbound.length - 1];
    if (yaw === null) problems.push('The pickup facing direction must be -360 to 360, or empty.');
    else if (last) last.yaw = yaw;
  }

  if (d.lines.length > MAX_LINES) problems.push(`Use at most ${MAX_LINES} keepout lines.`);
  const lines = d.lines.map((l, i) => {
    const from = point({ x: l.x1, y: l.y1 });
    const to = point({ x: l.x2, y: l.y2 });
    if (!from || !to) problems.push(`Keepout line ${i + 1}: all four values must be numbers.`);
    return { from: from ?? { x: 0, y: 0 }, to: to ?? { x: 0, y: 0 } };
  });

  if (d.zones.length > MAX_ZONES) problems.push(`Use at most ${MAX_ZONES} slow zones.`);
  const zones = d.zones.map((z, i) => {
    const center = point(z);
    const radius = parseNum(z.radius, 0.05, 100);
    const speed = parseNum(z.speed, 10, 100);
    if (!center) problems.push(`Slow zone ${i + 1}: x and y must be numbers.`);
    if (radius === null) problems.push(`Slow zone ${i + 1}: the radius must be 0.05 to 100 m.`);
    if (speed === null) problems.push(`Slow zone ${i + 1}: the speed must be 10 to 100 percent.`);
    return {
      center: center ?? { x: 0, y: 0 },
      radius_m: radius ?? 0,
      speed_percent: speed ?? 0,
    };
  });

  const bad = nameProblem(d.name);
  if (bad) problems.push(bad);

  if (problems.length || !d.mapName || !dockAt || dockYaw === null) {
    return { ok: false, problems };
  }
  const payload: RoutePlanArgs = {
    name: d.name,
    map: d.mapName,
    dock_pose: { ...dockAt, yaw: dockYaw },
    outbound,
  };
  if (inbound.length) payload.inbound = inbound;
  if (lines.length) payload.keepout_lines = lines;
  if (zones.length) payload.slow_zones = zones;
  return { ok: true, payload };
}

/** What a plan was made from, to see later whether the drawing still matches it. */
export const snapshotOf = (p: RoutePlanArgs): string => JSON.stringify(p);

export function outOfDate(snapshot: string, d: Draft): boolean {
  const now = buildPayload(d);
  return !now.ok || snapshotOf(now.payload) !== snapshot;
}
