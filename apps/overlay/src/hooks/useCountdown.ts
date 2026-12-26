import { useEffect, useState } from 'react';

/** One shared wall-clock tick so every countdown derives from the same render. */
export function useNow(intervalMs = 200): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);

  return now;
}

/** Locally interpolates a server-supplied countdown between packets. */
export function countdownValue(
  endsIn: number,
  updatedAt: number,
  now: number,
): number {
  const elapsed = Math.max(0, (now - updatedAt) / 1000);
  return Math.max(0, endsIn - elapsed);
}
