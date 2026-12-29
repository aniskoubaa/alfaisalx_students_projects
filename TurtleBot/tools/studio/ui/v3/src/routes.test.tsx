import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { setDecoder } from './map/store';
import { useRouteStore } from './state/routes';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

const MAP = {
  name: 'demo_room',
  width: 120,
  height: 80,
  resolution: 0.05,
  origin: [-3, -2, 0],
  mtime: 1,
  bytes: 9600,
  files: { pgm: 9600, yaml: 100, posegraph: null, data: null },
};

interface Robot {
  maps?: unknown[];
  checkOk?: boolean;
  rehearsalOk?: boolean;
  planError?: Record<string, unknown>;
  saveError?: Record<string, unknown>;
}

function robot(r: Robot = {}) {
  return installApi((c: Call) => {
    switch (c.body.cmd) {
      case 'maps_list':
        return { ok: true, maps: r.maps ?? [MAP] };
      case 'routes_list':
        return {
          ok: true,
          current: 'home',
          routes: ['home', 'route1'].map((name) => ({ name, valid: true, missing: [], mtime: 1 })),
        };
      case 'trip_status':
        return {
          ok: true,
          menu_running: false,
          mission_running: false,
          stack_running: false,
          lines: [],
        };
      case 'route_plan': {
        if (r.planError) return { ok: false, ...r.planError };
        const ok = r.checkOk ?? true;
        return {
          ok: true,
          name: c.body.name,
          map: c.body.map,
          check: {
            ok,
            errors: ok ? 0 : 1,
            warnings: 0,
            findings: ok
              ? []
              : [{ level: 'error', code: 'pose-occupied', message: 'dock_pose is on a wall' }],
          },
          path: {
            outbound: [
              [-1.3, -1.2],
              [2, 1],
            ],
            inbound: [
              [2, 1],
              [-1.3, -1.2],
            ],
          },
          waypoints: { outbound: [], inbound: [] },
          length_m: { outbound: 5.2, inbound: 5.2 },
          notes: [],
        };
      }
      case 'route_rehearse': {
        const ok = r.rehearsalOk ?? true;
        const scenario = {
          name: 'clean',
          description: 'A trip with nothing in the way',
          ok,
          code: 0,
          outcome: 'done',
          duration_s: 10,
          reason: ok ? '' : 'the leg timed out',
          problems: [],
        };
        return {
          ok: true,
          name: c.body.name,
          planned: true,
          rehearsal: {
            ok,
            passed: ok ? 1 : 0,
            failed: ok ? 0 : 1,
            short_route: false,
            scenarios: [scenario],
          },
        };
      }
      case 'route_plan_save':
        return r.saveError ? { ok: false, ...r.saveError } : { ok: true, route: {} };
      default:
        return { ok: true };
    }
  });
}

const sent = (calls: Call[], cmd: string) => calls.filter((c) => c.body.cmd === cmd);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByRole('textbox', { name });
const click = (name: string | RegExp) => userEvent.click(button(name));
const type = async (name: string, text: string) => {
  await userEvent.clear(field(name));
  await userEvent.type(field(name), text);
};
const inDialog = (name: string) =>
  userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));

async function open(r: Robot = {}) {
  const made = robot(r);
  render(<App runtime={false} />);
  act(() => connectedStatus());
  return made;
}

/** Choose the map and type a whole route, then stand on the plan step. */
async function draw(name = 'lab_run') {
  await userEvent.click(await screen.findByRole('button', { name: 'demo_room' }));
  await type('Dock x', '-2');
  await type('Dock y', '-1.2');
  await type('Dock facing in degrees', '180');
  await click('Next: the way to the pickup');
  for (const [x, y] of [
    ['2', '-1.2'],
    ['2', '1'],
  ] as const) {
    await type('New way out x', x);
    await type('New way out y', y);
    await click('Add point');
  }
  await click('Next: the way back');
  await click('Next: same way back');
  await click('Next: name and plan');
  await userEvent.type(screen.getByRole('textbox', { name: 'Route name' }), name);
}

beforeEach(() => {
  resetStores();
  window.location.hash = '#/maps';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setDecoder(async () => ({ source: {} as CanvasImageSource, close: () => {} }));
});
afterEach(() => setDecoder(null));

// Whole routes are typed field by field: more than the default 5 s on a busy computer.
describe('maps and routes', { timeout: 40_000 }, () => {
  it('says so when there is no saved map, with the way to make one', async () => {
    await open({ maps: [] });
    expect(await screen.findByText('There are no saved maps yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Build a map' })).toHaveAttribute(
      'href',
      '#/maps/build',
    );
  });

  it('plans what was drawn, rehearses it and saves it after a confirmation', async () => {
    const { calls } = await open();
    await draw();
    await click('Plan route');
    expect(await screen.findByText('The route check found no problems.')).toBeInTheDocument();
    expect(sent(calls, 'route_plan')[0]?.body).toEqual({
      cmd: 'route_plan',
      name: 'lab_run',
      map: 'demo_room',
      dock_pose: { x: -2, y: -1.2, yaw: 180 },
      outbound: [
        { x: 2, y: -1.2 },
        { x: 2, y: 1 },
      ],
    });
    await click('Rehearse');
    expect(await screen.findByText('Rehearsal passed: 1 of 1 scenarios.')).toBeInTheDocument();

    await click('Save route');
    expect(screen.getByRole('dialog', { name: 'Save the route lab_run?' })).toBeInTheDocument();
    await inDialog('Cancel');
    expect(sent(calls, 'route_plan_save')).toHaveLength(0);
    await click('Save route');
    await inDialog('Save route');
    await waitFor(() => expect(sent(calls, 'route_plan_save')).toHaveLength(1));
    expect(sent(calls, 'route_plan_save')[0]?.body).toMatchObject({
      name: 'lab_run',
      confirm: true,
    });
    expect(
      await screen.findByText('The route lab_run is saved on the robot.', {
        selector: '.done-note',
      }),
    ).toBeInTheDocument();
    // The name is taken now: planning it again is not offered.
    expect(button('Plan route')).toBeDisabled();
    expect(button('Start a new route')).toHaveClass('primary');
  });

  it('turns a plan out of date after any change, and back after undo', async () => {
    const { calls } = await open();
    await draw();
    await click('Plan route');
    await screen.findByText('The route check found no problems.');
    expect(button('Save route')).toBeEnabled();

    await click(/Way out$/);
    await type('Pickup of the way out, y', '0.5');
    await click(/Plan$/);
    expect(screen.getByText('The plan is out of date.')).toBeInTheDocument();
    expect(screen.queryByText('The route check found no problems.')).not.toBeInTheDocument();
    expect(button('Save route')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Rehearse' })).not.toBeInTheDocument();
    expect(sent(calls, 'route_plan_save')).toHaveLength(0);

    await click('Undo');
    expect(screen.queryByText('The plan is out of date.')).not.toBeInTheDocument();
    expect(button('Save route')).toBeEnabled();
  });

  it('never offers a plan with errors as ready', async () => {
    await open({ checkOk: false });
    await draw();
    await click('Plan route');
    expect(await screen.findByText(/This route cannot be saved/)).toBeInTheDocument();
    expect(screen.getByText('Error: The dock is on a wall.')).toBeInTheDocument();
    expect(button('Save route')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Rehearse' })).not.toBeInTheDocument();
  });

  it('says in the confirmation that the rehearsal failed or was not done', async () => {
    await open({ rehearsalOk: false });
    await draw();
    await click('Plan route');
    await screen.findByText('The route check found no problems.');
    await click('Save route');
    expect(screen.getByRole('dialog')).toHaveTextContent('has not been rehearsed');
    await inDialog('Cancel');
    await click('Rehearse');
    expect(await screen.findByText(/Rehearsal failed: 1 of 1/)).toBeInTheDocument();
    expect(screen.getByText('the leg timed out')).toBeInTheDocument();
    expect(button('Save route')).not.toHaveClass('primary');
    await click('Save route');
    expect(screen.getByRole('dialog')).toHaveTextContent('The rehearsal failed 1 of 1');
  });

  it('shows what the robot refused as a sentence', async () => {
    await open({
      planError: { error: 'no path from (1.70, 0.70) to (18.00, 0.70). Likely cause: x' },
    });
    await draw();
    await click('Plan route');
    expect(await screen.findByRole('alert')).toHaveTextContent('The path is blocked');
    expect(screen.queryByRole('button', { name: 'Save route' })).not.toBeInTheDocument();
  });

  it('does not plan under a name the robot already has', async () => {
    const { calls } = await open();
    await draw('home');
    expect(screen.getByText('A route named home already exists on the robot.')).toBeInTheDocument();
    expect(button('Plan route')).toBeDisabled();
    expect(sent(calls, 'route_plan')).toHaveLength(0);
  });

  it('the E-stop answers an open save question with no', async () => {
    const { calls } = await open();
    await draw();
    await click('Plan route');
    await screen.findByText('The route check found no problems.');
    await click('Save route');
    screen.getByRole('dialog', { name: 'Save the route lab_run?' });
    await userEvent.keyboard('{Escape}');
    await screen.findByRole('dialog', { name: 'E-stop sent' });
    expect(calls.filter((c) => c.path === '/api/estop')).toHaveLength(1);
    expect(sent(calls, 'route_plan_save')).toHaveLength(0);
  });

  it('discards a plan, keeping the points', async () => {
    const { calls } = await open();
    await draw();
    await click('Plan route');
    await userEvent.click(await screen.findByRole('button', { name: 'Discard plan' }));
    await waitFor(() => expect(sent(calls, 'route_upload_cleanup')).toHaveLength(1));
    expect(useRouteStore.getState().plan).toBeNull();
    expect(useRouteStore.getState().draft.out).toHaveLength(2);
  });

  it('changes the current route only after a confirmation', async () => {
    const { calls } = await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Use the route route1' }));
    await inDialog('Cancel');
    expect(sent(calls, 'route_set_current')).toHaveLength(0);
    await click('Use the route route1');
    await inDialog('Use this route');
    await waitFor(() => expect(sent(calls, 'route_set_current')).toHaveLength(1));
    expect(sent(calls, 'route_set_current')[0]?.body).toMatchObject({
      name: 'route1',
      confirm: true,
    });
    expect(button('Use the route home')).toBeDisabled();
  });

  it('places a map that is sampled down where it really is', async () => {
    await open({ maps: [{ ...MAP, width: 2500, height: 1601, origin: [-10, -20, 0] }] });
    await userEvent.click(await screen.findByRole('button', { name: 'demo_room' }));
    await waitFor(() => expect(useRouteStore.getState().saved).not.toBeNull());
    // Every 3rd cell from the top left: 834 x 534 cells of 0.15 m, the top edge stays at 60.05 m.
    const p = useRouteStore.getState().saved?.picture;
    expect(p).toMatchObject({ width: 834, height: 534 });
    expect(p?.resolution).toBeCloseTo(0.15);
    expect(p?.origin.x).toBe(-10);
    expect(p?.origin.y).toBeCloseTo(-20 + 1601 * 0.05 - 534 * 0.15);
  });

  it('places points by clicking the saved map, without taking the focus into a field', async () => {
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'demo_room' }));
    await waitFor(() => expect(useRouteStore.getState().saved).not.toBeNull());
    expect(useRouteStore.getState().saved?.picture).toMatchObject({
      width: 120,
      height: 80,
      resolution: 0.05,
      origin: { x: -3, y: -2 },
    });
    act(() => useRouteStore.getState().mapClick({ x: 1, y: 1 }));
    act(() => useRouteStore.getState().mapClick({ x: 1, y: 2 }));
    expect(useRouteStore.getState().draft.dock).toEqual({ x: '1.00', y: '1.00', yaw: '90' });
    expect(field('Dock x')).toHaveValue('1.00');
    expect(field('Dock x')).not.toHaveFocus();
  });
});
