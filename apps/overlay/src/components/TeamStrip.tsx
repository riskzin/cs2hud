import { memo, type CSSProperties } from 'react';
import type { PlayerState, TeamState } from '@chudhud/shared';
import { PlayerAvatar } from '@/components/Avatar';
import {
  ArmorIcon,
  DefuseIcon,
  SkullIcon,
  UtilityPips,
} from '@/components/icons';
import { WeaponIcon } from '@/components/WeaponIcon';
import { formatMoney, healthColor } from '@/lib/format';
import type { IdentityOptions } from '@/lib/identity';

interface TeamStripProps {
  team: TeamState;
  side: 'left' | 'right';
  focusSteamId?: string;
  identity: IdentityOptions;
}

export const TeamStrip = memo(function TeamStrip({
  team,
  side,
  focusSteamId,
  identity,
}: TeamStripProps) {
  const utility = team.players.reduce(
    (totals, player) => ({
      smoke: totals.smoke + player.grenades.smoke,
      flash: totals.flash + player.grenades.flash,
      he: totals.he + player.grenades.he,
      molotov: totals.molotov + player.grenades.molotov,
      decoy: totals.decoy + player.grenades.decoy,
    }),
    { smoke: 0, flash: 0, he: 0, molotov: 0, decoy: 0 },
  );
  const hasUtility =
    utility.smoke + utility.flash + utility.he + utility.molotov + utility.decoy >
    0;

  return (
    <section
      className={`team-strip team-strip--${side}`}
      style={{ '--team-color': team.color } as CSSProperties}
      aria-label={team.name}
    >
      <div className="strip-head">
        <span className="strip-dot" aria-hidden="true" />
        {identity.logos && team.logo && (
          <span className="strip-logo">
            <img src={team.logo} alt="" draggable={false} />
          </span>
        )}
        <span className="strip-name">{team.name}</span>
        <span className={`side-pill side-pill--${team.side.toLowerCase()}`}>
          {team.side}
        </span>
        {hasUtility && (
          <span className="strip-utility">
            <UtilityPips grenades={utility} />
          </span>
        )}
        <span className="strip-money">${formatMoney(team.money)}</span>
      </div>

      <div className="strip-body">
        {team.players.map((player) => (
          <PlayerRow
            key={player.steamId}
            player={player}
            focused={player.steamId === focusSteamId}
            identity={identity}
          />
        ))}
      </div>
    </section>
  );
});

function PlayerRow({
  player,
  focused,
  identity,
}: {
  player: PlayerState;
  focused: boolean;
  identity: IdentityOptions;
}) {
  const primary = player.weapons[0];
  const hasPortrait = Boolean(player.photo);
  const health = Math.max(0, Math.min(100, player.health));
  const showBadges =
    player.hasDefuseKit ||
    player.grenades.smoke +
      player.grenades.flash +
      player.grenades.he +
      player.grenades.molotov +
      player.grenades.decoy >
      0;

  return (
    <div
      className={`player-row ${focused ? 'is-focused' : ''} ${
        player.alive ? '' : 'is-dead'
      } ${hasPortrait ? 'has-portrait' : ''}`}
      title={`${player.name} — ${player.health} HP — ${player.kills}/${player.assists}/${player.deaths}`}
    >
      {hasPortrait && (
        <div className="player-portrait">
          <PlayerAvatar player={player} size={34} />
          {!player.alive && (
            <span className="portrait-skull" title="Eliminated">
              <SkullIcon size={16} />
            </span>
          )}
        </div>
      )}

      <div className="player-main">
        <div className="player-top">
          <span className="player-slot-inline" aria-hidden="true">
            {player.observerSlot + 1}
          </span>
          <span className="player-name">{player.name}</span>
          {!player.alive && (
            <span className="player-dead" title="Eliminated">
              <SkullIcon size={12} />
            </span>
          )}
          {identity.realNames && player.realName && (
            <span className="player-real">{player.realName}</span>
          )}
          {identity.flags && player.country && (
            <span className="player-country">{player.country}</span>
          )}
          <span className="player-money">${player.money}</span>
        </div>

        <div className="player-bottom">
          <span
            className="player-hp"
            style={{
              color:
                player.alive && health <= 25 ? healthColor(health) : undefined,
            }}
          >
            {player.alive ? health : <SkullIcon size={13} />}
          </span>

          {player.armor > 0 && (
            <span className="player-armor" title={`${player.armor} armor`}>
              <ArmorIcon helmet={player.helmet} size={12} />
            </span>
          )}

          <span className="player-kda">
            <b>{player.kills}</b>
            <span>/</span>
            {player.assists}
            <span>/</span>
            {player.deaths}
          </span>

          <span className="player-weapon" title={primary?.name ?? 'No weapon'}>
            {primary ? (
              <WeaponIcon name={primary.name} width={34} height={13} />
            ) : (
              '—'
            )}
          </span>

          {showBadges && (
            <span className="player-badges">
              <UtilityPips grenades={player.grenades} />
              {player.hasDefuseKit && (
                <span className="player-kit" title="Defuse kit">
                  <DefuseIcon size={12} />
                </span>
              )}
            </span>
          )}
        </div>
      </div>

      <span className="player-hpbar" aria-hidden="true">
        <i
          style={{
            width: `${player.alive ? health : 0}%`,
            background: player.alive ? healthColor(player.health) : 'transparent',
          }}
        />
      </span>
    </div>
  );
}
