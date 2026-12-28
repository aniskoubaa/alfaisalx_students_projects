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
  points: ReadonlyArray<Point & { label?: string }>;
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

  if (scene.path.length > 1) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    scene.path.forEach((p, i) => {
      const [x, y] = worldToScreen(view, p);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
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
