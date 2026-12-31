import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { PhonePage } from './components/PhonePage';
import { useStore } from './state/store';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';

const LINK = 'http://192.168.1.20:50123/p/secret-one';

/** Studio's side of the switch. */
function studio(links: string[] = [LINK]) {
  let on = false;
  return installApi((c: Call) => {
    if (typeof c.body.on === 'boolean') on = c.body.on;
    return { ok: true, on, urls: on ? links : [] };
  });
}

const toggle = () => screen.getByRole('switch', { name: /Where is my food/ });
const open = async () => {
  render(<PhonePage />);
  await screen.findByRole('switch');
  await act(() => Promise.resolve());
};

beforeEach(() => resetStores());

describe('the phone page switch', () => {
  it('is off until switched on, and only asks when shown', async () => {
    const { calls } = studio();
    await open();
    expect(toggle()).not.toBeChecked();
    expect(screen.queryByText(LINK)).not.toBeInTheDocument();
    expect(calls).toEqual([{ method: 'POST', path: '/api/phone', body: {} }]);
  });

  it('switches on, shows each link with its notes, and off again', async () => {
    const { calls } = studio([LINK, 'http://10.42.0.2:50123/p/secret-one']);
    const user = userEvent.setup();
    await open();
    await user.click(toggle());
    expect(calls.at(-1)?.body).toEqual({ on: true });
    expect(toggle()).toBeChecked();
    expect(screen.getByRole('list', { name: 'Phone page links' }).children).toHaveLength(2);
    expect(screen.getByText(/same network/)).toHaveTextContent('firewall');
    expect(screen.getByText(/same network/)).toHaveTextContent('Anyone with the link');
    await user.click(toggle());
    expect(calls.at(-1)?.body).toEqual({ on: false });
    expect(toggle()).not.toBeChecked();
    expect(screen.queryByText(LINK)).not.toBeInTheDocument();
  });

  it('copies a link', async () => {
    studio();
    const user = userEvent.setup(); // installs a clipboard
    await open();
    await user.click(toggle());
    await user.click(screen.getByRole('button', { name: 'Copy link ' + LINK }));
    expect(await navigator.clipboard.readText()).toBe(LINK);
    expect(screen.getByText('Link copied.')).toBeInTheDocument();
  });

  it('stays off and says why when Studio refuses', async () => {
    installApi((c: Call) =>
      c.body.on ? { ok: false, error: 'cannot open the phone page: busy' } : { ok: true },
    );
    const user = userEvent.setup();
    await open();
    await user.click(toggle());
    expect(screen.getByRole('alert')).toHaveTextContent('cannot open the phone page');
    expect(toggle()).not.toBeChecked();
  });

  it('says so when there is no network address', async () => {
    studio([]);
    const user = userEvent.setup();
    await open();
    await user.click(toggle());
    expect(screen.getByText(/no network address/)).toBeInTheDocument();
  });

  it('sits on the Deliver screen with the E-stop still there', async () => {
    window.location.hash = '#/deliver';
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    studio();
    const user = userEvent.setup();
    render(<App runtime={false} />);
    act(() => connectedStatus());
    await act(() => Promise.resolve());
    await user.click(toggle());
    expect(screen.getByText(LINK)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /E-stop/i }).length).toBeGreaterThan(0);
  });

  it('is not offered while practising', () => {
    const { calls } = studio();
    useStore.getState().dispatch({
      ev: 'conn',
      state: 'connected',
      host: 'practice',
      via: 'custom',
      practice: true,
    });
    render(<PhonePage />);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });
});
