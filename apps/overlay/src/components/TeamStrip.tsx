import { memo, type CSSProperties } from 'react';
import type { PlayerState, TeamState } from '@chudhud/shared';
import {
  ArmorIcon,
  DefuseIcon,
  KillIcon,
  SkullIcon,
  UtilityPips,
} from '@/components/icons';
import { readableInk } from '@/lib/color';
import { WeaponIcon } from '@/components/WeaponIcon';

interface TeamStripProps {
  team: TeamState;
  side: 'left' | 'right';
  focusSteamId?: string;
}

/**
 * ESL 2023-style side strip: five 88px rows anchored bottom-left/right.
 * Alive rows: health-width team-color top tier + dark stat tier.
 * Dead rows: flat dark row with a large skull at the outer edge.
 */
export const TeamStrip = memo(function TeamStrip({
  team,
  side,
  focusSteamId,
}: TeamStripProps) {
  return (
    <section
      className={`team-strip team-strip--${side}`}
      style={
        {
          '--team-color': team.color,
          '--badge-ink': readableInk(team.color),
        } as CSSProperties
      }
      aria-label={team.name}
    >
      {team.players.map((player) => (
        <PlayerRow
          key={player.steamId}
          player={player}
          focused={player.steamId === focusSteamId}
        />
      ))}
    </section>
  );
});

function CamBadge() {
  return (
    <span className="player-cam-badge" aria-hidden="true">
      <svg viewBox="0 0 16 12" width="12" height="9" fill="currentColor">
        <path d="M1 2.2C1 1.5 1.5 1 2.2 1h7.1c.7 0 1.2.5 1.2 1.2v1.1l3-1.7c.5-.3 1.1 0 1.1.6v6.6c0 .6-.6.9-1.1.6l-3-1.7v1.1c0 .7-.5 1.2-1.2 1.2H2.2c-.7 0-1.2-.5-1.2-1.2V2.2z" />
      </svg>
    </span>
  );
}

function PlayerRow({
  player,
  focused,
}: {
  player: PlayerState;
  focused: boolean;
}) {
  const slot = player.observerSlot + 1;

  if (!player.alive) {
    return (
      <div
        className={`player-row player-row--dead${focused ? ' is-focused' : ''}`}
        title={`${player.name} — ${player.kills}/${player.assists}/${player.deaths} — ADR ${player.adr}`}
      >
        <span className="player-skull-big" aria-hidden="true">
          <SkullIcon size={40} />
        </span>
        <div className="player-dead-main">
          <div className="player-dead-name">{player.name}</div>
          <div className="player-dead-stats">
            <span className="stat stat--adr">ADR {player.adr}</span>
            <span className="stat">
              <KillIcon size={14} />
              {player.kills}
            </span>
            <span className="stat">
              <SkullIcon size={13} />
              {player.deaths}
            </span>
          </div>
          <div className="player-dead-foot">
            <span className="player-money">${player.money}</span>
            {player.armor > 0 && (
              <span className="player-armor">
                <ArmorIcon helmet={player.helmet} size={13} />
              </span>
            )}
            {player.hasDefuseKit && (
              <span className="player-armor">
                <DefuseIcon size={14} />
              </span>
            )}
            <UtilityPips grenades={player.grenades} />
          </div>
        </div>
        {focused && <CamBadge />}
      </div>
    );
  }

  const primary = player.weapons[0];
  const health = Math.max(0, Math.min(100, Math.round(player.health)));
  const low = health <= 25;

  return (
    <div
      className={`player-row player-row--alive${focused ? ' is-focused' : ''}${
        low ? ' is-low' : ''
      }`}
      title={`${player.name} — ${player.kills}/${player.assists}/${player.deaths} — ADR ${player.adr}`}
    >
      <div className="player-top">
        <span className="player-hp-fill" style={{ width: `${health}%` }} />
        <span className="player-hp">{health}</span>
        <span className="player-name">{player.name}</span>
        <span className="player-weapon">
          {primary ? (
            <WeaponIcon name={primary.name} width={46} height={18} />
          ) : null}
        </span>
      </div>

      <div className="player-bottom">
        <div className="pb-row pb-row--kd">
          <span className="stat">
            <KillIcon size={14} />
            {player.kills}
          </span>
          <span className="stat">
            <SkullIcon size={13} />
            {player.deaths}
          </span>
          <span className="player-util">
            <UtilityPips grenades={player.grenades} />
            {player.hasDefuseKit && <DefuseIcon size={14} />}
          </span>
        </div>
        <div className="pb-row pb-row--econ">
          {player.armor > 0 && (
            <span className="player-armor">
              <ArmorIcon helmet={player.helmet} size={13} />
            </span>
          )}
          <span className="player-money">${player.money}</span>
        </div>
      </div>

      <span className="player-slot" aria-label={`Observer slot ${slot}`}>
        {slot}
      </span>
      {focused && <CamBadge />}
    </div>
  );
}
