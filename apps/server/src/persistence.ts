import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { HudState } from '@chudhud/shared';
import type { AdrSnapshot } from './adr';
import { matchOverridesSchema, type MatchOverrides } from './match';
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Minimal shape check so a hand-edited or truncated file cannot crash boot. */
function isHudState(value: unknown): value is HudState {
  if (!isRecord(value)) return false;
  const teams = value.teams;
  return (
    typeof value.round === 'number' &&
    isRecord(teams) &&
    isRecord(teams.a) &&
    isRecord(teams.b) &&
    Array.isArray((teams.a as Record<string, unknown>).players) &&
    Array.isArray((teams.b as Record<string, unknown>).players) &&
    isRecord(value.match) &&
    Array.isArray(value.roundHistory) &&
    Array.isArray(value.grenades)
  );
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch {
      return null;
    }

    if (!isRecord(parsed) || parsed.version !== STATE_VERSION) return null;
    if (parsed.state !== null && !isHudState(parsed.state)) return null;

    const assignment: TeamAssignment = {};
    if (isRecord(parsed.assignment)) {
      for (const [steamId, team] of Object.entries(parsed.assignment)) {
        if ((team === 'a' || team === 'b') && Object.keys(assignment).length < 64) {
          assignment[steamId] = team;
        }
      }
    }

    const saved: PersistedState = {
      version: STATE_VERSION,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
      state: (parsed.state as HudState | null) ?? null,
      assignment,
      adr:
        isRecord(parsed.adr) &&
        typeof parsed.adr.round === 'number' &&
        typeof parsed.adr.mapName === 'string' &&
        isRecord(parsed.adr.entries)
          ? (parsed.adr as unknown as AdrSnapshot)
          : null,
    };
    if (parsed.match !== undefined) {
      const parsedMatch = matchOverridesSchema.safeParse(parsed.match);
      saved.match = parsedMatch.success ? parsedMatch.data : {};
    }
    return saved;
  }

  save(data: PersistedState): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, JSON.stringify(data));
    renameSync(temporary, this.filePath);
  }
}
