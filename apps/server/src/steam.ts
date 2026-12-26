import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

interface SteamPlayerSummary {
  steamid?: string;
  avatarfull?: string;
}

export interface SteamRefreshResult {
  updated: number;
  cached: number;
  skipped?: 'no-api-key' | 'no-players';
}

/**
 * Steam profile avatars, synced explicitly (pre-event) and cached on disk.
 *
 * Deliberately never fetched during packet handling: a HUD calling Steam at
 * showtime would add latency and a network dependency to the broadcast. The
 * operator calls `POST /api/photos/steam`, which is then served from cache.
 */
export class SteamAvatars {
  private avatars = new Map<string, string>();

  constructor(
    private readonly cacheFile: string | null,
    private readonly apiKey: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly requestTimeoutMs = 10_000,
  ) {
    this.load();
  }

  get(steamId: string): string | undefined {
    return this.avatars.get(steamId);
  }

  all(): Record<string, string> {
    return Object.fromEntries(this.avatars);
  }

  async refresh(steamIds: string[]): Promise<SteamRefreshResult> {
    if (!this.apiKey) {
      return { updated: 0, cached: this.avatars.size, skipped: 'no-api-key' };
    }

    const ids = [...new Set(steamIds.filter(Boolean))].slice(0, 100);
    if (ids.length === 0) {
      return { updated: 0, cached: this.avatars.size, skipped: 'no-players' };
    }

    const url = new URL(
      'https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/',
    );
    url.searchParams.set('key', this.apiKey);
    url.searchParams.set('steamids', ids.join(','));

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'TimeoutError') {
        throw new Error(
          `Steam API request timed out after ${this.requestTimeoutMs} ms`,
        );
      }
      throw error;
    }
    if (!response.ok) {
      throw new Error(`Steam API responded ${response.status}`);
    }

    const body = (await response.json()) as {
      response?: { players?: SteamPlayerSummary[] };
    };

    let updated = 0;
    for (const player of body.response?.players ?? []) {
      if (player.steamid && player.avatarfull) {
        this.avatars.set(player.steamid, player.avatarfull);
        updated += 1;
      }
    }

    this.save();
    return { updated, cached: this.avatars.size };
  }

  private load(): void {
    if (!this.cacheFile) return;
    try {
      const parsed = JSON.parse(
        readFileSync(this.cacheFile, 'utf8'),
      ) as Record<string, string>;
      for (const [steamId, url] of Object.entries(parsed)) {
        if (typeof url === 'string') this.avatars.set(steamId, url);
      }
    } catch {
      // A missing or corrupt cache is not fatal; the next refresh rebuilds it.
    }
  }

  private save(): void {
    if (!this.cacheFile) return;
    mkdirSync(path.dirname(this.cacheFile), { recursive: true });
    const temporary = `${this.cacheFile}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.all()));
    renameSync(temporary, this.cacheFile);
  }
}
