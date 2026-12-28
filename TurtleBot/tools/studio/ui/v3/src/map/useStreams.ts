/** Asks the robot for map, position and lidar while connected and the window is visible. */
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../../../src/api';
import { useStore } from '../state/store';

function onVisibility(cb: () => void): () => void {
  document.addEventListener('visibilitychange', cb);
  return () => document.removeEventListener('visibilitychange', cb);
}

/**
 * Read on every render, not only on the event: a window opened in the background can become
 * visible without this page hearing of it.
 */
const useVisible = () =>
  useSyncExternalStore(onVisibility, () => document.visibilityState !== 'hidden');

export function useStreams(): void {
  const connected = useStore((s) => s.conn?.state === 'connected');
  const visible = useVisible();
  useEffect(() => {
    if (!connected || !visible) return;
    const t = { timeoutMs: 8000 };
    void api().bridge('scan_on', { hz: 4, max_points: 360 }, t);
    void api().bridge('pose_on', { hz: 10 }, t);
    void api().bridge('map_on', { hz: 0.5, max_cells: 1_000_000 }, t);
    return () => {
      void api().bridge('scan_off', {}, t);
      void api().bridge('pose_off', {}, t);
      void api().bridge('map_off', {}, t);
    };
  }, [connected, visible]);
}
