import type { HudState } from '@chudhud/shared';

interface Entry {
  damage: number;
  rounds: number;
}

export interface AdrSnapshot {
  round: number;
  mapName: string;
  entries: Record<string, Entry>;
}

/**
 * ADR is not in GSI; it has to be accumulated.
 *
 * `state.round_totaldmg` only covers the current round, so the tracker folds
 * the previous snapshot's damage into running totals whenever the round
 * number advances, then averages by completed rounds.
 *
 * Discontinuities (map change, demo rewind, a jump of more than one round)
 * reset the totals instead of producing an average across unrelated rounds.
 */
export class AdrTracker {
  private entries = new Map<string, Entry>();
  private round = 0;
  private mapName = '';

  reset(): void {
    this.entries.clear();
    this.round = 0;
    this.mapName = '';
  }

  /** Call before applying ADR to the incoming state. */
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
      for (const team of [previous.teams.a, previous.teams.b]) {
        for (const player of team.players) {
          const entry = this.entries.get(player.steamId) ?? {
            damage: 0,
            rounds: 0,
          };
          entry.damage += player.roundDamage;
          entry.rounds += 1;
          this.entries.set(player.steamId, entry);
        }
      }
      this.round = round;
    }

    this.mapName = mapName;
  }

  adrFor(steamId: string): number {
    const entry = this.entries.get(steamId);
    if (!entry || entry.rounds === 0) return 0;
    return Math.round(entry.damage / entry.rounds);
  }

  snapshot(): AdrSnapshot {
    return {
      round: this.round,
      mapName: this.mapName,
      entries: Object.fromEntries(this.entries),
    };
  }

  restore(snapshot: AdrSnapshot | null): void {
    if (!snapshot) return;
    this.entries = new Map(Object.entries(snapshot.entries));
    this.round = snapshot.round;
    this.mapName = snapshot.mapName;
  }

  private start(round: number, mapName: string): void {
    this.entries.clear();
    this.round = round;
    this.mapName = mapName;
  }
}
