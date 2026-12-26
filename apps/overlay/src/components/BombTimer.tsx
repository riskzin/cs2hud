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
  const defusing = planted && Boolean(bomb.defusing);

  if (!planted && !dropped) return null;

  const progress = planted
    ? Math.max(0, Math.min(1, remaining / 40))
    : 0;
  const site = bomb.site ? ` · SITE ${bomb.site}` : '';
  const stateClass = defusing
    ? 'is-defusing'
    : planted
      ? 'is-planted'
      : 'is-dropped';

  return (
    <div className={`bomb-timer ${stateClass}`}>
      <span className="bomb-icon">
        <BombIcon size={20} />
      </span>

      <div className="bomb-copy">
        <div className="bomb-label">
          {defusing
            ? `DEFUSING${site}`
            : planted
              ? `BOMB PLANTED${site}`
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
