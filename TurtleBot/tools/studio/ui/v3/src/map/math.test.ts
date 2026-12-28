import { beforeEach, describe, expect, it } from 'vitest';
import { installApi, resetStores } from '../test/helpers';
import {
  fitCamera,
  imageRect,
  panBy,
  robotToWorld,
  scanPoints,
  screenToWorld,
  toMapMeta,
  worldToScreen,
  zoomAt,
} from './math';
import { mapNotes } from './notes';
import { setDecoder, useMap } from './store';

const view = { cx: 1, cy: 2, scale: 50, width: 400, height: 300 };
const grid = { width: 200, height: 100, resolution: 0.05, origin: { x: -2, y: -1 } };

describe('map coordinate maths', () => {
  it('goes to the screen and back, with y pointing up in the world', () => {
    expect(worldToScreen(view, { x: 1, y: 2 })).toEqual([200, 150]);
    expect(worldToScreen(view, { x: 2, y: 3 })).toEqual([250, 100]);
    expect(screenToWorld(view, 250, 100)).toEqual({ x: 2, y: 3 });
  });

  it('keeps the point under the cursor when zooming, and follows a drag', () => {
    const before = screenToWorld(view, 30, 40);
    const zoomed = { ...view, ...zoomAt(view, 2, 30, 40) };
    expect(screenToWorld(zoomed, 30, 40).x).toBeCloseTo(before.x);
    expect(screenToWorld(zoomed, 30, 40).y).toBeCloseTo(before.y);
    const panned = { ...view, ...panBy(view, 50, -25) };
    expect(worldToScreen(panned, { x: 1, y: 2 })).toEqual([250, 125]);
  });

  it('fits the whole map, also a 60 m building on a phone', () => {
    const c = fitCamera(grid, 1048, 548);
    expect(c).toEqual({ cx: 3, cy: 1.5, scale: 100 });
    expect(imageRect({ ...c, width: 1048, height: 548 }, grid)).toEqual({
      x: 24,
      y: 24,
      w: 1000,
      h: 500,
    });
    const big = { width: 1200, height: 1200, resolution: 0.05, origin: { x: 0, y: 0 } };
    expect(fitCamera(big, 390, 390).scale).toBeCloseTo(5.7);
  });

  it('turns lidar ranges into points and places them by the pose', () => {
    const pts = scanPoints({
      angle_min: 0,
      angle_inc: Math.PI / 2,
      range_max: 5,
      ranges: [1, 2, null, 9, 0.01],
    });
    expect(pts).toHaveLength(2);
    expect(pts[1]?.y).toBeCloseTo(2);
    const w = robotToWorld({ x: 1, y: 1, yaw: Math.PI / 2 }, { x: 1, y: 0 });
    expect(w.x).toBeCloseTo(1);
    expect(w.y).toBeCloseTo(2);
  });

  it('rejects a broken map description', () => {
    expect(toMapMeta({ seq: 1, width: 0, height: 2, resolution: 0.05, origin: {} })).toBeNull();
    expect(
      toMapMeta({ seq: 1, width: 2, height: 2, resolution: 0.05, origin: [1, 2, 0] })?.origin,
    ).toEqual({ x: 1, y: 2, yaw: 0 });
  });
});

describe('what the map says', () => {
  const base = {
    connected: true,
    docked: false,
    hasMap: true,
    poseAge: 0,
    scanAge: 0,
    placed: true,
  };
  it('has clear no-map and no-data states', () => {
    expect(mapNotes(base)).toEqual([]);
    expect(mapNotes({ ...base, connected: false, hasMap: false })[0]).toMatch(/not connected/);
    expect(mapNotes({ ...base, hasMap: false, poseAge: null, scanAge: null })).toEqual([
      'No map yet. A map appears here while the robot is mapping.',
      'No robot position data yet.',
      'No lidar data yet.',
    ]);
    expect(mapNotes({ ...base, placed: false })[0]).toMatch(/not known yet/);
    expect(mapNotes({ ...base, scanAge: null, docked: true })[0]).toMatch(/off while/);
    expect(mapNotes({ ...base, scanAge: 5000, poseAge: 5000 })).toHaveLength(2);
  });
});

describe('live map store', () => {
  beforeEach(() => {
    resetStores();
    setDecoder(async () => ({ source: document.createElement('canvas'), close: () => {} }));
  });
  const event = (seq: number) => ({
    ev: 'map' as const,
    seq,
    t: 0,
    width: 2,
    height: 2,
    resolution: 0.05,
    origin: { x: 0, y: 0, yaw: 0 },
  });

  it('takes the newest picture, and starts again after a new robot program', async () => {
    installApi();
    const m = useMap.getState();
    m.onEvent(event(5));
    await expect.poll(() => useMap.getState().picture?.seq).toBe(5);
    m.onEvent({ ev: 'hello', pid: 7 });
    expect(useMap.getState().picture).toBeNull();
    m.onEvent(event(1));
    await expect.poll(() => useMap.getState().picture?.seq).toBe(1);
    m.onEvent({ ev: 'hello', pid: 7 }); // replayed: nothing changes
    expect(useMap.getState().picture?.seq).toBe(1);
  });

  it('forgets the old map when a new mapping run starts', async () => {
    installApi();
    const m = useMap.getState();
    m.onEvent(event(5));
    await expect.poll(() => useMap.getState().picture?.seq).toBe(5);
    m.onEvent({ ev: 'mapping', state: 'starting' });
    expect(useMap.getState().picture).toBeNull();
    m.onEvent(event(6));
    await expect.poll(() => useMap.getState().picture?.seq).toBe(6);
    m.onEvent({ ev: 'mapping', state: 'mapping' });
    expect(useMap.getState().picture?.seq).toBe(6);
  });

  it('drops position and lidar when the connection goes', () => {
    const m = useMap.getState();
    m.onEvent({ ev: 'pose', t: 0, x: 1, y: 2, yaw: 0, vx: 0, wz: 0 });
    expect(useMap.getState().poseSource).toBeNull();
    m.onEvent({ ev: 'conn', state: 'disconnected' });
    expect(useMap.getState().pose).toBeNull();
  });
});
