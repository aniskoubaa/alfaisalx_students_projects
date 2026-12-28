import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { triggerEstop } from './state/actions';
import { useRuns } from './state/runs';
import { useStore } from './state/store';
import { connectedStatus, resetStores } from './test/helpers';
import type { Call } from './test/helpers';
import { held, robot, sent } from './test/programsRobot';
import type { Robot } from './test/programsRobot';

beforeEach(() => {
  resetStores();
  window.location.hash = '#/code/files';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

const user = userEvent.setup();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const dialog = () => screen.findByRole('dialog');
const say = async (label: string) => {
  const d = await dialog();
  const tick = within(d).queryByRole('checkbox');
  if (tick) await user.click(tick);
  await user.click(within(d).getByRole('button', { name: label }));
};

const LOCAL = [
  { name: 'a.py', size: 4, sha1: '1' },
  { name: 'b.py', size: 5, sha1: '2' },
];
const REMOTE = [
  { name: 'a.py', size: 4, sha1: '1' },
  { name: 'b.py', size: 5, sha1: '9' },
  { name: 'old.py', size: 6, sha1: '3' },
];

type Sync = (c: Call) => unknown;
const ok: Sync = (c) =>
  c.body.dry_run
    ? {
        ok: true,
        would_transfer: ['b.py'],
        would_delete: c.body.delete ? ['old.py'] : [],
        skipped: 1,
      }
    : { ok: true, uploaded: ['b.py'], deleted: c.body.delete ? ['old.py'] : [], skipped: 1 };

async function open(sync: Sync = ok, r: Robot = {}, localDir = 'C:\\code') {
  const made = robot({
    files: ['a.py', 'b.py', 'old.py'],
    ...r,
    answers: {
      ls: (c) => ({
        ok: true,
        files: c.body.recursive ? REMOTE : [{ name: 'a.py' }, { name: 'b.py' }],
      }),
      ...r.answers,
    },
    paths: {
      '/api/settings': () => ({
        ok: true,
        beginner: false,
        remote_dir: '/home/u/robot_code',
        local_dir: localDir,
        motion_files: [],
      }),
      '/api/local_files': () => ({ ok: true, files: LOCAL }),
      '/api/sync': sync,
    },
  });
  render(<App runtime={false} />);
  act(() => connectedStatus());
  await screen.findByRole('table');
  await screen.findByText('Changed');
  return made;
}
const syncs = (calls: Call[]) => calls.filter((c) => c.path === '/api/sync').map((c) => c.body);
const row = (name: string) =>
  screen.getByRole('row', { name: new RegExp(name.replace('.', '\\.')) });

describe('copying files', () => {
  it('compares the two folders', async () => {
    await open();
    expect(row('a.py')).toHaveTextContent('Same');
    expect(row('b.py')).toHaveTextContent('Changed');
    expect(row('old.py')).toHaveTextContent('Robot only');
  });

  it('claims nothing about the robot without a connection', async () => {
    await open();
    act(() => useStore.getState().dispatch({ ev: 'conn', state: 'disconnected' }));
    expect(row('a.py')).toHaveTextContent('Not compared');
    expect(screen.queryByText('Robot only')).not.toBeInTheDocument();
    expect(button('Upload changes')).toBeDisabled();
  });

  it('previews, then uploads', async () => {
    const { calls } = await open();
    await user.click(button('Preview upload (dry run)'));
    expect(await screen.findByText('Preview, nothing changed')).toBeInTheDocument();
    await user.click(button('Upload changes'));
    expect(await screen.findByText('Done')).toBeInTheDocument();
    expect(syncs(calls).map((b) => [b.direction, b.dry_run, b.delete])).toEqual([
      ['up', true, false],
      ['up', false, false],
    ]);
  });

  it('never shows a failed upload as done', async () => {
    await open(() => ({ ok: false, error: 'upload failed: connection lost' }));
    await user.click(button('Upload changes'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'some files may already have been copied or deleted',
    );
    expect(screen.queryByText('Done')).not.toBeInTheDocument();
  });

  it('lists what will be deleted and deletes only after a yes', async () => {
    const { calls } = await open();
    await user.click(screen.getByRole('checkbox', { name: /also delete files/ }));
    await user.click(button('Upload changes'));
    expect(await dialog()).toHaveTextContent('old.py');
    await say('Cancel');
    expect(syncs(calls).every((b) => b.dry_run)).toBe(true);
    await user.click(button('Upload changes'));
    await say('Delete and upload');
    expect(await screen.findByText('Done')).toBeInTheDocument();
    expect(syncs(calls).at(-1)).toMatchObject({
      dry_run: false,
      delete: true,
      confirm_delete: true,
    });
  });

  it('deletes nothing when the list to delete was empty', async () => {
    const { calls } = await open((c) =>
      c.body.dry_run ? { ok: true, would_delete: [] } : { ok: true, uploaded: [] },
    );
    await user.click(screen.getByRole('checkbox', { name: /also delete files/ }));
    await user.click(button('Upload changes'));
    await say('Upload');
    await waitFor(() => expect(syncs(calls)).toHaveLength(2));
    expect(syncs(calls)[1]).toMatchObject({ delete: false });
    expect(syncs(calls)[1]).not.toHaveProperty('confirm_delete');
  });

  it('asks before downloading over the files here', async () => {
    const { calls } = await open();
    await user.click(button('Download from robot'));
    await say('Cancel');
    expect(syncs(calls)).toHaveLength(0);
    await user.click(button('Download from robot'));
    await say('Download');
    await waitFor(() => expect(syncs(calls)).toHaveLength(1));
    expect(syncs(calls)[0]).toMatchObject({ direction: 'down', delete: false });
  });

  it('uploads and then runs the selected file', async () => {
    const { calls } = await open();
    await user.click(screen.getByRole('radio', { name: 'Select b.py for Sync and run' }));
    await user.click(button('Sync and run selected'));
    await say('Run');
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    expect(sent(calls, 'run')[0]).toMatchObject({ path: 'b.py', confirmed: true });
    expect(syncs(calls)).toHaveLength(1);
  });

  it('does not run after an E-stop during the upload', async () => {
    const up = held({ ok: true, uploaded: ['b.py'] });
    const { calls } = await open(up.answer);
    await user.click(screen.getByRole('radio', { name: 'Select b.py for Sync and run' }));
    await user.click(button('Sync and run selected'));
    await waitFor(() => expect(syncs(calls)).toHaveLength(1));
    await act(() => triggerEstop());
    await act(async () => up.release());
    expect(await screen.findByText(/E-stop was pressed/)).toBeInTheDocument();
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('does not run from a folder that is not the saved one', async () => {
    const { calls } = await open();
    await user.type(screen.getByRole('textbox', { name: 'Folder on the robot' }), '/other');
    await user.click(button('Refresh comparison'));
    await user.click(await screen.findByRole('radio', { name: 'Select b.py for Sync and run' }));
    await user.click(button('Sync and run selected'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Use these folders');
    expect(syncs(calls)).toHaveLength(0);
  });

  it('keeps the warning that a run may have started over a new connection', async () => {
    const { calls } = await open(ok, {
      answers: { run: () => ({ ok: false, error: 'timeout after 20 s waiting for the robot' }) },
    });
    await user.click(screen.getByRole('radio', { name: 'Select b.py for Sync and run' }));
    await user.click(button('Sync and run selected'));
    await say('Run');
    expect(await screen.findByRole('alert')).toHaveTextContent('does not know whether it started');
    const listed = () => sent(calls, 'ls').filter((b) => b.recursive).length;
    const before = listed();
    act(() => {
      useStore.getState().dispatch({ ev: 'conn', state: 'reconnecting', host: 'turtlebot4' });
      useRuns.getState().lost();
      connectedStatus();
    });
    await waitFor(() => expect(listed()).toBeGreaterThan(before));
    expect(screen.getByRole('alert')).toHaveTextContent('does not know whether it started');
  });

  it('forgets the selected file when a folder changes', async () => {
    await open();
    await user.click(screen.getByRole('radio', { name: 'Select b.py for Sync and run' }));
    await user.type(screen.getByRole('textbox', { name: 'Folder on the robot' }), '/x');
    expect(button('Sync and run selected')).toBeDisabled();
  });
});
