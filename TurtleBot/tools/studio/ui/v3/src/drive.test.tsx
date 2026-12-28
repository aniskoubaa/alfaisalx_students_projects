import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_ID } from '../../src/api/live';
import { App } from './App';
import { isEstopKey } from './logic/estopKeys';
import { confirm } from './state/dialogs';
import { effectiveLimits, linearCap, useDrive } from './state/drive';
import { usePrefs } from './state/prefs';
import { handleEvent } from './state/runtime';
import { useStore } from './state/store';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';
import { IDLE_TRIP, held, sent } from './test/programsRobot';

interface Options {
  beginner?: boolean;
  /** The speeds saved in Studio. */
  saved?: { linear: number; angular: number };
  answers?: Record<string, (c: Call) => unknown>;
}

function robot(o: Options = {}) {
  const saved = o.saved ?? { linear: 0.15, angular: 0.6 };
  return installApi((c) => {
    if (c.path.startsWith('/api/settings')) {
      return { ok: true, beginner: o.beginner ?? false, remote_dir: '', motion_files: [] };
    }
    if (c.path.startsWith('/api/teleop_limits')) {
      return { ok: true, ...saved, max_linear: 0.3, max_angular: 1.2 };
    }
    if (c.path.startsWith('/api/estop')) return { ok: true };
    const cmd = String(c.body.cmd ?? '');
    const own = o.answers?.[cmd];
    if (own) return own(c);
    if (cmd === 'runs') return { ok: true, runs: [] };
    if (cmd === 'trip_state') return IDLE_TRIP;
    if (cmd === 'teleop') return { ok: true, vx: c.body.vx, wz: c.body.wz, seq: c.body.seq };
    return { ok: true };
  });
}

type Calls = Call[];
const moves = (calls: Calls) => sent(calls, 'teleop');
const arms = (calls: Calls) => sent(calls, 'teleop_arm');
const offs = (calls: Calls) => arms(calls).filter((b) => b.on === false);
const armButton = () => screen.getByRole('button', { name: 'Arm driving' });
const disarmButton = () => screen.queryByRole('button', { name: 'Disarm driving' });
const phase = () => useDrive.getState().phase;
const key = (type: 'keyDown' | 'keyUp', k: string, more: Record<string, unknown> = {}) =>
  fireEvent[type](document.activeElement ?? document.body, { key: k, ...more });
const pause = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

async function open(o: Options = {}, status: Record<string, unknown> = {}) {
  const api = robot(o);
  window.location.hash = '#/drive';
  connectedStatus(status);
  const view = render(<App runtime={false} />);
  await waitFor(() => expect(api.calls.some((c) => c.path.startsWith('/api/teleop_l'))).toBe(true));
  return { ...api, view };
}

async function question() {
  await userEvent.click(armButton());
  const d = await screen.findByRole('dialog', { name: /Arm driving\? The robot will move/ });
  return d;
}

async function answerYes(d: HTMLElement) {
  await userEvent.click(within(d).getByRole('checkbox'));
  await userEvent.click(within(d).getByRole('button', { name: 'Arm driving' }));
}

async function arm() {
  await answerYes(await question());
  await waitFor(() => expect(phase()).toBe('armed'));
}

beforeEach(() => {
  resetStores();
  window.location.hash = '';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('arming', () => {
  it('asks first, needs the tick, and sends nothing before it is armed', async () => {
    const { calls } = await open();
    key('keyDown', 'w');
    const d = await question();
    expect(d).toHaveTextContent('Nothing stops it for obstacles');
    const yes = within(d).getByRole('button', { name: 'Arm driving' });
    expect(yes).toBeDisabled();
    key('keyDown', 'w');
    await pause(150);
    expect(arms(calls)).toEqual([]);
    expect(moves(calls)).toEqual([]);
    await answerYes(d);
    await waitFor(() => expect(phase()).toBe('armed'));
    expect(arms(calls)).toEqual([expect.objectContaining({ on: true, client: PAGE_ID })]);
    // Focus is on the pad, where Space stops, and the key held since before does nothing.
    expect(document.activeElement).toHaveClass('drive-pad');
    key('keyDown', 'w', { repeat: true });
    await pause(150);
    expect(moves(calls)).toEqual([]);
  });

  it('does nothing on Cancel', async () => {
    const { calls } = await open();
    await userEvent.click(within(await question()).getByRole('button', { name: 'Cancel' }));
    expect(phase()).toBe('off');
    expect(arms(calls)).toEqual([]);
  });

  it.each([
    ['on the dock', { dock: { is_docked: true } }, /on the dock. Undock it first/],
    ['with the dock unknown', { dock: {} }, /does not know whether the robot is on the dock/],
  ])('is not offered %s', async (_name, status, words) => {
    await open({}, status);
    expect(armButton()).toBeDisabled();
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it('is dropped when the screen is left while the question is open', async () => {
    const { calls } = await open();
    const d = await question();
    await act(async () => {
      window.location.hash = '#/robot';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await answerYes(d);
    await pause(100);
    expect(arms(calls)).toEqual([]);
    expect(phase()).toBe('off');
  });

  it('switches off again when the answer comes after the screen was left', async () => {
    const late = held({ ok: true, armed: true });
    const { calls } = await open({
      answers: { teleop_arm: (c) => (c.body.on ? late.answer() : { ok: true }) },
    });
    await answerYes(await question());
    await waitFor(() => expect(arms(calls)).toHaveLength(1));
    await act(async () => {
      window.location.hash = '#/robot';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    const before = offs(calls).length;
    await act(async () => late.release());
    await waitFor(() => expect(offs(calls).length).toBe(before + 1));
    expect(phase()).toBe('off');
  });

  it('shows the refusal of the robot', async () => {
    const { calls } = await open({
      answers: { teleop_arm: () => ({ ok: false, error: 'A delivery trip is running.' }) },
    });
    await answerYes(await question());
    expect(await screen.findByRole('alert')).toHaveTextContent('A delivery trip is running.');
    expect(phase()).toBe('off');
    expect(offs(calls)).toEqual([]);
  });
});

describe('driving', () => {
  it('sends while a key is held and one zero the moment it is let go', async () => {
    const { calls } = await open();
    await arm();
    key('keyDown', 'ArrowUp');
    await waitFor(() => expect(moves(calls).length).toBeGreaterThan(2));
    expect(moves(calls)[0]).toMatchObject({ vx: 0.15, wz: 0, client: PAGE_ID });
    key('keyUp', 'ArrowUp');
    expect(moves(calls).at(-1)).toMatchObject({ vx: 0, wz: 0 });
    const n = moves(calls).length;
    await pause(250);
    expect(moves(calls)).toHaveLength(n);
  });

  it('drives by arrow key with the focus on the map, which does not move', async () => {
    const { calls } = await open();
    await arm();
    const map = screen.getByRole('group', { name: /Map view/ });
    act(() => map.focus());
    // fireEvent says false when the event was cancelled, and a handler on the map never sees it.
    const seen = vi.fn();
    map.addEventListener('keydown', seen);
    key('keyDown', 'ArrowUp');
    await waitFor(() => expect(moves(calls).length).toBeGreaterThan(0));
    expect(seen).not.toHaveBeenCalled();
    key('keyUp', 'ArrowUp');
    expect(moves(calls).at(-1)).toMatchObject({ vx: 0 });
  });

  it('keeps driving through a long press on the stick', async () => {
    const { calls } = await open();
    await arm();
    key('keyDown', 'w');
    await waitFor(() => expect(moves(calls).length).toBeGreaterThan(0));
    fireEvent.contextMenu(screen.getByRole('group', { name: 'Drive stick' }));
    expect(moves(calls).at(-1)).toMatchObject({ vx: 0.15 });
    fireEvent.contextMenu(document.body);
    expect(moves(calls).at(-1)).toMatchObject({ vx: 0 });
  });

  it('drives with the stick and sends zero when it is let go', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
    } as DOMRect);
    if (!window.PointerEvent) {
      vi.stubGlobal(
        'PointerEvent',
        class extends MouseEvent {
          pointerId: number;
          constructor(type: string, init: PointerEventInit = {}) {
            super(type, init);
            this.pointerId = init.pointerId ?? 0;
          }
        },
      );
    }
    const { calls } = await open();
    await arm();
    const stick = screen.getByRole('group', { name: 'Drive stick' });
    fireEvent.pointerDown(stick, { pointerId: 1, clientX: 100, clientY: 0, button: 0 });
    expect(moves(calls).at(-1)).toMatchObject({ vx: 0.15, wz: 0 });
    fireEvent.pointerUp(stick, { pointerId: 1 });
    expect(moves(calls).at(-1)).toMatchObject({ vx: 0, wz: 0 });
    vi.unstubAllGlobals();
  });
});

describe('every way out of driving', () => {
  /** Armed, with a key held, so that the stop is seen to end a movement. */
  async function driving(o: Options = {}) {
    const api = await open(o);
    await arm();
    key('keyDown', 'w');
    await waitFor(() => expect(moves(api.calls).length).toBeGreaterThan(0));
    return api;
  }

  async function ended(calls: Calls, words: RegExp, off = 1) {
    await waitFor(() => expect(phase()).toBe('off'));
    expect(useDrive.getState().reason).toMatch(words);
    expect(offs(calls)).toHaveLength(off);
    const n = moves(calls).length;
    key('keyDown', 'w', { repeat: true });
    await pause(200);
    expect(moves(calls)).toHaveLength(n);
    expect(arms(calls).filter((b) => b.on === true)).toHaveLength(1);
  }

  const status = (extra: Record<string, unknown>) =>
    act(() => useStore.getState().dispatch({ ev: 'status', ...extra }));

  it.each<[string, () => void, RegExp]>([
    ['the Disarm button', () => fireEvent.click(disarmButton()!), /switched driving off/],
    ['window blur', () => fireEvent(window, new Event('blur')), /lost focus/],
    [
      'a hidden window',
      () => {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        fireEvent(document, new Event('visibilitychange'));
      },
      /hidden/,
    ],
    [
      'a dialog',
      () => void confirm({ title: 'Other', body: null, confirmLabel: 'Yes' }),
      /message/,
    ],
    [
      'leaving the screen',
      () => {
        window.location.hash = '#/robot';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      },
      /left the Drive screen/,
    ],
    [
      'the stream to Studio going down',
      () => useStore.getState().setSse({ state: 'down', attempt: 1, retryAt: null }),
      /link to Studio/,
    ],
    [
      'the robot connection going down',
      () => useStore.getState().dispatch({ ev: 'conn', state: 'reconnecting' }),
      /robot connection/,
    ],
    [
      'reports that stopped coming',
      () => void vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000),
      /has not heard from the robot/,
    ],
    [
      'an E-stop reported by the robot',
      () => useStore.getState().dispatch({ ev: 'status', estop: { on: true } }),
      /E-stop/,
    ],
  ])('%s switches driving off', async (_name, cause, words) => {
    const { calls } = await driving();
    act(cause);
    await ended(calls, words);
  });

  it('the E-stop button and Space, with a key held', async () => {
    const { calls } = await driving();
    await userEvent.click(screen.getByRole('button', { name: /emergency stop/i }));
    await ended(calls, /E-stop/);
    expect(calls.filter((c) => c.path === '/api/estop')).toHaveLength(1);
  });

  it.each([[' '], ['Escape']])('the "%s" key while an arrow key is held', async (k) => {
    const { calls } = await driving();
    key('keyDown', 'ArrowLeft');
    act(() => key('keyDown', k));
    await ended(calls, /E-stop/);
    expect(calls.filter((c) => c.path === '/api/estop')).toHaveLength(1);
  });

  it('Space stops with the focus on a button, and does not press it', async () => {
    const { calls } = await driving();
    const theme = screen.getByRole('button', { name: /theme/i });
    const label = theme.getAttribute('aria-label');
    act(() => theme.focus());
    await userEvent.keyboard(' ');
    await ended(calls, /E-stop/);
    expect(calls.filter((c) => c.path === '/api/estop')).toHaveLength(1);
    expect(theme.getAttribute('aria-label')).toBe(label);
  });

  it('another window taking over, without switching that one off', async () => {
    const { calls } = await driving();
    act(() => handleEvent({ ev: 'teleop', armed: true, client: 'someone' }));
    await ended(calls, /another window/, 0);
  });

  it('the refusal of a command after a takeover, without an off', async () => {
    let taken = false;
    const { calls } = await open({
      answers: {
        teleop: (c) =>
          taken
            ? { ok: false, error: 'Driving was taken over by another window.' }
            : { ok: true, vx: c.body.vx, wz: c.body.wz, seq: c.body.seq },
      },
    });
    await arm();
    taken = true;
    key('keyDown', 'w');
    await waitFor(() => expect(phase()).toBe('off'));
    expect(offs(calls)).toEqual([]);
  });

  it('the disarm of the robot', async () => {
    const { calls } = await driving();
    act(() => handleEvent({ ev: 'teleop', armed: false, reason: 'No command for 60 s.' }));
    await ended(calls, /No command/, 0);
  });

  it('a later status that says driving is off', async () => {
    const { calls } = await driving();
    act(() => useDrive.setState({ armedAt: Date.now() - 5000 }));
    status({ teleop: { armed: false }, dock: { is_docked: false } });
    await ended(calls, /Studio reports/, 0);
  });

  it('keeps Space off the focused button only while something is moved', () => {
    const button = document.createElement('button');
    const e = {
      key: ' ',
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      target: button,
    };
    expect(isEstopKey(e)).toBe(false);
    expect(isEstopKey(e, true)).toBe(true);
    expect(isEstopKey({ ...e, target: document.createElement('textarea') }, true)).toBe(false);
  });
});

describe('speed limits and beginner mode', () => {
  it('caps forward speed while beginner mode is on or not known', () => {
    expect(linearCap(true, 0.3)).toBe(0.15);
    expect(linearCap(null, 0.3)).toBe(0.15);
    expect(linearCap(false, 0.3)).toBe(0.3);
    const s = { limits: { linear: 0.1, angular: 1 }, caps: { linear: 0.3, angular: 1.2 } };
    expect(effectiveLimits(s, true)).toEqual({ linear: 0.1, angular: 1 });
  });

  it('holds the slider and the command at 0.15 with a faster saved speed', async () => {
    const { calls } = await open({ beginner: true, saved: { linear: 0.3, angular: 0.6 } });
    const slider = screen.getByRole('slider', { name: /Top speed/ });
    await arm();
    expect(slider).toHaveAttribute('max', '0.15');
    expect(slider).toHaveValue('0.15');
    key('keyDown', 'w');
    await waitFor(() => expect(moves(calls).length).toBeGreaterThan(0));
    key('keyUp', 'w');
    key('keyDown', 's');
    await waitFor(() => expect(moves(calls).at(-1)).toMatchObject({ vx: -0.15 }));
    expect(moves(calls).every((m) => Math.abs(m.vx as number) <= 0.15)).toBe(true);
  });

  it('applies the cap when beginner mode is switched on while armed', async () => {
    const { calls } = await open({ saved: { linear: 0.3, angular: 0.6 } });
    await arm();
    key('keyDown', 'w');
    await waitFor(() => expect(moves(calls).at(-1)).toMatchObject({ vx: 0.3 }));
    act(() => usePrefs.setState({ beginner: true }));
    await waitFor(() => expect(moves(calls).at(-1)).toMatchObject({ vx: 0.15 }));
    expect(screen.getByRole('slider', { name: /Top speed/ })).toHaveAttribute('max', '0.15');
  });

  it('notices beginner mode switched on in another window while armed', async () => {
    const o: Options = { saved: { linear: 0.3, angular: 0.6 } };
    const { calls } = await open(o);
    await arm();
    key('keyDown', 'w');
    await waitFor(() => expect(moves(calls).at(-1)).toMatchObject({ vx: 0.3 }));
    o.beginner = true;
    // The status must stay fresh while the settings are read again.
    const beat = setInterval(() => act(() => connectedStatus()), 500);
    await waitFor(() => expect(moves(calls).at(-1)).toMatchObject({ vx: 0.15 }), {
      timeout: 4000,
    });
    clearInterval(beat);
  });

  it('saves a changed speed in Studio', async () => {
    const { calls } = await open();
    fireEvent.change(screen.getByRole('slider', { name: /Turn rate/ }), { target: { value: 1 } });
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/api/teleop_limits')?.body,
      ).toEqual({ linear: 0.15, angular: 1 }),
    );
  });
});

describe('dock and undock', () => {
  it('asks, then sends a confirmed dock, and switches driving off for the question', async () => {
    const { calls } = await open();
    await arm();
    await userEvent.click(screen.getByRole('button', { name: 'Dock' }));
    const d = await screen.findByRole('dialog', { name: 'Dock? The robot will move' });
    expect(phase()).toBe('off');
    expect(sent(calls, 'dock')).toEqual([]);
    await userEvent.click(within(d).getByRole('checkbox'));
    await userEvent.click(within(d).getByRole('button', { name: 'Dock' }));
    await waitFor(() => expect(sent(calls, 'dock')).toEqual([{ cmd: 'dock', confirmed: true }]));
    expect(screen.getByRole('button', { name: 'Undock' })).toBeDisabled();
    // While it docks, Space stops from a button too.
    act(() => handleEvent({ ev: 'action', name: 'dock', state: 'accepted' }));
    act(() => screen.getByRole('button', { name: /theme/i }).focus());
    act(() => key('keyDown', ' '));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/estop')).toHaveLength(1));
  });
});
