import { memo, type CSSProperties } from 'react';
import type { PlayerState, TeamState } from '@chudhud/shared';
import {
  ArmorIcon,
  AssistIcon,
  DefuseIcon,
  KillIcon,
  SkullIcon,
  UtilityPips,
} from '@/components/icons';
import { WeaponIcon } from '@/components/WeaponIcon';
import { photosEnabled, type IdentityOptions } from '@/lib/identity';

function isImageUrl(value: string): boolean {
  return /^(https?:|data:|\/)/i.test(value.trim());
}

/**
 * ESL 2023-style focus bar: 200x135 cam/photo overlapping a 528x100 dark
 * card, four-segment health bar, side column and an optional sponsor plate.
 */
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
  const primary = player.weapons[0];
  const showCam = identity.cams && Boolean(player.cam);
  const showPhoto = !showCam && photosEnabled(identity) && Boolean(player.photo);
  const media = showCam ? player.cam : showPhoto ? player.photo : undefined;

  const health = Math.max(0, Math.min(100, Math.round(player.health)));
  const low = player.alive && health <= 25;

  const sponsorText = sponsor?.trim();
  const sponsorIsImage = sponsorText ? isImageUrl(sponsorText) : false;

  return (
    <section
      className={`focus-bar${media ? ' has-media' : ''}`}
      style={{ '--team-color': team.color } as CSSProperties}
    >
      <div className="focus-body">
        {media && (
          <img
            className="focus-media"
            src={media}
            alt=""
            draggable={false}
          />
        )}

        <div className="focus-card">
          <div className="focus-main">
            <div className="focus-name-row">
              <span className="focus-name">{player.name}</span>
              {identity.realNames && player.realName && (
                <span className="focus-real">{player.realName}</span>
              )}
              {identity.flags && player.country && (
                <span className="focus-country">{player.country}</span>
              )}
            </div>

            <div className="focus-stats">
              <span className="focus-stat focus-stat--kill">
                <KillIcon size={15} />
                <b>{player.kills}</b>
              </span>
              <span className="focus-stat focus-stat--assist">
                <AssistIcon size={15} />
                <b>{player.assists}</b>
              </span>
              <span className="focus-stat focus-stat--death">
                <SkullIcon size={14} />
                <b>{player.deaths}</b>
              </span>
              <span className="focus-stat focus-stat--adr">
                <em>ADR</em>
                <b>{player.adr}</b>
              </span>
            </div>

            <div className="focus-health">
              <span className={`focus-hp${low ? ' is-low' : ''}`}>
                {player.alive ? health : <SkullIcon size={26} />}
              </span>
              <span className="focus-hpbar" aria-hidden="true">
                {[0, 1, 2, 3].map((index) => {
                  const fill = Math.max(
                    0,
                    Math.min(1, (health - index * 25) / 25),
                  );
                  return (
                    <i key={index} className="focus-hpseg">
                      <b style={{ width: `${fill * 100}%` }} />
                    </i>
                  );
                })}
              </span>
            </div>
          </div>

          <div className="focus-side">
            <div className="focus-side-row">
              <ArmorIcon helmet={player.helmet} size={17} />
              <UtilityPips grenades={player.grenades} />
              {player.hasDefuseKit && <DefuseIcon size={15} />}
            </div>
            <div className="focus-side-row focus-ammo">
              <WeaponIcon name={primary?.name} width={44} height={16} />
              <span className="focus-ammo-val">
                {primary?.ammo ?? 0}
                <em> / {primary?.reserve ?? 0}</em>
              </span>
            </div>
          </div>
        </div>
      </div>

      {sponsorText && (
        <div className="focus-sponsor">
          {sponsorIsImage ? (
            <img src={sponsorText} alt="" draggable={false} />
          ) : (
            <b>{sponsorText}</b>
          )}
        </div>
      )}
    </section>
  );
});
