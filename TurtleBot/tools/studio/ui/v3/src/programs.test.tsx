import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { triggerEstop } from './state/actions';
import { usePrefs } from './state/prefs';
import { refreshRuns, runProgram } from './state/programs';
import { handleEvent, startRuntime } from './state/runtime';
import { connectedStatus, installApi, resetStores } from './test/helpers';
import { held, robot, RUN_ID, sent } from './test/programsRobot';
import type { Robot } from './test/programsRobot';

beforeEach(() => {
  resetStores();
  window.location.hash = '#/code';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => vi.unstubAllGlobals());

const user = userEvent.setup();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const exit = (code: number | null, id = RUN_ID) =>
  act(() => handleEvent({ ev: 'run_exit', run_id: id, code }));
const output = (...lines: string[]) =>
  act(() => handleEvent({ ev: 'run_output', run_id: RUN_ID, lines }));
const dialog = () => screen.findByRole('dialog');
const noDialog = () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

async function open(r: Robot = {}, status: Record<string, unknown> = {}) {
  const made = robot(r);
  render(<App runtime={false} />);
  act(() => connectedStatus(status));
  await screen.findByRole('list', { name: 'Programs on the robot' });
  return made;
}

const pick = (file: string) => user.click(button(new RegExp(file.replace('.', '\\.') + ',')));

async function yes(label = 'Run') {
  const d = await dialog();
  const tick = within(d).queryByRole('checkbox');
  if (tick) await user.click(tick);
  await user.click(within(d).getByRole('button', { name: label }));
}

describe('Programs and code', () => {
  it('lists the robot files without the shared code, and builds the form from the list', async () => {
    await open();
    expect(screen.queryByRole('button', { name: /motion_common\.py,/ })).not.toBeInTheDocument();
    await pick('shape_spin.py');
    expect(screen.getByRole('textbox', { name: 'Speed (m/s)' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Do not use the lidar/ })).toBeInTheDocument();
    expect(screen.queryByText('--yes')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /yes/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Extra arguments/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Code' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Files' })).toBeInTheDocument();
  });

  it('runs a program that does not move with no question', async () => {
    const { calls } = await open();
    await pick('sensor_report.py');
    await user.type(screen.getByRole('textbox', { name: 'Seconds (s)' }), '5');
    await user.click(button('Run'));
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    noDialog();
    expect(sent(calls, 'run')[0]).toMatchObject({
      path: 'sensor_report.py',
      args: ['--seconds', '5'],
      motion: false,
      confirmed: false,
    });
    output('msgs 10');
    exit(0);
    expect(screen.getByText('Finished.')).toBeInTheDocument();
    expect(screen.getByLabelText('Full output of sensor_report.py')).toHaveTextContent('msgs 10');
  });

  it('asks before a moving run, adds --yes, and puts the focus where Space stops', async () => {
    const { calls } = await open();
    await pick('shape_spin.py');
    await user.type(screen.getByRole('textbox', { name: 'Speed (m/s)' }), '0.1');
    await user.click(button('Run'));
    const d = await dialog();
    expect(d).toHaveTextContent('The robot will move');
    expect(d).not.toHaveTextContent('--yes');
    expect(within(d).getByRole('button', { name: 'Run' })).toBeDisabled();
    await yes();
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    expect(sent(calls, 'run')[0]).toMatchObject({
      args: ['--speed', '0.1', '--yes'],
      motion: true,
      confirmed: true,
    });
    const panel = screen.getByRole('region', { name: 'Run of shape_spin.py' });
    await waitFor(() => expect(document.activeElement).toBe(panel));
    await user.keyboard(' ');
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/estop')).toHaveLength(1));
    exit(-2);
    expect(screen.getByText('Stopped: you asked it to stop.')).toBeInTheDocument();
  });

  it('offers a dry run that asks too, without --yes', async () => {
    const { calls } = await open();
    await pick('shape_spin.py');
    await user.click(button('Dry run first'));
    expect(await dialog()).toHaveTextContent('the robot should not move');
    await yes('Dry run');
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    expect(sent(calls, 'run')[0]).toMatchObject({
      args: ['--dry-run'],
      motion: true,
      confirmed: true,
    });
  });

  it('has no dry run for a program that lists none', async () => {
    await open();
    await pick('drive_test.py');
    expect(screen.queryByRole('button', { name: 'Dry run first' })).not.toBeInTheDocument();
  });

  it('warns when the lidar is turned off', async () => {
    await open();
    await pick('shape_spin.py');
    await user.click(screen.getByRole('checkbox', { name: /Do not use the lidar/ }));
    await user.click(button('Run'));
    expect(await dialog()).toHaveTextContent('No obstacle stop');
  });

  it('gives a file of your own a box with one argument per line, and asks as if it moved', async () => {
    const { calls } = await open({ files: ['mystery.py'] });
    await pick('mystery.py');
    await user.type(screen.getByRole('textbox', { name: /Extra arguments/ }), '--name{Enter}a b');
    await user.click(button('Run'));
    expect(await dialog()).toHaveTextContent('treated as moving');
    await yes();
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    expect(sent(calls, 'run')[0]).toMatchObject({ args: ['--name', 'a b'], motion: true });
  });

  it('does not let --yes be typed in', async () => {
    const { calls } = await open({ files: ['mystery.py'] });
    await pick('mystery.py');
    await user.type(screen.getByRole('textbox', { name: /Extra arguments/ }), '--yes');
    await user.click(button('Run'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Leave --yes out');
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('shows one sentence for a failure, with the output underneath', async () => {
    await open();
    await pick('sensor_report.py');
    await user.click(button('Run'));
    await screen.findByText('Running.');
    output('NO MESSAGES on any topic. Is the robot on?');
    exit(2);
    expect(screen.getByText(/No messages arrived from the robot/)).toBeInTheDocument();
    expect(screen.getByLabelText('Full output of sensor_report.py')).toHaveTextContent(
      'NO MESSAGES',
    );
  });

  it('says it may have started when no answer came, and "not started" for a refusal', async () => {
    let error = 'timeout after 30 s waiting for the robot';
    await open({ answers: { run: () => ({ ok: false, error }) } });
    await pick('sensor_report.py');
    await user.click(button('Run'));
    expect(await screen.findByRole('alert')).toHaveTextContent('does not know whether it started');
    error = 'file not found in /x: sensor_report.py';
    await user.click(button('Run'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Not started'));
  });

  it('stops one program or all of them', async () => {
    const { calls } = await open();
    await pick('sensor_report.py');
    await user.click(button('Run'));
    await screen.findByText('Running.');
    await user.click(button('Stop sensor_report.py'));
    expect(sent(calls, 'stop')[0]).toMatchObject({ run_id: RUN_ID });
    await user.click(button('Stop all programs'));
    expect(sent(calls, 'stop')[1]).toMatchObject({ run_id: 'all' });
  });

  it('shows what was already running after a reload, and nothing over a new connection', async () => {
    const running = { run_id: 'old', name: 'shape_spin.py', alive: true, motion: true };
    await open({ answers: { runs: () => ({ ok: true, runs: [running] }) } });
    await act(() => refreshRuns());
    const list = screen.getByRole('list', { name: 'Running now' });
    expect(within(list).getByRole('button', { name: 'Stop shape_spin.py now' })).toBeEnabled();
    act(() => handleEvent({ ev: 'conn', state: 'reconnecting', attempt: 1, next_in: 1 }));
    expect(screen.queryByRole('list', { name: 'Running now' })).not.toBeInTheDocument();
  });

  it('asks the robot for its runs when a connection is made', async () => {
    class FakeSource {
      static last: FakeSource;
      onopen: (() => void) | null = null;
      onmessage: ((m: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        FakeSource.last = this;
      }
      close() {}
    }
    vi.stubGlobal('EventSource', FakeSource);
    const { calls } = robot();
    const stop = startRuntime();
    FakeSource.last.onopen?.();
    FakeSource.last.onmessage?.({
      data: JSON.stringify({ ev: 'conn', state: 'connected', host: 'turtlebot4' }),
    });
    await waitFor(() => expect(sent(calls, 'runs')).toHaveLength(1));
    stop();
  });
});

const spin = () => runProgram({ name: 'shape_spin.py', args: [], dryRun: false });
/** Start a moving run without the screen, up to its question. */
async function asked(r: Robot = {}, status: Record<string, unknown> = {}) {
  window.location.hash = '#/robot';
  const made = robot(r);
  render(<App runtime={false} />);
  act(() => connectedStatus(status));
  let done: ReturnType<typeof runProgram> = spin();
  return { ...made, done: () => done, again: () => (done = spin()) };
}

describe('the checks before a program is sent', () => {
  const refused = async (done: () => ReturnType<typeof runProgram>, words: RegExp) => {
    let out: Awaited<ReturnType<typeof runProgram>> | undefined;
    await act(async () => {
      out = await done();
    });
    expect(out).toMatchObject({ ok: false, error: expect.stringMatching(words) });
  };

  it('starts one program for two quick clicks', async () => {
    const { calls } = robot();
    act(() => connectedStatus());
    const quiet = { name: 'sensor_report.py', args: [], dryRun: false };
    const [a, b] = await Promise.all([runProgram(quiet), runProgram(quiet)]);
    expect([a.ok, b.ok]).toEqual([true, false]);
    expect(sent(calls, 'run')).toHaveLength(1);
  });

  it('gives up when the E-stop is pressed before the question opens', async () => {
    const wait = held({ ok: true, programs: [] });
    const { calls, done } = await asked({ answers: { describe: wait.answer } });
    await act(() => triggerEstop());
    wait.release();
    await refused(done, /E-stop was pressed/);
    expect(screen.queryByRole('dialog', { name: /Run shape_spin/ })).not.toBeInTheDocument();
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('gives up when the E-stop is pressed with the question open', async () => {
    const { calls, done } = await asked();
    await dialog();
    await act(() => triggerEstop());
    await refused(done, /E-stop was pressed/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('gives up when the E-stop is pressed while the robot is asked what runs', async () => {
    const wait = held({ ok: true, mission: 'stopped', pending: false });
    const { calls, done } = await asked({ answers: { trip_state: wait.answer } });
    await yes();
    await act(() => triggerEstop());
    wait.release();
    await refused(done, /E-stop was pressed/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('stops what it started when the E-stop is pressed while the request is on its way', async () => {
    const wait = held({ ok: true, run_id: RUN_ID });
    const { calls, done } = await asked({ answers: { run: wait.answer } });
    await yes();
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    await act(() => triggerEstop());
    wait.release();
    await act(async () => void (await done()));
    expect(sent(calls, 'stop')[0]).toMatchObject({ run_id: RUN_ID });
  });

  it('refuses while the E-stop is on', async () => {
    window.location.hash = '#/robot';
    const { calls } = robot();
    act(() => connectedStatus({ estop: { on: true } }));
    await refused(spin, /E-stop is on/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('refuses while another moving program runs', async () => {
    const running = { run_id: 'o', name: 'wall_approach.py', alive: true, motion: true };
    const { calls, done } = await asked({
      answers: { runs: () => ({ ok: true, runs: [running] }) },
    });
    await yes();
    await refused(done, /wall_approach\.py is still running/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('refuses while a delivery trip runs or starts', async () => {
    const { calls, done } = await asked({
      answers: { trip_state: () => ({ ok: true, mission: 'running', pending: false }) },
    });
    await yes();
    await refused(done, /delivery trip is running/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('refuses when it cannot tell whether a trip runs', async () => {
    const { calls, done } = await asked({
      answers: { trip_state: () => ({ ok: false, error: 'no answer' }) },
    });
    await yes();
    await refused(done, /cannot tell/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('refuses when the connection changed under the question', async () => {
    const { calls, done } = await asked();
    await dialog();
    act(() => handleEvent({ ev: 'conn', state: 'reconnecting', attempt: 1, next_in: 1 }));
    act(() => connectedStatus());
    await yes();
    await refused(done, /connection changed/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('beginner mode: nothing that moves unless the robot is known to be off the dock', async () => {
    window.location.hash = '#/robot';
    const { calls } = robot({ beginner: true });
    act(() => connectedStatus({ dock: { is_docked: true } }));
    await refused(spin, /on the dock/);
    act(() => connectedStatus({ dock: {} }));
    await refused(spin, /does not know whether the robot is on the dock/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('beginner mode: the dock is checked again after the question', async () => {
    const { calls, done } = await asked({ beginner: true });
    await dialog();
    act(() => connectedStatus({ dock: {} }));
    await yes();
    await refused(done, /does not know whether the robot is on the dock/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });

  it('beginner mode: no advanced program, no own moving file, no --no-lidar, however asked', async () => {
    robot({ beginner: true });
    act(() => connectedStatus());
    const ask =
      (name: string, args: string[] = []) =>
      () =>
        runProgram({ name, args, dryRun: false });
    await refused(ask('drive_test.py'), /does not run this program/);
    await refused(ask('mine_moves.py'), /does not run this program/);
    await refused(ask('shape_spin.py', ['--no-lidar']), /lidar/);
    await refused(ask('shape_spin.py', ['--speed', '0.3']), /0\.15/);
  });

  it('outside beginner mode, refuses a real run on the dock of a program that needs it off', async () => {
    robot();
    act(() => connectedStatus({ dock: { is_docked: true } }));
    await refused(spin, /Undock it first/);
  });

  it('sends nothing without the settings', async () => {
    const { calls } = installApi((c) =>
      c.path === '/api/settings' ? { ok: false, error: 'gone' } : { ok: true },
    );
    act(() => connectedStatus());
    await refused(spin, /could not read its settings/);
    expect(sent(calls, 'run')).toHaveLength(0);
  });
});

describe('beginner mode on the screen', () => {
  it('hides advanced programs and own moving files, with a count, and says what it does not cover', async () => {
    await open({ beginner: true });
    const list = screen.getByRole('list', { name: 'Programs on the robot' });
    expect(within(list).queryByRole('button', { name: /drive_test\.py,/ })).not.toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /mine_moves\.py,/ })).not.toBeInTheDocument();
    expect(within(list).getByRole('button', { name: /mine\.py,/ })).toBeInTheDocument();
    // drive_test.py and motion_shapes.py; mine_moves.py and more_shapes.py (not in this list).
    expect(screen.getByTestId('hidden-count')).toHaveTextContent('2 advanced program(s), and 2');
    expect(screen.getByText(/does not follow beginner mode/)).toBeInTheDocument();
    await pick('shape_spin.py');
    expect(screen.queryByRole('checkbox', { name: /lidar/ })).not.toBeInTheDocument();
    expect(screen.getByText(/0\.03 to 0\.15/)).toBeInTheDocument();
  });
});

describe('Learn', () => {
  async function learn(r: Robot = {}, status: Record<string, unknown> = {}) {
    window.location.hash = '#/learn';
    const made = robot(r);
    render(<App runtime={false} />);
    if (status !== null) act(() => connectedStatus(status));
    await screen.findByRole('region', { name: 'Run of shape_spin.py' }).catch(() => null);
    return made;
  }
  const step = (title: string) => screen.getByRole('region', { name: title });
  const ticked = (title: string) => within(step(title)).queryByText('Done') !== null;

  it('ticks nothing but what the robot shows', async () => {
    window.location.hash = '#/learn';
    robot();
    render(<App runtime={false} />);
    for (const t of ['1. Connect', '2. Read the sensors', '4. First spin']) {
      expect(ticked(t)).toBe(false);
    }
    expect(within(step('3. Undock')).getByText('Unknown')).toBeInTheDocument();
    expect(button('Undock')).toBeDisabled();
    act(() => connectedStatus({ dock: { is_docked: true } }));
    expect(ticked('1. Connect')).toBe(true);
    expect(ticked('3. Undock')).toBe(false);
  });

  it('ticks the sensors step on a successful end, not on the click', async () => {
    const { calls } = await learn({}, { dock: { is_docked: true } });
    const sensors = step('2. Read the sensors');
    expect(sensors).toHaveTextContent('lidar is off on the dock');
    await user.click(await within(sensors).findByRole('button', { name: 'Run' }));
    await waitFor(() => expect(sent(calls, 'run')).toHaveLength(1));
    expect(ticked('2. Read the sensors')).toBe(false);
    exit(0);
    expect(ticked('2. Read the sensors')).toBe(true);
  });

  it('never ticks the spin for a dry run, and does for a real one', async () => {
    let n = 0;
    await learn({ answers: { run: () => ({ ok: true, run_id: 'spin' + ++n }) } });
    const spinStep = step('4. First spin');
    await user.click(await within(spinStep).findByRole('button', { name: 'Dry run first' }));
    await yes('Dry run');
    await within(spinStep).findByText('Running (dry run).');
    exit(0, 'spin1');
    expect(ticked('4. First spin')).toBe(false);
    await user.click(within(spinStep).getByRole('button', { name: 'Run' }));
    await yes();
    await within(spinStep).findByText('Running.');
    exit(0, 'spin2');
    expect(ticked('4. First spin')).toBe(true);
  });

  it('says plainly which files are not on the robot', async () => {
    await learn({ files: ['sensor_report.py'] });
    const spinStep = step('4. First spin');
    await waitFor(() => expect(spinStep).toHaveTextContent('shape_spin.py, motion_shapes.py'));
    expect(spinStep).toHaveTextContent('not on the robot');
    expect(within(spinStep).queryByRole('button', { name: 'Run' })).not.toBeInTheDocument();
  });

  it('undocks only after a confirmation, and ticks from the dock state', async () => {
    const { calls } = await learn({}, { dock: { is_docked: true } });
    await user.click(button('Undock'));
    expect(sent(calls, 'undock')).toHaveLength(0);
    await yes('Undock');
    await waitFor(() =>
      expect(sent(calls, 'undock')).toEqual([{ cmd: 'undock', confirmed: true }]),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Undocking' })),
    );
    expect(ticked('3. Undock')).toBe(false);
    act(() => connectedStatus({ dock: { is_docked: false } }));
    expect(ticked('3. Undock')).toBe(true);
  });

  it('switches beginner mode and saves it in Studio', async () => {
    const { calls } = await learn();
    const box = screen.getByRole('switch', { name: 'Beginner mode' });
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).not.toBeChecked();
    await user.click(box);
    await waitFor(() => expect(usePrefs.getState().beginner).toBe(true));
    expect(calls.find((c) => c.path === '/api/settings' && c.method === 'POST')?.body).toEqual({
      beginner: true,
    });
    await user.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
  });
});
