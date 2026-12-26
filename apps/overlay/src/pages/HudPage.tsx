import { useMemo, type CSSProperties } from 'react';
import type { HudState, TeamState } from '@chudhud/shared';
import { BombTimer } from '@/components/BombTimer';
import { FocusedPlayer } from '@/components/FocusedPlayer';
import { Radar } from '@/components/Radar';
import { RoundHistory } from '@/components/RoundHistory';
import { Scoreboard } from '@/components/Scoreboard';
import { TeamStrip } from '@/components/TeamStrip';
import { countdownValue, useNow } from '@/hooks/useCountdown';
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
    return <Waiting connected={connected} preview={background} />;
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
  const now = useNow();
  const remaining = countdownValue(state.phaseEndsIn, state.updatedAt, now);
  const bombRemaining = countdownValue(
    state.bomb.countdown,
    state.updatedAt,
    now,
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
            key={focus.player.steamId}
            player={focus.player}
            team={focus.team}
            identity={identity}
            sponsor={state.match.sponsor}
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
  const { a, b } = state.teams;

  const inA = a.players.find((entry) => entry.steamId === steamId);
  if (inA) return { player: inA, team: a };
  const inB = b.players.find((entry) => entry.steamId === steamId);
  if (inB) return { player: inB, team: b };

  const firstA = a.players[0];
  if (firstA) return { player: firstA, team: a };
  const firstB = b.players[0];
  if (firstB) return { player: firstB, team: b };
  return null;
}

function Waiting({
  connected,
  preview,
}: {
  connected: boolean;
  preview: boolean;
}) {
  // Keep the live overlay transparent when there is no game data yet; only
  // show the waiting card in preview mode (?bg=1), and never brand it with the
  // tool's own name — broadcast surfaces belong to the event/teams.
  if (!preview) return null;

  return (
    <div className="stage-root stage-root--bg">
      <div className="waiting panel">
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
