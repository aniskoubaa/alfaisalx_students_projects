import { describe, expect, it, vi } from 'vitest';
import { drawScene } from './draw';
import type { Scene } from './draw';

/** A canvas context that only counts what is drawn. */
function draw(over: Partial<Scene>) {
  const arc = vi.fn();
  const lineTo = vi.fn();
  const ctx = new Proxy({ arc, lineTo } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : () => undefined),
    set: () => true,
  });
  const scene: Scene = { picture: null, robot: null, lidar: null, path: [], points: [], ...over };
  const view = { cx: 0, cy: 0, scale: 50, width: 200, height: 200 };
  drawScene(ctx as unknown as CanvasRenderingContext2D, view, scene);
  return { arc, lineTo };
}

describe('drawing the trip', () => {
  it('draws a ring only for a reported position', () => {
    expect(draw({ reported: { x: 0, y: 0 } }).arc).toHaveBeenCalledWith(
      100,
      100,
      15,
      0,
      Math.PI * 2,
    );
    expect(draw({}).arc).not.toHaveBeenCalled();
  });

  it('draws a band only for a highlighted leg', () => {
    const highlight = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ];
    expect(draw({ highlight }).lineTo).toHaveBeenCalledWith(150, 100);
    expect(draw({}).lineTo).not.toHaveBeenCalled();
  });
});
