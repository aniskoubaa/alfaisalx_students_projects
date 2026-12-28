import { beforeEach, describe, expect, it } from 'vitest';
import {
  actionSentence,
  alertEntry,
  connSentence,
  hazardSentences,
  mappingSentence,
  mergeEntries,
} from './logic/timeline';
import { useStore } from './state/store';
import { connectedStatus, resetStores } from './test/helpers';

beforeEach(resetStores);

const texts = () => useStore.getState().entries.map((e) => e.text);

describe('timeline sentences', () => {
  it('takes alerts as they are, once each', () => {
    const alert = { id: 3, t: 10, severity: 'critical' as const, code: 'x', text: 'E-stop is on.' };
    expect(alertEntry(alert)).toMatchObject({ at: 10_000, tone: 'bad', text: 'E-stop is on.' });
    useStore.getState().addAlerts([alert]);
    useStore.getState().dispatch({ ev: 'alert', ...alert });
    expect(texts()).toEqual(['E-stop is on.']);
  });

  it('says only the steps the alerts do not', () => {
    expect(connSentence(null, { ev: 'conn', state: 'discovering' })).toBe(
      'Searching for the robot.',
    );
    expect(connSentence(null, { ev: 'conn', state: 'connecting', host: 'tb' })).toBe(
      'Connecting to tb.',
    );
    expect(connSentence(null, { ev: 'conn', state: 'connected', host: 'tb' })).toBeNull();
  });

  it('words mapping results, robot actions and hazards', () => {
    expect(mappingSentence({ op: 'save', ok: true, name: 'lab' })).toBe('Map saved as lab.');
    expect(mappingSentence({ op: 'start', ok: false, error: 'No scan.' })).toBe(
      'Starting mapping failed. No scan.',
    );
    expect(actionSentence({ name: 'undock', state: 'succeeded' })).toBe('Undock finished.');
    expect(actionSentence({ name: 'dock', state: 'rejected' })).toBe('The robot refused to dock.');
    expect(actionSentence({ name: 'dock', state: 'feedback' })).toBeNull();
    expect(hazardSentences(['bump'], ['bump', 'wheel_drop'])).toEqual([
      'The base reports a hazard: wheel drop.',
    ]);
  });

  it('notes a new hazard once', () => {
    connectedStatus();
    const s = useStore.getState();
    s.dispatch({ ev: 'status', hazards: ['cliff'] });
    s.dispatch({ ev: 'status', hazards: ['cliff'] });
    expect(texts().filter((t) => t.includes('cliff'))).toHaveLength(1);
  });

  it('keeps entries in time order without repeats', () => {
    const a = { key: 'a', at: 2, tone: 'info' as const, text: 'a' };
    const b = { key: 'b', at: 1, tone: 'info' as const, text: 'b' };
    expect(mergeEntries(mergeEntries([], [a]), [b, a]).map((e) => e.key)).toEqual(['b', 'a']);
  });
});
