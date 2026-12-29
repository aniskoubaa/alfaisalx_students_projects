/** The map in the middle: what it shows depends on the task. */
import { useMemo } from 'react';
import type { TaskId } from '../logic/tasks';
import { MapView } from './MapView';
import { useRouteMap } from './routeOverlays';
import { useMap } from './store';
import { useTripMap } from './tripOverlays';

export function MapStage({ task, view }: { task: TaskId; view: string }) {
  // Building a map shows the live one, not the saved map a route is drawn on.
  const routeMap = useRouteMap(task === 'maps' && view === '');
  const tripMap = useTripMap(task === 'deliver');
  const trail = useMap((s) => s.trail);
  const driven = useMemo(() => {
    const points = [];
    for (let i = 0; i + 1 < trail.length; i += 2) {
      points.push({ x: trail[i] as number, y: trail[i + 1] as number });
    }
    return points;
  }, [trail]);
  if (task === 'drive') return <MapView overlays={{ trail: driven }} />;
  return <MapView {...(task === 'deliver' ? tripMap : routeMap)} />;
}
