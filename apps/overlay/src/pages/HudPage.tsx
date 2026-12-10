import { useMemo, type CSSProperties } from 'react';
import type { HudState, TeamState } from '@cs2-hud/shared';
import { BombTimer } from '@/components/BombTimer';
import { FocusedPlayer } from '@/components/FocusedPlayer';
import { Radar } from '@/components/Radar';
import { RoundHistory } from '@/components/RoundHistory';
import { Scoreboard } from '@/components/Scoreboard';
import { TeamStrip } from '@/components/TeamStrip';
import { useCountdown } from '@/hooks/useCountdown';
import { useHudState } from '@/hooks/useHudState';
import { useStageScale } from '@/hooks/useStageScale';
import { readIdentity, type IdentityOptions } from '@/lib/identity';
import { matchSides } from '@/lib/match';

export function HudPage() {
  const { state, connected } = useHudState();
  const scale = useStageScale();

  const identity = useMemo(
    () => readIdentity(window.location.search),
    [],
  );
  const background = useMemo(
    () => new URLSearchParams(window.location.search).get('bg') === '1',
    [],
  );

  if (!state) {
    return <Waiting connected={connected} />;
  }

  return (
    <HudStage
      state={state}
      identity={identity}
      background={background}
      scale={scale}
    />
  );
}

function HudStage({
  state,
  identity,
  background,
  scale,
}: {
  state: HudState;
  identity: IdentityOptions;
  background: boolean;
  scale: number;
}) {
  const remaining = useCountdown(state.phaseEndsIn, state.updatedAt);
  const bombRemaining = useCountdown(
    state.bomb.countdown,
    state.updatedAt,
  );

  const { left, right } = matchSides(state);
  const focus = findFocusedPlayer(state, state.focusSteamId);

  return (
    <div className={`stage-root ${background ? 'stage-root--bg' : ''}`}>
      <div
        className="stage"
        style={
          {
            transform: `translate(-50%, -50%) scale(${scale})`,
            '--team-a': state.teams.a.color,
            '--team-b': state.teams.b.color,
          } as CSSProperties
        }
      >
        <Scoreboard
          state={state}
          left={left}
          right={right}
          remaining={remaining}
          identity={identity}
        />

        {state.phase !== 'paused' && (
          <BombTimer bomb={state.bomb} remaining={bombRemaining} />
        )}

        <RoundHistory state={state} left={left} right={right} />

        <Radar state={state} left={left} right={right} />

        <TeamStrip
          team={left}
          side="left"
          focusSteamId={state.focusSteamId}
          identity={identity}
        />
        <TeamStrip
          team={right}
          side="right"
          focusSteamId={state.focusSteamId}
          identity={identity}
        />

        {focus && (
          <FocusedPlayer
            player={focus.player}
            team={focus.team}
            identity={identity}
          />
        )}
      </div>
    </div>
  );
}

function findFocusedPlayer(
  state: HudState,
  steamId?: string,
): { player: TeamState['players'][number]; team: TeamState } | null {
  for (const team of [state.teams.a, state.teams.b]) {
    const player = team.players.find((entry) => entry.steamId === steamId);
    if (player) return { player, team };
  }

  const fallback = state.teams.a.players[0] ?? state.teams.b.players[0];
  if (!fallback) return null;

  return {
    player: fallback,
    team:
      state.teams.a.players[0] === fallback
        ? state.teams.a
        : state.teams.b,
  };
}

function Waiting({ connected }: { connected: boolean }) {
  return (
    <div className="stage-root stage-root--bg">
      <div className="waiting panel">
        <div className="waiting-kicker">CS2 HUD</div>
        <h1>{connected ? 'Waiting for game data' : 'Connecting to HUD server'}</h1>
        <p>
          {connected
            ? 'Start a demo or spectate a match with the GSI config installed. The HUD will take over automatically.'
            : 'Start the server with npm run dev, then refresh this page.'}
        </p>
        <div className={`waiting-status ${connected ? 'is-on' : ''}`}>
          <i />
          {connected ? 'Server connected' : 'Server offline'}
        </div>
      </div>
    </div>
  );
}
