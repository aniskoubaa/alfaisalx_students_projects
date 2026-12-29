/**
 * The setup wizard: six steps to the first connection. The step rules are the current
 * interface's (src/lib/wizard). Studio never sees the robot password: step 5 opens a terminal
 * window. A result belongs to one robot address, and another address starts over.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import { setupApi } from '../../../src/api/setup';
import type { SetupKeyAnswer } from '../../../src/api/setup-types';
import {
  initialWizard,
  resetFrom,
  stepEnabled,
  validWizardHost,
  wizardReducer,
} from '../../../src/lib/wizard';
import type { StepId, StepState, WizardAction, WizardState } from '../../../src/lib/wizard';
import { connect, findRobot, loadSettings, searchNetwork } from './actions';
import { applySettings, usePrefs } from './prefs';
import { useStore } from './store';

interface State {
  open: boolean;
  /** Counts openings, so that an answer to an earlier one is dropped. */
  gen: number;
  w: WizardState;
}

export const useSetup = create<State>()(() => ({ open: false, gen: 0, w: initialWizard() }));

const wiz = () => useSetup.getState().w;
const change = (f: (w: WizardState) => WizardState) => useSetup.setState((s) => ({ w: f(s.w) }));

/** Login steps also need the robot's identity to have been checked for this address. */
export const enabled = (w: WizardState, n: StepId): boolean =>
  stepEnabled(w, n) && (n < 5 || w.st[3] === 'ok');

/** Results made for another address are not shown as done. */
function forAddress(w: WizardState): WizardState {
  if (w.hostUsed === null) return w;
  if (w.host.trim() === w.hostUsed) return { ...w, st: { ...w.st, 2: 'ok' } };
  const r = resetFrom(w);
  return {
    ...r,
    hostUsed: null,
    st: { ...r.st, 2: 'idle', 5: 'idle' },
    msg: { ...r.msg, 2: '', 5: '' },
  };
}

interface Tools {
  apply: (a: WizardAction) => void;
  mark: (n: StepId, state: StepState, msg: string) => void;
}

/** One step at a time; an answer that comes after the wizard was closed changes nothing. */
async function step(n: StepId, job: (t: Tools) => Promise<void>): Promise<void> {
  if (wiz().busy) return;
  const { gen } = useSetup.getState();
  const current = () => useSetup.getState().gen === gen;
  const apply = (a: WizardAction) => {
    if (current()) change((w) => wizardReducer(w, a));
  };
  const mark = (at: StepId, state: StepState, msg: string) => {
    if (current())
      change((w) => ({ ...w, st: { ...w.st, [at]: state }, msg: { ...w.msg, [at]: msg } }));
  };
  apply({ type: 'begin', n });
  try {
    await job({ apply, mark });
  } finally {
    apply({ type: 'end' });
  }
}

export const setSure = (sure: boolean): void => change((w) => ({ ...w, sure }));
export const setLabel = (label: string): void => change((w) => ({ ...w, label }));
export function setHost(host: string): void {
  if (!wiz().busy) change((w) => forAddress({ ...w, host }));
}

export const checkSsh = (): Promise<void> =>
  step(1, async ({ apply }) => apply({ type: 'check_done', result: await setupApi.setupStatus() }));

export const discoverRobot = (): Promise<void> =>
  step(2, async ({ apply, mark }) => {
    await findRobot();
    const { requestError, candidates } = useStore.getState();
    if (requestError) return mark(2, 'bad', `Looking for the robot failed: ${requestError}`);
    const best = candidates.find((c) => c.reachable)?.host ?? null;
    apply({ type: 'discover_done', best });
    change(forAddress);
    if (!best) {
      mark(2, wiz().st[2], 'No robot answered. Type its address, or search the whole network.');
    }
  });

export const searchForRobot = (): Promise<void> =>
  step(2, async ({ apply, mark }) => {
    if (useStore.getState().search) return mark(2, 'idle', 'A search is already running.');
    await searchNetwork();
    const { requestError, candidates } = useStore.getState();
    if (requestError) return mark(2, 'bad', `The search failed: ${requestError}`);
    const mine = candidates.find((c) => c.identity === 'confirmed')?.host ?? null;
    apply({ type: 'deep_done', mine });
    change(forAddress);
    if (!mine) {
      mark(2, wiz().st[2], 'The search did not recognise your robot. Pick or type an address.');
    }
  });

/** Use the address in the box. Step 5 logs in there, so Studio must have saved it first. */
export async function applyAddress(): Promise<void> {
  const host = wiz().host.trim();
  if (!validWizardHost(host)) {
    change((w) => wizardReducer(w, { type: 'use_addr' }));
    return;
  }
  await step(2, async ({ apply, mark }) => {
    const r = await api().saveSettings({ last_host: host });
    if (!r.ok) return mark(2, 'bad', `Studio could not save this address: ${r.error}`);
    applySettings(r.settings);
    apply({ type: 'use_addr' });
  });
}

export const checkIdentity = (): Promise<void> =>
  step(3, async ({ apply }) =>
    apply({ type: 'scan_done', result: await setupApi.scanHostKey(wiz().hostUsed ?? '') }),
  );

export async function trustRobot(): Promise<void> {
  const { scan, sure, label } = wiz();
  if (!scan || !sure) return;
  await step(3, async ({ apply }) => {
    const name = label.trim() || 'My robot';
    const r = await setupApi.trustHostKey(scan.key, name);
    apply({ type: 'trust_done', ok: r.ok, error: r.ok ? undefined : r.error, label: name });
    if (r.ok) void loadSettings();
  });
}

export const makeKey = (): Promise<void> =>
  step(4, async ({ apply }) => apply({ type: 'mkkey_done', result: await setupApi.createKey() }));

export const openKeyTerminal = (): Promise<void> =>
  step(5, async ({ apply }) => {
    // use_host: log in to this address, not to the robot Studio connected to last.
    const host = wiz().hostUsed ?? '';
    const r = await api().post<SetupKeyAnswer>('/api/setup_key', { host, use_host: true });
    apply({ type: 'term_done', result: r });
  });

const NOT_SAVED = 'Studio could not save that setup is done, so it opens again next time';

export const testLogin = (): Promise<void> =>
  step(6, async ({ apply, mark }) => {
    const r = await setupApi.testLogin(wiz().hostUsed ?? '');
    apply({ type: 'test_done', result: r });
    if (!r.ok) return;
    const saved = await api().saveSettings({ setup_done: true });
    if (saved.ok) applySettings(saved.settings);
    else mark(6, 'ok', `The login works. ${NOT_SAVED}: ${saved.error}`);
  });

export function openSetup(): void {
  const s = useSetup.getState();
  if (s.open) return;
  const host = usePrefs.getState().settings.last_host ?? '';
  useSetup.setState({ open: true, gen: s.gen + 1, w: initialWizard(host) });
  void checkSsh();
}

export function closeSetup(): void {
  useSetup.setState((s) => ({ open: false, gen: s.gen + 1, w: initialWizard() }));
}

/** Connect to the address that passed the test. The connection screen says how it went. */
export async function connectFromSetup(): Promise<void> {
  const { busy, hostUsed } = wiz();
  if (busy || !hostUsed) return;
  change((w) => ({ ...w, busy: true }));
  const ok = await connect(hostUsed);
  change((w) => ({ ...w, busy: false }));
  window.location.hash = '#/robot';
  if (ok) closeSetup();
}

/** "Skip setup": remember that, so the wizard does not open by itself again. */
export async function skipSetup(): Promise<void> {
  const r = await api().saveSettings({ setup_done: true });
  const { notify } = useStore.getState();
  if (r.ok) {
    applySettings(r.settings);
    notify('info', 'Setup skipped. You can open it again under Robot, Setup.');
  } else notify('bad', `${NOT_SAVED}: ${r.error}`);
  closeSetup();
  window.location.hash = '#/robot';
}
