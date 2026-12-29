import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { connectedStatus, installApi, resetStores } from '../test/helpers';
import * as draw from './draw';
import { MapView } from './MapView';
import { useMap } from './store';

vi.mock('./draw', async (load) => ({
  ...(await load<typeof draw>()),
  drawScene: vi.fn(),
}));

const picture = {
  source: {} as CanvasImageSource,
  width: 200,
  height: 100,
  resolution: 0.05,
  origin: { x: 0, y: 0 },
};

beforeEach(() => {
  resetStores();
  installApi();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const press = (x: number, y: number, toX = x, toY = y) => {
  const c = screen.getByTestId('map-canvas');
  fireEvent.pointerDown(c, { pointerId: 1, clientX: x, clientY: y });
  fireEvent.pointerMove(c, { pointerId: 1, clientX: toX, clientY: toY });
  fireEvent.pointerUp(c, { pointerId: 1, clientX: toX, clientY: toY });
};

describe('map view', () => {
  it('gives a click in map metres, and nothing for a drag', () => {
    const onMapClick = vi.fn();
    render(<MapView picture={picture} overlays={{ onMapClick }} />);
    // 800x500 canvas, 10 m x 5 m map: fitted at 75.2 px per metre, centred on (5, 2.5).
    press(400, 250);
    expect(onMapClick).toHaveBeenLastCalledWith({ x: 5, y: 2.5 });
    press(400, 250, 460, 250);
    expect(onMapClick).toHaveBeenCalledTimes(1);
    press(400, 250); // after the drag the view has moved
    expect(onMapClick.mock.calls[1]?.[0].x).toBeCloseTo(5 - 60 / 75.2);
  });

  it('fits again, from the button and from the keyboard', async () => {
    const onMapClick = vi.fn();
    render(<MapView picture={picture} overlays={{ onMapClick }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.keyDown(screen.getByRole('group', { name: /map view/i }), { key: 'ArrowRight' });
    await userEvent.click(screen.getByRole('button', { name: 'Fit' }));
    press(400 + 75.2, 250);
    expect(onMapClick.mock.calls[0]?.[0].x).toBeCloseTo(6);
  });

  it('draws the driven path only where the robot is shown', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const pose = { x: 1, y: 1, yaw: 0 };
    const trail = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ];
    // The live map: a picture given as a prop is a saved map, which never shows the robot.
    const before = useMap.getState();
    const live = { ...picture, seq: 1, close: () => {} };
    useMap.setState({ picture: live, pose, poseSource: 'odom' });
    const { rerender } = render(<MapView overlays={{ trail }} />);
    expect(vi.mocked(draw.drawScene).mock.lastCall?.[2].trail).toBeUndefined();
    useMap.setState({ poseSource: 'slam' });
    rerender(<MapView overlays={{ trail }} />);
    expect(vi.mocked(draw.drawScene).mock.lastCall?.[2].trail).toBe(trail);
    useMap.setState(before);
  });

  it('says why there is nothing to see', () => {
    render(<MapView />);
    expect(screen.getByRole('status')).toHaveTextContent('not connected');
  });

  it('says what is missing when connected without data', () => {
    connectedStatus();
    render(<MapView />);
    expect(screen.getByRole('status')).toHaveTextContent('No map yet');
    expect(screen.getByRole('status')).toHaveTextContent('No lidar data yet');
  });
});
