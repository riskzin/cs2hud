import type { CSSProperties } from 'react';
import type { Grenades } from '@chudhud/shared';

interface IconProps {
  size?: number;
  className?: string;
}

/** Renders one of the bundled white SVG glyphs through a CSS mask. */
function AssetIcon({
  file,
  size = 16,
  className,
}: IconProps & { file: string }) {
  return (
    <span
      className={className ? `asset-icon ${className}` : 'asset-icon'}
      style={
        {
          '--icon': `url(/icons/${file})`,
          width: size,
          height: size,
        } as CSSProperties
      }
      aria-hidden="true"
    />
  );
}

export function SkullIcon({ size = 16, className }: IconProps) {
  return <AssetIcon file="dead.svg" size={size} className={className} />;
}

export function ArmorIcon({
  helmet = false,
  size = 14,
  className,
}: IconProps & { helmet?: boolean }) {
  return (
    <AssetIcon
      file={helmet ? 'armor-helmet.svg' : 'armor.svg'}
      size={size}
      className={className}
    />
  );
}

export function BombIcon({ size = 16, className }: IconProps) {
  return <AssetIcon file="bomb.svg" size={size} className={className} />;
}

export function DefuseIcon({ size = 14, className }: IconProps) {
  return <AssetIcon file="defuse.svg" size={size} className={className} />;
}

export function TimeIcon({ size = 14, className }: IconProps) {
  return <AssetIcon file="time.svg" size={size} className={className} />;
}

/** Crosshair target used for kills in the ESL-style stat rows. */
export function KillIcon({ size = 14, className }: IconProps) {
  return (
    <svg
      className={className ? `glyph-icon ${className}` : 'glyph-icon'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="4.3" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M8 1.2v3.1M8 11.7v3.1M1.2 8h3.1M11.7 8h3.1"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <circle cx="8" cy="8" r="1.1" fill="currentColor" />
    </svg>
  );
}

/** Open-hand glyph for assists, matching the kill/death icon weight. */
export function AssistIcon({ size = 14, className }: IconProps) {
  return (
    <svg
      className={className ? `glyph-icon ${className}` : 'glyph-icon'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M5.9 14.6h4c.5 0 .9-.2 1.2-.5l2.5-2.9c.4-.5.3-1.2-.2-1.5-.4-.3-1-.2-1.3.1l-1.2 1.1V3c0-.5-.4-.9-.9-.9s-.8.4-.8.9v4h-.4V1.9c0-.5-.4-.9-.9-.9s-.8.4-.8.9v5.2h-.4V2.6c0-.5-.4-.9-.9-.9s-.8.4-.8.9v4.5h-.4V4c0-.5-.4-.9-.9-.9s-.8.4-.8.9v7.2c0 1.9 1.3 3.4 2.9 3.4z" />
    </svg>
  );
}

const UTILITY = [
  { key: 'smoke', slug: 'smokegrenade' },
  { key: 'flash', slug: 'flashbang' },
  { key: 'he', slug: 'hegrenade' },
  { key: 'molotov', slug: 'molotov' },
  { key: 'decoy', slug: 'decoy' },
] as const satisfies ReadonlyArray<{
  key: keyof Grenades;
  slug: string;
}>;

export function UtilityPips({ grenades }: { grenades: Grenades }) {
  const active = UTILITY.filter(({ key }) => grenades[key] > 0);
  if (active.length === 0) return null;

  return (
    <span className="utility-pips" aria-label="Utility">
      {active.map(({ key, slug }) => (
        <span key={key} className="util-pip" title={key}>
          <i
            style={
              {
                '--icon': `url(/weapons/${slug}.svg)`,
              } as CSSProperties
            }
          />
          {grenades[key] > 1 && <em>{grenades[key]}</em>}
        </span>
      ))}
    </span>
  );
}
