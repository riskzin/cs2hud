import type { CSSProperties } from 'react';
import type { PlayerState, TeamState } from '@chudhud/shared';
import { hashString } from '@/lib/format';

export function PlayerAvatar({
  player,
  size = 32,
}: {
  player: PlayerState;
  size?: number;
}) {
  // No photo means no avatar at all; never render an initials placeholder
  // (short names can read as "N/A" on broadcast).
  if (!player.photo) return null;

  const hue = hashString(player.steamId) % 360;

  return (
    <span
      className="avatar"
      style={
        {
          width: size,
          height: size,
          '--avatar-hue': hue,
        } as CSSProperties
      }
    >
      <img src={player.photo} alt="" />
    </span>
  );
}

export function TeamLogo({
  team,
  size = 32,
}: {
  team: TeamState;
  size?: number;
}) {
  const hue = hashString(team.name) % 360;

  return (
    <span
      className="team-logo"
      style={
        {
          width: size,
          height: size,
          '--avatar-hue': hue,
          borderColor: team.color,
        } as CSSProperties
      }
    >
      {team.logo ? (
        <img src={team.logo} alt="" />
      ) : (
        <span>{team.shortName}</span>
      )}
    </span>
  );
}
