/** The selected route on its saved map for the "Deliver" task, with what the running trip has said. */
import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from '../../../src/api';
import type { RouteEntry } from '../../../src/api';
import { freshAnswer, POSITION_FRESH_S, reportedPosition, tripPhase } from '../logic/tripWords';
import type { Reported } from '../logic/tripWords';
import { useNow } from '../logic/useNow';
import { fetchPicture, mapUsable } from '../state/routes';
import { useStore } from '../state/store';
import { useTripStore } from '../state/trip';
import type { Point } from './math';
import type { MapOverlays, MapViewProps } from './MapView';
import type { Picture } from './store';

export type Drawing = NonNullable<RouteEntry['drawing']>;

export function tripOverlays(
  d: Drawing,
  leg: string | null,
  position: Reported | null,
): MapOverlays {
  const at = ([x, y]: [number, number]): Point => ({ x, y });
  const out = d.outbound.map(at);
  const back = d.inbound.map(at);
  const dock = d.dock ? at(d.dock) : null;
  const pickup = out[out.length - 1];
  const path = dock ? [dock, ...out] : out;
  const home = pickup ? [pickup, ...back] : back;
  return {
    points: [
      ...(dock ? [{ ...dock, label: 'D' }] : []),
      ...out.map((p, i) => ({ ...p, label: i === out.length - 1 ? 'P' : String(i + 1) })),
      ...back.map((p, i) => ({ ...p, label: 'R' + (i + 1) })),
    ],
    path,
    back: home,
    highlight: leg === 'outbound' ? path : leg === 'inbound' ? home : undefined,
    reported:
      position && position.ageS <= POSITION_FRESH_S ? { x: position.x, y: position.y } : undefined,
  };
}

interface Loaded {
  route: string | null;
  drawing: Drawing | null;
  picture: Picture | null;
  /** Why the route or its map is not shown. */
  why: string | null;
}

const nothing = (): Loaded => ({ route: null, drawing: null, picture: null, why: null });

export const useTripMapStore = create<Loaded>()(() => nothing());

const close = (p: Picture | null) => (p?.source as { close?: () => void } | undefined)?.close?.();

/** The same requests "Maps and routes" makes, kept apart from its drawing. */
async function load(route: string): Promise<Loaded> {
  const again = 'Open this screen again to retry.';
  const fail = (why: string): Loaded => ({ ...nothing(), route, why: `${why} ${again}` });
  const list = await api().bridge('routes_list', {}, { timeoutMs: 20_000 });
  if (!list.ok) return fail(`The route ${route} could not be read. ${list.error}`);
  const drawing = (list.routes ?? []).find((r) => r.name === route)?.drawing;
  if (!drawing?.outbound.length) return fail(`The points of the route ${route} are not known.`);
  const found: Loaded = { route, drawing, picture: null, why: null };
  const noMap = (why: string): Loaded => ({ ...found, why: `${why} The route is shown alone.` });
  if (!drawing.map) return noMap(`It is not known which saved map ${route} was made on.`);
  const maps = await api().bridge('maps_list', {}, { timeoutMs: 20_000 });
  if (!maps.ok) return noMap(`The saved maps could not be read. ${maps.error} ${again}`);
  const entry = (maps.maps ?? []).find((m) => m.name === drawing.map);
  if (!entry || !mapUsable(entry)) return noMap(`The map ${drawing.map} is not saved any more.`);
  const closeTo = (a: number | undefined, b: number | undefined) =>
    a !== undefined && b !== undefined && Math.abs(a - b) < 0.002;
  if (
    !closeTo(entry.resolution ?? undefined, drawing.resolution ?? undefined) ||
    !closeTo(entry.origin?.[0], drawing.origin?.[0]) ||
    !closeTo(entry.origin?.[1], drawing.origin?.[1])
  ) {
    return noMap(`The map ${drawing.map} has changed since the route was made.`);
  }
  const r = await fetchPicture(entry);
  return 'picture' in r ? { ...found, picture: r.picture } : noMap(r.error);
}

export function useTripMap(active: boolean): MapViewProps {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const route = useTripStore((s) => s.route);
  const trip = useTripStore();
  const loaded = useTripMapStore();
  const now = useNow(500);

  useEffect(() => {
    if (!active || !connected || !route) return;
    let alive = true;
    void load(route).then((found) => {
      if (alive) useTripMapStore.setState(found);
      else close(found.picture);
    });
    return () => {
      alive = false;
      close(useTripMapStore.getState().picture);
      useTripMapStore.setState(nothing());
    };
  }, [active, connected, route]);

  if (!active || !connected || !loaded.drawing || loaded.route !== route) return {};
  const at = Math.max(now, trip.askedAt);
  const answer = freshAnswer(trip, at);
  const leg = tripPhase(answer) === 'running' ? (answer?.leg ?? null) : null;
  return {
    picture: loaded.picture,
    overlays: tripOverlays(loaded.drawing, leg, reportedPosition(trip, at)),
  };
}
