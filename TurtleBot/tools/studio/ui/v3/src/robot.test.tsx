import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from './components/TopBar';
import { isLive, stopView, vitals } from './logic/robot';
import { handleEvent } from './state/runtime';
import { useStore } from './state/store';
import { connectedStatus, installApi, resetStores } from './test/helpers';

beforeEach(() => {
  resetStores();
  installApi();
});
afterEach(() => vi.useRealTimers());

const shows = (battery: string, dock: string) => {
  expect(screen.getByTestId('battery')).toHaveTextContent(battery);
  expect(screen.getByTestId('dock')).toHaveTextContent(dock);
};

describe('unknown states', () => {
  it('knows nothing before Studio speaks', () => {
    render(<TopBar />);
    shows('unknown', 'unknown');
    expect(screen.getByTestId('robot-name')).toHaveTextContent('unknown');
    expect(screen.getByRole('status')).toHaveTextContent('Unknown');
  });

  it('shows values only from a fresh report, and drops them after 3 s', () => {
    vi.useFakeTimers();
    render(<TopBar />);
    act(() => connectedStatus());
    shows('76%', 'not docked');
    act(() => void vi.advanceTimersByTime(3600));
    shows('unknown', 'unknown');
  });

  it('does not trust the report replayed when the stream opens', () => {
    render(<TopBar />);
    act(() => {
      useStore.getState().setSse({ state: 'open', attempt: 0, retryAt: null });
      handleEvent({ ev: 'conn', state: 'connected', host: 'turtlebot4' });
      handleEvent({ ev: 'status', battery: { percent: 50 }, dock: { is_docked: true } });
    });
    shows('unknown', 'unknown');
  });

  it('ignores an old report while not connected', () => {
    render(<TopBar />);
    act(() => connectedStatus());
    act(() => {
      handleEvent({ ev: 'conn', state: 'disconnected' });
      handleEvent({ ev: 'status', battery: { percent: 50 }, dock: { is_docked: true } });
    });
    shows('unknown', 'unknown');
    expect(useStore.getState().status).toBeNull();
  });

  it('forgets everything when the link to Studio drops', () => {
    render(<TopBar />);
    act(() => connectedStatus());
    act(() => useStore.getState().setSse({ state: 'down', attempt: 1, retryAt: null }));
    shows('unknown', 'unknown');
    expect(screen.getByRole('status')).toHaveTextContent('Studio not responding');
  });

  it('keeps a null dock or battery unknown', () => {
    const facts = {
      sse: { state: 'open', attempt: 0, retryAt: null },
      conn: { ev: 'conn', state: 'connected' },
      status: { ev: 'status', battery: { percent: null }, dock: { is_docked: null } },
      statusAt: 1000,
    } as const;
    expect(isLive(facts, 2000)).toBe(true);
    expect(vitals(facts, 2000)).toEqual({ battery: 'unknown', batteryLow: false, dock: 'unknown' });
    expect(stopView({ ...facts, stop: null, reportedStop: null }, 2000)).toBeNull();
  });
});
