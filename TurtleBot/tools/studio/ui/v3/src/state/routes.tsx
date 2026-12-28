/**
 * Maps and routes: the drawing, the plan made from it and the robot's lists. It lives outside the
 * panel, so that a plan that takes minutes is not lost when another task is opened.
 */
import { create } from 'zustand';
import { api } from '../../../src/api';
import type {
  ApiFailure,
  MapEntry,
  RoutePlanAnswer,
  RouteRehearseAnswer,
  RoutesList,
} from '../../../src/api';
import { buildPayload, emptyDraft, emptyDrawing, fixed, noHistory } from '../logic/routeDraft';
import { bearing, hasDrawing, outOfDate, point, remember, snapshotOf } from '../logic/routeDraft';
import { undo } from '../logic/routeDraft';
import { MAX_LINES, MAX_POINTS, MAX_ZONES } from '../logic/routeDraft';
import type { Draft, Drawing, History } from '../logic/routeDraft';
import { explainFailure, tripOf } from '../logic/routeWords';
import type { Job, TripState } from '../logic/routeWords';
import { decodePicture } from '../map/store';
import type { Picture } from '../map/store';
import type { Point } from '../map/math';
import { confirm } from './dialogs';
import { useStore } from './store';

/* Studio itself gives the robot 300, 90 and 45 s; wait a little longer to get its answer. */
export const PLAN_TIMEOUT_MS = 320_000;
export const REHEARSE_TIMEOUT_MS = 100_000;
export const SAVE_TIMEOUT_MS = 60_000;
const SHORT = { timeoutMs: 20_000 };
/** The largest side of the saved map's picture; the robot samples bigger maps down to it. */
const PREVIEW_PX = 1024;

export type Step = 'map' | 'dock' | 'out' | 'back' | 'areas' | 'plan';
export type ClickMode = 'position' | 'facing' | 'line' | 'zone';

export interface Plan {
  /** The name it was planned under: rehearse, save and discard use this one. */
  name: string;
  /** What it was made from, to see whether the drawing changed since. */
  snapshot: string;
  answer: RoutePlanAnswer;
  rehearsal: RouteRehearseAnswer['rehearsal'] | null;
}

export interface Message {
  tone: 'ok' | 'bad';
  text: string;
}

interface Data {
  draft: Draft;
  history: History;
  step: Step;
  clickMode: ClickMode;
  lineStart: Point | null;
  maps: MapEntry[] | null;
  mapsError: string | null;
  /** The picture of the chosen map; key changes when the map file changes. */
  saved: { key: string; picture: Picture } | null;
  pictureError: string | null;
  routes: RoutesList | null;
  routesError: string | null;
  trip: TripState | null;
  plan: Plan | null;
  busy: { job: Job; since: number } | null;
  message: Message | null;
  savedName: string | null;
}

interface State extends Data {
  /** Change the drawing. Edits with the same key are undone in one step. */
  draw(change: (d: Drawing) => Partial<Drawing>, key?: string): void;
  endTyping(): void;
  undo(): void;
  setName(name: string): void;
  setStep(step: Step): void;
  setClickMode(mode: ClickMode): void;
  mapClick(p: Point): void;
  reset(): void;
}

const data = (): Data => ({
  draft: emptyDraft(),
  history: noHistory(),
  step: 'map',
  clickMode: 'position',
  lineStart: null,
  maps: null,
  mapsError: null,
  saved: null,
  pictureError: null,
  routes: null,
  routesError: null,
  trip: null,
  plan: null,
  busy: null,
  message: null,
  savedName: null,
});

/** Raised by reset(), so that answers to earlier requests are dropped. */
let generation = 0;
let picturing = '';

const closePicture = (saved: Data['saved']) => {
  const source = saved?.picture.source as { close?: () => void } | undefined;
  source?.close?.();
};

export const useRouteStore = create<State>()((set, get) => ({
  ...data(),
  draw: (change, key) => {
    const { draft, history } = get();
    set({
      history: remember(history, draft, key ?? null),
      draft: { ...draft, ...change(draft) },
      savedName: null,
    });
  },
  endTyping: () => set({ history: { ...get().history, key: null } }),
  undo: () => {
    const r = undo(get().history, get().draft);
    set({ history: r.history, draft: r.draft, lineStart: null });
  },
  setName: (name) => set({ draft: { ...get().draft, name }, savedName: null, message: null }),
  setStep: (step) => {
    const mode: ClickMode = step === 'areas' ? 'line' : 'position';
    set({ step, clickMode: mode, lineStart: null });
  },
  setClickMode: (clickMode) => set({ clickMode, lineStart: null }),
  mapClick: (p) => {
    const s = get();
    const at = { x: fixed(p.x), y: fixed(p.y) };
    if (s.step === 'dock') {
      const dock = point(s.draft.dock);
      if (s.clickMode === 'facing' && dock) {
        s.draw((d) => ({ dock: { ...d.dock, yaw: String(bearing(dock, p)) } }));
      } else {
        s.draw((d) => ({ dock: { ...d.dock, ...at } }));
        if (!s.draft.dock.yaw) set({ clickMode: 'facing' });
      }
    } else if (s.step === 'out') {
      if (s.draft.out.length < MAX_POINTS) s.draw((d) => ({ out: [...d.out, at] }));
    } else if (s.step === 'back') {
      if (s.draft.back.length < MAX_POINTS) s.draw((d) => ({ back: [...d.back, at] }));
    } else if (s.step === 'areas' && s.clickMode === 'zone') {
      if (s.draft.zones.length < MAX_ZONES) {
        s.draw((d) => ({ zones: [...d.zones, { ...at, radius: '1', speed: '50' }] }));
      }
    } else if (s.step === 'areas') {
      if (s.draft.lines.length >= MAX_LINES) return;
      const from = s.lineStart;
      if (!from) {
        set({ lineStart: p });
        return;
      }
      set({ lineStart: null });
      s.draw((d) => ({
        lines: [...d.lines, { x1: fixed(from.x), y1: fixed(from.y), x2: at.x, y2: at.y }],
      }));
    }
  },
  reset: () => {
    generation++;
    picturing = '';
    closePicture(get().saved);
    set(data());
  },
}));

const get = () => useRouteStore.getState();
const set = useRouteStore.setState;

export const isConnected = (): boolean => {
  const s = useStore.getState();
  return s.sse.state === 'open' && s.conn?.state === 'connected';
};

/* ---------- reading the robot ---------- */

export async function loadMaps(): Promise<void> {
  const gen = generation;
  const r = await api().bridge('maps_list', {}, SHORT);
  if (gen !== generation) return;
  if (!r.ok) {
    set({ mapsError: explainFailure('read', r) });
    return;
  }
  set({ maps: r.maps, mapsError: null });
  const chosen = get().draft.mapName;
  if (!chosen) return;
  const entry = r.maps.find((m) => m.name === chosen);
  if (entry) await loadPicture(entry);
  else {
    // Another robot, or the map is gone: the points mean nothing without it.
    closePicture(get().saved);
    picturing = '';
    set({
      draft: { ...get().draft, ...emptyDrawing(), mapName: null },
      history: noHistory(),
      saved: null,
      plan: null,
      step: 'map',
    });
  }
}

export const mapUsable = (m: MapEntry): boolean =>
  !!(m.width && m.height && m.resolution && Array.isArray(m.origin));

async function loadPicture(entry: MapEntry): Promise<void> {
  const key = `${entry.name}@${entry.mtime}`;
  if (picturing === key || get().saved?.key === key || !mapUsable(entry)) return;
  picturing = key;
  set({ pictureError: null });
  const gen = generation;
  const r = await fetchPicture(entry);
  if (gen !== generation || picturing !== key) {
    if ('picture' in r) closePicture({ key, picture: r.picture });
    return;
  }
  picturing = '';
  if (!('picture' in r)) {
    set({ pictureError: r.error });
    return;
  }
  closePicture(get().saved);
  set({ saved: { key, picture: r.picture } });
}

/** The picture of a saved map, placed in map metres. It touches no store. */
export async function fetchPicture(
  entry: MapEntry,
): Promise<{ picture: Picture } | { error: string }> {
  const r = await api().getBlob(
    `/api/maps/preview.png?name=${encodeURIComponent(entry.name)}&max=${PREVIEW_PX}`,
    { timeoutMs: 40_000 },
  );
  const bitmap = r.ok ? await decodePicture(r.blob) : null;
  if (!bitmap) {
    const why = r.ok ? 'This window could not read the picture.' : r.error;
    return { error: `Could not load the picture of ${entry.name}. ${why}` };
  }
  /* The robot keeps every stride-th cell, counted from the top left of the map. */
  const stride = Math.max(1, Math.ceil(Math.max(entry.width, entry.height) / PREVIEW_PX));
  const width = Math.ceil(entry.width / stride);
  const height = Math.ceil(entry.height / stride);
  const top = entry.origin[1] + entry.height * entry.resolution;
  const resolution = entry.resolution * stride;
  return {
    picture: {
      source: bitmap.source,
      width,
      height,
      resolution,
      origin: { x: entry.origin[0], y: top - height * resolution },
    },
  };
}

export async function loadRoutes(): Promise<void> {
  const gen = generation;
  const [list, trip] = await Promise.all([
    api().bridge('routes_list', {}, SHORT),
    api().bridge('trip_status', { lines: 1 }, SHORT),
  ]);
  if (gen !== generation) return;
  if (list.ok) set({ routes: list, routesError: null });
  else set({ routesError: explainFailure('read', list) });
  set({ trip: trip.ok ? tripOf(trip) : null });
}

/* ---------- choosing a map ---------- */

export async function chooseMap(name: string): Promise<void> {
  const entry = get().maps?.find((m) => m.name === name);
  if (!entry || get().busy) return;
  const { draft } = get();
  if (draft.mapName !== name) {
    if (draft.mapName && hasDrawing(draft)) {
      const ok = await confirm({
        title: `Use the map ${name}?`,
        body: <p>The points drawn on {draft.mapName} belong to that map and are removed.</p>,
        confirmLabel: 'Use this map',
      });
      if (!ok) return;
    }
    const old = get().plan;
    if (old) void api().bridge('route_upload_cleanup', { name: old.name }, SHORT);
    closePicture(get().saved);
    picturing = '';
    set({
      draft: { ...get().draft, ...emptyDrawing(), mapName: name },
      history: noHistory(),
      saved: null,
      plan: null,
      message: null,
      savedName: null,
      lineStart: null,
    });
  }
  get().setStep('dock');
  await loadPicture(entry);
}

/* ---------- plan, rehearse, save, discard, use ---------- */

function fail(job: Job, r: ApiFailure, name: string): void {
  const text = explainFailure(job, r, name);
  set({ message: { tone: 'bad', text } });
  useStore.getState().note('bad', text);
}

function succeed(text: string): void {
  set({ message: { tone: 'ok', text } });
  useStore.getState().note('info', text);
}

/** One job at a time. */
async function run(job: Job, work: (stale: () => boolean) => Promise<void>): Promise<void> {
  if (get().busy) return;
  const gen = generation;
  set({ busy: { job, since: Date.now() }, message: null });
  try {
    await work(() => gen !== generation);
  } finally {
    if (gen === generation) set({ busy: null });
  }
}

export async function planRoute(): Promise<void> {
  const built = buildPayload(get().draft);
  if (!built.ok) return;
  const { payload } = built;
  await run('plan', async (stale) => {
    const old = get().plan;
    // Planning the same name again replaces the folder on the robot, so the old plan is gone.
    set({ plan: null, savedName: null });
    if (old && old.name !== payload.name) {
      await api().bridge('route_upload_cleanup', { name: old.name }, SHORT);
    }
    useStore.getState().note('info', `Planning the route ${payload.name}.`);
    const r = await api().bridge('route_plan', payload, { timeoutMs: PLAN_TIMEOUT_MS });
    if (stale()) return;
    if (!r.ok) return fail('plan', r, payload.name);
    set({
      plan: { name: payload.name, snapshot: snapshotOf(payload), answer: r, rehearsal: null },
    });
    useStore
      .getState()
      .note(r.check.ok ? 'info' : 'warn', `The route ${payload.name} has been planned.`);
  });
}

export async function rehearseRoute(): Promise<void> {
  const plan = get().plan;
  if (!plan) return;
  await run('rehearse', async (stale) => {
    const r = await api().bridge(
      'route_rehearse',
      { name: plan.name },
      { timeoutMs: REHEARSE_TIMEOUT_MS },
    );
    if (stale()) return;
    if (!r.ok) return fail('rehearse', r, plan.name);
    const now = get().plan;
    if (now?.name !== plan.name) return;
    set({ plan: { ...now, rehearsal: r.rehearsal } });
    useStore
      .getState()
      .note(
        r.rehearsal.ok ? 'info' : 'warn',
        r.rehearsal.ok
          ? `The rehearsal of ${plan.name} passed.`
          : `The rehearsal of ${plan.name} failed ${r.rehearsal.failed} scenarios.`,
      );
  });
}

function saveQuestion(plan: Plan) {
  const { rehearsal, answer } = plan;
  return (
    <>
      <p>
        This saves the route {plan.name} on the robot. It does not become the current route and
        nothing moves.
      </p>
      {answer.check.warnings ? (
        <p>The route check gave warnings: {answer.check.warnings}. Read them first.</p>
      ) : null}
      {rehearsal === null ? (
        <p>
          <strong>This route has not been rehearsed.</strong>
        </p>
      ) : rehearsal.ok ? (
        <p>The rehearsal passed.</p>
      ) : (
        <p>
          <strong>
            The rehearsal failed {rehearsal.failed} of {rehearsal.passed + rehearsal.failed}{' '}
            scenarios.
          </strong>{' '}
          A trip on this route may not end as it should.
        </p>
      )}
    </>
  );
}

const saveable = (plan: Plan | null): plan is Plan =>
  !!plan && plan.answer.check.ok && !outOfDate(plan.snapshot, get().draft);

export async function saveRoute(): Promise<void> {
  const plan = get().plan;
  if (get().busy || !saveable(plan)) return;
  const ok = await confirm({
    title: `Save the route ${plan.name}?`,
    body: saveQuestion(plan),
    confirmLabel: 'Save route',
    danger: plan.rehearsal?.ok === false,
  });
  if (!ok || get().plan !== plan || !saveable(plan)) return;
  await run('save', async (stale) => {
    const r = await api().bridge(
      'route_plan_save',
      { name: plan.name, confirm: true },
      { timeoutMs: SAVE_TIMEOUT_MS },
    );
    if (stale()) return;
    if (!r.ok) fail('save', r, plan.name);
    else {
      set({ plan: null, savedName: plan.name });
      succeed(`The route ${plan.name} is saved on the robot.`);
    }
    await loadRoutes();
  });
}

export async function discardPlan(): Promise<void> {
  const plan = get().plan;
  if (!plan) return;
  await run('discard', async (stale) => {
    const r = await api().bridge('route_upload_cleanup', { name: plan.name }, SHORT);
    if (stale()) return;
    if (!r.ok) return fail('discard', r, plan.name);
    set({ plan: null });
    succeed(`The plan ${plan.name} was discarded. Your points are still here.`);
  });
}

export async function makeCurrent(name: string): Promise<void> {
  if (get().busy) return;
  const current = get().routes?.current;
  const ok = await confirm({
    title: `Use the route ${name}?`,
    body: (
      <p>
        The front-panel menu and the next trip will use {name} instead of{' '}
        {current ?? 'the route that is set now'}. Nothing moves now.
      </p>
    ),
    confirmLabel: 'Use this route',
  });
  if (!ok) return;
  await run('use', async (stale) => {
    const r = await api().bridge('route_set_current', { name, confirm: true }, SHORT);
    if (stale()) return;
    if (!r.ok) fail('use', r, name);
    else succeed(`The current route is now ${name}.`);
    await loadRoutes();
  });
}

/** Clear the drawing for another route on the same map. */
export async function newRoute(): Promise<void> {
  const s = get();
  if (s.busy) return;
  if (s.plan) {
    const ok = await confirm({
      title: 'Start a new route?',
      body: <p>The plan {s.plan.name} is not saved. It is discarded with the points.</p>,
      confirmLabel: 'Discard and start again',
    });
    if (!ok) return;
    void api().bridge('route_upload_cleanup', { name: s.plan.name }, SHORT);
  }
  set({
    draft: { ...get().draft, ...emptyDrawing(), name: '' },
    history: noHistory(),
    plan: null,
    message: null,
    savedName: null,
    lineStart: null,
  });
  get().setStep('dock');
}
