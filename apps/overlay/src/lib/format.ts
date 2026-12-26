import type { Phase } from '@chudhud/shared';

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest.toString().padStart(2, '0')}`;
}

export function formatMoney(value: number): string {
  if (value < 1000) return String(Math.round(value));
  const thousands = (value / 1000).toFixed(1).replace(/\.0$/, '');
  return `${thousands}k`;
}

export function healthColor(health: number): string {
  if (health <= 25) return '#ff5a4f';
  if (health <= 50) return '#ffb703';
  return '#5ee08a';
}

export function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash);
}

export function phaseLabel(phase: Phase): string {
  switch (phase) {
    case 'freezetime':
      return 'FREEZE TIME';
    case 'live':
      return 'LIVE';
    case 'over':
      return 'ROUND OVER';
    case 'gameover':
      return 'MAP OVER';
    case 'paused':
      return 'PAUSED';
    case 'warmup':
      return 'WARMUP';
    default:
      return 'WAITING';
  }
}
