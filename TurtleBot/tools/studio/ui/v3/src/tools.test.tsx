/** Logs, Settings, Help and tools, Topics, Charts and Alerts. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { handleEvent } from './state/runtime';
import { useStore } from './state/store';
import { useTopics } from './state/topics';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

const SETTINGS = {
  ok: true,
  settings: { robot_user: 'ubuntu', beginner: false, version: '3.0.0', motion_files: [] },
  trusted: [{ key: 'ssh-ed25519 AAAA', label: 'Robot 2', fingerprint: 'SHA256:x' }],
};
const LIMITS = { ok: true, linear: 0.2, angular: 0.6, max_linear: 0.3, max_angular: 1.2 };

function open(view: string, answers: Record<string, (c: Call) => unknown> = {}) {
  window.location.hash = '#/robot/' + view;
  const api = installApi((c) => {
    const path = c.path.split('?')[0] as string;
    const name = c.body.cmd ? String(c.body.cmd) : path.slice(path.lastIndexOf('/') + 1);
    const own = answers[name];
    if (own) return own(c);
    if (name === 'settings') return SETTINGS;
    if (name === 'teleop_limits') return LIMITS;
    if (name === 'journal') return { ok: true, lines: ['started', 'ERROR: lidar failed'] };
    if (name === 'topics') return { ok: true, topics: [{ name: '/scan', types: ['a/b'] }] };
    if (name === 'watch') return { ok: true, watch_id: 7 };
    if (name === 'history') return { ok: true, minutes: 30, interval_s: 1, samples: [] };
    return { ok: true };
  });
  render(<App runtime={false} />);
  act(() => connectedStatus());
  return api;
}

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
const posts = (calls: Call[], path: string) =>
  calls.filter((c) => c.method === 'POST' && c.path.split('?')[0]?.endsWith(path));

beforeEach(() => {
  resetStores();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

describe('logs', () => {
  it('fetches, counts and filters, and drops the lines with the connection', async () => {
    open('logs');
    await click('Fetch log');
    expect(screen.getByText(/1 errors/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only warnings and errors' }));
    expect(screen.getByText(/1 of 2 lines/)).toBeInTheDocument();
    // A new connection: what was read over the old one is not shown.
    await act(async () => {
      const { useRuns } = await import('./state/runs');
      useRuns.getState().lost();
    });
    expect(screen.queryByText(/of 2 lines/)).not.toBeInTheDocument();
  });
});

describe('settings', () => {
  it('sends only what changed, and never calls an unsaved change saved', async () => {
    let ok = false;
    const { calls } = open('settings', {
      settings: (c) => (c.method === 'POST' && !ok ? { ok: false, error: 'disk full' } : SETTINGS),
    });
    const user = await screen.findByRole('textbox', { name: 'Robot user' });
    expect(button('Save settings')).toBeDisabled();
    fireEvent.change(user, { target: { value: 'pi' } });
    await click('Save settings');
    expect(posts(calls, '/api/settings').map((c) => c.body)).toEqual([{ robot_user: 'pi' }]);
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved, or not confirmed: disk full');
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
    ok = true;
    await click('Save settings');
    expect(useStore.getState().notice?.text).toBe('Settings saved.');
  });

  it('asks before leaving with changes, and before removing or trusting a robot', async () => {
    const { calls } = open('settings');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Robot user' }), {
      target: { value: 'pi' },
    });
    await act(async () => {
      window.location.hash = '#/robot';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('dialog', { name: 'Leave without saving?' })).toBeInTheDocument();
    await inDialog('Cancel');
    await click('Remove Robot 2 from the trusted robots');
    await inDialog('Cancel');
    expect(posts(calls, '/api/untrust_host_key')).toHaveLength(0);
    await click('Remove Robot 2 from the trusted robots');
    await inDialog('Remove');
    expect(posts(calls, '/api/untrust_host_key')[0]?.body).toEqual({
      key: 'ssh-ed25519 AAAA',
      confirm: true,
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Robot host key line' }), {
      target: { value: 'ssh-ed25519 BBBB' },
    });
    await click('Trust this key');
    expect(screen.getByRole('dialog', { name: 'Trust this robot key?' })).toBeInTheDocument();
    await inDialog('Cancel');
    expect(posts(calls, '/api/trust_host_key')).toHaveLength(0);
  });
});

describe('help and tools', () => {
  it('quits only after a yes', async () => {
    const { calls } = open('help');
    await click('Quit Studio');
    await inDialog('Cancel');
    expect(posts(calls, '/api/quit')).toHaveLength(0);
    await click('Quit Studio');
    await inDialog('Quit Studio');
    expect(screen.getByRole('heading', { name: 'Studio has stopped' })).toBeInTheDocument();
  });

  it('shows what Studio logged, diagnostics and the version', async () => {
    open('help', { diagnostics: () => ({ ok: true, text: 'report text' }) });
    act(() => handleEvent({ ev: 'log', level: 'warn', text: 'slow link' } as never));
    expect(screen.getByRole('log', { name: 'Application log' })).toHaveTextContent('slow link');
    await click('Show diagnostics');
    expect(screen.getByRole('textbox', { name: 'Diagnostics text' })).toHaveValue('report text');
  });
});

describe('topics', () => {
  it('watches a topic, shows its messages and forgets them with the connection', async () => {
    const { calls } = open('topics');
    await screen.findByRole('button', { name: 'Watch /scan' });
    await click('Watch /scan');
    act(() => handleEvent({ ev: 'msg', watch_id: 7, rate_hz: 5, data: { range: 1.5 } } as never));
    expect(screen.getByLabelText('Latest message of /scan')).toHaveTextContent('1.5');
    const { forgetTopics, rewatch } = await import('./state/topics');
    act(() => forgetTopics());
    expect(screen.queryByLabelText('Latest message of /scan')).not.toBeInTheDocument();
    expect(useTopics.getState().loaded).toBe(false);
    // Back again: the old watch is stopped first, then asked for again.
    await act(() => rewatch());
    const asked = calls.map((c) => c.body.cmd).filter((c) => String(c).endsWith('watch'));
    expect(asked).toEqual(['watch', 'unwatch', 'watch']);
  });

  it('keeps a first message that arrives before the watch is answered', async () => {
    let answer: (v: unknown) => void = () => {};
    open('topics', { watch: () => new Promise((done) => (answer = done)) });
    await screen.findByRole('button', { name: 'Watch /scan' });
    await click('Watch /scan');
    act(() => handleEvent({ ev: 'msg', watch_id: 7, topic: '/scan', data: { once: 1 } } as never));
    await act(async () => answer({ ok: true, watch_id: 7 }));
    expect(screen.getByLabelText('Latest message of /scan')).toHaveTextContent('once');
  });
});

describe('charts', () => {
  it('shows a value as current only while connected', async () => {
    open('charts');
    const now = await screen.findByRole('list', { name: 'Battery now' });
    expect(now).toHaveTextContent('76 %');
    await act(async () => {
      handleEvent({ ev: 'conn', state: 'reconnecting', attempt: 1, next_in: 1 } as never);
    });
    expect(now).not.toHaveTextContent('76 %');
  });

  it('has the five minute window and pause', async () => {
    open('charts');
    await screen.findByRole('button', { name: '5 min' });
    await click('5 min');
    expect(button('5 min')).toHaveAttribute('aria-pressed', 'true');
    await click('Pause');
    expect(screen.getByText(/Paused\./)).toBeInTheDocument();
  });
});

describe('alerts', () => {
  it('lists them, filters them and says when the list was not read', async () => {
    open('alerts');
    expect(screen.getByText(/has not been read/)).toBeInTheDocument();
    act(() =>
      handleEvent({ ev: 'alert', id: 1, t: 1, severity: 'warn', text: 'Battery low' } as never),
    );
    const list = screen.getByRole('list', { name: 'Alerts, newest first' });
    expect(list).toHaveTextContent('Battery low');
    await click('Warning 1');
    expect(screen.getByText('No alerts match the chosen severities.')).toBeInTheDocument();
  });
});
