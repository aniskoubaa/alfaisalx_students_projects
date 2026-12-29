import { Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Ghost } from '../logic/ghost';
import type { KeyboardEvent, PointerEvent } from 'react';
import { isLive } from '../logic/robot';
import { useNow } from '../logic/useNow';
import { useStore } from '../state/store';
import { drawScene } from './draw';
import { DEFAULT_SCALE, fitCamera, panBy, robotToWorld, screenToWorld, zoomAt } from './math';
import type { Camera, Point, View } from './math';
import { SCAN_STALE_MS, mapNotes } from './notes';
import { useMap } from './store';
import type { Picture } from './store';

export interface MapOverlays {
  /** Numbered markers, for example the points of a route. */
  points?: ReadonlyArray<Point & { label?: string }>;
  /** A line through these points. */
  path?: readonly Point[];
  /** A second line, drawn dashed, for example the way back. */
  back?: readonly Point[];
  /** Straight barriers, for example keepout lines. */
  lines?: ReadonlyArray<{ a: Point; b: Point }>;
  /** Areas with a radius in metres, for example slow zones. */
  circles?: ReadonlyArray<Point & { r: number }>;
  /** Directions: yaw in radians, counter-clockwise from +x. */
  arrows?: ReadonlyArray<Point & { yaw: number }>;
  /** Where the robot has been. */
  trail?: readonly Point[];
  /** A wide band under the lines, for the part being driven. */
  highlight?: readonly Point[];
  /** Where a motion program would go from where the robot is drawn. Approximate. */
  ghost?: Ghost;
  /** A place the robot was reported at, drawn apart from the live robot. */
  reported?: Point;
  /** A click or tap on the map, in map metres. Never called for a drag. */
  onMapClick?: (p: Point) => void;
}

export interface MapViewProps {
  overlays?: MapOverlays;
  /**
   * Show this picture (for example a saved map) instead of the live one. The robot and the
   * lidar are then left out: nothing says they are in the same frame.
   */
  picture?: Picture | null;
}

/** A press that moves less than this many pixels is a click. */
const CLICK_PX = 5;

export function MapView({ overlays, picture: given }: MapViewProps) {
  const liveMap = useMap();
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const now = useNow(500);
  const docked = useStore((s) => (isLive(s, now) ? (s.status?.dock?.is_docked ?? null) : null));
  const saved = given !== undefined;
  const picture = saved ? given : liveMap.picture;

  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 800, height: 500 });
  /** null: follow the content (the whole map, or the robot when there is no map). */
  const [camera, setCamera] = useState<Camera | null>(null);
  // Another map is another place: show all of it again. Live updates of one map keep the view.
  const which = saved ? (given?.source ?? null) : !!picture;
  const [cameraFor, setCameraFor] = useState<unknown>(which);
  if (cameraFor !== which) {
    setCameraFor(which);
    setCamera(null);
  }
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);

  const [follow, setFollow] = useState(false);

  const placed = liveMap.poseSource === 'slam';
  const showRobot = !saved && liveMap.pose && (!picture || placed);

  const auto: Camera = picture
    ? fitCamera(picture, size.width, size.height)
    : {
        cx: (!saved && liveMap.pose?.x) || 0,
        cy: (!saved && liveMap.pose?.y) || 0,
        scale: DEFAULT_SCALE,
      };
  const base = camera ?? auto;
  const robot = follow && showRobot ? liveMap.pose : null;
  const view: View = { ...base, ...(robot ? { cx: robot.x, cy: robot.y } : null), ...size };
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const resize = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height)
        setSize({ width: Math.round(r.width), height: Math.round(r.height) });
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The wheel must not also scroll the page, which needs a listener that is not passive.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setCamera(
        zoomAt(
          viewRef.current,
          Math.exp(-e.deltaY * 0.0015),
          e.clientX - r.left,
          e.clientY - r.top,
        ),
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(view.width * dpr);
    const h = Math.round(view.height * dpr);
    if (el.width !== w || el.height !== h) {
      el.width = w;
      el.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const lidar =
      !saved && liveMap.scan && (!picture || placed)
        ? {
            points: liveMap.scan.points,
            from: liveMap.scan.from,
            old: now - liveMap.scan.at > SCAN_STALE_MS,
          }
        : null;
    drawScene(ctx, view, {
      picture,
      robot: showRobot ? liveMap.pose : null,
      lidar,
      path: overlays?.path ?? [],
      points: overlays?.points ?? [],
      back: overlays?.back,
      lines: overlays?.lines,
      circles: overlays?.circles,
      arrows: overlays?.arrows,
      highlight: overlays?.highlight,
      reported: overlays?.reported,
      ghost:
        showRobot && overlays?.ghost
          ? overlays.ghost.points.map((p) => robotToWorld(liveMap.pose!, p))
          : undefined,
      // The path is in the same frame as the robot: it is hidden with it.
      trail: showRobot ? overlays?.trail : undefined,
    });
  });

  const zoom = (factor: number) =>
    setCamera(zoomAt(viewRef.current, factor, size.width / 2, size.height / 2));
  const pan = (dx: number, dy: number) => {
    setFollow(false);
    setCamera(panBy(viewRef.current, dx, dy));
  };

  const fit = () => {
    setFollow(false);
    setCamera(null);
  };

  const at = (e: PointerEvent) => ({ x: e.clientX, y: e.clientY });
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button > 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (!pointers.current.size) moved.current = 0;
    else moved.current = Infinity; // two fingers are never a click
    pointers.current.set(e.pointerId, at(e));
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const last = pointers.current.get(e.pointerId);
    if (!last) return;
    const next = at(e);
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, next);
    const dx = next.x - last.x;
    const dy = next.y - last.y;
    moved.current += Math.abs(dx) + Math.abs(dy);
    if (moved.current < CLICK_PX) return;
    if (!other) return pan(dx, dy);
    const before = Math.hypot(last.x - other.x, last.y - other.y);
    const after = Math.hypot(next.x - other.x, next.y - other.y);
    const r = e.currentTarget.getBoundingClientRect();
    if (before > 0 && after > 0) {
      setCamera(
        zoomAt(
          viewRef.current,
          after / before,
          (next.x + other.x) / 2 - r.left,
          (next.y + other.y) / 2 - r.top,
        ),
      );
    }
  };
  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (moved.current >= CLICK_PX || !picture || !overlays?.onMapClick) return;
    const r = e.currentTarget.getBoundingClientRect();
    overlays.onMapClick(screenToWorld(viewRef.current, e.clientX - r.left, e.clientY - r.top));
  };
  const cancel = (e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
  };

  const keys = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = 40;
    if (e.key === '+' || e.key === '=') zoom(1.25);
    else if (e.key === '-' || e.key === '_') zoom(0.8);
    else if (e.key === '0') fit();
    else if (e.key === 'ArrowLeft') pan(step, 0);
    else if (e.key === 'ArrowRight') pan(-step, 0);
    else if (e.key === 'ArrowUp') pan(0, step);
    else if (e.key === 'ArrowDown') pan(0, -step);
    else return;
    e.preventDefault();
  };

  const notes = saved
    ? picture
      ? []
      : ['No map to show.']
    : mapNotes({
        connected,
        docked,
        hasMap: !!picture,
        poseAge: liveMap.pose ? now - liveMap.poseAt : null,
        scanAge: liveMap.scan ? now - liveMap.scan.at : null,
        placed,
      });
  if (!saved && liveMap.error) notes.push('Could not load the map picture. ' + liveMap.error);
  if (overlays?.ghost) {
    const what = `Approximate path of ${overlays.ghost.name}`;
    notes.push(
      showRobot
        ? `${what} (dotted). It does not look for obstacles.` +
            (docked ? ' The robot is on the dock: after undocking it starts somewhere else.' : '')
        : `${what} is not drawn: the robot's position on this map is not known.`,
    );
  }

  return (
    <section className="map" aria-labelledby="map-title">
      <div className="map-bar">
        <h2 id="map-title">Map</h2>
        <button
          type="button"
          className="btn icon"
          aria-label="Zoom out"
          title="Zoom out"
          onClick={() => zoom(0.8)}
        >
          <ZoomOut size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn icon"
          aria-label="Zoom in"
          title="Zoom in"
          onClick={() => zoom(1.25)}
        >
          <ZoomIn size={18} aria-hidden="true" />
        </button>
        <button type="button" className="btn" onClick={fit}>
          <Maximize size={16} aria-hidden="true" />
          Fit
        </button>
        {showRobot ? (
          <button
            type="button"
            className="btn"
            aria-pressed={follow}
            onClick={() => setFollow(!follow)}
          >
            Follow robot
          </button>
        ) : null}
      </div>
      <div
        ref={box}
        className="map-box"
        role="group"
        aria-label="Map view. Arrow keys move it, plus and minus zoom, 0 fits."
        tabIndex={0}
        onKeyDown={keys}
      >
        <canvas
          ref={canvas}
          data-testid="map-canvas"
          role="img"
          aria-label={
            picture
              ? 'Top-down map'
              : 'Top-down view of the robot and its lidar points, without a map'
          }
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={cancel}
        />
        {notes.length ? (
          <div className="map-notes" role="status">
            {notes.map((n) => (
              <p key={n}>{n}</p>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
