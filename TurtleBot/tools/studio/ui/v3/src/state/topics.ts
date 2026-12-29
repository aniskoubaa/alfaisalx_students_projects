/**
 * The robot's topics and the ones being watched. Watching only reads. The list and the last
 * messages are forgotten with the connection; the watched topics are asked for again.
 */
import { api } from '../../../src/api';
import type { StudioEvent } from '../../../src/api';
import { MAX_WATCHES, WATCH_MAX_HZ, sortTopics } from '../../../src/lib/topics';
import { initialTopics, useTopics } from '../../../src/state/topicsStore';
import { connected } from './programs';
import { useRuns } from './runs';
import { useStore } from './store';

export { useTopics };

const get = useTopics.getState;
const set = useTopics.setState;
const epoch = () => useRuns.getState().epoch;
const say = (tone: 'warn' | 'bad', text: string) => useStore.getState().notify(tone, text);

/** Watches to ask for again once the robot is back: topic to the old watch id. */
let again = new Map<string, string>();

/** A message can arrive before the answer that names its watch: kept until then. */
const early = new Map<string, { topic: string; data: unknown; rate: number | null }>();

export function resetTopics(): void {
  early.clear();
  again = new Map();
  set(initialTopics());
}

export function forgetTopics(): void {
  early.clear();
  Object.values(get().watches).forEach((w) => again.set(w.topic, w.id));
  set({ ...initialTopics(), filter: get().filter });
}

export function onTopicEvent(ev: StudioEvent): void {
  if (ev.ev !== 'msg') return;
  const id = String(ev.watch_id);
  const w = get().watches[id];
  // Only watches that were asked for here: a late message must not bring a stopped one back.
  if (!w) {
    if (ev.topic && get().pending.includes(ev.topic))
      early.set(id, { topic: ev.topic, data: ev.data, rate: ev.rate_hz ?? null });
    return;
  }
  set({
    watches: { ...get().watches, [id]: { ...w, data: ev.data, rate: ev.rate_hz ?? null } },
  });
}

export async function loadTopics(): Promise<void> {
  if (!connected()) return;
  const link = epoch();
  set({ loading: true });
  const r = await api().bridge('topics');
  if (link !== epoch()) return;
  if (r.ok) set({ topics: sortTopics(r.topics ?? []), loaded: true, loading: false, error: null });
  else set({ topics: [], loaded: false, loading: false, error: r.error });
}

export async function watchTopic(topic: string): Promise<void> {
  const s = get();
  if (Object.keys(s.watches).length >= MAX_WATCHES) {
    say('warn', `At most ${MAX_WATCHES} topics can be watched at once.`);
    return;
  }
  if (s.pending.includes(topic)) return;
  const link = epoch();
  set({ pending: [...s.pending, topic] });
  try {
    const r = await api().bridge('watch', { topic, max_hz: WATCH_MAX_HZ });
    if (link !== epoch()) return;
    if (!r.ok) say('bad', `Watch ${topic}: ${r.error}`);
    else if (r.watch_id != null) {
      const id = String(r.watch_id);
      const first = early.get(id);
      early.delete(id);
      const { data, rate } = first?.topic === topic ? first : { data: null, rate: null };
      set({ watches: { ...get().watches, [id]: { id, topic, data, rate } } });
    }
  } finally {
    set({ pending: get().pending.filter((t) => t !== topic) });
  }
}

export async function unwatch(id: string): Promise<void> {
  const link = epoch();
  const r = await api().bridge('unwatch', { watch_id: Number(id) });
  if (link !== epoch()) return;
  if (r.ok || /unknown|not found/i.test(r.error)) {
    const { [id]: _gone, ...rest } = get().watches;
    void _gone;
    set({ watches: rest });
  } else say('bad', `Stop watching: ${r.error}`);
}

/**
 * After the connection is back. The robot program may be the same one (only this window lost Studio),
 * so the old watches are stopped first: they would count against the limit. A new one answers that
 * it does not know them, which is fine.
 */
export async function rewatch(): Promise<void> {
  const old = [...again];
  again = new Map();
  for (const [, id] of old) await api().bridge('unwatch', { watch_id: Number(id) });
  for (const [topic] of old) await watchTopic(topic);
}
