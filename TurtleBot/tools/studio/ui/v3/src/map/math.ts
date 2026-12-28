/**
 * Map coordinate maths. World and robot frames: x forward or east, y left or north, angles
 * counter-clockwise in radians. Screen pixels: y points down.
 */
import type { MapMeta, ScanEvent } from '../../../src/api';

export interface Point {
  x: number;
  y: number;
}
export interface Pose extends Point {
  yaw: number;
}

/** A map picture's place in the world. The origin is its bottom-left corner; its yaw is taken as 0. */
export interface Grid {
  width: number;
  height: number;
  resolution: number;
  origin: Point;
}

export interface Camera {
  /** World point at the middle of the canvas. */
  cx: number;
  cy: number;
  /** Pixels per metre. */
  scale: number;
}
export interface View extends Camera {
  width: number;
  height: number;
}

/** Low enough to show a large building on a phone, high enough to see single cells. */
export const MIN_SCALE = 1;
export const MAX_SCALE = 600;
export const DEFAULT_SCALE = 90;

export const clampScale = (s: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export function worldToScreen(v: View, p: Point): [number, number] {
  return [v.width / 2 + (p.x - v.cx) * v.scale, v.height / 2 - (p.y - v.cy) * v.scale];
}

export function screenToWorld(v: View, sx: number, sy: number): Point {
  return { x: v.cx + (sx - v.width / 2) / v.scale, y: v.cy - (sy - v.height / 2) / v.scale };
}

/** The camera that shows the whole map, with a margin. */
export function fitCamera(g: Grid, width: number, height: number, margin = 24): Camera {
  const w = Math.max(g.width * g.resolution, 0.01);
  const h = Math.max(g.height * g.resolution, 0.01);
  const scale = Math.min(
    Math.max(width - 2 * margin, 10) / w,
    Math.max(height - 2 * margin, 10) / h,
  );
  return { cx: g.origin.x + w / 2, cy: g.origin.y + h / 2, scale: clampScale(scale) };
}

/** Zoom keeping the world point under (sx, sy) where it is. */
export function zoomAt(v: View, factor: number, sx: number, sy: number): Camera {
  const scale = clampScale(v.scale * factor);
  const before = screenToWorld(v, sx, sy);
  const after = screenToWorld({ ...v, scale }, sx, sy);
  return { cx: v.cx + before.x - after.x, cy: v.cy + before.y - after.y, scale };
}

/** Move the content with a drag of (dx, dy) pixels. */
export function panBy(v: View, dx: number, dy: number): Camera {
  return { cx: v.cx - dx / v.scale, cy: v.cy + dy / v.scale, scale: v.scale };
}

/** Where the picture goes on the canvas. Its top row is the highest y. */
export function imageRect(v: View, g: Grid): { x: number; y: number; w: number; h: number } {
  const [x, y] = worldToScreen(v, { x: g.origin.x, y: g.origin.y + g.height * g.resolution });
  return { x, y, w: g.width * g.resolution * v.scale, h: g.height * g.resolution * v.scale };
}

export function robotToWorld(pose: Pose, p: Point): Point {
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  return { x: pose.x + p.x * c - p.y * s, y: pose.y + p.x * s + p.y * c };
}

/** Closer returns are the robot's own body or noise. */
export const MIN_RANGE_M = 0.05;

/** Lidar ranges to points in the robot frame. */
export function scanPoints(
  scan: Pick<ScanEvent, 'angle_min' | 'angle_inc' | 'range_max' | 'ranges'>,
): Point[] {
  const out: Point[] = [];
  scan.ranges.forEach((r, i) => {
    if (r === null || !Number.isFinite(r) || r < MIN_RANGE_M) return;
    if (scan.range_max > 0 && r > scan.range_max) return;
    const a = scan.angle_min + i * scan.angle_inc;
    out.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  });
  return out;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A map description from an event or the X-Map-Meta header, or null when a field is wrong. */
export function toMapMeta(raw: unknown): MapMeta | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const seq = num(r.seq);
  const width = num(r.width);
  const height = num(r.height);
  const resolution = num(r.resolution);
  if (seq === null || !width || !height || !resolution) return null;
  if (width < 0 || height < 0 || resolution < 0) return null;
  const o = r.origin;
  if (typeof o !== 'object' || o === null) return null;
  const oo = o as Record<string, unknown>;
  const x = num(Array.isArray(o) ? o[0] : oo.x);
  const y = num(Array.isArray(o) ? o[1] : oo.y);
  if (x === null || y === null) return null;
  const yaw = num(Array.isArray(o) ? o[2] : oo.yaw) ?? 0;
  return { seq, t: num(r.t) ?? 0, width, height, resolution, origin: { x, y, yaw } };
}

export function parseMapMeta(header: string | undefined): MapMeta | null {
  if (!header) return null;
  try {
    return toMapMeta(JSON.parse(header));
  } catch {
    return null;
  }
}
