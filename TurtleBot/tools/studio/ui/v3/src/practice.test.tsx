import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { useMap } from './map/store';
import { usePrefs } from './state/prefs';
import { motionBlocker } from './state/programs';
import { handleEvent, startRuntime } from './state/runtime';
import { useRouteStore } from './state/routes';
import { useStore } from './state/store';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import { robot } from './test/programsRobot';

beforeEach(() => {
  resetStores();
  window.location.hash = '#/robot';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => vi.unstubAllGlobals());

const user = userEvent.setup();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const queryButton = (name: string) => screen.queryByRole('button', { name });

function disconnected() {
  act(() => {
    useStore.getState().setSse({ state: 'open', attempt: 0, retryAt: null });
    useStore.getState().dispatch({ ev: 'conn', state: 'disconnected' });
  });
}

function practising() {
  act(() => {
    useStore.getState().setSse({ state: 'open', attempt: 0, retryAt: null });
    handleEvent({ ev: 'conn', state: 'connected', host: 'practice robot', practice: true });
  });
}

describe('Practice with no robot', () => {
  it('is offered while disconnected, and starts with one request', async () => {
    const { calls } = installApi();
    render(<App runtime={false} />);
    disconnected();
    await user.click(button('Practise with no robot'));
    expect(calls.map((c) => c.path)).toContain('/api/practice');
  });

  it('is not offered while connected, nor while a stop is unanswered', () => {
    installApi();
    render(<App runtime={false} />);
    act(() => connectedStatus());
    expect(queryButton('Practise with no robot')).not.toBeInTheDocument();
    disconnected();
    expect(button('Practise with no robot')).toBeInTheDocument();
    act(() => useStore.setState({ reportedStop: true }));
    expect(queryButton('Practise with no robot')).not.toBeInTheDocument();
  });

  it('says why when this Studio cannot practise', () => {
    installApi();
    usePrefs.setState({ settings: { practice_unavailable: 'Practice needs the source code.' } });
    render(<App runtime={false} />);
    disconnected();
    expect(screen.getByText('Practice needs the source code.')).toBeInTheDocument();
    expect(queryButton('Practise with no robot')).not.toBeInTheDocument();
  });

  it('is labelled in the top bar on every screen, with a way out', async () => {
    const { calls } = installApi();
    render(<App runtime={false} />);
    practising();
    for (const hash of ['#/robot', '#/maps', '#/learn']) {
      act(() => {
        window.location.hash = hash;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(screen.getByTestId('practice')).toHaveTextContent('Practice: simulated robot');
    }
    expect(motionBlocker()).toMatch(/Practice/);
    await user.click(screen.getAllByRole('button', { name: 'Leave practice' })[0]!);
    expect(calls.map((c) => c.path)).toContain('/api/disconnect');
    disconnected();
    expect(screen.queryByTestId('practice')).not.toBeInTheDocument();
  });

  it('ticks no lesson', () => {
    installApi();
    window.location.hash = '#/learn';
    render(<App runtime={false} />);
    practising();
    act(() => {
      const status = { ev: 'status' as const, dock: { is_docked: false } };
      handleEvent(status);
      handleEvent(status);
    });
    expect(screen.queryByText('Done')).not.toBeInTheDocument();
    expect(screen.getByText(/does not tick any step/)).toBeInTheDocument();
  });

  it('keeps nothing drawn or stopped when it is left', async () => {
    installApi();
    vi.stubGlobal(
      'EventSource',
      class {
        close() {}
      },
    );
    const stop = startRuntime();
    practising();
    useRouteStore.getState().setName('practice_run');
    useStore.setState({ stop: { phase: 'sent' } });
    disconnected();
    await waitFor(() => expect(useStore.getState().stop).toBeNull());
    expect(useRouteStore.getState().draft.name).not.toBe('practice_run');
    stop();
  });
});

describe('Ghost drive', () => {
  async function open(file: string) {
    const made = robot({ files: [file] });
    window.location.hash = '#/code';
    render(<App runtime={false} />);
    act(() => connectedStatus());
    await screen.findByRole('list', { name: 'Programs on the robot' });
    await user.click(button(new RegExp(file.replace('.', '\\.') + ',')));
    act(() => handleEvent({ ev: 'pose', t: 0, x: 0, y: 0, yaw: 0, vx: 0, wz: 0 }));
    return made;
  }

  it('labels the path approximate while the form is open, and sends nothing for it', async () => {
    const { calls } = await open('shape_spin.py');
    expect(useMap.getState().pose).not.toBeNull();
    expect(screen.getByText(/Approximate path of shape_spin\.py/)).toBeInTheDocument();
    expect(screen.getByText(/nothing here looks for obstacles/)).toBeInTheDocument();
    expect(screen.queryByText(/way is clear/i)).not.toBeInTheDocument();
    const before = calls.length;
    await user.type(screen.getByRole('textbox', { name: 'Speed (m/s)' }), '0.1');
    expect(calls.length).toBe(before);
    act(() => {
      window.location.hash = '#/robot';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.queryByText(/Approximate path/)).not.toBeInTheDocument();
  });

  it('draws nothing while a value is wrong', async () => {
    await open('shape_spin.py');
    await user.type(screen.getByRole('textbox', { name: 'Speed (m/s)' }), 'fast');
    expect(screen.queryByText(/Approximate path/)).not.toBeInTheDocument();
  });
});
