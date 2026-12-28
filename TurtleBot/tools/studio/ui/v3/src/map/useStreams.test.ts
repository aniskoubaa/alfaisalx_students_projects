import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { connectedStatus, installApi, resetStores } from '../test/helpers';
import { useStreams } from './useStreams';

beforeEach(resetStores);

describe('robot data streams', () => {
  it('start on connect, even when the window became visible without an event', () => {
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { calls } = installApi();
    renderHook(() => useStreams());
    expect(calls).toHaveLength(0);
    state.mockReturnValue('visible');
    act(() => connectedStatus());
    expect(calls.map((c) => c.body.cmd)).toEqual(['scan_on', 'pose_on', 'map_on']);
  });
});
