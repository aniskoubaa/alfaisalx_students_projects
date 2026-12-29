/**
 * The values over time: what Studio kept, plus every status report that arrives while this window
 * is open. The buffer and the chart definitions are the current interface's.
 */
import { api } from '../../../src/api';
import {
  appendSample,
  emptyBuffer,
  fromAnswer,
  mergeBuffers,
  sampleFromStatus,
} from '../../../src/screens/charts/history';
import type { HistoryBuffer } from '../../../src/screens/charts/history';
import { useStore } from './store';

let buffer: HistoryBuffer = emptyBuffer();
let version = 0;
const listeners = new Set<() => void>();

const bump = () => {
  version++;
  listeners.forEach((fn) => fn());
};

export const getBuffer = (): HistoryBuffer => buffer;
export const getVersion = (): number => version;
export function subscribeHistory(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Append a sample for every status report that is taken as true. */
export function startHistoryFeed(): () => void {
  return useStore.subscribe((s, prev) => {
    if (s.status === prev.status || !s.status || s.conn?.state !== 'connected') return;
    if (appendSample(buffer, s.statusAt / 1000, sampleFromStatus(s.status))) bump();
  });
}

/** Studio's last 30 minutes, merged with what was collected here. Null, or why not. */
export async function loadHistory(): Promise<string | null> {
  const r = await api().history(30);
  if (!r.ok) return r.error;
  buffer = mergeBuffers(buffer, fromAnswer(r));
  bump();
  return null;
}

export function resetHistory(): void {
  buffer = emptyBuffer();
  bump();
}
