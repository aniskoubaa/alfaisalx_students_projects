import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { triggerEstop } from './state/actions';
import { armBlocker, useDrive } from './state/drive';
import { handleEvent } from './state/runtime';
import { useStore } from './state/store';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import type { Call } from './test/helpers';
import { IDLE_TRIP, sent } from './test/programsRobot';

const MAP = {
  name: 'lab',
  width: 200,
  height: 100,
  resolution: 0.05,
  origin: [0, 0, 0],
  bytes: 2048,
  mtime: 1_700_000_000,
  files: { yaml: true, pgm: true, posegraph: true, data: false },
};

const MAPPING = { state: 'mapping', since: 10, unsaved: true, scripts_ok: true };

function open(answers: Record<string, (c: Call) => unknown> = {}) {
  const api = installApi((c) => {
    if (c.path.startsWith('/api/settings')) return { ok: true, beginner: false, motion_files: [] };
    if (c.path.startsWith('/api/estop')) return { ok: true };
    const cmd = String(c.body.cmd ?? '');
    const own = answers[cmd];
    if (own) return own(c);
    if (cmd === 'mapping_status') return { ok: true, ...MAPPING };
    if (cmd === 'maps_list') return { ok: true, maps: [MAP] };
    if (cmd === 'trip_state') return IDLE_TRIP;
    if (cmd === 'runs') return { ok: true, runs: [] };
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
const state = () => screen.getByTestId('mapping-state');
const saved = (name: string, ok = true) =>
  act(() =>
    handleEvent({
      ev: 'mapping',
      ...MAPPING,
      state: 'mapping',
      since: 30,
      unsaved: !ok,
      last_error: ok ? null : 'disk full',
      last_saved: ok ? { name, t: 1_700_000_000 } : null,
      result: { op: 'save', ok, name, ...(ok ? {} : { error: 'disk full' }) },
    } as never),
  );

async function saveAs(name: string) {
  await click('Save map');
  fireEvent.change(screen.getByRole('textbox', { name: 'Map name' }), { target: { value: name } });
  await click('Save under this name');
}

beforeEach(() => {
  resetStores();
  window.location.hash = '#/maps/build';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

describe('building and saving maps', () => {
  it('shows a map as saved only when the robot says so', async () => {
    const { calls } = open({
      mapping_save: () => ({ ok: true, ...MAPPING, state: 'saving', since: 20 }),
    });
    await screen.findByText('This map is not saved yet.');
    await saveAs('floor1');
    expect(sent(calls, 'mapping_save')).toEqual([{ cmd: 'mapping_save', name: 'floor1' }]);
    expect(state()).toHaveTextContent('Saving the map');
    expect(screen.queryByTestId('mapping-saved')).not.toBeInTheDocument();
    expect(armBlocker()).toMatch(/saves or stops mapping/);
    saved('floor1');
    expect(screen.getByTestId('mapping-saved')).toHaveTextContent('floor1');
    expect(screen.getAllByText('Map saved as floor1.').length).toBeGreaterThan(0);
  });

  it('says why a save failed, and never calls an unanswered one saved', async () => {
    const { calls } = open({ mapping_save: () => ({ ok: false, error: 'No answer.' }) });
    await screen.findByText('This map is not saved yet.');
    await saveAs('floor1');
    expect(screen.getByRole('alert')).toHaveTextContent('was not confirmed as saved. No answer.');
    expect(screen.queryByTestId('mapping-saved')).not.toBeInTheDocument();
    expect(sent(calls, 'mapping_status').length).toBeGreaterThan(1);
    saved('floor1', false);
    expect(screen.getByTestId('mapping-error')).toHaveTextContent('disk full');
    expect(screen.queryByTestId('mapping-saved')).not.toBeInTheDocument();
  });

  it('asks before it replaces a map', async () => {
    const { calls } = open({
      mapping_save: (c) =>
        c.body.overwrite
          ? { ok: true, ...MAPPING, state: 'saving', since: 20 }
          : { ok: false, error: 'A map named lab already exists.', exists: true },
    });
    await screen.findByText('This map is not saved yet.');
    await saveAs('lab');
    screen.getByRole('dialog', { name: 'Replace the map?' });
    await inDialog('Cancel');
    expect(sent(calls, 'mapping_save')).toHaveLength(1);
    await click('Save under this name');
    await inDialog('Replace map');
    expect(sent(calls, 'mapping_save')[2]).toMatchObject({ name: 'lab', overwrite: true });
  });

  it('asks before stopping, and an E-stop answers no', async () => {
    const { calls } = open();
    await screen.findByText('This map is not saved yet.');
    await click('Stop mapping');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'This map is not saved. Stop and lose it?',
    );
    await act(async () => {
      await triggerEstop();
    });
    expect(screen.queryByRole('dialog', { name: 'Stop mapping?' })).not.toBeInTheDocument();
    expect(sent(calls, 'mapping_stop')).toHaveLength(0);
  });

  it('forgets the state with the connection, and asks again', async () => {
    let answer = true;
    open({
      mapping_status: () => (answer ? { ok: true, ...MAPPING } : { ok: false, error: 'busy' }),
    });
    await screen.findByText('This map is not saved yet.');
    answer = false;
    await act(async () => {
      handleEvent({ ev: 'conn', state: 'reconnecting', attempt: 1, next_in: 1 } as never);
    });
    expect(state()).toHaveTextContent('Not connected to the robot.');
    await act(async () => {
      handleEvent({ ev: 'conn', state: 'connected', host: 'turtlebot4' } as never);
    });
    expect(state()).toHaveTextContent('Checking the mapping state');
    expect(button('Save map')).toBeDisabled();
    expect(button('Stop mapping')).toBeDisabled();
  });

  it('ends driving when mapping turns busy', async () => {
    open();
    await screen.findByText('This map is not saved yet.');
    useDrive.setState({ phase: 'armed' });
    await act(async () => {
      handleEvent({ ev: 'mapping', ...MAPPING, state: 'saving', since: 40 } as never);
    });
    expect(useDrive.getState().phase).toBe('off');
    expect(useDrive.getState().reason).toMatch(/saves or stops mapping/);
  });

  it('renames in the panel and deletes only after a yes', async () => {
    const { calls } = open();
    await screen.findByRole('button', { name: 'Rename lab' });
    await click('Rename lab');
    fireEvent.change(screen.getByRole('textbox', { name: 'New name for lab' }), {
      target: { value: 'bad name' },
    });
    expect(button('Rename map')).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'New name for lab' }), {
      target: { value: 'hall' },
    });
    await click('Rename map');
    expect(sent(calls, 'map_rename')).toEqual([
      { cmd: 'map_rename', name: 'lab', new_name: 'hall' },
    ]);
    await click('Delete lab');
    await inDialog('Cancel');
    expect(sent(calls, 'map_delete')).toHaveLength(0);
    await click('Delete lab');
    await inDialog('Delete map');
    expect(sent(calls, 'map_delete')).toEqual([{ cmd: 'map_delete', name: 'lab', confirm: true }]);
    expect(useStore.getState().notice?.text).toBe('Deleted the map lab.');
  });
});
