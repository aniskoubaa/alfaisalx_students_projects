import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMap } from './map/store';
import { startRuntime } from './state/runtime';
import { installApi, resetStores } from './test/helpers';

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

beforeEach(() => {
  resetStores();
  installApi();
  vi.stubGlobal('EventSource', FakeSource);
});
afterEach(() => vi.unstubAllGlobals());

describe('the link to Studio', () => {
  it('takes the robot off the map when it drops', () => {
    const stop = startRuntime();
    FakeSource.last.onopen?.();
    FakeSource.last.onmessage?.({
      data: JSON.stringify({ ev: 'pose', t: 0, x: 1, y: 2, yaw: 0, vx: 0, wz: 0 }),
    });
    expect(useMap.getState().pose).not.toBeNull();
    FakeSource.last.onerror?.();
    expect(useMap.getState().pose).toBeNull();
    stop();
  });
});
