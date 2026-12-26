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

const UTILITY = [
  { key: 'smoke', slug: 'smokegrenade', color: '#cbd5e1' },
  { key: 'flash', slug: 'flashbang', color: '#fde047' },
  { key: 'he', slug: 'hegrenade', color: '#fb923c' },
  { key: 'molotov', slug: 'molotov', color: '#f87171' },
  { key: 'decoy', slug: 'decoy', color: '#c084fc' },
] as const satisfies ReadonlyArray<{
  key: keyof Grenades;
  slug: string;
  color: string;
}>;

export function UtilityPips({ grenades }: { grenades: Grenades }) {
  const active = UTILITY.filter(({ key }) => grenades[key] > 0);
  if (active.length === 0) return null;

  return (
    <span className="utility-pips" aria-label="Utility">
      {active.map(({ key, slug, color }) => (
        <span
          key={key}
          className="util-pip"
          style={
            {
              '--pip': color,
              '--icon': `url(/weapons/${slug}.svg)`,
            } as CSSProperties
          }
          title={key}
        >
          <i />
          {grenades[key] > 1 && <em>{grenades[key]}</em>}
        </span>
      ))}
    </span>
  );
}
