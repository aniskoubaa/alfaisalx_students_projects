/** The live map picture, the robot's position and the last lidar scan. */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { MapMeta, StudioEvent } from '../../../src/api';
import { parseMapMeta, scanPoints, toMapMeta } from './math';
import type { Grid, Point, Pose } from './math';

export interface Picture extends Grid {
  source: CanvasImageSource;
}
export interface LivePicture extends Picture {
  seq: number;
  close: () => void;
}

export type Decoder = (
  blob: Blob,
) => Promise<{ source: CanvasImageSource; close: () => void } | null>;

/** Replaceable in tests: jsdom cannot decode pictures. */
const browserDecoder: Decoder = async (blob) => {
  try {
    const bmp = await createImageBitmap(blob);
    return { source: bmp, close: () => bmp.close() };
  } catch {
    return null;
  }
};
let decode = browserDecoder;
export function setDecoder(d: Decoder | null): void {
  decode = d ?? browserDecoder;
}

/** Decode a picture the way the live map does (also used for saved maps). */
export const decodePicture: Decoder = (blob) => decode(blob);

/** slam: placed on the map. odom: only counted from the wheels. */
export type PoseSource = 'slam' | 'odom';

interface MapState {
  picture: LivePicture | null;
  latestSeq: number;
  fetching: boolean;
  error: string | null;
  pose: Pose | null;
  poseSource: PoseSource | null;
  poseAt: number;
  /** Lidar points in the robot frame and the pose they were taken from. */
  scan: { points: Point[]; from: Pose; at: number } | null;
  bridgePid: number | null;
  mapping: string | null;

  onEvent(ev: StudioEvent, now?: number): void;
  /** Forget the robot's position and lidar: they are only true while connected. */
  clearRobot(): void;
  clear(): void;
}

const blank = () => ({
  picture: null as LivePicture | null,
  latestSeq: -1,
  fetching: false,
  error: null as string | null,
  pose: null as Pose | null,
  poseSource: null as PoseSource | null,
  poseAt: 0,
  scan: null as MapState['scan'],
});

/** One picture is fetched at a time; this is the newest one asked for meanwhile. */
let pending: MapMeta | null = null;
let generation = 0;

export const useMap = create<MapState>()((set, get) => ({
  ...blank(),
  bridgePid: null,
  mapping: null,

  onEvent: (ev, now = Date.now()) => {
    switch (ev.ev) {
      case 'conn':
        if (ev.state !== 'connected') get().clearRobot();
        break;
      case 'hello': {
        // A new robot program counts its maps from 0 again. A replayed hello changes nothing.
        const pid = ev.pid ?? null;
        if (pid === null || pid !== get().bridgePid) get().clear();
        set({ bridgePid: pid });
        break;
      }
      case 'mapping':
        // A new mapping run: the map on screen belongs to the old one.
        if (ev.state === 'starting' && get().mapping !== 'starting') get().clear();
        set({ mapping: ev.state });
        break;
      case 'map': {
        const meta = toMapMeta(ev);
        if (!meta || meta.seq === get().latestSeq) break;
        if (meta.seq < get().latestSeq) get().clear();
        set({ latestSeq: meta.seq });
        void fetchPicture(meta);
        break;
      }
      case 'pose': {
        const m = ev.map;
        const placed = m && Number.isFinite(m.x) && Number.isFinite(m.y) ? m : null;
        set({
          pose: placed
            ? { x: placed.x, y: placed.y, yaw: placed.yaw }
            : { x: ev.x, y: ev.y, yaw: ev.yaw },
          poseSource: placed?.source ?? null,
          poseAt: now,
        });
        break;
      }
      case 'scan':
        set({
          scan: { points: scanPoints(ev), from: get().pose ?? { x: 0, y: 0, yaw: 0 }, at: now },
        });
        break;
    }
  },

  clearRobot: () => set({ pose: null, poseSource: null, poseAt: 0, scan: null }),

  clear: () => {
    generation++;
    pending = null;
    get().picture?.close();
    set(blank());
  },
}));

async function fetchPicture(meta: MapMeta): Promise<void> {
  if (useMap.getState().fetching) {
    pending = meta;
    return;
  }
  const gen = generation;
  useMap.setState({ fetching: true });
  try {
    const r = await api().getBlob('/api/map/live.png', { timeoutMs: 20_000 });
    if (gen !== generation) return;
    if (!r.ok) {
      useMap.setState({ error: r.error });
      return;
    }
    const m = parseMapMeta(r.headers['x-map-meta']) ?? meta;
    const picture = await decode(r.blob);
    if (gen !== generation) {
      picture?.close();
      return;
    }
    if (!picture) {
      useMap.setState({ error: 'This window could not read the map picture.' });
      return;
    }
    const old = useMap.getState().picture;
    useMap.setState({ picture: { ...m, ...picture }, error: null });
    old?.close();
  } finally {
    if (gen === generation) {
      useMap.setState({ fetching: false });
      const next = pending;
      pending = null;
      if (next && next.seq > (useMap.getState().picture?.seq ?? -1)) void fetchPicture(next);
    }
  }
}
