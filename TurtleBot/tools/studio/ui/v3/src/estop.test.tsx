import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { estopLines } from './logic/estopSteps';
import { releaseEstop, triggerEstop } from './state/actions';
import { confirm, useDialogs } from './state/dialogs';
import { useRuns } from './state/runs';
import { useStore } from './state/store';
import { useTripStore } from './state/trip';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

const answer = (c: Call) =>
  c.path === '/api/estop' ? { ok: true, bridge: { steps: { zero_cmd_vel: true } } } : { ok: true };

const stops = (calls: Call[]) => calls.filter((c) => c.path === '/api/estop').length;
const releases = (calls: Call[]) => calls.filter((c) => c.body.cmd === 'estop_release').length;
const button = () => screen.getByRole('button', { name: /emergency stop/i });
const status = (on: boolean) =>
  act(() => useStore.getState().dispatch({ ev: 'status', estop: { on } }));

beforeEach(() => {
  resetStores();
  window.location.hash = '';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

describe('E-stop button and keys', () => {
  it('fires from the button and lists what was done', async () => {
    const { calls } = installApi(answer);
    render(<App runtime={false} />);
    await userEvent.click(button());
    expect(await screen.findByRole('dialog', { name: 'E-stop sent' })).toBeInTheDocument();
    expect(screen.getByText('Zero velocity sent')).toBeInTheDocument();
    expect(stops(calls)).toBe(1);
  });

  it('fires on Escape and on Space when focus is on the page', async () => {
    const { calls } = installApi(answer);
    render(<App runtime={false} />);
    await userEvent.keyboard('{Escape}');
    await screen.findByRole('dialog', { name: 'E-stop sent' });
    expect(stops(calls)).toBe(1);
    act(() => (document.activeElement as HTMLElement).blur());
    await userEvent.keyboard(' ');
    await waitFor(() => expect(stops(calls)).toBe(2));
  });

  it('does not fire while typing, except with Ctrl+Shift+E', async () => {
    const { calls } = installApi(answer);
    render(<App runtime={false} />);
    await userEvent.click(screen.getByLabelText(/robot address/i));
    await userEvent.keyboard('a b{Escape}');
    expect(stops(calls)).toBe(0);
    await userEvent.keyboard('{Control>}{Shift>}e{/Shift}{/Control}');
    await waitFor(() => expect(stops(calls)).toBe(1));
  });

  it('stops on Space even on a button while a program or a trip may be driving', async () => {
    const { calls } = installApi(answer);
    render(<App runtime={false} />);
    const other = screen.getByRole('button', { name: /light theme/i });
    act(() =>
      useRuns.getState().addStarted({ id: 'r1', name: 'a.py', motion: true, dryRun: false }),
    );
    act(() => other.focus());
    await userEvent.keyboard(' ');
    await waitFor(() => expect(stops(calls)).toBe(1));
    act(() => {
      useRuns.getState().reset();
      useDialogs.setState({ stack: [] });
      useTripStore.setState({ mayRun: true });
      other.focus();
    });
    await userEvent.keyboard(' ');
    await waitFor(() => expect(stops(calls)).toBe(2));
  });

  it('leaves Space to the thing it presses', async () => {
    const { calls } = installApi(answer);
    render(<App runtime={false} />);
    screen.getByRole('button', { name: 'Zoom in' }).focus();
    await userEvent.keyboard(' ');
    expect(stops(calls)).toBe(0);
  });

  it('answers a question "no" on a press made while the first is unanswered', async () => {
    let finish = () => {};
    const { calls } = installApi((c: Call) =>
      c.path === '/api/estop' ? new Promise((r) => (finish = () => r(answer(c)))) : { ok: true },
    );
    render(<App runtime={false} />);
    act(() => void triggerEstop());
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = releaseEstop();
    });
    await screen.findByRole('dialog', { name: 'Release the e-stop?' });
    await act(() => triggerEstop());
    expect(screen.queryByRole('dialog', { name: 'Release the e-stop?' })).not.toBeInTheDocument();
    await act(() => done);
    // A release confirmed while the stop is unanswered is not sent either.
    act(() => {
      done = releaseEstop();
    });
    const asked = await screen.findByRole('dialog', { name: 'Release the e-stop?' });
    await userEvent.click(within(asked).getByRole('button', { name: 'Release e-stop' }));
    await act(() => done);
    expect(releases(calls)).toBe(0);
    expect(useStore.getState().notice?.text).toContain('still being sent');
    await act(async () => finish());
  });

  it('stays reachable while a question is open, and answers it "no"', async () => {
    const { calls } = installApi(answer);
    const { container } = render(<App runtime={false} />);
    let answered: Promise<boolean> = Promise.resolve(true);
    act(() => {
      answered = confirm({ title: 'Move?', body: 'It moves.', confirmLabel: 'Go' });
    });
    await screen.findByRole('dialog', { name: 'Move?' });
    expect(container.querySelector('.content')).toHaveAttribute('inert');
    expect(container.querySelector('.dialog-layer')?.parentElement).toHaveClass('below');
    await userEvent.click(button()); // found by role: not hidden from a screen reader
    await expect(answered).resolves.toBe(false);
    expect(await screen.findByRole('dialog', { name: 'E-stop sent' })).toBeInTheDocument();
    expect(stops(calls)).toBe(1);
  });

  it('stops on Escape with the result open, and keeps it open', async () => {
    const { calls } = installApi(answer);
    render(<App runtime={false} />);
    await userEvent.keyboard('{Escape}');
    await screen.findByRole('dialog', { name: 'E-stop sent' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(stops(calls)).toBe(2));
    expect(await screen.findByRole('dialog', { name: 'E-stop sent' })).toBeInTheDocument();
  });

  it('says plainly when the stop failed, and never that it is on', async () => {
    installApi((c) =>
      c.path === '/api/estop' ? { ok: false, error: 'Nothing confirmed the stop.' } : { ok: true },
    );
    render(<App runtime={false} />);
    act(() => connectedStatus());
    await userEvent.keyboard('{Escape}');
    expect(
      await screen.findByRole('dialog', { name: 'The e-stop may have failed' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Hold the robot or switch off its power/).length).toBeGreaterThan(0);
    status(false); // a report that says "off" must not hide the failure
    expect(screen.getByText('The e-stop may have failed.')).toBeInTheDocument();
    expect(screen.queryByText('E-stop is on.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Release e-stop' })).toBeInTheDocument();
  });

  it('says "on" only when the robot reports it', async () => {
    installApi(answer);
    render(<App runtime={false} />);
    act(() => connectedStatus());
    await act(() => triggerEstop());
    expect(screen.getByText('E-stop sent.')).toBeInTheDocument();
    expect(screen.queryByText('E-stop is on.')).not.toBeInTheDocument();
    status(false); // "off" does not take the warning away by itself
    expect(screen.getByText('E-stop sent.')).toBeInTheDocument();
    status(true);
    expect(screen.getByText('E-stop is on.')).toBeInTheDocument();
  });

  it('keeps an earlier report as "was on" when the connection drops', () => {
    installApi(answer);
    render(<App runtime={false} />);
    act(() => connectedStatus({ estop: { on: true } }));
    act(() => useStore.getState().dispatch({ ev: 'conn', state: 'disconnected' }));
    expect(screen.queryByText('E-stop is on.')).not.toBeInTheDocument();
    expect(screen.getByText('E-stop was on in the last report.')).toBeInTheDocument();
  });
});

describe('focus after a dialog', () => {
  it('goes back to where it was', async () => {
    installApi(answer);
    render(<App runtime={false} />);
    const zoom = screen.getByRole('button', { name: 'Zoom in' });
    act(() => zoom.focus());
    act(() => void releaseEstop());
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(zoom).toHaveFocus());
  });
});

describe('release', () => {
  async function ask() {
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = releaseEstop();
    });
    await screen.findByRole('dialog', { name: 'Release the e-stop?' });
    return { done: () => done };
  }

  it('asks first, starts on Close, and sends nothing when cancelled', async () => {
    const { calls } = installApi(answer);
    render(<App runtime={false} />);
    const q = await ask();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await q.done();
    expect(releases(calls)).toBe(0);
  });

  it('releases after the person confirms', async () => {
    const { calls } = installApi(answer);
    useStore.setState({ stop: { phase: 'sent' } });
    render(<App runtime={false} />);
    const q = await ask();
    const buttons = screen.getAllByRole('button', { name: 'Release e-stop' });
    await userEvent.click(buttons[buttons.length - 1] as HTMLElement);
    await q.done();
    expect(releases(calls)).toBe(1);
    expect(useStore.getState().stop).toBeNull();
  });

  it('keeps the stop and says why when the release is refused', async () => {
    installApi((c) =>
      c.body.cmd === 'estop_release' ? { ok: false, error: 'not connected' } : { ok: true },
    );
    useStore.setState({ stop: { phase: 'sent' } });
    render(<App runtime={false} />);
    const q = await ask();
    const buttons = screen.getAllByRole('button', { name: 'Release e-stop' });
    await userEvent.click(buttons[buttons.length - 1] as HTMLElement);
    await q.done();
    expect(useStore.getState().stop).toEqual({ phase: 'sent' });
    expect(screen.getAllByText(/Release e-stop: not connected/).length).toBeGreaterThan(0);
  });
});

describe('e-stop answer', () => {
  it('reads the steps wrapped in the bridge answer', () => {
    expect(estopLines({ bridge: { steps: { e_stop_service: { success: false } } } })).toEqual([
      { label: 'Drive motors switched off', ok: false },
    ]);
    expect(estopLines({})).toEqual([]);
  });
});
