import type { TeamState } from '@chudhud/shared';

/**
 * Top-right pitch-side counter. A 1vX or Xv1 shows as "Clutch Situation".
 */
export function AliveBox({ left, right }: { left: TeamState; right: TeamState }) {
  const clutch =
    left.alive > 0 &&
    right.alive > 0 &&
    (left.alive === 1 || right.alive === 1);

  return (
    <aside
      className={clutch ? 'alive-box is-clutch' : 'alive-box'}
      aria-label={clutch ? 'Clutch situation' : 'Players alive'}
    >
      <div className="alive-label">
        {clutch ? 'CLUTCH SITUATION' : 'PLAYERS ALIVE'}
      </div>
      <div className="alive-line">
        <b style={{ color: left.color }}>{left.alive}</b>
        <i>VS</i>
        <b style={{ color: right.color }}>{right.alive}</b>
      </div>
    </aside>
  );
}
