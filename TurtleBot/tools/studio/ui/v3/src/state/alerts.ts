/** Which alerts have been looked at. The current interface keeps the same number. */
import { create } from 'zustand';

const SEEN_KEY = 'studio_alerts_seen';

function readSeen(): number | null {
  try {
    const v = window.localStorage.getItem(SEEN_KEY);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export const useSeen = create<{
  /** The newest alert looked at, or null before the first list arrived. */
  seen: number | null;
  /** The list has been read from Studio over this link. */
  loaded: boolean;
}>()(() => ({ seen: readSeen(), loaded: false }));

export function markSeen(id: number): void {
  const { seen } = useSeen.getState();
  if (seen !== null && id <= seen) return;
  useSeen.setState({ seen: id });
  try {
    window.localStorage.setItem(SEEN_KEY, String(id));
  } catch {
    /* storage blocked: the count starts over on reload */
  }
}

/** The list arrived. The first time on this computer, what is already there counts as read. */
export function alertsLoaded(latest: number): void {
  if (useSeen.getState().seen === null) markSeen(latest);
  useSeen.setState({ loaded: true });
}

export const resetSeen = (): void => useSeen.setState({ seen: readSeen(), loaded: false });
