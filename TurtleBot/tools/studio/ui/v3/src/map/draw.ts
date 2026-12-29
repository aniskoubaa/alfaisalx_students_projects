/** Draws one frame of the map. */
import { imageRect, robotToWorld, worldToScreen } from './math';
import type { Point, Pose, View } from './math';
import type { Picture } from './store';

/** The TurtleBot 4 base is a disc about 0.34 m across. */
const ROBOT_RADIUS_M = 0.17;

export interface Scene {
  picture: Picture | null;
  robot: Pose | null;
  lidar: { points: Point[]; from: Pose; old: boolean } | null;
  path: readonly Point[];
  /** Where the robot has been. */
  trail?: readonly Point[];
  points: ReadonlyArray<Point & { label?: string }>;
  back?: readonly Point[];
  lines?: ReadonlyArray<{ a: Point; b: Point }>;
  circles?: ReadonlyArray<Point & { r: number }>;
  arrows?: ReadonlyArray<Point & { yaw: number }>;
  highlight?: readonly Point[];
  reported?: Point;
  /** A motion program's approximate path; one point for a turn on the spot. */
  ghost?: readonly Point[];
}

export function drawScene(ctx: CanvasRenderingContext2D, view: View, scene: Scene): void {
  const css = getComputedStyle(document.documentElement);
  const colour = (name: string) => css.getPropertyValue(name).trim() || '#888888';
  const accent = colour('--accent');

  ctx.clearRect(0, 0, view.width, view.height);

  if (scene.picture) {
    const r = imageRect(view, scene.picture);
    ctx.imageSmoothingEnabled = false;
    try {
      ctx.drawImage(scene.picture.source, r.x, r.y, r.w, r.h);
    } catch {
      /* the picture was closed while a newer one is on its way */
    }
  }

  if (scene.lidar) {
    ctx.globalAlpha = scene.lidar.old ? 0.25 : 1;
    ctx.fillStyle = colour('--lidar');
    for (const p of scene.lidar.points) {
      const [x, y] = worldToScreen(view, robotToWorld(scene.lidar.from, p));
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
    ctx.globalAlpha = 1;
  }

  for (const c of scene.circles ?? []) {
    const [x, y] = worldToScreen(view, c);
    ctx.beginPath();
    ctx.arc(x, y, c.r * view.scale, 0, Math.PI * 2);
    ctx.fillStyle = colour('--warn');
    ctx.globalAlpha = 0.25;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colour('--warn');
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.strokeStyle = colour('--danger');
  ctx.lineWidth = 4;
  for (const l of scene.lines ?? []) {
    ctx.beginPath();
    ctx.moveTo(...worldToScreen(view, l.a));
    ctx.lineTo(...worldToScreen(view, l.b));
    ctx.stroke();
  }

  const line = (path: readonly Point[], dash: number[], stroke = accent, width = 3) => {
    if (path.length < 2) return;
    ctx.setLineDash(dash);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.beginPath();
    path.forEach((p, i) => {
      const [x, y] = worldToScreen(view, p);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };
  // A wide band under the lines marks the leg being driven.
  ctx.globalAlpha = 0.55;
  line(scene.highlight ?? [], [], colour('--warn'), 11);
  line(scene.trail ?? [], [], accent, 2);
  ctx.globalAlpha = 1;
  line(scene.path, []);
  line(scene.back ?? [], [8, 6]);

  const [first] = scene.ghost ?? [];
  if (scene.ghost && first) {
    // Dotted: a guess about what has not happened.
    const last = scene.ghost[scene.ghost.length - 1]!;
    if (scene.ghost.length > 1) line(scene.ghost, [2, 5]);
    const [x, y] = worldToScreen(view, last);
    ctx.setLineDash([2, 5]);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(16, 0.25 * view.scale), 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  for (const a of scene.arrows ?? []) {
    const [x, y] = worldToScreen(view, a);
    const [dx, dy] = [Math.cos(a.yaw), -Math.sin(a.yaw)]; // screen y points down
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx * 28, y + dy * 28);
    ctx.lineTo(x + dx * 20 - dy * 6, y + dy * 20 + dx * 6);
    ctx.moveTo(x + dx * 28, y + dy * 28);
    ctx.lineTo(x + dx * 20 + dy * 6, y + dy * 20 - dx * 6);
    ctx.stroke();
  }

  ctx.font = '12px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  scene.points.forEach((p, i) => {
    const [x, y] = worldToScreen(view, p);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colour('--on-accent');
    ctx.fillText(p.label ?? String(i + 1), x, y);
  });

  if (scene.reported) {
    // A hollow dashed ring: a report from the mission, not the live robot.
    const [x, y] = worldToScreen(view, scene.reported);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = colour('--danger');
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (scene.robot) {
    const [x, y] = worldToScreen(view, scene.robot);
    const radius = Math.max(9, ROBOT_RADIUS_M * view.scale);
    const a = -scene.robot.yaw; // screen y points down
    ctx.fillStyle = accent;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * radius, y + Math.sin(a) * radius);
    ctx.lineTo(x + Math.cos(a + 2.5) * radius * 0.7, y + Math.sin(a + 2.5) * radius * 0.7);
    ctx.lineTo(x + Math.cos(a - 2.5) * radius * 0.7, y + Math.sin(a - 2.5) * radius * 0.7);
    ctx.closePath();
    ctx.fill();
  }
}
