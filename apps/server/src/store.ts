import { EventEmitter } from 'node:events';
import {
  createMockState,
  ctWinProbability,
  type GsiPayload,
  type HudState,
  type Source,
} from '@chudhud/shared';
import { AdrTracker } from './adr';
import { applyAssetManifest, type AssetManifest } from './assets';
import {
  applyMatchOverrides,
  mergeMatchOverrides,
  type MatchOverrides,
} from './match';
import { normalizeGsi, type TeamAssignment } from './normalize';
import { RadarSmoother } from './radar-smoothing';
import { updateRoundHistory } from './rounds';
import {
  STATE_VERSION,
  hudStateSchema,
  type StateRepository,
} from './persistence';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export interface GameStoreOptions {
  mock: boolean;
  repository?: StateRepository;
  /** Minimum gap between disk writes while packets stream in. */
  saveThrottleMs?: number;
}

/**
 * Owns the single source of truth for everything an overlay renders.
 *
 * Mock mode runs until the first valid GSI packet arrives. After that the
 * store is GSI-only: if CS2 stops sending, the overlay keeps the last state
 * and shows a stale indicator instead of silently inventing data.
 *
 * Both mock and GSI snapshots live in `baseState`, so control-plane
 * overrides and local assets apply to either one.
 */
export class GameStore extends EventEmitter {
  private state: HudState | null = null;
  /** Normalized snapshot without assets or control-plane overrides. */
  private baseState: HudState | null = null;
  private match: MatchOverrides = {};
  private source: Source;
  private lastGsiAt = 0;
  private hasGsi = false;
  private assignment: TeamAssignment = {};
  private mockTimer: NodeJS.Timeout | null = null;
  private mockElapsed = 0;
  private adr = new AdrTracker();
  private radar = new RadarSmoother();
  private steamPhotos: Record<string, string> = {};
  private assets: AssetManifest = {};
  private repository?: StateRepository;
  private saveTimer: NodeJS.Timeout | null = null;
  private saveThrottleMs: number;
  private saveFailures = 0;
  private lastSaveWarningAt = 0;
  private readonly mockMode: boolean;
  private equipAtStart: { ct: number; t: number } | null = null;
  private equipRound = 0;
  private equipMap = '';

  constructor(options: GameStoreOptions) {
    super();
    this.saveThrottleMs = options.saveThrottleMs ?? 2000;
    this.repository = options.repository;
    this.mockMode = options.mock;

    if (options.mock) {
      this.source = 'mock';
      // A saved snapshot or pre-show overrides win over mock data, so a
      // restart with the default MOCK=1 still recovers the match in progress.
      if (!this.restore()) {
        this.baseState = createMockState();
        this.baseState.winProbability = ctWinProbability(this.baseState);
        this.state = this.render();
        this.startMock();
      }
    } else {
      this.source = 'gsi';
      this.restore();
    }
  }

  getState(): HudState | null {
    return this.state;
  }

  getSource(): Source {
    return this.source;
  }

  getLastGsiAt(): number {
    return this.lastGsiAt;
  }

  getMatch(): MatchOverrides {
    return this.match;
  }

  /** Replace the control-plane overrides and re-render the current snapshot. */
  setMatch(overrides: MatchOverrides): void {
    this.match = overrides;
    this.applyMatch();
    this.scheduleSave();
  }

  /** Merge a partial patch into the overrides. */
  patchMatch(patch: MatchOverrides): void {
    this.match = mergeMatchOverrides(this.match, patch);
    this.applyMatch();
    this.scheduleSave();
  }

  /** Attach cached Steam avatars; control-plane photos still win. */
  setSteamPhotos(photos: Record<string, string>): void {
    const previous = this.steamPhotos;
    this.steamPhotos = photos;
    if (!this.baseState) return;

    let changed = false;
    for (const team of [this.baseState.teams.a, this.baseState.teams.b]) {
      for (const player of team.players) {
        const photo = photos[player.steamId];
        if (photo) {
          if (player.photo !== photo) {
            player.photo = photo;
            changed = true;
          }
        } else if (
          previous[player.steamId] &&
          player.photo === previous[player.steamId]
        ) {
          // The avatar was evicted from the cache; drop the stale copy.
          delete player.photo;
          changed = true;
        }
      }
    }
    if (!changed) return;
    this.applyMatch();
    this.scheduleSave();
  }

  /** Attach the local assets manifest; control-plane values still win. */
  setAssets(manifest: AssetManifest): void {
    this.assets = manifest;
    this.applyMatch();
  }

  /** Compose the renderable snapshot: assets first, control-plane overrides last. */
  private render(): HudState | null {
    if (!this.baseState) return null;
    return applyMatchOverrides(
      applyAssetManifest(this.baseState, this.assets) ?? this.baseState,
      this.match,
    );
  }

  private applyMatch(): void {
    if (!this.baseState) return;
    this.state = this.render();
    if (this.state) this.emit('state', this.state);
  }

  /** Remember per-side equipment at the end of freezetime for win probability. */
  private captureRoundEquip(state: HudState): void {
    if (
      state.match.mapName !== this.equipMap ||
      state.round !== this.equipRound
    ) {
      this.equipAtStart = null;
      this.equipRound = state.round;
      this.equipMap = state.match.mapName;
    }
    if (state.phase !== 'freezetime') return;

    let ct = 0;
    let t = 0;
    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        if (player.team === 'CT') ct += player.equipValue ?? 0;
        else t += player.equipValue ?? 0;
      }
    }
    this.equipAtStart = { ct, t };
  }

  setGsi(raw: GsiPayload): void {
    const hasPlayers =
      Object.keys(raw.allplayers ?? {}).length > 0 ||
      Object.keys(raw.player ?? {}).length > 0;
    const hasMap = Object.keys(raw.map ?? {}).length > 0;

    // Provider-only heartbeats or junk envelopes must not stop mock mode or
    // freeze the HUD on a snapshot that was never live game data.
    if (!hasPlayers && !hasMap) {
      if (this.source === 'mock') return;
      this.lastGsiAt = Date.now();
      return;
    }

    const wasMock = this.source === 'mock';
    this.stopMock();

    this.source = 'gsi';
    this.lastGsiAt = Date.now();

    const previous = this.hasGsi ? this.baseState : null;
    // The operator's format override also drives map-number progression when
    // GSI omits num_matches_to_win_series (common in demo packets).
    const previousForNormalize =
      previous && this.match.format
        ? {
            ...previous,
            match: { ...previous.match, format: this.match.format },
          }
        : previous;
    const result = normalizeGsi(
      raw,
      previousForNormalize,
      this.hasGsi ? this.assignment : {},
    );
    this.captureRoundEquip(result.state);
    result.state.winProbability = ctWinProbability(result.state, {
      ...(this.equipAtStart ? { equipAtStart: this.equipAtStart } : {}),
    });

    this.adr.advance(previous, result.state.round, result.state.match.mapName);
    this.adr.observe(result.state);
    // The displayed round stops advancing at gameover; fold the pending final
    // round there instead. `finish` itself checks gameover and is idempotent.
    this.adr.finish(result.state);
    this.radar.smooth(result.state);
    result.state.roundHistory = updateRoundHistory(
      previous?.roundHistory ?? [],
      previous,
      result.state,
      raw,
    );
    for (const team of [result.state.teams.a, result.state.teams.b]) {
      for (const player of team.players) {
        const adr = this.adr.adrFor(player.steamId);
        if (adr !== undefined) player.adr = adr;
        else delete player.adr;
        if (!player.photo) {
          const photo = this.steamPhotos[player.steamId];
          if (photo) player.photo = photo;
        }
      }
    }

    this.baseState = result.state;
    this.state = this.render();
    this.assignment = result.assignment;
    this.hasGsi = true;

    if (wasMock) this.emit('source', this.source);
    this.emit('gsi', raw);
    this.emit('state', this.state);
    this.scheduleSave();
  }

  /**
   * Clear live match state while keeping control-plane overrides and assets.
   * Next GSI packet starts with fresh team identity, ADR and round history.
   */
  resetLiveState(): void {
    this.stopMock();
    this.baseState = null;
    this.state = null;
    this.assignment = {};
    this.adr = new AdrTracker();
    this.radar.reset();
    this.equipAtStart = null;
    this.equipRound = 0;
    this.equipMap = '';
    this.hasGsi = false;
    this.lastGsiAt = 0;

    if (this.mockMode) {
      this.source = 'mock';
      this.baseState = createMockState();
      this.baseState.winProbability = ctWinProbability(this.baseState);
      this.state = this.render();
      this.startMock();
    } else {
      this.source = 'gsi';
    }
    this.emit('state', this.state);
    this.flush(true);
  }

  /**
   * Write the current snapshot immediately. Persistence failures are logged
   * and retried instead of escaping a timer and terminating the server.
   */
  flush(force = false): boolean {
    if (!this.repository) return true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }

    const hasSnapshot = this.hasGsi && Boolean(this.baseState);
    const hasOverrides = Object.keys(this.match).length > 0;
    // Mock data is never persisted. Overrides are, so pre-show setup survives
    // a restart even before the first GSI packet arrives.
    if (!hasSnapshot && !hasOverrides && !force) return true;

    try {
      this.repository.save({
        version: STATE_VERSION,
        savedAt: this.lastGsiAt || Date.now(),
        // Persist the GSI-only snapshot; overrides re-apply on restore, so
        // clearing them still falls back to GSI instead of baked-in values.
        state: hasSnapshot ? this.baseState : null,
        assignment: hasSnapshot ? this.assignment : {},
        adr: hasSnapshot ? this.adr.snapshot() : null,
        match: this.match,
      });
      this.saveFailures = 0;
      return true;
    } catch (error) {
      this.saveFailures += 1;
      const now = Date.now();
      if (now - this.lastSaveWarningAt >= 10_000) {
        this.lastSaveWarningAt = now;
        console.warn(
          '[store] state persistence failed; keeping in-memory state and retrying:',
          error instanceof Error ? error.message : error,
        );
      }
      const retryDelay = Math.min(
        30_000,
        Math.max(1000, this.saveThrottleMs) *
          2 ** Math.min(this.saveFailures - 1, 4),
      );
      this.scheduleSave(retryDelay);
      return false;
    }
  }

  /**
   * Load persisted overrides and, when present, the last snapshot.
   * Returns true when a renderable snapshot was restored.
   */
  private restore(): boolean {
    let saved;
    try {
      saved = this.repository?.load();
    } catch (error) {
      console.warn(
        '[store] could not load persisted state:',
        error instanceof Error ? error.message : error,
      );
      return false;
    }
    if (!saved) return false;

    this.match = saved.match ?? {};
    if (!saved.state) return false;

    const parsed = hudStateSchema.safeParse(saved.state);
    if (!parsed.success) {
      console.warn('[store] ignoring invalid persisted snapshot');
      return false;
    }

    try {
      const restored = parsed.data as HudState;
      restored.winProbability ??= ctWinProbability(restored);
      if (!restored.roundHistory) restored.roundHistory = [];
      if (!restored.grenades) restored.grenades = [];
      this.radar.reset();
      this.baseState = restored;
      this.state = this.render();
      this.source = 'gsi';
      this.hasGsi = true;
      this.assignment = saved.assignment ?? {};
      this.adr.restore(saved.adr);
      this.lastGsiAt = saved.savedAt ?? 0;
      console.log('[store] restored the last GSI snapshot from disk');
      return true;
    } catch (error) {
      console.warn(
        '[store] failed to restore persisted snapshot; starting clean:',
        error instanceof Error ? error.message : error,
      );
      this.baseState = null;
      this.state = null;
      this.hasGsi = false;
      this.assignment = {};
      this.adr.reset();
      this.radar.reset();
      return false;
    }
  }

  private scheduleSave(delayMs = this.saveThrottleMs): void {
    if (!this.repository || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, Math.max(0, delayMs));
    this.saveTimer.unref?.();
  }

  private startMock(): void {
    this.mockTimer = setInterval(() => this.tickMock(), 500);
    this.mockTimer.unref?.();
  }

  private stopMock(): void {
    if (!this.mockTimer) return;
    clearInterval(this.mockTimer);
    this.mockTimer = null;
  }

  private tickMock(): void {
    const state = this.baseState;
    if (!state || this.source !== 'mock') return;

    this.mockElapsed += 0.5;
    state.updatedAt = Date.now();
    state.phaseEndsIn = Math.max(0, state.phaseEndsIn - 0.5);

    if (state.bomb.state === 'planted') {
      state.bomb.countdown = Math.max(0, state.bomb.countdown - 0.5);

      if (state.bomb.countdown <= 0) {
        const nextSite = state.bomb.site === 'A' ? 'B' : 'A';
        state.bomb = {
          state: 'planted',
          countdown: 35,
          site: nextSite,
          radar: nextSite === 'A' ? { x: 0.34, y: 0.6 } : { x: 0.67, y: 0.5 },
        };
      }
    }

    if (state.phaseEndsIn <= 0) {
      if (state.phase === 'live') {
        state.phase = 'over';
        state.phaseEndsIn = 4;
      } else if (state.phase === 'over') {
        state.round += 1;

        if (state.round > state.maxRounds) {
          state.round = 1;
          state.teams.a.score = 0;
          state.teams.b.score = 0;
        }

        state.phase = 'freezetime';
        state.phaseEndsIn = 12;

        if (state.round % 3 === 0) state.teams.a.score += 1;
        if (state.round % 5 === 0) state.teams.b.score += 1;

        state.bomb = { state: 'carried', countdown: 0 };
      } else if (state.phase === 'freezetime') {
        state.phase = 'live';
        state.phaseEndsIn = 115;
        state.bomb = {
          state: 'planted',
          countdown: 34,
          site: 'A',
          radar: { x: 0.34, y: 0.6 },
        };
      }
    }

    let index = 0;
    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        if (!player.radar) continue;
        const seed = index * 1.7;
        player.radar.x = clamp(
          player.radar.x + Math.sin(this.mockElapsed * 0.6 + seed) * 0.0011,
          0.06,
          0.94,
        );
        player.radar.y = clamp(
          player.radar.y + Math.cos(this.mockElapsed * 0.55 + seed) * 0.0011,
          0.06,
          0.94,
        );
        if (player.radar.angle !== undefined) {
          player.radar.angle =
            (player.radar.angle + Math.sin(this.mockElapsed + seed) * 0.5) % 360;
        }
        index += 1;
      }
    }

    state.winProbability = ctWinProbability(state);

    // Re-render so manifest assets and match overrides stay on top of mock data.
    this.state = this.render();
    if (this.state) this.emit('state', this.state);
  }
}
