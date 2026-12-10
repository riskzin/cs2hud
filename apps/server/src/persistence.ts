import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { HudState } from '@cs2-hud/shared';
import type { AdrSnapshot } from './adr';
import type { MatchOverrides } from './match';
import type { TeamAssignment } from './normalize';

export const STATE_VERSION = 3;

export interface PersistedState {
  version: number;
  savedAt: number;
  state: HudState | null;
  assignment: TeamAssignment;
  adr: AdrSnapshot | null;
  match?: MatchOverrides | null;
}

export interface StateRepository {
  load(): PersistedState | null;
  save(data: PersistedState): void;
}

/**
 * Small JSON file behind a repository interface.
 *
 * Phase 4 match/roster state goes in the same file, so the interface stays
 * narrow and the store never touches the filesystem directly.
 */
export class JsonStateRepository implements StateRepository {
  constructor(private readonly filePath: string) {}

  load(): PersistedState | null {
    try {
      const parsed = JSON.parse(
        readFileSync(this.filePath, 'utf8'),
      ) as PersistedState;
      if (!parsed || parsed.version !== STATE_VERSION) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  save(data: PersistedState): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, JSON.stringify(data));
    renameSync(temporary, this.filePath);
  }
}
