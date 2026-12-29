/** The "Maps and routes" task: choose a saved map, draw a route, plan, rehearse and save it. */
import { useEffect } from 'react';
import { TASKS } from '../../logic/tasks';
import { cannotUse, routeStatus } from '../../logic/routeWords';
import {
  chooseMap,
  loadMaps,
  loadRoutes,
  makeCurrent,
  mapUsable,
  useRouteStore,
} from '../../state/routes';
import type { Step } from '../../state/routes';
import { useStore } from '../../state/store';
import { OldLinks } from '../OldLinks';
import { AreasStep, BackStep, DockStep, OutStep } from './DrawSteps';
import { Outcome, PlanStep } from './PlanStep';

const STEPS: Array<[Step, string]> = [
  ['map', 'Map'],
  ['dock', 'Dock'],
  ['out', 'Way out'],
  ['back', 'Way back'],
  ['areas', 'Keepouts'],
  ['plan', 'Plan'],
];

const task = () => TASKS.find((t) => t.id === 'maps') as (typeof TASKS)[number];

function MapStep({ connected }: { connected: boolean }) {
  const maps = useRouteStore((s) => s.maps);
  const error = useRouteStore((s) => s.mapsError);
  const chosen = useRouteStore((s) => s.draft.mapName);
  const busy = useRouteStore((s) => s.busy !== null);
  return (
    <>
      <h3>Choose a saved map</h3>
      {!connected ? (
        <p>
          Not connected to the robot. <a href="#/robot">Connect under Robot</a> to see its saved
          maps.
        </p>
      ) : error ? (
        <p className="failure" role="alert">
          Could not read the saved maps. {error}{' '}
          <button type="button" className="btn" onClick={() => void loadMaps()}>
            Try again
          </button>
        </p>
      ) : maps === null ? (
        <p role="status">Reading the saved maps.</p>
      ) : maps.length === 0 ? (
        <>
          <p>
            <strong>There are no saved maps yet.</strong> Start mapping, drive around, then save the
            map.
          </p>
          <a className="btn primary" href="#/maps/build">
            Build a map
          </a>
        </>
      ) : (
        <ul className="pick" aria-label="Saved maps">
          {maps.map((m) => (
            <li key={m.name}>
              <button
                type="button"
                className="btn"
                aria-pressed={m.name === chosen}
                disabled={busy || !mapUsable(m)}
                onClick={() => void chooseMap(m.name)}
              >
                {m.name}
              </button>
              <span className="muted">
                {mapUsable(m)
                  ? `${(m.width * m.resolution).toFixed(1)} by ${(m.height * m.resolution).toFixed(1)} m`
                  : 'This map cannot be read.'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function RouteList({ connected }: { connected: boolean }) {
  const list = useRouteStore((s) => s.routes);
  const error = useRouteStore((s) => s.routesError);
  const trip = useRouteStore((s) => s.trip);
  const busy = useRouteStore((s) => s.busy !== null);
  const step = useRouteStore((s) => s.step);
  if (!connected) return null;
  return (
    <section className="route-list" aria-labelledby="routes-title">
      <div className="list-head">
        <h3 id="routes-title">Routes on the robot</h3>
        <button type="button" className="btn" onClick={() => void loadRoutes()}>
          Refresh
        </button>
      </div>
      {error ? (
        <p className="failure" role="alert">
          Could not read the routes. {error}
        </p>
      ) : list === null ? (
        <p role="status">Reading the routes.</p>
      ) : (
        <>
          <p>
            Current route: <strong data-testid="route-current">{list.current ?? 'none'}</strong>
          </p>
          {list.routes.length ? (
            <ul className="routes">
              {list.routes.map((r) => {
                const why = cannotUse(r, list.current, trip);
                return (
                  <li key={r.name} data-testid={`route-row-${r.name}`}>
                    <div>
                      <strong>{r.name}</strong>
                      <span className="muted">{why ?? routeStatus(r)}</span>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Use the route ${r.name}`}
                      disabled={!!why || busy}
                      onClick={() => void makeCurrent(r.name)}
                    >
                      Use this route
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">No routes on the robot yet.</p>
          )}
        </>
      )}
      {/* The plan step shows its own result; a change of route made elsewhere is shown here. */}
      {step === 'plan' ? null : <Outcome />}
    </section>
  );
}

export function RoutesPanel() {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const step = useRouteStore((s) => s.step);
  const setStep = useRouteStore((s) => s.setStep);
  const mapName = useRouteStore((s) => s.draft.mapName);
  const pictureError = useRouteStore((s) => s.pictureError);
  const loading = useRouteStore((s) => !!s.draft.mapName && !s.saved && !s.pictureError);

  useEffect(() => {
    if (!connected) return;
    void loadMaps();
    void loadRoutes();
  }, [connected]);

  return (
    <>
      <nav aria-label="Route steps">
        <ol className="step-tabs">
          {STEPS.map(([id, label], i) => (
            <li key={id}>
              <button
                type="button"
                className="btn"
                aria-current={step === id ? 'step' : undefined}
                disabled={id !== 'map' && !mapName}
                onClick={() => setStep(id)}
              >
                {i + 1}. {label}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      {mapName ? <p className="muted">Map: {mapName}</p> : null}
      {pictureError ? (
        <p className="failure" role="alert">
          {pictureError} Points can still be typed.
        </p>
      ) : loading && connected ? (
        <p role="status">Loading the map picture.</p>
      ) : null}

      {step === 'map' ? <MapStep connected={connected} /> : null}
      {step === 'dock' ? <DockStep /> : null}
      {step === 'out' ? <OutStep /> : null}
      {step === 'back' ? <BackStep /> : null}
      {step === 'areas' ? <AreasStep /> : null}
      {step === 'plan' ? <PlanStep connected={connected} /> : null}

      <RouteList connected={connected} />
      <h3>Routes in the current interface</h3>
      <OldLinks task={task()} primary={false} />
    </>
  );
}
