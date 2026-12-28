/** The map in the middle: what it shows depends on the task. */
import type { TaskId } from '../logic/tasks';
import { MapView } from './MapView';
import { useRouteMap } from './routeOverlays';
import { useTripMap } from './tripOverlays';

export function MapStage({ task }: { task: TaskId }) {
  const routeMap = useRouteMap(task === 'maps');
  const tripMap = useTripMap(task === 'deliver');
  return <MapView {...(task === 'deliver' ? tripMap : routeMap)} />;
}
