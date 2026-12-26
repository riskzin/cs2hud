import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { HudState } from '@chudhud/shared';

/**
 * Local assets manifest.
 *
 * Photos, logos and cams can live on disk next to the server instead of being
 * typed into the control plane as URLs. Values are either absolute URLs
 * (http/https/data/blob) or paths relative to `/assets`.
 *
 * Control-plane overrides still win, so an operator can patch a single player
 * without touching the manifest.
 */

const MAX_ASSET_URL_LENGTH = 2048;
const MAX_MANIFEST_TEAMS = 64;
const MAX_MANIFEST_PLAYERS = 256;

export const assetManifestSchema = z
  .object({
    /** Keyed by team name, short name or sticky id (`a` / `b`). */
    teams: z
      .record(
        z.string(),
        z
          .object({
            logo: z.string().min(1).max(MAX_ASSET_URL_LENGTH).optional(),
          })
          .strict(),
      )
      .optional(),
    /** Keyed by SteamID64. */
    players: z
      .record(
        z.string(),
        z
          .object({
            photo: z.string().min(1).max(MAX_ASSET_URL_LENGTH).optional(),
            cam: z.string().min(1).max(MAX_ASSET_URL_LENGTH).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export type AssetManifest = z.infer<typeof assetManifestSchema>;

export interface AssetSummary {
  teams: number;
  players: number;
}

const SAFE_ABSOLUTE = /^(https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif);base64,)/i;
const SAFE_ROOT = /^\/(?!\/|\\)/;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function decodeFully(value: string): string | null {
  let decoded = value;
  for (let index = 0; index < 3; index += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    if (next === decoded) return decoded;
    decoded = next;
  }
  return decoded;
}

/**
 * Turn a manifest/override value into something an <img src> can use.
 * Rejects protocol-relative (`//host`), backslash (`/\host`) and encoded
 * traversal values so operator/manifest data cannot point the overlay at
 * arbitrary documents or escape `/assets`.
 */
export function resolveAssetUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (SAFE_ABSOLUTE.test(trimmed)) return trimmed;
  if (SCHEME.test(trimmed)) return '';
  if (/^\/[\\/]/.test(trimmed) || trimmed.startsWith('\\')) return '';
  if (SAFE_ROOT.test(trimmed)) {
    const decoded = decodeFully(trimmed);
    if (!decoded || decoded.includes('\0')) return '';
    if (/^\/[\\/]/.test(decoded) || decoded.startsWith('\\')) return '';
    if (decoded.split(/[\\/]+/).some((segment) => segment === '..')) {
      return '';
    }
    return trimmed;
  }

  const relative = trimmed.replace(/^\.\//, '');
  const decoded = decodeFully(relative);
  if (!decoded || decoded.includes('\0')) return '';
  if (SCHEME.test(decoded) || /^[a-zA-Z]:/.test(decoded)) return '';
  if (/^\/[\\/]/.test(decoded) || decoded.startsWith('\\')) return '';
  if (decoded.split(/[\\/]+/).some((segment) => segment === '..')) return '';
  return `/assets/${relative.replace(/^\/+/, '')}`;
}

/** True when a manifest/override URL resolves to a safe local/remote asset. */
export function isSafeAssetUrl(value: string): boolean {
  return resolveAssetUrl(value) !== '';
}

/** Validate and normalize a manifest payload; returns null when invalid. */
export function parseAssetManifest(
  raw: unknown,
): { manifest: AssetManifest; summary: AssetSummary } | null {
  const parsed = assetManifestSchema.safeParse(raw);
  if (!parsed.success) return null;

  const manifest = parsed.data;
  if (Object.keys(manifest.teams ?? {}).length > MAX_MANIFEST_TEAMS) {
    return null;
  }
  if (Object.keys(manifest.players ?? {}).length > MAX_MANIFEST_PLAYERS) {
    return null;
  }

  for (const entry of Object.values(manifest.teams ?? {})) {
    if (entry.logo && !isSafeAssetUrl(entry.logo)) return null;
  }
  for (const entry of Object.values(manifest.players ?? {})) {
    if (entry.photo && !isSafeAssetUrl(entry.photo)) return null;
    if (entry.cam && !isSafeAssetUrl(entry.cam)) return null;
  }

  return { manifest, summary: summarizeManifest(manifest) };
}

export function summarizeManifest(manifest: AssetManifest): AssetSummary {
  return {
    teams: Object.keys(manifest.teams ?? {}).length,
    players: Object.keys(manifest.players ?? {}).length,
  };
}

async function readManifestFile(path: string): Promise<AssetManifest | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return null;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Assets manifest is not valid JSON: ${path}`);
  }

  const parsed = parseAssetManifest(raw);
  if (!parsed) {
    throw new Error(`Assets manifest does not match the schema: ${path}`);
  }
  return parsed.manifest;
}

export class AssetLibrary {
  private manifest: AssetManifest = {};

  constructor(
    private readonly manifestFile: string,
    private readonly assetsDir: string,
  ) {}

  getManifest(): AssetManifest {
    return this.manifest;
  }

  getManifestFile(): string {
    return this.manifestFile;
  }

  getAssetsDir(): string {
    return this.assetsDir;
  }

  summary(): AssetSummary {
    return summarizeManifest(this.manifest);
  }

  /** Load (or reload) the manifest from disk; a missing file is fine. */
  async reload(): Promise<AssetSummary> {
    this.manifest = (await readManifestFile(this.manifestFile)) ?? {};
    return this.summary();
  }
}

function teamKeys(team: HudState['teams']['a']): string[] {
  return [team.id, team.name, team.shortName].map((key) => key.toLowerCase());
}

/**
 * Fill logos/photos/cams from the manifest without mutating the snapshot.
 * Returns the original state object when nothing changes.
 */
export function applyAssetManifest(
  state: HudState | null,
  manifest: AssetManifest | null,
): HudState | null {
  if (!state || !manifest) return state;

  const teamLogos = new Map<string, string>();
  for (const [key, entry] of Object.entries(manifest.teams ?? {})) {
    if (entry.logo) teamLogos.set(key.toLowerCase(), resolveAssetUrl(entry.logo));
  }
  const playerEntries = manifest.players ?? {};
  const hasPlayerEntries = Object.keys(playerEntries).length > 0;
  if (teamLogos.size === 0 && !hasPlayerEntries) return state;

  let next: HudState | null = null;
  const ensure = (): HudState => {
    next ??= structuredClone(state);
    return next;
  };

  for (const id of ['a', 'b'] as const) {
    const team = state.teams[id];
    const logo = teamKeys(team)
      .map((key) => teamLogos.get(key))
      .find((value): value is string => Boolean(value));
    if (logo && logo !== team.logo) {
      ensure().teams[id].logo = logo;
    }
  }

  if (hasPlayerEntries) {
    for (const id of ['a', 'b'] as const) {
      const players = state.teams[id].players;
      for (let index = 0; index < players.length; index += 1) {
        const player = players[index];
        const entry = playerEntries[player.steamId];
        if (!entry) continue;

        const photo = entry.photo ? resolveAssetUrl(entry.photo) : '';
        const cam = entry.cam ? resolveAssetUrl(entry.cam) : '';
        const hasPhoto = Boolean(photo) && photo !== player.photo;
        const hasCam = Boolean(cam) && cam !== player.cam;
        if (!hasPhoto && !hasCam) continue;

        const target = ensure().teams[id].players[index];
        if (hasPhoto) target.photo = photo;
        if (hasCam) target.cam = cam;
      }
    }
  }

  return next ?? state;
}
