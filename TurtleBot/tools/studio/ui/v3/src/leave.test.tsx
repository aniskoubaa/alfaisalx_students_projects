/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { triggerEstop } from './state/actions';
import { confirm, useDialogs } from './state/dialogs';
import { endDrive, useDrive } from './state/drive';
import { useEditor } from './state/editor';
import { useRuns } from './state/runs';
import { useStore } from './state/store';
import { useTripStore } from './state/trip';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

beforeEach(() => {
  resetStores();
  window.location.hash = '#/robot';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const sentTo = (calls: Call[], path: string) => calls.filter((c) => c.path === path).length;
const stops = (calls: Call[]) => calls.filter((c) => c.body.cmd === 'stop');
const running = () =>
  act(() => useRuns.getState().addStarted({ id: 'r1', name: 'a.py', motion: true, dryRun: false }));

async function open() {
  const api = installApi(() => ({ ok: true }));
  connectedStatus();
  render(<App runtime={false} />);
  return api;
}

const press = () => userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
const question = () => screen.findByRole('dialog', { name: 'Disconnect while the robot may move?' });

describe('disconnecting while the robot may move', () => {
  it('goes through at once when nothing is running', async () => {
    const { calls } = await open();
    await press();
    await waitFor(() => expect(sentTo(calls, '/api/disconnect')).toBe(1));
  });

  it('asks first, and Cancel sends nothing', async () => {
    const { calls } = await open();
    running();
    await press();
    const d = await question();
    expect(d).toHaveTextContent('The program a.py');
    expect(d).toHaveTextContent('Studio cannot stop it');
    await userEvent.click(within(d).getByRole('button', { name: 'Cancel' }));
    expect(sentTo(calls, '/api/disconnect')).toBe(0);
    expect(stops(calls)).toHaveLength(0);
  });

  it('can disconnect anyway', async () => {
    const { calls } = await open();
    running();
    await press();
    const d = await question();
    await userEvent.click(within(d).getByRole('button', { name: 'Disconnect without stopping' }));
    await waitFor(() => expect(sentTo(calls, '/api/disconnect')).toBe(1));
  });

  it('can stop it first, and stays connected', async () => {
    const { calls } = await open();
    running();
    await press();
    const d = await question();
    await userEvent.click(within(d).getByRole('button', { name: 'Stop it first' }));
    await waitFor(() => expect(stops(calls)).toHaveLength(1));
    expect(stops(calls)[0]?.body.run_id).toBe('r1');
    expect(sentTo(calls, '/api/disconnect')).toBe(0);
  });

  it('stops what began while the question was open', async () => {
    const { calls } = await open();
    act(() => useRuns.setState({ starting: 'a.py' }));
    await press();
    const d = await question();
    running();
    act(() => useRuns.setState({ starting: null }));
    await userEvent.click(within(d).getByRole('button', { name: 'Stop it first' }));
    await waitFor(() => expect(stops(calls)).toHaveLength(1));
  });

  it('says so when there is nothing to stop yet', async () => {
    const { calls } = await open();
    act(() => useRuns.setState({ starting: 'a.py' }));
    await press();
    await userEvent.click(within(await question()).getByRole('button', { name: 'Stop it first' }));
    expect(useStore.getState().notice?.text).toContain('could not be stopped');
    expect(sentTo(calls, '/api/disconnect')).toBe(0);
  });

  it.each([
    ['a trip', () => useTripStore.setState({ mayRun: true }), 'delivery trip'],
    ['docking', () => useRuns.setState({ action: 'dock' }), 'Docking'],
    ['driving', () => useDrive.setState({ phase: 'armed' }), 'Driving'],
  ])('asks during %s', async (_, start, words) => {
    const { calls } = await open();
    act(start);
    await press();
    expect(await question()).toHaveTextContent(words);
    expect(sentTo(calls, '/api/disconnect')).toBe(0);
  });

  it('does not disconnect when the E-stop answers the question', async () => {
    const { calls } = await open();
    running();
    await press();
    await question();
    await act(() => triggerEstop());
    expect(sentTo(calls, '/api/disconnect')).toBe(0);
  });
});

describe('after a stop', () => {
  it('forgets what the robot was told', () => {
    installApi();
    useDrive.setState({ phase: 'armed', echo: { vx: 0.15, wz: 0 } });
    act(() => endDrive('Driving was switched off.'));
    expect(useDrive.getState().echo).toBeNull();
  });
});

describe('the leave question', () => {
  const name = { name: 'Leave without saving?' };

  it('closes when Back returns to the editor, and asks again later', async () => {
    installApi();
    connectedStatus();
    window.location.hash = '#/code/edit';
    render(<App runtime={false} />);
    act(() => useEditor.setState({ name: 'a.py', text: 'x = 1', orig: '' }));
    act(() => void (window.location.hash = '#/robot'));
    await screen.findByRole('dialog', name);
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole('dialog', name)).not.toBeInTheDocument());
    expect(window.location.hash).toBe('#/code/edit');
    act(() => void (window.location.hash = '#/robot'));
    expect(await screen.findByRole('dialog', name)).toBeInTheDocument();
  });

  it('can be withdrawn without closing another question', async () => {
    const gone = new AbortController();
    const first = confirm({ title: 'a', body: '', confirmLabel: 'y', signal: gone.signal });
    void confirm({ title: 'b', body: '', confirmLabel: 'y' });
    gone.abort();
    expect(await first).toBe(false);
    expect(useDialogs.getState().stack.map((d) => d.title)).toEqual(['b']);
  });
});

describe('a long file name', () => {
  it('leaves the other columns their words', () => {
    const styles = readFileSync('v3/src/styles.css', 'utf8').replaceAll('\r', '');
    expect(styles).toMatch(
      /\.files-view \.scenarios th,\s*\.files-view \.scenarios td:not\(:first-child\) \{\s*overflow-wrap: normal;/,
    );
  });
});
