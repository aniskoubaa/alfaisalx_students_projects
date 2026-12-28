import { useEffect, useState } from 'react';

/** The clock, refreshed every `ms`, so that old values turn into "unknown" without a new event. */
export function useNow(ms = 500): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
