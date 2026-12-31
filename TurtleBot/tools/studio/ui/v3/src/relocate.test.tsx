import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import * as draw from './map/draw';
import { cancelPlacing, relocateOutcome, useRelocate } from './map/relocate';
import { useMap } from './map/store';
import { useStore } from './state/store';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

vi.mock('./map/draw', async (load) => ({
  ...(await load<typeof draw>()),
  drawScene: vi.fn(),
}));

// 10 m x 5 m. On the 800x500 canvas of jsdom: 75.2 px per metre, with (2, 1.5) in the middle.
const SCALE = 75.2;
const live = {
  source: {} as CanvasImageSource,
  width: 200,
  height: 100,
  resolution: 0.05,
  origin: { x: -3, y: -1 },
  seq: 1,
  close: () => {},
};
const screenOf = (x: number, y: number) =>
  [400 + (x - 2) * SCALE, 250 - (y - 1.5) * SCALE] as const;

const sent = { ok: true, sent: true, confirmed: true, message: '' };

async function open(answer: unknown = sent) {
  const made = installApi((c: Call) => (c.body.cmd === 'relocate' ? answer : { ok: true }));
  render(<App runtime={false} />);
  act(() => {
    connectedStatus();
    useMap.setState({ picture: live, pose: { x: 0, y: 0, yaw: 0 }, poseSource: 'odom' });
  });
  await act(async () => {});
  return made;
}

const canvas = () => screen.getByTestId('map-canvas');
const click = (x: number, y: number) => drag([x, y], [x, y]);
function drag(from: readonly number[], to: readonly number[]) {
  const c = canvas();
  const at = (p: readonly number[]) => ({ pointerId: 1, clientX: p[0], clientY: p[1] });
  fireEvent.pointerDown(c, at(from));
  fireEvent.pointerMove(c, at(to));
  fireEvent.pointerUp(c, at(to));
}
const button = (name: string) => screen.getByRole('button', { name });
const offer = () => screen.queryByRole('button', { name: 'Set robot position' });
const closeMessage = () => userEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
const start = () => userEvent.click(button('Set robot position'));
const relocations = (calls: Call[]) => calls.filter((c) => c.body.cmd === 'relocate');
const estops = (calls: Call[]) => calls.filter((c) => c.path === '/api/estop');
const phase = () => useRelocate.getState().phase;
const drawn = () => vi.mocked(draw.drawScene).mock.lastCall![2];

beforeEach(() => {
  resetStores();
  cancelPlacing();
  useRelocate.setState({ phase: 'off', at: null, yaw: 0 });
  window.location.hash = '#/drive';
  vi.mocked(draw.drawScene).mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    setTransform: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
});

describe('set robot position', () => {
  it('sends the clicked point and the dragged heading, map y up, only after a yes', async () => {
    const { calls } = await open();
    await start();
    click(...screenOf(3, 2.5));
    expect(drawn().arrows).toEqual([{ x: expect.closeTo(3), y: expect.closeTo(2.5), yaw: 0 }]);
    drag(screenOf(3, 2.5), screenOf(3, 3.5)); // up on the screen
    expect(screen.getByRole('dialog')).toHaveTextContent('Nothing moves');
    expect(relocations(calls)).toHaveLength(0);
    await userEvent.click(button('Set position'));
    expect(relocations(calls)[0]?.body).toEqual({
      cmd: 'relocate',
      x: expect.closeTo(3),
      y: expect.closeTo(2.5),
      yaw: expect.closeTo(Math.PI / 2),
      confirm: true,
    });
    expect(screen.getByRole('dialog', { name: 'Robot position set' })).toBeInTheDocument();
    expect(phase()).toBe('off');
  });

  it('is right after zoom and pan, with a second click for the heading', async () => {
    const { calls } = await open();
    await userEvent.click(button('Zoom in'));
    fireEvent.keyDown(screen.getByRole('group', { name: /map view/i }), { key: 'ArrowLeft' });
    await start();
    const scale = SCALE * 1.25;
    const cx = 2 - 40 / scale;
    click(400, 250);
    click(400 - 100, 250 + 100); // down and to the left
    await userEvent.click(button('Set position'));
    const body = relocations(calls)[0]!.body;
    expect(body.x).toBeCloseTo(cx);
    expect(body.y).toBeCloseTo(1.5);
    expect(body.yaw).toBeCloseTo((-3 * Math.PI) / 4);
  });

  it('pans while the point is being chosen, and turns the arrow without a drag', async () => {
    const { calls } = await open();
    await start();
    drag([400, 250], [460, 250]);
    expect(phase()).toBe('point');
    click(400, 250);
    click(401, 251); // on the point itself: no direction
    expect(phase()).toBe('heading');
    await userEvent.click(button('Turn left'));
    await userEvent.click(button('Turn left'));
    await userEvent.click(button('Turn right'));
    await userEvent.click(button('Use this heading'));
    await userEvent.click(button('Set position'));
    expect(relocations(calls)[0]?.body.yaw).toBeCloseTo((10 * Math.PI) / 180);
    expect(relocations(calls)[0]?.body.x).toBeCloseTo(2 - 60 / SCALE);
  });

  it('sends nothing when cancelled, in either step or in the question', async () => {
    const { calls } = await open();
    await start();
    await userEvent.click(button('Cancel'));
    expect(phase()).toBe('off');
    await start();
    click(400, 250);
    await userEvent.click(button('Use this heading'));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(phase()).toBe('off');
    expect(relocations(calls)).toHaveLength(0);
  });

  it('keeps Escape and Space as the E-stop, also with a button in focus', async () => {
    const { calls } = await open();
    await start();
    click(400, 250);
    button('Cancel').focus();
    await userEvent.keyboard(' ');
    expect(estops(calls)).toHaveLength(1);
    expect(phase()).toBe('heading'); // Space stopped, it did not press Cancel
    await closeMessage(); // the E-stop's own message
    await userEvent.click(button('Use this heading'));
    button('Set position').focus();
    await userEvent.keyboard(' ');
    expect(estops(calls)).toHaveLength(2);
    expect(relocations(calls)).toHaveLength(0);
    expect(phase()).toBe('off'); // the E-stop answers an open question "no"
    await closeMessage();
    await start();
    await userEvent.keyboard('{Escape}');
    expect(estops(calls)).toHaveLength(3);
  });

  it.each([
    ['disconnecting', () => useStore.getState().dispatch({ ev: 'conn', state: 'disconnected' })],
    ['losing the map', () => useMap.setState({ picture: null })],
    ['leaving the screen', () => (window.location.hash = '#/robot')],
  ])('is given up by %s, with the question', async (_, lose) => {
    const { calls } = await open();
    await start();
    click(400, 250);
    await userEvent.click(button('Use this heading'));
    await act(async () => {
      lose();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(phase()).toBe('off');
    expect(relocations(calls)).toHaveLength(0);
  });

  it('is offered only on the live map of a connected robot, not in practice', async () => {
    await open();
    expect(offer()).toBeInTheDocument();
    act(() => useMap.setState({ picture: null }));
    expect(offer()).not.toBeInTheDocument();
    act(() => useMap.setState({ picture: live }));
    act(() =>
      useStore
        .getState()
        .dispatch({ ev: 'conn', state: 'connected', host: 'practice robot', practice: true }),
    );
    expect(offer()).not.toBeInTheDocument();
    act(() => useStore.getState().dispatch({ ev: 'conn', state: 'disconnected' }));
    expect(offer()).not.toBeInTheDocument();
  });

  it.each([
    [{ ...sent, confirmed: false }, 'Position sent, not confirmed', 'lidar points match the walls'],
    [{ ok: false, error: 'Position not set: no map' }, 'Position not set', 'no map'],
    [{ ok: false, error: 'the robot did not answer' }, 'The position may not be set', 'may or may'],
  ])('says what became of it: %o', async (answer, title, words) => {
    await open(answer);
    await start();
    click(400, 250);
    await userEvent.click(button('Use this heading'));
    await userEvent.click(button('Set position'));
    expect(screen.getByRole('dialog', { name: title })).toHaveTextContent(words);
    expect(screen.queryByRole('dialog', { name: 'Robot position set' })).not.toBeInTheDocument();
  });

  it('never calls an unclear answer a success', () => {
    const odd = { ok: true } as Parameters<typeof relocateOutcome>[0];
    expect(relocateOutcome(odd).title).toBe('The position may not be set');
    expect(relocateOutcome({ ok: false, error: 'x' }).mayBeApplied).toBe(true);
    expect(relocateOutcome({ ok: false, error: 'Position not set: x' }).mayBeApplied).toBe(false);
  });

  it('treats an amcl position as a place on the map, like slam', async () => {
    await open();
    const pose = (x: number, source: 'slam' | 'amcl' | 'odom') =>
      act(() =>
        useMap.getState().onEvent({
          ev: 'pose',
          t: 0,
          x,
          y: 0,
          yaw: 0,
          vx: 0,
          wz: 0,
          map: { x, y: 0, yaw: 0, source },
        }),
      );
    act(() => useMap.setState({ trail: [], poseSource: null }));
    pose(1, 'slam');
    pose(2, 'amcl');
    expect(useMap.getState().trail).toEqual([1, 0, 2, 0]);
    expect(drawn().robot).toEqual({ x: 2, y: 0, yaw: 0 });
    pose(3, 'odom');
    expect(useMap.getState().trail).toEqual([3, 0]);
    expect(drawn().robot).toBeNull();
  });
});
