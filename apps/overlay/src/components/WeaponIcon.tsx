import type { CSSProperties } from 'react';

/*
 * Weapon display name -> asset slug. Assets are silhouettes from the CS2 files,
 * served from /weapons. Rendered through a CSS mask so they inherit the row's
 * text color.
 */
const WEAPON_SLUGS: Record<string, string> = {
  'AK-47': 'ak47',
  AUG: 'aug',
  AWP: 'awp',
  'PP-Bizon': 'bizon',
  'CZ75-Auto': 'cz75a',
  'Desert Eagle': 'deagle',
  'Dual Berettas': 'elite',
  FAMAS: 'famas',
  'Five-SeveN': 'fiveseven',
  G3SG1: 'g3sg1',
  'Galil AR': 'galilar',
  'Glock-18': 'glock',
  P2000: 'hkp2000',
  M249: 'm249',
  M4A4: 'm4a1',
  'M4A1-S': 'm4a1_silencer',
  'MAC-10': 'mac10',
  'MAG-7': 'mag7',
  'MP5-SD': 'mp5sd',
  MP7: 'mp7',
  MP9: 'mp9',
  Negev: 'negev',
  Nova: 'nova',
  P250: 'p250',
  P90: 'p90',
  'R8 Revolver': 'revolver',
  'Sawed-Off': 'sawedoff',
  'SCAR-20': 'scar20',
  'SG 553': 'sg556',
  'SSG 08': 'ssg08',
  'Zeus x27': 'taser',
  'Tec-9': 'tec9',
  'UMP-45': 'ump45',
  'USP-S': 'usp_silencer',
  XM1014: 'xm1014',
  'Smoke Grenade': 'smokegrenade',
  Flashbang: 'flashbang',
  'High Explosive Grenade': 'hegrenade',
  Molotov: 'molotov',
  'Incendiary Grenade': 'incgrenade',
  'Decoy Grenade': 'decoy',
  Knife: 'knife',
  C4: 'c4',
};

export function weaponSlug(name: string | undefined): string | undefined {
  return name ? WEAPON_SLUGS[name] : undefined;
}

export function weaponAssetUrl(name: string | undefined): string | undefined {
  const slug = weaponSlug(name);
  return slug ? `/weapons/${slug}.svg` : undefined;
}

export function WeaponIcon({
  name,
  width = 40,
  height = 16,
  className,
}: {
  name: string | undefined;
  width?: number;
  height?: number;
  className?: string;
}) {
  const url = weaponAssetUrl(name);
  if (!url) return null;

  return (
    <span
      className={className ? `weapon-icon ${className}` : 'weapon-icon'}
      style={
        {
          '--icon': `url(${url})`,
          width,
          height,
        } as CSSProperties
      }
      aria-hidden="true"
    />
  );
}
