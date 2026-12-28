import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TripCheck, TripStateAnswer } from '../../src/api';
import { App } from './App';
import { canStart, freshAnswer, TRIP_STALE_MS, tripLines, tripPhase } from './logic/tripWords';
import { POSITION_FRESH_S, positionWords, reportedPosition } from './logic/tripWords';
import { tripOverlays } from './map/tripOverlays';
import { useRouteStore } from './state/routes';
import { releaseEstop } from './state/actions';
import { pollTrip, startFailure, TRIP_POLL_MS, useTripStore } from './state/trip';
import { useStore } from './state/store';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

const check = (state: TripCheck['state'] = 'ok'): TripCheck => ({
  id: 'dock',
  label: 'Robot is on the dock',
  state,
  detail: state === 'ok' ? '' : 'Put the robot on the dock',
});

const answer = (over: Partial<TripStateAnswer> = {}): TripStateAnswer => ({
  mission: 'stopped',
  stack: 'running',
  pending: false,
  docked: true,
  battery: 80,
  stop_file: false,
  route: 'home',
  checks: { full: [check()], home: [check('no')] },
  events: [],
  ...over,
});

interface Robot {
  state?: () => unknown;
  start?: unknown;
  stop?: () => unknown;
}

function robot(r: Robot = {}) {
  return installApi((c: Call) => {
    switch (c.body.cmd) {
      case 'trip_state':
        return r.state ? r.state() : { ok: true, ...answer() };
      case 'trip_start':
        return r.start ?? { ok: true, started: true, trip: 'full', stack_started: false };
      case 'trip_stop':
        return r.stop ? r.stop() : { ok: true, confirmed: true, message: 'The trip was stopped.' };
      default:
        return { ok: true };
    }
  });
}

const sent = (calls: Call[], cmd: string) => calls.filter((c) => c.body.cmd === cmd);
const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) =>
  expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
const state = () => document.querySelector('.trip-state')?.textContent;
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

async function open(r: Robot = {}) {
  const made = robot(r);
  const view = render(<App runtime={false} />);
  act(() => connectedStatus());
  await tick();
  return { ...made, ...view };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetStores();
  window.location.hash = '#/deliver';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => vi.useRealTimers());

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

describe('trip logic', () => {
  it('says it may have started unless the robot itself refused', () => {
    expect(startFailure('Not started. Put the robot on the dock.')).toBe(
      'Not started. Put the robot on the dock.',
    );
    const unknown = startFailure('the robot did not answer in time');
    expect(unknown).toContain('does not know whether the trip started');
    expect(unknown).toContain('Stop trip or E-stop');
  });

  it('is a go only with an idle answer whose list is there and all ok', () => {
    expect(canStart(answer(), 'full')).toBe(true);
    expect(canStart(answer(), 'home')).toBe(false);
    expect(canStart(answer({ checks: { full: [], home: [] } }), 'full')).toBe(false);
    expect(canStart(answer({ checks: { full: [check('unknown')], home: [] } }), 'full')).toBe(
      false,
    );
    expect(canStart(answer({ pending: null }), 'full')).toBe(false);
    expect(canStart(null, 'full')).toBe(false);
  });

  it('says unknown for a missing, old or half-known answer', () => {
    expect(tripPhase(null)).toBe('unknown');
    expect(tripPhase(answer({ mission: 'unknown' }))).toBe('unknown');
    expect(tripPhase(answer({ pending: null }))).toBe('unknown');
    expect(tripPhase(answer({ pending: true }))).toBe('pending');
    const known = { answer: answer(), askedAt: 1000 };
    expect(freshAnswer(known, 1000 + TRIP_STALE_MS)).not.toBeNull();
    expect(freshAnswer(known, 1001 + TRIP_STALE_MS)).toBeNull();
  });

  it('turns the log into sentences, newest first, without the noise', () => {
    const e = (event: string, detail = '') => ({
      run: 'r',
      time: '2026-12-28T10:11:12',
      event,
      detail,
    });
    const lines = tripLines([
      e('undocked'),
      e('chime', 'x'),
      e('new_thing', 'a'),
      e('alarm', 'no'),
    ]);
    expect(lines.map((l) => l.text)).toEqual([
      'The robot needs help: no.',
      'new thing: a',
      'The robot left the dock.',
    ]);
    expect(lines[0]?.time).toBe('10:11:12');
  });
});

const drawing = {
  dock: [0, 0] as [number, number],
  outbound: [
    [1, 0],
    [2, 1],
  ] as Array<[number, number]>,
  inbound: [[1, 1]] as Array<[number, number]>,
  map: null,
  resolution: null,
  origin: null,
};

describe('the trip on the map', () => {
  const running = answer({ mission: 'running', position: { x: 1, y: 2, age_s: 3 } });

  it('draws the route and highlights only the leg being driven', () => {
    const out = tripOverlays(drawing, 'outbound', null);
    expect(out.points?.map((p) => p.label)).toEqual(['D', '1', 'P', 'R1']);
    expect(out.highlight).toBe(out.path);
    const back = tripOverlays(drawing, 'inbound', null);
    expect(back.highlight).toEqual([
      { x: 2, y: 1 },
      { x: 1, y: 1 },
    ]);
    expect(tripOverlays(drawing, null, null).highlight).toBeUndefined();
    expect(tripOverlays(drawing, 'dock_retry', null).highlight).toBeUndefined();
  });

  it('gives a position its age and never draws an old or unsure one', () => {
    const fresh = reportedPosition({ answer: running, askedAt: 1000 }, 3000);
    expect(fresh).toEqual({ x: 1, y: 2, ageS: 5 });
    expect(tripOverlays(drawing, null, fresh).reported).toEqual({ x: 1, y: 2 });
    const old = { x: 1, y: 2, ageS: POSITION_FRESH_S + 1 };
    expect(tripOverlays(drawing, null, old).reported).toBeUndefined();
    expect(positionWords(old)).toContain('too old to draw');
    expect(positionWords(null)).toContain('no reported position');
    expect(reportedPosition({ answer: running, askedAt: 0 }, TRIP_STALE_MS + 1)).toBeNull();
    const ended = answer({ position: { x: 1, y: 2, age_s: 3 } });
    expect(reportedPosition({ answer: ended, askedAt: 1000 }, 1000)).toBeNull();
  });

  it('names the leg and says why the map is missing, leaving the Maps drawing alone', async () => {
    installApi((c: Call) => {
      if (c.body.cmd === 'trip_state') return { ok: true, ...running, leg: 'inbound' };
      if (c.body.cmd === 'routes_list')
        return { ok: true, current: 'home', routes: [{ name: 'home', drawing }] };
      return { ok: true };
    });
    useRouteStore.getState().setName('mine');
    render(<App runtime={false} />);
    act(() => connectedStatus());
    await tick();
    await tick(500);
    const panel = document.querySelector('.panel') as HTMLElement;
    expect(panel).toHaveTextContent('The map shows the route home.');
    expect(panel).toHaveTextContent('the way back');
    expect(panel).toHaveTextContent('which saved map home was made on');
    expect(panel).toHaveTextContent('where the mission last reported the robot');
    expect(useRouteStore.getState().draft.name).toBe('mine');
  });
});

describe('past trips', () => {
  const run = {
    id: 'a',
    time: '2026-12-22T11:40:00',
    kind: 'full' as const,
    route: 'home',
    outcome: 'alarm' as const,
    reason: 'Blocked',
    problems: [{ run: 'r', time: '2026-12-22T11:41:02', event: 'alarm', detail: 'Blocked' }],
    more: 2,
  };
  const cut = { ...run, id: 'b', kind: null, outcome: 'unknown' as const, problems: [], more: 0 };

  it('lists a line per trip, reads again only after a trip ends', async () => {
    let mission: 'running' | 'stopped' = 'running';
    const { calls } = installApi((c: Call) => {
      if (c.body.cmd === 'trip_state') return { ok: true, ...answer({ mission }) };
      if (c.body.cmd === 'trip_history') return { ok: true, runs: [run, cut] };
      return { ok: true };
    });
    render(<App runtime={false} />);
    act(() => connectedStatus());
    await tick();
    const list = screen.getByRole('list', { name: 'Past trips, newest first' });
    expect(list).toHaveTextContent(
      '2026-12-22 11:40, to the food court and back: Failed, asked for help',
    );
    expect(list).toHaveTextContent('2026-12-22 11:40, trip: How it ended is unknown');
    expect(list).toHaveTextContent('The robot needs help: Blocked.');
    expect(list).toHaveTextContent('2 earlier problems are not shown.');
    await tick(3 * TRIP_POLL_MS);
    expect(sent(calls, 'trip_history')).toHaveLength(1);
    mission = 'stopped';
    await tick(2 * TRIP_POLL_MS);
    expect(sent(calls, 'trip_history')).toHaveLength(2);
  });

  it('says when the logs cannot be read', async () => {
    installApi((c: Call) =>
      c.body.cmd === 'trip_history' ? { ok: false, error: 'No answer.' } : { ok: true },
    );
    render(<App runtime={false} />);
    act(() => connectedStatus());
    await tick();
    expect(document.querySelector('.panel')).toHaveTextContent('Past trips could not be read.');
    expect(button('Try again')).toBeInTheDocument();
  });
});

describe('deliver screen', () => {
  it('starts only after the box is ticked, and sends confirm true once', async () => {
    const u = user();
    const { calls } = await open();
    expect(state()).toBe('No trip is running.');
    expect(screen.getByText(/has not yet been tried on a real robot/)).toBeInTheDocument();
    noButton('Stop trip');

    await u.click(button('Start trip'));
    const dialog = screen.getByRole('dialog');
    const yes = within(dialog).getByRole('button', { name: 'Start trip' });
    expect(yes).toBeDisabled();
    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(sent(calls, 'trip_start')).toHaveLength(0);

    await u.click(button('Start trip'));
    const again = screen.getByRole('dialog');
    const box = within(again).getByRole('checkbox', { name: 'I am next to the robot' });
    expect(box).not.toBeChecked();
    await u.click(box);
    await u.click(within(again).getByRole('button', { name: 'Start trip' }));
    await tick();
    expect(sent(calls, 'trip_start').map((c) => c.body)).toEqual([
      { cmd: 'trip_start', trip: 'full', confirm: true },
    ]);
    // Until the robot says so again, nothing is known.
    expect(button('Stop trip')).toBeEnabled();
  });

  it('does not offer a start that the list refuses', async () => {
    const u = user();
    await open();
    await u.click(screen.getByRole('radio', { name: 'Back to the lab' }));
    expect(button('Start trip')).toBeDisabled();
    expect(screen.getByText('Put the robot on the dock')).toBeInTheDocument();
  });

  it('does not offer a start once the robot reports the e-stop, before the next answer', async () => {
    const { calls } = await open();
    expect(button('Start trip')).toBeEnabled();
    act(() => useStore.getState().dispatch({ ev: 'status', estop: { on: true } }));
    expect(button('Start trip')).toBeDisabled();
    expect(screen.getByText('Release the e-stop before starting.')).toBeInTheDocument();
    expect(sent(calls, 'trip_state')).toHaveLength(1);
  });

  it('shows unknown, never stopped or ready, when the robot does not answer', async () => {
    let fail = true;
    await open({
      state: () => (fail ? { ok: false, error: 'no reply' } : { ok: true, ...answer() }),
    });
    expect(state()).toBe('The state of the trip is unknown.');
    expect(screen.getByText('Unknown: the robot has not answered.')).toBeInTheDocument();
    expect(button('Start trip')).toBeDisabled();
    expect(button('Stop trip')).toBeEnabled();
    fail = false;
    await tick(TRIP_POLL_MS);
    expect(state()).toBe('No trip is running.');
    act(() => useTripStore.setState({ askedAt: Date.now() - TRIP_STALE_MS - 1 }));
    await tick(500);
    expect(state()).toBe('The state of the trip is unknown.');
    expect(button('Start trip')).toBeDisabled();
  });

  it('keeps an unconfirmed stop on screen until it is dismissed, also on another task', async () => {
    const u = user();
    await open({
      state: () => ({ ok: true, ...answer({ mission: 'running' }) }),
      stop: () => ({ ok: true, confirmed: false, message: 'The trip did not end.' }),
    });
    expect(state()).toBe('A trip is running.');
    noButton('Start trip');
    await u.click(button('Stop trip'));
    await tick(TRIP_POLL_MS * 2);
    const alert = () => screen.queryByText('The trip stop is not confirmed. Press E-stop.');
    expect(alert()).toBeInTheDocument();
    act(() => {
      window.location.hash = '#/robot';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(alert()).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(alert()).not.toBeInTheDocument();
  });

  it('treats a stop that could not be sent the same way', async () => {
    const u = user();
    await open({ stop: () => ({ ok: false, error: 'timed out' }), state: () => ({ ok: false }) });
    await u.click(button('Stop trip'));
    expect(
      await screen.findByText('The trip stop is not confirmed. Press E-stop.'),
    ).toBeInTheDocument();
  });

  it('never has two polls on the way, and stops asking when the screen is left', async () => {
    const waiting: Array<(v: unknown) => void> = [];
    const { calls, unmount } = await open({
      state: () => new Promise((resolve) => waiting.push(resolve)),
    });
    await tick(TRIP_POLL_MS * 3);
    await act(() => pollTrip());
    expect(sent(calls, 'trip_state')).toHaveLength(1);
    await act(async () => waiting[0]?.({ ok: true, ...answer() }));
    await tick(TRIP_POLL_MS);
    expect(sent(calls, 'trip_state')).toHaveLength(2);
    await act(async () => waiting[1]?.({ ok: true, ...answer() }));
    unmount();
    await tick(TRIP_POLL_MS * 3);
    expect(sent(calls, 'trip_state')).toHaveLength(2);
  });

  it('drops an answer asked before a stop', async () => {
    const u = user();
    const waiting: Array<(v: unknown) => void> = [];
    await open({ state: () => new Promise((resolve) => waiting.push(resolve)) });
    await u.click(button('Stop trip'));
    await act(async () => waiting[0]?.({ ok: true, ...answer() }));
    expect(state()).toBe('The state of the trip is unknown.');
  });

  it('writes one timeline line for one e-stop release', async () => {
    robot();
    render(<App runtime={false} />);
    act(() => connectedStatus());
    let done: Promise<void> | undefined;
    act(() => {
      done = releaseEstop();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Release e-stop' }));
    await act(async () => done);
    act(() =>
      useStore.getState().dispatch({
        ev: 'alert',
        id: 1,
        code: 'estop_off',
        t: 1,
        severity: 'info',
        text: 'E-stop released.',
      }),
    );
    const timeline = screen.getByRole('region', { name: 'What happened' });
    expect(within(timeline).getAllByText('E-stop released.')).toHaveLength(1);
  });
});
