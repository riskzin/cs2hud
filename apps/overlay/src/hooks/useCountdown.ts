import { useEffect, useState } from 'react';

/** Locally interpolates a server-supplied countdown between packets. */
export function useCountdown(endsIn: number, updatedAt: number): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, []);

  const elapsed = Math.max(0, (now - updatedAt) / 1000);
  return Math.max(0, endsIn - elapsed);
}
