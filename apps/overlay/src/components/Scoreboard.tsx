import { seriesWinsNeeded, type HudState, type TeamState } from '@chudhud/shared';
import { formatClock } from '@/lib/format';
import type { IdentityOptions } from '@/lib/identity';

interface ScoreboardProps {
  state: HudState;
  left: TeamState;
  right: TeamState;
  remaining: number;
  identity: IdentityOptions;
}

/**
 * ESL 2023-style top bar: white kicker strip over a faceted gold bar.
 * Layout: logo | TEAM | score | round + clock | score | TEAM | logo.
 */
export function Scoreboard({
  state,
  left,
  right,
  remaining,
  identity,
}: ScoreboardProps) {
  const seriesNeeded = seriesWinsNeeded(state.match.format);
  const urgent = state.phase === 'live' && remaining <= 10;
  const eventLine =
    state.match.event?.trim() || `CHUDHUD · ${state.match.format}`;
  const stageLine =
    state.match.stage?.trim() ||
    `MAP ${state.match.mapNumber} · ${state.match.mapDisplayName.toUpperCase()}`;

  return (
    <header className="scoreboard">
      <div className="score-kicker">
        <span className="score-kicker-text">{eventLine}</span>
        <span className="score-kicker-text score-kicker-text--right">
          {stageLine}
        </span>
      </div>

      <div className="score-bar">
        <TeamBlock
          team={left}
          align="left"
          showLogo={identity.logos && Boolean(left.logo)}
          seriesNeeded={seriesNeeded}
        />
        <div className="score-num">{left.score}</div>
        <div className="score-clock">
          <span className="score-round">
            ROUND {state.round}/{state.maxRounds}
          </span>
          <span className={urgent ? 'score-time is-urgent' : 'score-time'}>
            {formatClock(remaining)}
          </span>
        </div>
        <div className="score-num">{right.score}</div>
        <TeamBlock
          team={right}
          align="right"
          showLogo={identity.logos && Boolean(right.logo)}
          seriesNeeded={seriesNeeded}
        />
      </div>
    </header>
  );
}

function TeamBlock({
  team,
  align,
  showLogo,
  seriesNeeded,
}: {
  team: TeamState;
  align: 'left' | 'right';
  showLogo: boolean;
  seriesNeeded: number;
}) {
  return (
    <div className={`score-team score-team--${align}`}>
      <span className="score-disc">
        {showLogo && team.logo ? (
          <img src={team.logo} alt="" draggable={false} />
        ) : (
          <b>{team.shortName}</b>
        )}
      </span>
      <span className="score-team-name">{team.name}</span>
      {seriesNeeded > 0 && (
        <span
          className="score-pips"
          aria-label={`Series wins ${team.seriesScore} of ${seriesNeeded}`}
        >
          {Array.from({ length: seriesNeeded }, (_, index) => (
            <i
              key={index}
              className={index < team.seriesScore ? 'is-won' : ''}
            />
          ))}
        </span>
      )}
    </div>
  );
}
