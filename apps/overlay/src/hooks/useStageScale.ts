import { useEffect, useState } from 'react';

function readScale(): number {
  if (typeof window === 'undefined') return 1;
  return Math.max(
    0.1,
    Math.min(window.innerWidth / 1920, window.innerHeight / 1080),
  );
}

export function useStageScale(): number {
  const [scale, setScale] = useState(readScale);

  useEffect(() => {
    const update = () => setScale(readScale());
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return scale;
}
