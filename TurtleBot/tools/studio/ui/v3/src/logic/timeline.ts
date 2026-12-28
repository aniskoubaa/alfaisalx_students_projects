/** The timeline: what happened, in plain sentences, built from the server events. */
import type { ActionEvent, Alert, ConnEvent, MappingResult, StudioEvent } from '../../../src/api';

export type EntryTone = 'info' | 'warn' | 'bad';

export interface Entry {
  key: string;
  /** Epoch milliseconds. */
  at: number;
  tone: EntryTone;
  text: string;
}

export const MAX_ENTRIES = 200;

export function alertEntry(a: Alert): Entry {
  const tone: EntryTone =
    a.severity === 'critical' ? 'bad' : a.severity === 'warn' ? 'warn' : 'info';
  return { key: `alert:${a.id}:${a.t}`, at: a.t * 1000, tone, text: a.text };
}

/** Only the steps on the way: Studio's alerts already report connected, lost and failed. */
export function connSentence(prev: ConnEvent | null, next: ConnEvent): string | null {
  if (prev?.state === next.state) return null;
  if (next.state === 'discovering') return 'Searching for the robot.';
  if (next.state === 'connecting') {
    return next.host ? `Connecting to ${next.host}.` : 'Connecting to the robot.';
  }
  return null;
}

export function mappingSentence(r: MappingResult): string {
  if (r.ok) {
    if (r.op === 'save') return `Map saved${r.name ? ' as ' + r.name : ''}.`;
    return r.op === 'start' ? 'Mapping has started.' : 'Mapping has stopped.';
  }
  const what =
    r.op === 'start' ? 'Starting mapping' : r.op === 'save' ? 'Saving the map' : 'Stopping mapping';
  return `${what} failed. ${r.error ?? 'The robot gave no reason.'}`;
}

/** null for progress reports that are not worth a line. */
export function actionSentence(ev: Pick<ActionEvent, 'name' | 'state'>): string | null {
  const name = ev.name.replace(/^./, (c) => c.toUpperCase()).replace(/_/g, ' ');
  switch (ev.state) {
    case 'accepted':
      return `${name} started.`;
    case 'succeeded':
      return `${name} finished.`;
    case 'canceled':
      return `${name} was cancelled.`;
    case 'aborted':
      return `${name} failed: the robot gave it up.`;
    case 'rejected':
      return `The robot refused to ${ev.name.replace(/_/g, ' ')}.`;
    default:
      return null;
  }
}

export function hazardSentences(prev: readonly string[], next: readonly string[]): string[] {
  return next
    .filter((h) => !prev.includes(h))
    .map((h) => `The base reports a hazard: ${h.toLowerCase().replace(/_/g, ' ')}.`);
}

/** The sentences for one event that the alerts do not already cover. */
export function eventSentences(
  prev: { conn: ConnEvent | null; hazards: readonly string[] },
  ev: StudioEvent,
): Array<{ tone: EntryTone; text: string }> {
  switch (ev.ev) {
    case 'conn': {
      const text = connSentence(prev.conn, ev);
      return text ? [{ tone: 'info', text }] : [];
    }
    case 'status':
      return hazardSentences(prev.hazards, ev.hazards ?? []).map((text) => ({
        tone: 'warn',
        text,
      }));
    case 'mapping':
      return ev.result
        ? [{ tone: ev.result.ok ? 'info' : 'bad', text: mappingSentence(ev.result) }]
        : [];
    case 'action': {
      const text = actionSentence(ev);
      if (!text) return [];
      return [{ tone: ev.state === 'aborted' || ev.state === 'rejected' ? 'bad' : 'info', text }];
    }
    default:
      return [];
  }
}

/** Add entries, once each, oldest first. */
export function mergeEntries(list: Entry[], add: Entry[]): Entry[] {
  const have = new Set(list.map((e) => e.key));
  const fresh = add.filter((e) => !have.has(e.key));
  if (!fresh.length) return list;
  const out = list.concat(fresh).sort((a, b) => a.at - b.at);
  return out.length > MAX_ENTRIES ? out.slice(out.length - MAX_ENTRIES) : out;
}

export function clock(at: number): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The time alone for today; with the date for any other day, so old entries are not misread. */
export function stamp(at: number, now: number): string {
  const d = new Date(at);
  const n = new Date(now);
  if (d.toDateString() === n.toDateString()) return clock(at);
  const year = d.getFullYear() === n.getFullYear() ? '' : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${year}, ${clock(at)}`;
}
