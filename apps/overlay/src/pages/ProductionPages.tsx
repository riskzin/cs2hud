import type { CSSProperties } from 'react';
import type { HudState, MatchFormat, TeamState } from '@chudhud/shared';
import { mapShortName, seriesWinsNeeded } from '@chudhud/shared';
import { TeamLogo } from '@/components/Avatar';
import { Radar } from '@/components/Radar';
import { useHudState } from '@/hooks/useHudState';
import { matchSides } from '@/lib/match';

function frameClass(variant: 'center' | 'third'): string {
  const background =
    new URLSearchParams(window.location.search).get('bg') === '1';
  return `prod-frame prod-frame--${variant}${
    background ? ' prod-frame--bg' : ''
  }`;
}

function useMatch() {
  const { state } = useHudState();
  if (!state) return null;
  return { state, ...matchSides(state) };
}

function SeriesDots({ team, format }: { team: TeamState; format: MatchFormat }) {
  const needed = seriesWinsNeeded(format);
  if (needed === 0) return null;
  return (
    <span className="prod-dots">
      {Array.from({ length: needed }, (_, index) => (
        <i key={index} className={index < team.seriesScore ? 'is-won' : ''} />
      ))}
    </span>
  );
}

function TeamSide({
  team,
  align,
  format,
}: {
  team: TeamState;
  align: 'left' | 'right';
  format: MatchFormat;
}) {
  return (
    <div
      className={`prod-team prod-team--${align}`}
      style={{ '--team-color': team.color } as CSSProperties}
    >
      <TeamLogo team={team} size={72} />
      <div>
        <div className="prod-team-name">{team.name}</div>
        <div className="prod-team-sub">
          <span>{team.side}</span>
          <SeriesDots team={team} format={format} />
        </div>
      </div>
    </div>
  );
}

function VetoRow({ state }: { state: HudState }) {
  if (state.match.veto.length === 0) return null;
  return (
    <div className="prod-veto">
      {state.match.veto.map((step, index) => {
        const team =
          step.team === 'a'
            ? state.teams.a
            : step.team === 'b'
              ? state.teams.b
              : null;
        return (
          <span
            key={`${step.map}-${index}`}
            className={`prod-veto-chip prod-veto-chip--${step.action}`}
          >
            {mapShortName(step.map)}
            {team ? <em>{team.shortName}</em> : null}
          </span>
        );
      })}
    </div>
  );
}

export function ScoreboardPage() {
  const match = useMatch();
  if (!match) return null;
  const { state, left, right } = match;

  return (
    <div className={frameClass('center')}>
      <section className="prod-card">
        <div className="prod-kicker">
          {state.match.format} · MAP {state.match.mapNumber}
        </div>

        <div className="prod-match">
          <TeamSide team={left} align="right" format={state.match.format} />
          <div className="prod-score">
            <b>{left.score}</b>
            <i>:</i>
            <b>{right.score}</b>
            <small>
              ROUND {state.round}/{state.maxRounds}
            </small>
          </div>
          <TeamSide team={right} align="left" format={state.match.format} />
        </div>

        <div className="prod-mapname">
          {state.match.mapDisplayName.toUpperCase()}
        </div>
        <VetoRow state={state} />
      </section>
    </div>
  );
}

export function IntermissionPage() {
  const match = useMatch();
  if (!match) return null;
  const { state, left, right } = match;

  return (
    <div className={frameClass('center')}>
      <section className="prod-card">
        <div className="prod-kicker">INTERMISSION</div>

        <div className="prod-match">
          <TeamSide team={left} align="right" format={state.match.format} />
          <div className="prod-score">
            <b>{left.seriesScore}</b>
            <i>:</i>
            <b>{right.seriesScore}</b>
            <small>{state.match.format}</small>
          </div>
          <TeamSide team={right} align="left" format={state.match.format} />
        </div>

        <VetoRow state={state} />
      </section>
    </div>
  );
}

export function StartingSoonPage() {
  const match = useMatch();
  if (!match) return null;
  const { state, left, right } = match;
  const map =
    state.match.mapDisplayName && state.match.mapName !== 'de_unknown'
      ? state.match.mapDisplayName.toUpperCase()
      : 'MAP TBD';

  return (
    <div className={frameClass('center')}>
      <section className="prod-card">
        <div className="prod-kicker">STARTING SOON</div>

        <div className="prod-versus">
          <div className="prod-versus-team">
            <TeamLogo team={left} size={96} />
            <div className="prod-team-name">{left.name}</div>
          </div>
          <div className="prod-versus-vs">VS</div>
          <div className="prod-versus-team">
            <TeamLogo team={right} size={96} />
            <div className="prod-team-name">{right.name}</div>
          </div>
        </div>

        <div className="prod-mapname">
          {state.match.format} · {map}
        </div>
      </section>
    </div>
  );
}

export function LowerThirdPage() {
  const match = useMatch();
  if (!match) return null;
  const { state, left, right } = match;

  return (
    <div className={frameClass('third')}>
      <div className="prod-lower">
        <div className="prod-lower-kicker">
          {state.match.format} · {state.match.mapDisplayName.toUpperCase()}
        </div>
        <div className="prod-lower-line">
          <span style={{ color: left.color }}>{left.name}</span>
          <b>
            {left.score} : {right.score}
          </b>
          <span style={{ color: right.color }}>{right.name}</span>
        </div>
      </div>
    </div>
  );
}

export function RadarPage() {
  const match = useMatch();
  if (!match) return null;

  return (
    <div className={frameClass('center')}>
      <div className="prod-radar-wrap">
        <Radar state={match.state} left={match.left} right={match.right} />
      </div>
    </div>
  );
}


