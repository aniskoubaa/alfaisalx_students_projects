import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ConnEvent } from '../../src/api';
import { ConnectPanel } from './components/ConnectPanel';
import { Dialogs } from './components/Dialogs';
import { connectionReport } from './logic/connection';
import { oldHref, taskFromHash } from './logic/tasks';
import { useStore } from './state/store';
import { installApi, resetStores } from './test/helpers';

beforeEach(resetStores);

const report = (conn: Partial<ConnEvent>, hello = null) =>
  connectionReport({
    sse: { state: 'open', attempt: 0, retryAt: null },
    conn: { ev: 'conn', state: 'error', ...conn },
    hello,
    live: false,
    refused: false,
  });
const failedStep = (r: ReturnType<typeof report>) =>
  r.steps.find((s) => s.state === 'failed')?.name;

describe('connection failure text', () => {
  it.each([
    [{ kind: 'unreachable', error: 'robot not reachable' }, /Find the robot/, /front panel/],
    [{ kind: 'unreachable', error: 'robot did not answer', host: 'x' }, /robot program/, /Wait/],
    [{ kind: 'key_not_set_up', error: 'key not set up', host: 'x' }, /ssh/, /Set up key login/],
    [{ kind: 'key_missing', error: 'key file not found', host: 'x' }, /ssh/, /setup wizard/],
    [{ kind: 'host_key', error: 'robot key does not match', host: 'x' }, /ssh/, /identity key/],
    [{ kind: 'no_ssh', error: 'ssh not found' }, /this computer/, /OpenSSH/],
    [{ kind: 'other', error: 'boom', host: 'x' }, /robot program/, /diagnostics/],
    [{ kind: 'other', error: 'connection lost (boom)', host: 'x' }, /Receive data/, /diagnostics/],
  ])('%j names the step and the next thing to try', (conn, step, next) => {
    const r = report(conn);
    expect(failedStep(r)).toMatch(step);
    expect(r.failure?.what).toBe(conn.error);
    expect(r.failure?.next).toMatch(next);
  });

  it('reports a robot program without ROS, and giving up', () => {
    const noRos = connectionReport({
      sse: { state: 'open', attempt: 0, retryAt: null },
      conn: { ev: 'conn', state: 'connected' },
      hello: { ev: 'hello', ros: false },
      live: true,
      refused: false,
    });
    expect(noRos.failure?.kind).toBe('no_ros');
    const simulated = connectionReport({
      sse: { state: 'open', attempt: 0, retryAt: null },
      conn: { ev: 'conn', state: 'connected' },
      hello: { ev: 'hello', ros: false, fake: true },
      live: true,
      refused: false,
    });
    expect(simulated).toMatchObject({ label: 'Connected', failure: null });
    const gave = report({ state: 'disconnected', kind: 'gave_up', error: 'gave up after 10 min' });
    expect(failedStep(gave)).toMatch(/Find the robot/);
    expect(gave.failure?.what).toBe('gave up after 10 min');
  });
});

describe('connect panel', () => {
  const open = () =>
    act(() => {
      useStore.getState().setSse({ state: 'open', attempt: 0, retryAt: null });
      useStore.getState().dispatch({ ev: 'conn', state: 'disconnected' });
    });

  it('connects to the typed address and shows a refusal that has no event', async () => {
    const { calls } = installApi(() => ({ ok: false, error: 'invalid host name or address' }));
    render(<ConnectPanel />);
    open();
    await userEvent.type(screen.getByLabelText(/robot address/i), ' bad host ');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid host name or address');
    expect(calls[0]).toMatchObject({ path: '/api/connect', body: { host: 'bad host' } });
  });

  it('offers key setup after a confirmation', async () => {
    const { calls } = installApi();
    render(
      <>
        <ConnectPanel />
        <Dialogs />
      </>,
    );
    open();
    act(() =>
      useStore.getState().dispatch({
        ev: 'conn',
        state: 'error',
        kind: 'key_not_set_up',
        host: 'x',
        error: 'key not set up',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Set up key login' }));
    expect(calls).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Open terminal window' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/setup_key')).toBe(true));
  });
});

describe('links to the current interface', () => {
  it('puts the token before the screen name', () => {
    installApi();
    expect(oldHref('/routes')).toBe('/v2/?token=tok#/routes');
  });

  it('reads the task from the address', () => {
    expect(taskFromHash('#/drive')).toBe('drive');
    expect(taskFromHash('#/nope')).toBe('robot');
  });
});
