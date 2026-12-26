import type { CSSProperties } from 'react';
import { seriesWinsNeeded, type HudState, type TeamState } from '@chudhud/shared';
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
  const seriesNeeded = seriesWinsNeeded(state.match.format);
  const urgent = state.phase === 'live' && remaining <= 10;

  // Never put the tool's own name on the broadcast layer: fall back to plain
  // match info when the operator has not set an event line.
  const eventLine =
    [state.match.event?.trim(), state.match.stage?.trim()]
      .filter(Boolean)
      .join(' · ') ||
    `${state.match.format} · MAP ${state.match.mapNumber}`;

  // BLAST-style firepower bar: model estimate of each side's round win odds.
  const ctProb = state.winProbability;
  const leftProb =
    typeof ctProb === 'number' && Number.isFinite(ctProb)
      ? Math.min(1, Math.max(0, left.side === 'CT' ? ctProb : 1 - ctProb))
      : undefined;
  const leftPct = leftProb === undefined ? 0 : Math.round(leftProb * 100);

  return (
    <header className="scoreboard">
      <div className="score-event">{eventLine}</div>

      <div className="scoreboard-main panel">
        <TeamHead
          team={left}
          align="left"
          showLogo={identity.logos && Boolean(left.logo)}
          seriesWinsNeeded={seriesNeeded}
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
          seriesWinsNeeded={seriesNeeded}
        />
      </div>

      {leftProb !== undefined && (
        <div
          className="firepower"
          aria-label={`Win probability: ${left.shortName} ${leftPct} percent, ${right.shortName} ${100 - leftPct} percent`}
        >
          <div className="firepower-bar">
            <span
              style={{ width: `${leftProb * 100}%`, background: left.color }}
            />
            <span style={{ background: right.color }} />
          </div>
          <div className="firepower-caption">
            <em style={{ color: left.color }}>{leftPct}%</em>
            <b>WIN PROBABILITY</b>
            <em style={{ color: right.color }}>{100 - leftPct}%</em>
          </div>
        </div>
      )}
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
      {showLogo && <TeamLogo team={team} size={30} />}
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
        </div>
      </div>
    </div>
  );
}
