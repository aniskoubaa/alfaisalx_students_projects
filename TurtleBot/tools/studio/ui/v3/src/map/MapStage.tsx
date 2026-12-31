/** The map in the middle: what it shows depends on the task. */
import { useEffect, useMemo } from 'react';
import type { TaskId } from '../logic/tasks';
import { useGhost } from '../state/ghost';
import { useRuns } from '../state/runs';
import { MapView } from './MapView';
import { cancelPlacing } from './relocate';
import { useRouteMap } from './routeOverlays';
import { useMap } from './store';
import { useTripMap } from './tripOverlays';

export function MapStage({ task, view }: { task: TaskId; view: string }) {
  // Building a map shows the live one, not the saved map a route is drawn on.
  const routeMap = useRouteMap(task === 'maps' && view === '');
  const tripMap = useTripMap(task === 'deliver');
  const trail = useMap((s) => s.trail);
  const ghost = useGhost((s) => s.ghost);
  // Leaving the screen gives up a half-placed robot position.
  useEffect(() => cancelPlacing, [task, view]);
  // While something moves, a path from the robot would slide along with it.
  const moving = useRuns(
    (s) =>
      s.starting !== null ||
      s.action !== null ||
      Object.values(s.runs).some((r) => r.heard && !r.ended && r.motion),
  );
  const driven = useMemo(() => {
    const points = [];
    for (let i = 0; i + 1 < trail.length; i += 2) {
      points.push({ x: trail[i] as number, y: trail[i + 1] as number });
    }
    return points;
  }, [trail]);
  if (task === 'drive') return <MapView overlays={{ trail: driven }} />;
  if (task === 'deliver') return <MapView {...tripMap} />;
  if (ghost && !moving) return <MapView overlays={{ ghost }} />;
  return <MapView {...routeMap} />;
}
