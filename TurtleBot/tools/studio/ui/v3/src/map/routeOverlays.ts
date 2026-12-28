/** The drawing and the plan as things to draw on the saved map. */
import { useRouteStore } from '../state/routes';
import { outOfDate, parseNum, point, startPoint } from '../logic/routeDraft';
import type { Draft } from '../logic/routeDraft';
import type { Plan } from '../state/routes';
import type { Point } from './math';
import type { MapOverlays, MapViewProps } from './MapView';

const radians = (deg: number) => (deg * Math.PI) / 180;

export function routeOverlays(draft: Draft, plan: Plan | null, lineStart: Point | null) {
  const points: Array<Point & { label: string }> = [];
  const arrows: NonNullable<MapOverlays['arrows']>[number][] = [];

  const dock = point(draft.dock);
  if (dock) {
    points.push({ ...dock, label: 'D' });
    const yaw = parseNum(draft.dock.yaw, -360, 360);
    if (yaw !== null) arrows.push({ ...dock, yaw: radians(yaw) });
  }
  const start = startPoint(draft.dock);
  if (start) points.push({ ...start, label: 'S' });

  draft.out.forEach((p, i) => {
    const at = point(p);
    if (!at) return;
    const pickup = i === draft.out.length - 1;
    points.push({ ...at, label: pickup ? 'P' : String(i + 1) });
    const yaw = parseNum(draft.pickupYaw, -360, 360);
    if (pickup && yaw !== null) arrows.push({ ...at, yaw: radians(yaw) });
  });
  draft.back.forEach((p, i) => {
    const at = point(p);
    if (at) points.push({ ...at, label: 'R' + (i + 1) });
  });
  if (lineStart) points.push({ ...lineStart, label: '+' });

  const lines = draft.lines.flatMap((l) => {
    const a = point({ x: l.x1, y: l.y1 });
    const b = point({ x: l.x2, y: l.y2 });
    return a && b ? [{ a, b }] : [];
  });
  const circles = draft.zones.flatMap((z) => {
    const at = point(z);
    const r = parseNum(z.radius, 0.05, 100);
    return at && r !== null ? [{ ...at, r }] : [];
  });

  // A planned path is only shown while it still belongs to what is drawn.
  const current = plan && !outOfDate(plan.snapshot, draft) ? plan.answer.path : null;
  const xy = (list: Array<[number, number]>) => list.map(([x, y]) => ({ x, y }));
  return {
    points,
    arrows,
    lines,
    circles,
    path: current ? xy(current.outbound) : [],
    back: current ? xy(current.inbound) : [],
  };
}

/** What the map in the middle shows during the "Maps and routes" task. */
export function useRouteMap(active: boolean): MapViewProps {
  const draft = useRouteStore((s) => s.draft);
  const plan = useRouteStore((s) => s.plan);
  const lineStart = useRouteStore((s) => s.lineStart);
  const saved = useRouteStore((s) => s.saved);
  const mapClick = useRouteStore((s) => s.mapClick);
  if (!active || !draft.mapName) return {};
  return {
    picture: saved?.picture ?? null,
    overlays: { ...routeOverlays(draft, plan, lineStart), onMapClick: mapClick },
  };
}
