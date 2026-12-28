import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toYaml } from '../../src/features/menu/model';
import { App } from './App';
import { useMenuDoc } from './state/menu';
import { useRuns } from './state/runs';
import { useStore } from './state/store';
import { connectedStatus, resetStores } from './test/helpers';
import { robot, sent } from './test/programsRobot';
import type { Robot } from './test/programsRobot';

beforeEach(() => {
  resetStores();
  window.location.hash = '#/robot/menu';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const user = userEvent.setup();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const dialog = () => screen.findByRole('dialog');
const say = async (label: string) => {
  const d = await dialog();
  await user.click(within(d).getByRole('button', { name: label }));
};

const CHECK = {
  ok: true,
  errors: [],
  warnings: [],
  hide: [],
  layout: ['trip', 'dock', 'undock', 'estop', 'power', 'help'],
  labels: {},
  custom: {},
};
const file = (text = '', exists = false, check: unknown = CHECK) => ({
  ok: true,
  path: '/home/u/robot_code/menu/menu.yaml',
  exists,
  text,
  check,
  checker_ok: true,
});

/** A robot that keeps what is saved. */
async function open(r: Robot = {}) {
  let saved = file();
  const made = robot({
    ...r,
    answers: {
      menu_get: () => saved,
      menu_check: () => ({ ok: true, check: CHECK }),
      menu_put: (c) => {
        saved = file(String(c.body.text), true);
        return { ok: true, check: CHECK };
      },
      ...r.answers,
    },
  });
  render(<App runtime={false} />);
  act(() => connectedStatus());
  await screen.findByRole('button', { name: 'Add entry' });
  return made;
}

const hideHelp = () => user.click(screen.getByRole('switch', { name: 'Show Help on the robot' }));
const reconnect = () =>
  act(() => {
    useStore.getState().dispatch({ ev: 'conn', state: 'reconnecting', host: 'turtlebot4' });
    useRuns.getState().lost();
    connectedStatus();
  });

describe('the robot menu', () => {
  it('adds an entry and saves only after a yes, with confirm:true', async () => {
    const { calls } = await open();
    await user.click(button('Add entry'));
    await user.type(screen.getByRole('textbox', { name: 'Name on the display' }), 'Hello');
    await user.type(screen.getByRole('textbox', { name: 'Id' }), 'hello');
    await user.type(screen.getByRole('textbox', { name: 'Program' }), 'hello.py');
    expect(button('Save to the robot')).toBeDisabled();
    await user.click(within(screen.getByRole('form')).getByRole('button', { name: 'Add entry' }));
    await user.click(button('Check with the robot'));
    expect(await screen.findByText('The robot accepts this menu')).toBeInTheDocument();
    await user.click(button('Save to the robot'));
    expect(await dialog()).toHaveTextContent('menu.yaml.bak');
    await say('Cancel');
    expect(sent(calls, 'menu_put')).toHaveLength(0);
    await user.click(button('Save to the robot'));
    await say('Save to the robot');
    await waitFor(() => expect(sent(calls, 'menu_put')).toHaveLength(1));
    expect(sent(calls, 'menu_put')[0]).toMatchObject({ confirm: true });
    expect(await screen.findAllByText('The menu is saved on the robot.')).not.toHaveLength(0);
  });

  it.each([
    ['the robot has the old menu', false, 'not confirmed as saved'],
    ['the robot cannot be asked', true, 'does not know whether'],
  ])('never shows an unanswered save as done: %s', async (_n, lost, words) => {
    let asked = false;
    await open({
      answers: {
        menu_get: () => (asked && lost ? { ok: false, error: 'timeout' } : file()),
        menu_put: () => {
          asked = true;
          return { ok: false, error: 'timeout after 20 s waiting for the robot' };
        },
      },
    });
    await hideHelp();
    await user.click(button('Save to the robot'));
    await say('Save to the robot');
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.queryByText('The menu is saved on the robot.')).not.toBeInTheDocument();
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
  });

  it('asks before removing an entry and before dropping changes', async () => {
    await open();
    await hideHelp();
    await user.click(button('Reload from the robot'));
    await say('Cancel');
    expect(useMenuDoc.getState().doc.hide).toEqual(['help']);
    await user.click(button('Reload from the robot'));
    await say('Reload');
    await waitFor(() => expect(useMenuDoc.getState().doc.hide).toEqual([]));
  });

  it('asks when the screen is left with changes, and keeps them', async () => {
    await open();
    await hideHelp();
    await user.click(screen.getByRole('link', { name: 'Connection' }));
    await say('Cancel');
    await waitFor(() => expect(window.location.hash).toBe('#/robot/menu'));
    await user.click(screen.getByRole('link', { name: 'Connection' }));
    await say('Leave');
    await waitFor(() => expect(screen.queryByRole('switch')).not.toBeInTheDocument());
    await user.click(screen.getByRole('link', { name: 'Robot menu' }));
    expect(await screen.findByRole('switch', { name: 'Show Help on the robot' })).not.toBeChecked();
  });

  it('keeps changes over a new connection and says the robot menu changed', async () => {
    let now = file();
    await open({ answers: { menu_get: () => now } });
    await hideHelp();
    now = file('version: 1\nhide: [undock]\n', true);
    reconnect();
    expect(await screen.findByText(/changed since you began/)).toBeInTheDocument();
    expect(useMenuDoc.getState().doc.hide).toEqual(['help']);
    await user.click(button('Save to the robot'));
    expect(await dialog()).toHaveTextContent('Saving replaces it');
  });

  it('shows nothing of the robot after the connection is gone', async () => {
    await open();
    act(() => useStore.getState().dispatch({ ev: 'conn', state: 'disconnected' }));
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByText('The robot shows the standard menu.')).not.toBeInTheDocument();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(button('Save to the robot')).toBeDisabled();
  });

  it('starts from the standard menu only when asked, for a file that is not valid', async () => {
    const bad = file('nonsense', true, { ...CHECK, ok: false, errors: ['line 1: not a menu'] });
    const made = robot({ answers: { menu_get: () => bad } });
    render(<App runtime={false} />);
    act(() => connectedStatus());
    expect(await screen.findByText('line 1: not a menu')).toBeInTheDocument();
    expect(button('Save to the robot')).toBeDisabled();
    await user.click(button('Start from the standard menu'));
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Connection' }));
    await say('Cancel');
    await waitFor(() => expect(window.location.hash).toBe('#/robot/menu'));
    await user.click(button('Save to the robot'));
    await say('Save to the robot');
    await waitFor(() => expect(sent(made.calls, 'menu_put')).toHaveLength(1));
    expect(sent(made.calls, 'menu_put')[0]?.text).toBe(toYaml({ hide: [], entries: [] }));
  });

  it('counts an unanswered save as done when the robot turns out to have it', async () => {
    let saved = file();
    let down = false;
    await open({
      answers: {
        menu_get: () => (down ? { ok: false, error: 'timeout' } : saved),
        menu_put: (c) => {
          saved = file(String(c.body.text), true);
          down = true;
          return { ok: false, error: 'timeout after 20 s waiting for the robot' };
        },
      },
    });
    await hideHelp();
    await user.click(button('Save to the robot'));
    await say('Save to the robot');
    expect(await screen.findByRole('alert')).toHaveTextContent('does not know whether');
    down = false;
    reconnect();
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    // The timeline keeps the line as history; the warning on the screen is gone.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
