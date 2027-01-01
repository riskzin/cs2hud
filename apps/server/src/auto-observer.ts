import { z } from 'zod';
import type { HudState, PlayerState } from '@chudhud/shared';

/**
 * Heuristic auto-observer core.
 *
 * Default OFF. In `suggest` mode it only ranks alive players and exposes a
 * suggestion; in `auto` mode the controller may send the allowlisted
 * `spec_player "<name>"` observer command through the injected sender,
 * subject to dwell time, hysteresis, cooldown, manual-focus hold and a
 * dead-player guard. It never invents game state and fails soft when the CS2
 * netcon console is unavailable.
 */

export const autoObserverConfigSchema = z
  .object({
    /** Master switch; when false no automatic switching happens. */
    enabled: z.boolean().optional(),
    /** `suggest` computes only; `auto` may send allowlisted spec_player. */
    mode: z.enum(['suggest', 'auto']).optional(),
    /** Minimum time a candidate must stay the suggestion before switching. */
    minDwellMs: z.number().int().min(0).max(120_000).optional(),
    /** Hysteresis: a challenger must beat the current suggestion by this. */
    margin: z.number().min(0).max(10).optional(),
    /** Minimum time between automatic observer switches. */
    cooldownMs: z.number().int().min(0).max(120_000).optional(),
    /** How long to honour an externally (operator) changed focus. */
    manualHoldMs: z.number().int().min(0).max(600_000).optional(),
  })
  .strict();

export type AutoObserverConfig = z.infer<typeof autoObserverConfigSchema>;

export interface AutoObserverSettings {
  enabled: boolean;
  mode: 'suggest' | 'auto';
  minDwellMs: number;
  margin: number;
  cooldownMs: number;
  manualHoldMs: number;
}

export const AUTO_OBSERVER_DEFAULTS: AutoObserverSettings = {
  enabled: false,
  mode: 'suggest',
  minDwellMs: 6000,
  margin: 0.35,
  cooldownMs: 4000,
  manualHoldMs: 15_000,
};

export function resolveAutoObserverConfig(
  config: AutoObserverConfig = {},
): AutoObserverSettings {
  return {
    enabled: config.enabled ?? AUTO_OBSERVER_DEFAULTS.enabled,
    mode: config.mode ?? AUTO_OBSERVER_DEFAULTS.mode,
    minDwellMs: config.minDwellMs ?? AUTO_OBSERVER_DEFAULTS.minDwellMs,
    margin: config.margin ?? AUTO_OBSERVER_DEFAULTS.margin,
    cooldownMs: config.cooldownMs ?? AUTO_OBSERVER_DEFAULTS.cooldownMs,
    manualHoldMs: config.manualHoldMs ?? AUTO_OBSERVER_DEFAULTS.manualHoldMs,
  };
}

/** Compute the next settings without mutating a live controller. */
export function mergeAutoObserverConfig(
  current: AutoObserverSettings,
  patch: AutoObserverConfig,
): AutoObserverSettings {
  const parsed = autoObserverConfigSchema.parse(patch);
  return {
    ...current,
    ...Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => value !== undefined),
    ),
  };
}

export interface ObserverScore {
  steamId: string;
  name: string;
  slot: number;
  score: number;
  reasons: string[];
}

const BOMB_PROXIMITY_RADIUS = 0.12;

function isAlive(player: PlayerState): boolean {
  return player.alive && player.health > 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Pure ranking of the players worth observing right now. Only alive players
 * are returned; the list is sorted by score (highest first) with observer
 * slot and SteamID as deterministic tie-breakers.
 */
export function scoreObserverCandidates(state: HudState): ObserverScore[] {
  const players = [...state.teams.a.players, ...state.teams.b.players];
  const alive = players.filter(isAlive);
  if (alive.length === 0) return [];

  const aliveCt = alive.filter((player) => player.team === 'CT').length;
  const aliveT = alive.length - aliveCt;
  const planted = state.bomb.state === 'planted';
  const bombRadar = planted ? state.bomb.radar : undefined;
  const scores: ObserverScore[] = [];

  for (const player of alive) {
    const reasons: string[] = [];
    let score = 1; // baseline for being alive and available

    const roundKills = Math.max(0, player.roundKills ?? 0);
    if (roundKills > 0) {
      score += roundKills * 1.25;
      reasons.push(`roundKills:${roundKills}`);
    }

    const headshots = Math.max(0, player.roundHeadshots ?? 0);
    if (headshots > 0) {
      score += Math.min(headshots, Math.max(roundKills, headshots)) * 0.15;
      reasons.push('headshots');
    }

    const roundDamage = Math.max(0, player.roundDamage ?? 0);
    if (roundDamage > 0) {
      score += (Math.min(roundDamage, 300) / 100) * 0.5;
      reasons.push(`damage:${roundDamage}`);
    }

    if (player.hasBomb) {
      score += 2;
      reasons.push('bombCarrier');
    }

    if (planted && bombRadar && player.radar) {
      const distance = Math.hypot(
        player.radar.x - bombRadar.x,
        player.radar.y - bombRadar.y,
      );
      if (distance <= BOMB_PROXIMITY_RADIUS) {
        score += 1.5;
        reasons.push('atBomb');
      }
    }

    if (planted && player.hasDefuseKit) {
      score += 0.4;
      reasons.push('defuseKit');
    }

    const ownAlive = player.team === 'CT' ? aliveCt : aliveT;
    const enemyAlive = player.team === 'CT' ? aliveT : aliveCt;
    if (ownAlive === 1 && enemyAlive >= 1) {
      score += 1.5 + Math.min(enemyAlive, 4) * 0.25;
      reasons.push(`clutch:1v${enemyAlive}`);
    }

    // Individual form is only a tie-breaker; the live round signals dominate.
    const kdDiff = clamp(
      (player.kills ?? 0) - (player.deaths ?? 0),
      -10,
      10,
    );
    score += kdDiff * 0.02;

    score += clamp(player.equipValue ?? 0, 0, 6000) / 30_000;

    const primary = player.weapons.find((weapon) => weapon.kind !== 'grenade');
    if (primary?.kind === 'sniper') {
      score += 0.15;
      reasons.push('sniper');
    } else if (primary?.kind === 'rifle' || primary?.kind === 'lmg') {
      score += 0.08;
    }

    if (
      player.health <= 35 &&
      (roundKills > 0 || roundDamage > 0)
    ) {
      score += 0.25;
      reasons.push('lowHpClutch');
    }

    scores.push({
      steamId: player.steamId,
      name: player.name,
      slot: player.observerSlot,
      score: Math.round(score * 1000) / 1000,
      reasons,
    });
  }

  return scores.sort(
    (a, b) =>
      b.score - a.score ||
      a.slot - b.slot ||
      a.steamId.localeCompare(b.steamId),
  );
}

export interface AutoObserverSnapshot {
  enabled: boolean;
  mode: 'suggest' | 'auto';
  config: AutoObserverSettings;
  suggestion: ObserverScore | null;
  candidates: ObserverScore[];
  currentFocus: string | null;
  candidateSince: number | null;
  lastSwitchAt: number | null;
  lastSwitchSteamId: string | null;
  lastError: string | null;
  manualHoldUntil: number | null;
  switches: number;
  inFlight: boolean;
}

export interface AutoObserverDeps {
  now?: () => number;
  /**
   * Sends one allowlisted observer focus command. In `auto` mode the
   * controller calls this with the suggested player name (the server wires it
   * to buildSpecPlayerCommand + the CS2 netcon console).
   */
  sendSpec?: (playerName: string) => Promise<unknown>;
}

export interface AcceptSuggestionResult {
  ok: boolean;
  player?: ObserverScore;
  error?: string;
  status?: number;
}

export class AutoObserver {
  private config: AutoObserverSettings;
  private scoreMap = new Map<string, ObserverScore>();
  private candidateId: string | null = null;
  private candidateSince = 0;
  private lastSeenFocus: string | undefined;
  private manualHoldUntil = 0;
  private lastSwitchAt: number | null = null;
  private lastSwitchSteamId: string | null = null;
  private lastError: string | null = null;
  private pendingFocusTarget: string | null = null;
  private pendingFocusSince = 0;
  private switches = 0;
  private inFlight = false;
  private focus: string | undefined;
  private readonly now: () => number;
  private readonly sendSpec?: (playerName: string) => Promise<unknown>;

  constructor(config: AutoObserverConfig = {}, deps: AutoObserverDeps = {}) {
    this.config = resolveAutoObserverConfig(
      autoObserverConfigSchema.parse(config),
    );
    this.now = deps.now ?? (() => Date.now());
    this.sendSpec = deps.sendSpec;
  }

  getConfig(): AutoObserverSettings {
    return { ...this.config };
  }

  /** Merge and validate a config patch; resets transient errors on mode changes. */
  setConfig(patch: AutoObserverConfig): AutoObserverSettings {
    const next = mergeAutoObserverConfig(this.config, patch);
    if (
      next.enabled !== this.config.enabled ||
      next.mode !== this.config.mode
    ) {
      this.lastError = null;
      if (!next.enabled && next.mode !== 'auto') {
        this.pendingFocusTarget = null;
      }
    }
    this.config = next;
    return this.getConfig();
  }

  snapshot(): AutoObserverSnapshot {
    const suggestion = this.candidateId
      ? (this.scoreMap.get(this.candidateId) ?? null)
      : null;
    return {
      enabled: this.config.enabled,
      mode: this.config.mode,
      config: this.getConfig(),
      suggestion,
      candidates: [...this.scoreMap.values()]
        .sort(
          (a, b) =>
            b.score - a.score ||
            a.slot - b.slot ||
            a.steamId.localeCompare(b.steamId),
        )
        .slice(0, 5),
      currentFocus: this.focus ?? null,
      candidateSince: this.candidateId ? this.candidateSince : null,
      lastSwitchAt: this.lastSwitchAt,
      lastSwitchSteamId: this.lastSwitchSteamId,
      lastError: this.lastError,
      manualHoldUntil: this.manualHoldUntil || null,
      switches: this.switches,
      inFlight: this.inFlight,
    };
  }

  /** Feed a new normalized snapshot; returns the updated status. */
  async update(state: HudState): Promise<AutoObserverSnapshot> {
    // Mock data is for design/preview only; never rank or send CS2 commands for it.
    if (state.source === 'mock') return this.snapshot();

    const now = this.now();
    const focus = state.focusSteamId;
    this.focus = focus;

    // Detect focus changes that did not come from our own pending command;
    // they are operator overrides and are honoured for manualHoldMs.
    if (this.lastSeenFocus !== undefined && focus !== this.lastSeenFocus) {
      if (focus && this.pendingFocusTarget === focus) {
        this.pendingFocusTarget = null;
      } else if (focus) {
        this.manualHoldUntil = now + this.config.manualHoldMs;
        this.pendingFocusTarget = null;
      }
    }
    this.lastSeenFocus = focus;

    // Give up waiting for a focus confirmation that never arrived.
    if (
      this.pendingFocusTarget &&
      now - this.pendingFocusSince > Math.max(5000, this.config.cooldownMs * 2)
    ) {
      this.pendingFocusTarget = null;
    }

    const scores = scoreObserverCandidates(state);
    this.scoreMap = new Map(scores.map((entry) => [entry.steamId, entry]));

    if (scores.length === 0) {
      this.candidateId = null;
      this.candidateSince = 0;
    } else {
      const top = scores[0];
      const current = this.candidateId
        ? this.scoreMap.get(this.candidateId)
        : undefined;
      if (!current) {
        this.candidateId = top.steamId;
        this.candidateSince = now;
      } else if (top.steamId !== this.candidateId) {
        const dwellElapsed = now - this.candidateSince >= this.config.minDwellMs;
        if (dwellElapsed && top.score >= current.score + this.config.margin) {
          this.candidateId = top.steamId;
          this.candidateSince = now;
        }
      }
    }

    const suggestion = this.candidateId
      ? (this.scoreMap.get(this.candidateId) ?? null)
      : null;
    if (!suggestion) return this.snapshot();

    const focusScore = focus ? this.scoreMap.get(focus) : undefined;
    const focusAlive = Boolean(focusScore);
    const allPlayers = [...state.teams.a.players, ...state.teams.b.players];
    const focusExists = Boolean(
      focus && allPlayers.some((player) => player.steamId === focus),
    );
    const needsImmediateFocus = !focus || (!focusAlive && focusExists);
    const dwellSatisfied =
      needsImmediateFocus ||
      now - this.candidateSince >= this.config.minDwellMs;

    const canAutoSwitch =
      this.config.enabled &&
      this.config.mode === 'auto' &&
      !this.inFlight &&
      suggestion.steamId !== focus &&
      this.pendingFocusTarget !== suggestion.steamId &&
      now >= this.manualHoldUntil &&
      (this.lastSwitchAt === null ||
        now >= this.lastSwitchAt + this.config.cooldownMs) &&
      dwellSatisfied;

    if (canAutoSwitch) {
      await this.attemptSwitch(suggestion, now);
    }

    return this.snapshot();
  }

  /**
   * Apply the current suggestion once, bypassing dwell/cooldown/manual hold
   * (used by the control room's "accept suggestion" action).
   */
  async acceptSuggestion(): Promise<AcceptSuggestionResult> {
    const suggestion = this.candidateId
      ? (this.scoreMap.get(this.candidateId) ?? null)
      : null;
    if (!suggestion) {
      return {
        ok: false,
        status: 409,
        error: 'No alive player candidate is available',
      };
    }
    if (!this.sendSpec) {
      const error = 'Observer control is unavailable (CS2 netcon disabled)';
      this.lastError = error;
      return { ok: false, status: 503, error, player: suggestion };
    }
    const now = this.now();
    this.lastSwitchAt = now;
    try {
      await this.sendSpec(suggestion.name);
      this.lastSwitchSteamId = suggestion.steamId;
      this.pendingFocusTarget = suggestion.steamId;
      this.pendingFocusSince = now;
      this.switches += 1;
      this.lastError = null;
      return { ok: true, player: suggestion };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Observer switch failed';
      this.lastError = message;
      this.pendingFocusTarget = null;
      return { ok: false, status: 502, error: message, player: suggestion };
    }
  }

  private async attemptSwitch(
    suggestion: ObserverScore,
    now: number,
  ): Promise<void> {
    if (!this.sendSpec) {
      this.lastError = 'Observer control is unavailable (CS2 netcon disabled)';
      this.lastSwitchAt = now;
      return;
    }

    this.inFlight = true;
    this.lastSwitchAt = now;
    try {
      await this.sendSpec(suggestion.name);
      this.lastSwitchSteamId = suggestion.steamId;
      this.pendingFocusTarget = suggestion.steamId;
      this.pendingFocusSince = now;
      this.switches += 1;
      this.lastError = null;
    } catch (error) {
      this.lastError =
        error instanceof Error ? error.message : 'Observer switch failed';
      this.pendingFocusTarget = null;
    } finally {
      this.inFlight = false;
    }
  }
}
