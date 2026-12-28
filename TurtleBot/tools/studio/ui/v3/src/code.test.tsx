import { EditorView } from '@codemirror/view';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { triggerEstop } from './state/actions';
import { isDirty, useEditor } from './state/editor';
import { useRuns } from './state/runs';
import { handleEvent } from './state/runtime';
import { useStore } from './state/store';
import { connectedStatus, resetStores } from './test/helpers';
import type { Call } from './test/helpers';
import { held, robot, sent } from './test/programsRobot';
import type { Robot } from './test/programsRobot';

beforeEach(() => {
  resetStores();
  window.location.hash = '#/code/edit';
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

const FILES: Record<string, string> = { 'mine.py': 'print(1)\n', 'other.py': 'print(2)\n' };
const read = (c: Call) => ({
  ok: true,
  text: FILES[String(c.body.path)] ?? 'x\n',
  sha1: 'sha-' + String(c.body.path),
});
const written = () => ({ ok: true, sha1: 'sha-new' });

async function open(r: Robot = {}, file: string | null = 'mine.py') {
  const made = robot({
    files: ['mine.py', 'other.py', 'sensor_report.py', 'shape_spin.py'],
    ...r,
    answers: { read_file: read, write_file: written, ...r.answers },
  });
  const view = render(<App runtime={false} />);
  act(() => connectedStatus());
  await screen.findByRole('list', { name: 'Files on the robot' });
  if (file) {
    await user.click(button(file));
    await screen.findByRole('textbox', { name: `Code of ${file}` });
  }
  return { ...made, ...view };
}

/** Type into the real editor, as CodeMirror hears it. */
function edit(text: string) {
  const el = document.querySelector('.cm-editor') as HTMLElement;
  const view = EditorView.findFromDOM(el);
  if (!view) throw new Error('no editor');
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}
const editorText = () => (document.querySelector('.cm-content') as HTMLElement).textContent;
const reconnect = () =>
  act(() => {
    useStore.getState().dispatch({ ev: 'conn', state: 'reconnecting', host: 'turtlebot4' });
    useRuns.getState().lost();
    connectedStatus();
  });

describe('the code editor', () => {
  it('opens a file, saves it with the sha it was read with, and says so', async () => {
    const { calls } = await open();
    expect(editorText()).toContain('print(1)');
    edit('print(3)\n');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    await user.click(button('Save to robot'));
    expect(await screen.findByText(/^Saved to the robot at /)).toBeInTheDocument();
    expect(sent(calls, 'write_file')).toEqual([
      expect.objectContaining({
        path: 'mine.py',
        dir: '/home/u/robot_code',
        text: 'print(3)\n',
        overwrite: true,
        expect_sha1: 'sha-mine.py',
      }),
    ]);
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  it('asks before writing over a file that changed on the robot; no keeps it unsaved', async () => {
    let conflicts = true;
    const { calls } = await open({
      answers: {
        write_file: (c) =>
          c.body.expect_sha1 && conflicts
            ? { ok: false, error: 'changed on the robot since you opened it' }
            : written(),
      },
    });
    edit('print(3)\n');
    await user.click(button('Save to robot'));
    await say('Cancel');
    expect(await screen.findByText('Not saved')).toBeInTheDocument();
    expect(sent(calls, 'write_file')).toHaveLength(1);
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    await user.click(button('Save to robot'));
    await say('Save anyway');
    await waitFor(() => expect(sent(calls, 'write_file')).toHaveLength(3));
    expect(sent(calls, 'write_file')[2]).not.toHaveProperty('expect_sha1');
    expect(await screen.findByText(/^Saved to the robot at /)).toBeInTheDocument();
    conflicts = false;
  });

  it.each([
    ['the robot has other text', read, 'does not have your text'],
    ['the robot cannot be asked', () => ({ ok: false, error: 'timeout' }), 'does not know whether'],
  ])('never shows an unanswered save as done: %s', async (_name, back, words) => {
    let failing = false;
    await open({
      answers: {
        read_file: (c) => (failing ? back(c) : read(c)),
        write_file: () => ({ ok: false, error: 'timeout after 20 s waiting for the robot' }),
      },
    });
    edit('print(3)\n');
    failing = true;
    await user.click(button('Save to robot'));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.queryByText(/^Saved to the robot/)).not.toBeInTheDocument();
    expect(isDirty(useEditor.getState())).toBe(true);
  });

  it('counts an unanswered save as done only after reading the same text back', async () => {
    let now = 'print(1)\n';
    await open({
      answers: {
        read_file: () => ({ ok: true, text: now, sha1: 'sha-back' }),
        write_file: (c) => {
          now = String(c.body.text);
          return { ok: false, error: 'timeout after 20 s waiting for the robot' };
        },
      },
    });
    edit('print(3)\n');
    await user.click(button('Save to robot'));
    expect(await screen.findByText(/^Saved to the robot at /)).toBeInTheDocument();
    expect(isDirty(useEditor.getState())).toBe(false);
  });

  it('saves and then runs through the checks of every run', async () => {
    const { calls } = await open({}, 'other.py');
    edit('print(3)\n');
    await user.type(
      screen.getByRole('textbox', { name: /Arguments for Save and run/ }),
      '--n "a b"',
    );
    await user.click(button('Save and run'));
    await say('Run');
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    const cmds = calls.map((c) => c.body.cmd).filter((c) => c === 'write_file' || c === 'run');
    expect(cmds).toEqual(['write_file', 'run']);
    expect(sent(calls, 'run')[0]).toMatchObject({
      path: 'other.py',
      args: ['--n', 'a b'],
      motion: true,
      confirmed: true,
    });
    expect(sent(calls, 'trip_state')).not.toHaveLength(0);
    act(() => handleEvent({ ev: 'run_exit', run_id: '20261228T100000Z_prog', code: 0 }));
    expect(screen.getByText('Finished.')).toBeInTheDocument();
  });

  it('runs nothing when the save fails', async () => {
    const { calls } = await open({
      answers: { write_file: () => ({ ok: false, error: 'cannot write: disk full' }) },
    });
    edit('print(3)\n');
    await user.click(button('Save and run'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved: cannot write');
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('runs nothing when the E-stop is pressed while it saves', async () => {
    const save = held({ ok: true, sha1: 's' });
    const { calls } = await open({ answers: { write_file: save.answer } });
    edit('print(3)\n');
    await user.click(button('Save and run'));
    await waitFor(() => expect(sent(calls, 'write_file')).toHaveLength(1));
    await act(() => triggerEstop());
    await act(async () => save.release());
    expect(await screen.findByText(/E-stop was pressed/)).toBeInTheDocument();
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('asks before another file replaces unsaved changes', async () => {
    await open();
    edit('print(3)\n');
    await user.click(button('other.py'));
    await say('Cancel');
    expect(editorText()).toContain('print(3)');
    await user.click(button('other.py'));
    await say('Discard changes');
    expect(await screen.findByRole('textbox', { name: 'Code of other.py' })).toBeInTheDocument();
    expect(editorText()).toContain('print(2)');
  });

  it('asks before reverting', async () => {
    await open();
    edit('print(3)\n');
    await user.click(button('Revert'));
    await say('Revert');
    await waitFor(() => expect(editorText()).toContain('print(1)'));
  });

  it('asks when the screen is left with unsaved changes, and keeps the text either way', async () => {
    await open();
    edit('print(3)\n');
    await user.click(screen.getByRole('link', { name: 'Drive' }));
    expect(await dialog()).toHaveTextContent('Your changes in mine.py');
    await say('Cancel');
    await waitFor(() => expect(window.location.hash).toBe('#/code/edit'));
    expect(screen.getByRole('textbox', { name: 'Code of mine.py' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Programs' }));
    await say('Leave');
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Code of mine.py' })).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole('link', { name: 'Code' }));
    await screen.findByRole('textbox', { name: 'Code of mine.py' });
    expect(editorText()).toContain('print(3)');
  });

  it('has the browser ask before the window closes, only with unsaved changes', async () => {
    await open();
    const closing = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(closing()).toBe(false);
    edit('print(3)\n');
    expect(closing()).toBe(true);
  });

  it('writes over an existing file only when Replace is ticked', async () => {
    const { calls } = await open({}, null);
    await user.click(button('New program'));
    const name = screen.getByRole('textbox', { name: 'File name' });
    await user.clear(name);
    await user.type(name, 'other.py');
    expect(button('Create program')).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /Replace it/ }));
    await user.click(button('Create program'));
    await waitFor(() => expect(sent(calls, 'write_file')).toHaveLength(1));
    expect(sent(calls, 'write_file')[0]).toMatchObject({ path: 'other.py', overwrite: true });
  });

  it('does not write over a file the list did not know of', async () => {
    const { calls } = await open(
      { answers: { write_file: () => ({ ok: false, error: 'file exists (set overwrite)' }) } },
      null,
    );
    await user.click(button('New program'));
    await user.click(button('Create program'));
    expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
    expect(sent(calls, 'write_file')[0]).toMatchObject({ overwrite: false });
  });

  it('reads an unchanged file again after a new connection', async () => {
    const { calls } = await open();
    reconnect();
    await waitFor(() => expect(sent(calls, 'read_file')).toHaveLength(2));
    expect(screen.queryByText(/earlier connection/)).not.toBeInTheDocument();
  });

  it('keeps unsaved text after a new connection and says it is from the earlier one', async () => {
    const { calls } = await open();
    edit('print(3)\n');
    reconnect();
    expect(await screen.findByText(/read over an earlier connection/)).toBeInTheDocument();
    expect(sent(calls, 'read_file')).toHaveLength(1);
    expect(editorText()).toContain('print(3)');
  });

  it('gives a program that needs arguments a safe example first', async () => {
    const { calls } = await open({}, null);
    await user.click(button('Run sensor_report.py'));
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
  });

  it('shows the ssh config block before it is added for VS Code', async () => {
    const { calls } = await open(
      {
        paths: {
          '/api/open_vscode': (c) =>
            c.body.confirm_write_ssh_config
              ? { ok: true }
              : { ok: false, needs_confirm: true, preview: 'Host turtlebot-studio' },
        },
      },
      null,
    );
    await user.click(button('Open in VS Code'));
    expect(await dialog()).toHaveTextContent('Host turtlebot-studio');
    await say('Cancel');
    const asked = () => calls.filter((c) => c.path === '/api/open_vscode');
    expect(asked()).toHaveLength(1);
    await user.click(button('Open in VS Code'));
    await say('Add and open');
    await waitFor(() => expect(asked()).toHaveLength(3));
    expect(asked()[2]?.body).toEqual({ confirm_write_ssh_config: true });
  });

  it('keeps the warning that a run may have started when the file is read again', async () => {
    const { calls } = await open(
      {
        answers: {
          run: () => ({ ok: false, error: 'timeout after 20 s waiting for the robot' }),
        },
      },
      'other.py',
    );
    await user.click(button('Run other.py'));
    await say('Run');
    expect(await screen.findByRole('alert')).toHaveTextContent('does not know whether it started');
    reconnect();
    await waitFor(() => expect(sent(calls, 'read_file')).toHaveLength(2));
    await screen.findByText('Opened from the robot');
    expect(screen.getByRole('alert')).toHaveTextContent('does not know whether it started');
  });
});
