/** The map in the middle: what it shows depends on the task. */
import type { TaskId } from '../logic/tasks';
import { MapView } from './MapView';
import { useRouteMap } from './routeOverlays';
import { useTripMap } from './tripOverlays';

export function MapStage({ task, view }: { task: TaskId; view: string }) {
  // Building a map shows the live one, not the saved map a route is drawn on.
  const routeMap = useRouteMap(task === 'maps' && view === '');
  const tripMap = useTripMap(task === 'deliver');
  return <MapView {...(task === 'deliver' ? tripMap : routeMap)} />;
}
