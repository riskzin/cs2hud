import { memo, type CSSProperties } from 'react';
import type { PlayerState, TeamState } from '@chudhud/shared';
import { PlayerAvatar } from '@/components/Avatar';
import { ArmorIcon, SkullIcon } from '@/components/icons';
import { WeaponIcon } from '@/components/WeaponIcon';
import { teamSurface } from '@/lib/color';
import { healthColor } from '@/lib/format';
import { photosEnabled, type IdentityOptions } from '@/lib/identity';

export const FocusedPlayer = memo(function FocusedPlayer({
  player,
  team,
  identity,
  sponsor,
}: {
  player: PlayerState;
  team: TeamState;
  identity: IdentityOptions;
  sponsor?: string;
}) {
  // Prefer the firearm GSI reports as held (active or reloading); when a
  // knife, C4 or grenade is in hand, fall back to the first loadout weapon.
  const primary = player.weapons.find((weapon) => weapon.active) ?? player.weapons[0];
  const showPhoto = photosEnabled(identity) && Boolean(player.photo);
  const sponsorText = sponsor?.trim();
  const sponsorIsImage = sponsorText
    ? /^(https?:|data:|\/)/i.test(sponsorText)
    : false;

  return (
    <section
      className="focused panel"
      style={
        {
          '--team-color': team.color,
          '--team-surface': teamSurface(team.color),
        } as CSSProperties
      }
    >
      {identity.cams && player.cam ? (
        <img className="focused-cam" src={player.cam} alt="" />
      ) : showPhoto ? (
        <PlayerAvatar player={player} size={40} />
      ) : null}

      <div className="focused-vitals">
        <span
          className={`focused-hp ${
            player.alive && player.health <= 25 ? 'is-low' : ''
          }`}
        >
          {player.alive ? player.health : <SkullIcon size={26} />}
        </span>
        <span className="focused-armor">
          <ArmorIcon helmet={player.helmet} size={13} />
          {player.armor}
        </span>
      </div>

      <div className="focused-name">
        <div className="focused-name-main">{player.name}</div>
        <div className="focused-name-sub">
          <span style={{ color: team.color }}>{team.shortName}</span>
          <span>{player.team}</span>
          {identity.realNames && player.realName && (
            <span>{player.realName}</span>
          )}
          {identity.flags && player.country && <span>{player.country}</span>}
        </div>
      </div>

      <div className="focused-weapon">
        <WeaponIcon
          name={primary?.name}
          width={42}
          height={16}
          className="focused-weapon-icon"
        />
        <div className="focused-weapon-line">
          <span className="focused-weapon-name">{primary?.name ?? '—'}</span>
          <span className="focused-ammo">
            {primary?.ammo ?? 0} <em>/ {primary?.reserve ?? 0}</em>
          </span>
        </div>
      </div>

      <div className="focused-stats">
        <span>
          <b>{player.kills}</b>
          <em>K</em>
        </span>
        <span>
          <b>{player.assists}</b>
          <em>A</em>
        </span>
        <span>
          <b>{player.deaths}</b>
          <em>D</em>
        </span>
        <span>
          <b>
            {typeof player.adr === 'number' && player.adr > 0
              ? Math.round(player.adr)
              : '—'}
          </b>
          <em>ADR</em>
        </span>
      </div>

      {sponsorText && (
        <span className="focused-sponsor">
          {sponsorIsImage ? (
            <img src={sponsorText} alt="" draggable={false} />
          ) : (
            sponsorText
          )}
        </span>
      )}

      <span className="focused-hpbar" aria-hidden="true">
        <i
          style={{
            width: `${
              player.alive
                ? Math.max(0, Math.min(100, player.health))
                : 0
            }%`,
            background: player.alive
              ? healthColor(player.health)
              : 'transparent',
          }}
        />
      </span>
    </section>
  );
});
