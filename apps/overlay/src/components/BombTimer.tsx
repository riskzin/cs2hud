import type { BombState } from '@chudhud/shared';
import { BombIcon } from '@/components/icons';
import { formatClock } from '@/lib/format';

export function BombTimer({
  bomb,
  remaining,
}: {
  bomb: BombState;
  remaining: number;
}) {
  const planted = bomb.state === 'planted';
  const dropped = bomb.state === 'dropped';

  if (!planted && !dropped) return null;

  const progress = planted
    ? Math.max(0, Math.min(1, remaining / 40))
    : 0;

  return (
    <div className={`bomb-timer ${planted ? 'is-planted' : 'is-dropped'}`}>
      <span className="bomb-icon">
        <BombIcon size={20} />
      </span>

      <div className="bomb-copy">
        <div className="bomb-label">
          {planted
            ? `BOMB PLANTED${bomb.site ? ` · SITE ${bomb.site}` : ''}`
            : 'BOMB DROPPED'}
        </div>
        {planted && (
          <div className="bomb-count">{formatClock(remaining)}</div>
        )}
      </div>

      {planted && (
        <div className="bomb-bar">
          <span style={{ width: `${progress * 100}%` }} />
        </div>
      )}
    </div>
  );
}
