/**
 * Building and saving maps. The calls and the rules are the current interface's; what the robot
 * said is only shown for the connection it came over. Nothing is called saved until the robot
 * says so.
 */
import { create } from 'zustand';
import type { ApiResult, MapEntry, MappingInfo, StudioEvent } from '../../../src/api';
import {
  deleteMap,
  listMaps,
  mappingStatus,
  renameMap,
  resetMapping,
  saveMap,
  startMapping,
  stopMapping,
} from '../../../src/features/mapping/api';
import { resultText } from '../logic/mappingWords';
import { confirm } from './dialogs';
import { connected, watch } from './programs';
import { loadMaps as loadRouteMaps, useRouteStore } from './routes';
import { useRuns } from './runs';
import { useStore } from './store';

export type MappingOp = 'start' | 'save' | 'stop' | 'reset';

interface State {
  /** The robot's mapping state; only true for the connection `link`. */
  info: MappingInfo | null;
  link: number;
  pending: MappingOp | null;
  /** Why the last request or operation failed. */
  problem: string | null;
  maps: MapEntry[] | null;
  mapsLink: number;
  mapsError: string | null;
  /** A rename or delete is on its way for this map. */
  changing: string | null;
}

const initial = (): State => ({
  info: null,
  link: -1,
  pending: null,
  problem: null,
  maps: null,
  mapsLink: -1,
  mapsError: null,
  changing: null,
});

export const useMapping = create<State>()(initial);

const get = useMapping.getState;
const set = useMapping.setState;
const epoch = () => useRuns.getState().epoch;

export const resetMappingStore = (): void => set(initial());

/** The mapping state over this connection, or null when it is not known. */
export const currentInfo = (s: Pick<State, 'info' | 'link'> = get()): MappingInfo | null =>
  connected() && s.link === epoch() ? s.info : null;

/** Keep the newer of what is known and what arrived: an answer can overtake an event. */
function apply(info: MappingInfo, link: number): void {
  if (link !== epoch()) return;
  const s = get();
  const old = s.link === link ? s.info : null;
  if (old?.since !== undefined && info.since !== undefined && info.since < old.since) return;
  set({ info, link });
}

export function onMappingEvent(ev: StudioEvent): void {
  if (ev.ev !== 'mapping' || !connected()) return;
  const { ev: _ev, result, ...info } = ev;
  void _ev;
  apply(info, epoch());
  if (!result) return;
  const words = resultText(result);
  // The timeline writes its own line, so only the banner is set here.
  useStore.setState({ notice: words });
  set({ problem: result.ok ? null : words.text });
  if (result.ok && result.op === 'save') void reloadMaps();
}

/** When the screen opens and after a new connection. */
export async function readMapping(): Promise<void> {
  const link = epoch();
  const r = await mappingStatus();
  if (link !== epoch()) return;
  if (!r.ok) {
    set({ problem: `The mapping state could not be read. ${r.error}` });
    return;
  }
  const { ok: _ok, ...info } = r;
  void _ok;
  apply(info, link);
}

export async function reloadMaps(): Promise<void> {
  const link = epoch();
  const r = await listMaps();
  if (link !== epoch()) return;
  if (!r.ok) set({ maps: null, mapsLink: link, mapsError: r.error });
  else set({ maps: r.maps, mapsLink: link, mapsError: null });
}

/** The maps changed: this list, and the one the route screen offers. */
function mapsChanged(): void {
  void reloadMaps();
  if (useRouteStore.getState().maps !== null) void loadRouteMaps();
}

type Answer = ApiResult<MappingInfo> & { exists?: boolean };

/** One operation. `pending` is set before the call, which also ends driving. */
async function send(op: MappingOp, call: () => Promise<Answer>, failure: string): Promise<Answer> {
  const link = epoch();
  set({ pending: op, problem: null });
  try {
    const r = await call();
    if (link !== epoch()) return r;
    if (r.ok) {
      const { ok: _ok, ...info } = r;
      void _ok;
      apply(info, link);
    } else if (!r.exists) {
      const error = `${failure} ${r.error}`;
      set({ problem: error });
      useStore.getState().note('bad', error);
      // Without an answer the robot may have done it all the same: ask what is true now.
      await readMapping();
      set({ problem: error });
      if (op === 'save') mapsChanged();
    }
    return r;
  } finally {
    set({ pending: null });
  }
}

export async function start(): Promise<void> {
  if (get().pending) return;
  await send('start', startMapping, 'Mapping may not have started.');
}

export async function reset(): Promise<void> {
  if (get().pending) return;
  await send('reset', resetMapping, 'The error may not be cleared.');
}

export async function stop(): Promise<void> {
  if (get().pending) return;
  const info = currentInfo();
  if (!info) return;
  if (info.state !== 'error') {
    const changed = watch();
    const last = info.last_saved ? ` (${info.last_saved.name})` : '';
    const ok = await confirm({
      title: 'Stop mapping?',
      body: (
        <p>
          {info.unsaved
            ? 'This map is not saved. Stop and lose it?'
            : `Anything mapped since the last save${last} is lost. Save again first if you want to keep it.`}
        </p>
      ),
      confirmLabel: info.unsaved ? 'Stop and lose the map' : 'Stop mapping',
      danger: true,
    });
    if (!ok) return;
    const why = changed();
    if (why) {
      set({ problem: why });
      return;
    }
  }
  await send('stop', stopMapping, 'Mapping may not have stopped.');
}

/**
 * Save under `name`; a name that is taken is asked about before anything is replaced.
 * True when the robot accepted the save: whether it worked comes later, as the result.
 */
export async function save(name: string): Promise<boolean> {
  if (get().pending) return false;
  const failure = `The map ${name} was not confirmed as saved.`;
  const changed = watch();
  let r = await send('save', () => saveMap(name), failure);
  if (!r.ok && r.exists) {
    const ok = await confirm({
      title: 'Replace the map?',
      body: <p>A map named {name} already exists on the robot. Replace it?</p>,
      confirmLabel: 'Replace map',
      danger: true,
    });
    if (!ok) return false;
    const why = changed();
    if (why) {
      set({ problem: why });
      return false;
    }
    r = await send('save', () => saveMap(name, true), failure);
  }
  return r.ok;
}

export async function rename(name: string, next: string): Promise<boolean> {
  if (get().changing) return false;
  set({ changing: name, problem: null });
  try {
    const r = await renameMap(name, next);
    if (!r.ok) set({ problem: `${name} was not confirmed as renamed. ${r.error}` });
    else useStore.getState().notify('info', `Renamed ${name} to ${next}.`);
    mapsChanged();
    return r.ok;
  } finally {
    set({ changing: null });
  }
}

export async function remove(name: string): Promise<void> {
  if (get().changing) return;
  const changed = watch();
  const ok = await confirm({
    title: `Delete ${name}?`,
    body: <p>The files of the map {name} will be removed from the robot. This cannot be undone.</p>,
    confirmLabel: 'Delete map',
    danger: true,
  });
  if (!ok) return;
  const why = changed();
  if (why) {
    set({ problem: why });
    return;
  }
  set({ changing: name, problem: null });
  try {
    const r = await deleteMap(name);
    if (!r.ok) set({ problem: `${name} was not confirmed as deleted. ${r.error}` });
    else useStore.getState().notify('info', `Deleted the map ${name}.`);
    mapsChanged();
  } finally {
    set({ changing: null });
  }
}
