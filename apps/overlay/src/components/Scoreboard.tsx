import type { CSSProperties } from 'react';
import { type HudState, type TeamState } from '@cs2-hud/shared';
import { TeamLogo } from '@/components/Avatar';
import { readableInk, teamSurface } from '@/lib/color';
import { formatClock, formatMoney, phaseLabel } from '@/lib/format';
import type { IdentityOptions } from '@/lib/identity';

interface ScoreboardProps {
  state: HudState;
  left: TeamState;
  right: TeamState;
  remaining: number;
  identity: IdentityOptions;
}

export function Scoreboard({
  state,
  left,
  right,
  remaining,
  identity,
}: ScoreboardProps) {
  const seriesWinsNeeded =
    state.match.format === 'BO5' ? 3 : state.match.format === 'BO3' ? 2 : 0;
  const urgent = state.phase === 'live' && remaining <= 10;

  return (
    <header className="scoreboard">
      <div className="scoreboard-main panel">
        <TeamHead
          team={left}
          align="left"
          showLogo={identity.logos && Boolean(left.logo)}
          seriesWinsNeeded={seriesWinsNeeded}
        />

        <div
          className="score-block"
          style={
            {
              '--team-color': left.color,
              '--team-surface': teamSurface(left.color),
            } as CSSProperties
          }
        >
          {left.score}
        </div>

        <div className="clock-block">
          <div className="round-label">
            ROUND {state.round}
            <span>/{state.maxRounds}</span>
          </div>
          <div className={`clock ${urgent ? 'clock--urgent' : ''}`}>
            {formatClock(remaining)}
          </div>
          <div className={`phase phase--${state.phase}`}>
            {phaseLabel(state.phase)}
          </div>
        </div>

        <div
          className="score-block"
          style={
            {
              '--team-color': right.color,
              '--team-surface': teamSurface(right.color),
            } as CSSProperties
          }
        >
          {right.score}
        </div>

        <TeamHead
          team={right}
          align="right"
          showLogo={identity.logos && Boolean(right.logo)}
          seriesWinsNeeded={seriesWinsNeeded}
        />
      </div>
    </header>
  );
}

function TeamHead({
  team,
  align,
  showLogo,
  seriesWinsNeeded,
}: {
  team: TeamState;
  align: 'left' | 'right';
  showLogo: boolean;
  seriesWinsNeeded: number;
}) {
  return (
    <div
      className={`team-head team-head--${align}`}
      style={
        {
          '--team-color': team.color,
          '--team-surface': teamSurface(team.color),
          '--team-ink': readableInk(teamSurface(team.color)),
        } as CSSProperties
      }
    >
      {showLogo && <TeamLogo team={team} size={34} />}
      <div className="team-meta">
        <div className="team-name">{team.name}</div>
        <div className="team-sub">
          <span className={`side-pill side-pill--${team.side.toLowerCase()}`}>
            {team.side}
          </span>
          <span className="team-alive">
            <b>{team.alive}</b> ALIVE
          </span>
          {seriesWinsNeeded > 0 && (
            <span className="series-dots" aria-label="Series score">
              {Array.from({ length: seriesWinsNeeded }, (_, index) => (
                <i
                  key={index}
                  className={index < team.seriesScore ? 'is-won' : ''}
                />
              ))}
            </span>
          )}
          <span className="team-econ">${formatMoney(team.equipValue)}</span>
          <span className="team-loss">LB ${team.lossBonus}</span>
        </div>
      </div>
    </div>
  );
}
