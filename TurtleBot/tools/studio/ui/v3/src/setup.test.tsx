/** The setup wizard, the status screen, the readouts and the unread-alert count. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { useMap } from './map/store';
import { loadAlerts } from './state/actions';
import { handleEvent, startRuntime } from './state/runtime';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

type Answers = Record<string, (c: Call) => unknown>;

const STATUS = {
  ok: true,
  ssh: { found: true, version: 'OpenSSH_9' },
  keygen: { found: true },
  keyscan: { found: true },
  key: { exists: false, path: '' },
  host: null,
  setup_done: false,
};

function answering(answers: Answers = {}) {
  return installApi((c) => {
    const path = c.path.split('?')[0] as string;
    const name = c.body.cmd ? String(c.body.cmd) : path.slice(path.lastIndexOf('/') + 1);
    const own = answers[name];
    if (own) return own(c);
    if (name === 'settings') {
      return { ok: true, settings: { setup_done: false, ...c.body }, defaults: {} };
    }
    if (name === 'setup_status') return STATUS;
    if (name === 'scan_host_key') {
      return { ok: true, key: 'ssh-ed25519 AAAA', fingerprint: 'SHA256:abc', trusted: false };
    }
    if (name === 'create_key') return { ok: true, path: '/k', fingerprint: 'SHA256:k' };
    if (name === 'test_login') return { ok: true, hostname: 'turtlebot4' };
    return { ok: true };
  });
}

async function open(hash: string, answers: Answers = {}) {
  window.location.hash = hash;
  const api = answering(answers);
  render(<App runtime={false} />);
  await act(async () => {});
  return api;
}

const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const type = async (label: string, value: string) => {
  await act(async () => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  });
};
const step = (n: number) => screen.getByTestId(`step-${n}`).textContent;
const posts = (calls: Call[], path: string) =>
  calls.filter((c) => c.method === 'POST' && c.path.split('?')[0]?.endsWith(path));
const value = (list: string, name: string) =>
  within(screen.getByLabelText(list)).getByText(name, { selector: 'dt' }).nextElementSibling
    ?.textContent;

async function toStepSix() {
  await type('Address of the robot', '10.0.0.5');
  await click('Use this address');
  await click('Check robot identity');
  await act(async () => {
    fireEvent.click(screen.getByLabelText('I compared them and they are the same'));
  });
  await click('Trust this robot');
  await click('Create key');
  await click('Open terminal');
  await click('Test login');
}

class FakeSource {
  onopen = null;
  onmessage = null;
  onerror = null;
  close() {}
}

beforeEach(() => {
  localStorage.clear();
  resetStores();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('opening by itself', () => {
  async function start(settings: unknown) {
    vi.stubGlobal('EventSource', FakeSource);
    window.location.hash = '#/deliver';
    answering({ settings: () => settings });
    const stop = startRuntime();
    await act(async () => {});
    stop();
    return window.location.hash;
  }

  it('opens the wizard only when setup is known not to be done', async () => {
    expect(await start({ ok: true, settings: { setup_done: false } })).toBe('#/robot/setup');
    resetStores();
    expect(await start({ ok: true, settings: { setup_done: true } })).toBe('#/deliver');
    resetStores();
    expect(await start({ ok: false, error: 'no' })).toBe('#/deliver');
  });
});

describe('the setup wizard', () => {
  it('walks the six steps and saves that setup is done', async () => {
    const { calls } = await open('#/robot/setup');
    expect(step(1)).toBe('Done');
    expect(screen.getByRole('button', { name: 'Open terminal' })).toBeDisabled();
    await toStepSix();
    for (const n of [1, 2, 3, 4, 6]) expect(step(n)).toBe('Done');
    expect(posts(calls, '/api/setup_key')[0]?.body).toEqual({ host: '10.0.0.5', use_host: true });
    expect(posts(calls, '/api/settings').some((c) => c.body.setup_done === true)).toBe(true);
    await click('Connect');
    expect(posts(calls, '/api/connect')[0]?.body).toEqual({ host: '10.0.0.5' });
    expect(window.location.hash).toBe('#/robot');
  });

  it('forgets what was done for another address', async () => {
    await open('#/robot/setup');
    await toStepSix();
    await type('Address of the robot', '10.0.0.6');
    for (const n of [2, 3, 5, 6]) expect(step(n)).toBe('To do');
    expect(screen.getByRole('button', { name: 'Test login' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('does not go on with an address Studio could not save', async () => {
    await open('#/robot/setup', {
      settings: (c) =>
        c.body.last_host ? { ok: false, error: 'disk full' } : { ok: true, settings: {} },
    });
    await type('Address of the robot', '10.0.0.5');
    await click('Use this address');
    expect(step(2)).toBe('Problem');
    expect(screen.getByRole('button', { name: 'Check robot identity' })).toBeDisabled();
  });

  it('shows a failed test as a problem and offers no connection', async () => {
    await open('#/robot/setup', {
      test_login: () => ({ ok: false, error: 'no answer', kind: 'unreachable' }),
    });
    await toStepSix();
    expect(step(6)).toBe('Problem');
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  });

  it('skips setup, and says so when that was not saved', async () => {
    const { calls } = await open('#/robot/setup', {
      settings: (c) =>
        c.method === 'POST' ? { ok: false, error: 'disk full' } : { ok: true, settings: {} },
    });
    await click('Skip setup');
    expect(posts(calls, '/api/settings')[0]?.body).toEqual({ setup_done: true });
    expect(screen.getAllByText(/opens again next time: disk full/).length).toBeGreaterThan(0);
    expect(window.location.hash).toBe('#/robot');
  });
});

describe('status', () => {
  it('shows nothing as known without a report', async () => {
    await open('#/robot/status');
    expect(value('Battery', 'Charge')).toBe('unknown');
    expect(value('Lidar and hazards', 'Hazards')).toBe('unknown');
    expect(value('Dock and E-stop', 'E-stop')).toBe('unknown');
    expect(screen.getByRole('button', { name: 'Run health check' })).toBeDisabled();
  });

  it('starts the lidar motor when it is silent off the dock', async () => {
    const { calls } = await open('#/robot/status');
    act(() => connectedStatus({ scan: { rate_hz: null }, hazards: [] }));
    expect(value('Lidar and hazards', 'Hazards')).toBe('none');
    await click('Start lidar motor');
    expect(posts(calls, '/api/bridge').at(-1)?.body).toMatchObject({ cmd: 'lidar', on: true });
    expect(screen.getAllByText('Lidar motor start sent.').length).toBeGreaterThan(0);
  });

  it('keeps an unanswered check unknown', async () => {
    await open('#/robot/status', {
      health: () => ({ ok: true, checks: [{ name: 'clock', ok: null }] }),
    });
    act(() => connectedStatus());
    await click('Run health check');
    expect(screen.getByLabelText('Health check results')).toHaveTextContent('Unknown clock');
  });
});

describe('drive readouts', () => {
  it('reads the lidar and the wheels, and calls old readings unknown', async () => {
    vi.useFakeTimers();
    await open('#/drive');
    act(() => connectedStatus());
    act(() => {
      handleEvent({ ev: 'pose', t: 0, x: 1, y: 2, yaw: Math.PI / 2, vx: 0.1, wz: 0 });
      handleEvent({
        ev: 'scan',
        t: 0,
        frame: 'base_link',
        angle_min: 0,
        angle_inc: 1,
        range_max: 8,
        ranges: [0.5],
      });
    });
    expect(value('Readouts', 'Position')).toBe('1.00 m, 2.00 m');
    expect(value('Readouts', 'Heading')).toBe('90°');
    expect(value('Readouts', 'Nearest obstacle')).toContain('0.50 m');
    expect(value('Readouts', 'Path')).toBe('1 point');
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(value('Readouts', 'Position')).toBe('unknown');
    expect(value('Readouts', 'Nearest obstacle')).toBe('unknown');
    act(() => useMap.getState().clearRobot());
    expect(value('Readouts', 'Path')).toBe('0 points');
  });
});

describe('unread alerts', () => {
  const alert = (id: number, severity: string) => ({
    id,
    t: id,
    severity,
    code: 'c',
    text: `alert ${id}`,
  });

  it('counts warnings after the first list and clears when they are shown', async () => {
    await open('#/robot', { alerts: () => ({ ok: true, alerts: [alert(1, 'warn')] }) });
    const count = () => screen.getByTestId('alerts').textContent;
    expect(count()).toBe('unknown');
    await act(() => loadAlerts());
    expect(count()).toBe('none new');
    act(() => handleEvent({ ev: 'alert', ...alert(2, 'critical') } as never));
    act(() => handleEvent({ ev: 'alert', ...alert(3, 'info') } as never));
    expect(count()).toBe('1 new');
    expect(screen.getByText(/^Critical at [\d:]+: alert 2$/)).toBeInTheDocument();
    await act(async () => {
      window.location.hash = '#/robot/alerts';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(count()).toBe('none new');
    expect(screen.getByRole('list', { name: 'Alerts, newest first' })).toHaveTextContent('New');
  });
});
