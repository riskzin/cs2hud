import type { HudState } from '@chudhud/shared';

interface Entry {
  damage: number;
  rounds: number;
}

export interface AdrSnapshot {
  round: number;
  mapName: string;
  entries: Record<string, Entry>;
  /** Highest round_totaldmg seen per player in the in-progress round. */
  pending?: Record<string, number>;
  /** True once the pending round was folded at gameover (no round advance). */
  finalized?: boolean;
}

/**
 * ADR is not in GSI; it has to be accumulated.
 *
 * `state.round_totaldmg` only covers the current round, and CS2 sometimes
 * zeroes it the moment a player dies. The tracker therefore remembers the
 * highest value observed for each player during the round (`observe`) and
 * folds that into the running totals when the round advances (`advance`),
 * averaging over completed rounds.
 *
 * At gameover the displayed round stops advancing, so `finish` folds the
 * pending final round once instead. `adrFor` returns `undefined` until at
 * least one round has been folded: no data is distinct from a real 0 average.
 *
 * Discontinuities (map change, demo rewind, a jump of more than one round)
 * reset the totals instead of producing an average across unrelated rounds.
 */
export class AdrTracker {
  private entries = new Map<string, Entry>();
  private pending = new Map<string, number>();
  private round = 0;
  private mapName = '';
  /** Set after `finish` folds the pending round; cleared on reset/advance. */
  private finalized = false;

  reset(): void {
    this.entries.clear();
    this.pending.clear();
    this.round = 0;
    this.mapName = '';
    this.finalized = false;
  }

  /**
   * Call before applying ADR to the incoming state. When the round advances,
   * folds the previous round's damage (observed maximum, falling back to the
   * previous snapshot's value) into the completed totals.
   */
  advance(previous: HudState | null, round: number, mapName: string): void {
    if (!previous) {
      this.start(round, mapName);
      return;
    }

    if (
      mapName !== this.mapName ||
      round < this.round ||
      round > this.round + 1
    ) {
      this.start(round, mapName);
      return;
    }

    if (round === this.round + 1) {
      // A round already folded at gameover must not be folded again if play
      // resumes at the next round number.
      if (!this.finalized) this.fold(previous);
      this.pending.clear();
      this.round = round;
      this.finalized = false;
    }

    this.mapName = mapName;
  }

  /** Record the latest packet's per-round damage (keeps the highest value). */
  observe(state: HudState): void {
    if (this.finalized) return;
    if (this.mapName && state.match.mapName !== this.mapName) return;
    if (this.round && state.round !== this.round) return;

    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        const current = this.pending.get(player.steamId);
        const damage = Math.max(0, player.roundDamage);
        if (current === undefined || damage > current) {
          this.pending.set(player.steamId, damage);
        }
      }
    }
  }

  /**
   * Fold the pending round into the completed totals once the map reaches
   * gameover. Call after `observe` on the gameover snapshot (so its damage is
   * included). The fold happens once; repeated gameover packets, a restored
   * snapshot, or resuming at the same/next round cannot fold it twice, while a
   * rewind or map change resets the tracker as usual.
   */
  finish(state: HudState): void {
    if (this.finalized) return;
    if (state.phase !== 'gameover' && state.mapPhase !== 'gameover') return;
    if (this.mapName && state.match.mapName !== this.mapName) return;
    if (this.round && state.round !== this.round) return;

    if (this.fold(state)) this.finalized = true;
  }

  /** Rounded ADR over completed rounds, or undefined when none exist yet. */
  adrFor(steamId: string): number | undefined {
    const entry = this.entries.get(steamId);
    if (!entry || entry.rounds === 0) return undefined;
    return Math.round(entry.damage / entry.rounds);
  }

  snapshot(): AdrSnapshot {
    return {
      round: this.round,
      mapName: this.mapName,
      entries: Object.fromEntries(this.entries),
      pending: Object.fromEntries(this.pending),
      ...(this.finalized ? { finalized: true } : {}),
    };
  }

  restore(snapshot: AdrSnapshot | null): void {
    if (!snapshot) return;
    const entries = new Map<string, Entry>();
    for (const [steamId, entry] of Object.entries(snapshot.entries ?? {})) {
      if (
        entry &&
        typeof entry.damage === 'number' &&
        Number.isFinite(entry.damage) &&
        typeof entry.rounds === 'number' &&
        Number.isFinite(entry.rounds)
      ) {
        entries.set(steamId, { damage: entry.damage, rounds: entry.rounds });
      }
    }
    const pending = new Map<string, number>();
    for (const [steamId, damage] of Object.entries(snapshot.pending ?? {})) {
      if (typeof damage === 'number' && Number.isFinite(damage)) {
        pending.set(steamId, Math.max(0, damage));
      }
    }
    this.entries = entries;
    this.pending = pending;
    this.round = snapshot.round;
    this.mapName = snapshot.mapName;
    this.finalized = snapshot.finalized === true;
  }

  /**
   * Fold pending observations plus `state`'s per-round damage into the
   * completed totals. Returns false when there was nothing to fold.
   */
  private fold(state: HudState): boolean {
    const folded = new Map<string, number>(this.pending);
    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        const observed = folded.get(player.steamId);
        const damage =
          observed !== undefined
            ? Math.max(observed, player.roundDamage)
            : player.roundDamage;
        folded.set(player.steamId, damage);
      }
    }
    if (folded.size === 0) return false;

    for (const [steamId, damage] of folded) {
      const entry = this.entries.get(steamId) ?? { damage: 0, rounds: 0 };
      entry.damage += damage;
      entry.rounds += 1;
      this.entries.set(steamId, entry);
    }
    this.pending.clear();
    return true;
  }

  private start(round: number, mapName: string): void {
    this.entries.clear();
    this.pending.clear();
    this.round = round;
    this.mapName = mapName;
    this.finalized = false;
  }
}
