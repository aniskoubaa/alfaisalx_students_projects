import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { triggerEstop } from './state/actions';
import { handleEvent } from './state/runtime';
import { usePrefs } from './state/prefs';
import { checkPendingWifiJob, useWifi } from './state/wifi';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

const INFO = {
  ok: true,
  wlan0: { mode: 'infrastructure', ssid: 'Home', ip: '10.0.0.5' },
  saved: [
    { name: 'netplan-wlan0-Turtlebot4', ssid: 'Turtlebot4' },
    { name: 'studio-Old', ssid: 'Old' },
  ],
  scan: [{ ssid: 'Lab', security: 'WPA2', signal: 70 }],
};

function open(answers: Record<string, (c: Call) => unknown> = {}) {
  const api = installApi((c) => {
    const path = c.path.split('?')[0] as string;
    const own = answers[path.slice(path.lastIndexOf('/') + 1)];
    if (own) return own(c);
    if (path.endsWith('/api/laptop_net')) {
      return { ok: true, wifi: { ssid: 'Home' }, wired: [] };
    }
    if (c.body.cmd === 'wifi_info') return INFO;
    if (path.endsWith('/api/robot_wifi_add')) return { ok: true, nonce: 'n1' };
    if (path.endsWith('/api/robot_wifi_status')) {
      return {
        ok: true,
        secret: 'fetched',
        join: { state: 'joined', ssid: 'Lab', ip: '10.1.1.9' },
      };
    }
    return { ok: true };
  });
  render(<App runtime={false} />);
  act(() => connectedStatus());
  return api;
}

const posts = (calls: Call[], path: string) => calls.filter((c) => c.path.includes(path));
const button = (name: string) => screen.getByRole('button', { name });
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const inDialog = async (name: string) => {
  await act(async () => {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
  });
};
const password = () => screen.getByLabelText(/^Wi-Fi password/) as HTMLInputElement;
const type = (ssid: string, psk: string) => {
  fireEvent.change(screen.getByLabelText('Network name (SSID)'), { target: { value: ssid } });
  fireEvent.change(password(), { target: { value: psk } });
};

beforeEach(() => {
  resetStores();
  window.location.hash = '#/robot/wifi';
});

describe('Wi-Fi', () => {
  it('adds a network only after a yes, and never keeps the password', async () => {
    const { calls } = open();
    await screen.findByText('studio-Old');
    type('Lab', 'secret-password');
    await click('Add “Lab” to the robot');
    expect(screen.getByRole('dialog')).toHaveTextContent('Add “Lab” to the robot?');
    expect(posts(calls, 'robot_wifi_add')).toHaveLength(0);
    await inDialog('Open terminal');
    expect(posts(calls, 'robot_wifi_add')[0]?.body).toEqual({
      ssid: 'Lab',
      psk: 'secret-password',
      connect_now: false,
      confirm: true,
    });
    expect(password().value).toBe('');
    expect(JSON.stringify(useWifi.getState())).not.toContain('secret-password');
    expect(JSON.stringify(sessionStorage)).not.toContain('secret-password');
  });

  it('sends nothing when the E-stop answers the question, and clears the password', async () => {
    const { calls } = open();
    await screen.findByText('studio-Old');
    type('Lab', 'secret-password');
    await click('Add “Lab” to the robot');
    await act(async () => {
      await triggerEstop();
    });
    expect(screen.queryByRole('dialog', { name: /Add/ })).not.toBeInTheDocument();
    expect(posts(calls, 'robot_wifi_add')).toHaveLength(0);
    expect(password().value).toBe('');
  });

  it('asks before removing and before joining the hotspot, and protects its own entry', async () => {
    const { calls } = open();
    await screen.findByText('studio-Old');
    expect(screen.queryByRole('button', { name: /Remove netplan/ })).not.toBeInTheDocument();
    await click('Remove studio-Old from the robot');
    await inDialog('Cancel');
    await click('Join Turtlebot4');
    await inDialog('Cancel');
    expect(posts(calls, 'robot_wifi_remove')).toHaveLength(0);
    expect(posts(calls, 'join_hotspot')).toHaveLength(0);
    await click('Remove studio-Old from the robot');
    await inDialog('Open terminal');
    expect(posts(calls, 'robot_wifi_remove')[0]?.body).toEqual({
      name: 'studio-Old',
      confirm: true,
    });
  });

  it('shows the result of a job after the next connection, with the new address', async () => {
    sessionStorage.setItem(
      'studio_wifi_job',
      JSON.stringify({ nonce: 'n1', ssid: 'Lab', now: true, t: Date.now() }),
    );
    open();
    await act(async () => {
      await checkPendingWifiJob();
    });
    expect(screen.getByText('The robot joined Lab.')).toBeInTheDocument();
    expect(sessionStorage.getItem('studio_wifi_job')).toBeNull();
    await click('Use this address');
    expect(usePrefs.getState().hostBox).toBe('10.1.1.9');
  });

  it('does not show the robot networks of an earlier connection', async () => {
    let answer = true;
    open({ bridge: () => (answer ? INFO : { ok: false, error: 'busy' }) });
    await screen.findByText('studio-Old');
    answer = false;
    await act(async () => {
      handleEvent({ ev: 'conn', state: 'reconnecting', attempt: 1, next_in: 1 } as never);
    });
    expect(screen.queryByText('studio-Old')).not.toBeInTheDocument();
  });
});
