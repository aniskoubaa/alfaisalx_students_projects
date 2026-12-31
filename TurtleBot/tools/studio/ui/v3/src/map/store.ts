/** The live map picture, the robot's position and the last lidar scan. */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { MapMeta, StudioEvent } from '../../../src/api';
import { pushTrail, scanToPoints } from '../../../src/screens/live/scan';
import type { Nearest } from '../../../src/screens/live/scan';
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

/** slam, amcl: placed on the map. odom: only counted from the wheels. */
export type PoseSource = 'slam' | 'amcl' | 'odom';

export const isMapFrame = (source: PoseSource | null): boolean =>
  source === 'slam' || source === 'amcl';

interface MapState {
  picture: LivePicture | null;
  latestSeq: number;
  fetching: boolean;
  error: string | null;
  pose: Pose | null;
  poseSource: PoseSource | null;
  poseAt: number;
  /** Position, heading and speed as the wheels report them. */
  odom: (Pose & { vx: number; wz: number }) | null;
  /** Lidar points in the robot frame and the pose they were taken from. */
  scan: {
    points: Point[];
    from: Pose;
    at: number;
    nearest: Nearest | null;
    count: number;
    /** Scans per second, from the last few arrivals. */
    hz: number;
  } | null;
  scanTimes: number[];
  /** Where the robot has been, x and y in turn, in the frame it is drawn in. */
  trail: number[];
  bridgePid: number | null;
  mapping: string | null;

  onEvent(ev: StudioEvent, now?: number): void;
  /** Forget the robot's position and lidar: they are only true while connected. */
  clearRobot(): void;
  clearTrail(): void;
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
  odom: null as MapState['odom'],
  scan: null as MapState['scan'],
  scanTimes: [] as number[],
  trail: [] as number[],
});

const TRAIL_CAP = 4000;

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
        const pose = placed
          ? { x: placed.x, y: placed.y, yaw: placed.yaw }
          : { x: ev.x, y: ev.y, yaw: ev.yaw };
        const source = placed?.source ?? null;
        // A path counted in one frame says nothing in another.
        const before = get().poseSource;
        const same = source === before || (isMapFrame(source) && isMapFrame(before));
        let trail = same ? get().trail : [];
        const longer = trail.slice();
        if (pushTrail(longer, pose.x, pose.y, TRAIL_CAP)) trail = longer;
        set({
          pose,
          poseSource: source,
          poseAt: now,
          odom: { x: ev.x, y: ev.y, yaw: ev.yaw, vx: ev.vx, wz: ev.wz },
          trail,
        });
        break;
      }
      case 'scan': {
        const times = [...get().scanTimes, now].slice(-8);
        const span = now - (times[0] as number);
        const { nearest, n } = scanToPoints(ev);
        set({
          scanTimes: times,
          scan: {
            points: scanPoints(ev),
            from: get().pose ?? { x: 0, y: 0, yaw: 0 },
            at: now,
            nearest,
            count: n,
            hz: span > 0 ? ((times.length - 1) * 1000) / span : 0,
          },
        });
        break;
      }
    }
  },

  clearRobot: () =>
    set({
      pose: null,
      poseSource: null,
      poseAt: 0,
      odom: null,
      scan: null,
      scanTimes: [],
      trail: [],
    }),

  clearTrail: () => {
    const p = get().pose;
    set({ trail: p ? [p.x, p.y] : [] });
  },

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
