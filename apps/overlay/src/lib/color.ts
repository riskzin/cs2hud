/**
 * Pick black or white text for a team color, so flat team-color blocks stay
 * readable (ESL puts black on yellow, white on blue).
 */
export function readableInk(hex: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return '#ffffff';

  const value = Number.parseInt(match[1], 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255];

  const linear = channels.map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });

  const luminance =
    0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];

  const contrastWhite = 1.05 / (luminance + 0.05);
  const contrastBlack = (luminance + 0.05) / 0.05;

  return contrastBlack >= contrastWhite ? '#0a0e14' : '#ffffff';
}

const PANEL_BASE = '#05080c';

/**
 * Blend a team color toward the near-black panel base. ESL's blocks are deep
 * blue and dark gold rather than fully saturated, so surface fills use this
 * darker value while the raw color stays available as an accent.
 */
export function teamSurface(hex: string, ratio = 0.62): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return PANEL_BASE;

  const value = Number.parseInt(match[1], 16);
  const baseValue = Number.parseInt(PANEL_BASE.slice(1), 16);

  const mix = (channel: number, baseChannel: number) =>
    Math.round(channel * ratio + baseChannel * (1 - ratio));

  const r = mix((value >> 16) & 255, (baseValue >> 16) & 255);
  const g = mix((value >> 8) & 255, (baseValue >> 8) & 255);
  const b = mix(value & 255, baseValue & 255);

  return `#${[r, g, b]
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`;
}
