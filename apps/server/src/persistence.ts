import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { HudState } from '@chudhud/shared';
import type { AdrSnapshot } from './adr';
import { writeFileAtomicSync } from './atomic-write';
import { matchOverridesSchema, type MatchOverrides } from './match';
import { boundTeamAssignment, type TeamAssignment } from './normalize';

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
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const finite = z.number().refine((value) => Number.isFinite(value), {
  message: 'Expected a finite number',
});
const shortString = z.string().max(2048);
const sideSchema = z.enum(['CT', 'T']);
const phaseSchema = z.enum([
  'freezetime',
  'live',
  'over',
  'gameover',
  'paused',
  'warmup',
  'unknown',
]);
const weaponKindSchema = z.enum([
  'rifle',
  'sniper',
  'smg',
  'pistol',
  'shotgun',
  'lmg',
  'knife',
  'grenade',
  'c4',
  'other',
]);
const grenadesSchema = z
  .object({
    smoke: finite,
    flash: finite,
    he: finite,
    molotov: finite,
    decoy: finite,
  })
  .passthrough();
const radarPositionSchema = z
  .object({
    x: finite,
    y: finite,
    angle: finite.optional(),
  })
  .passthrough();
const worldPositionSchema = z
  .object({
    x: finite,
    y: finite,
    z: finite,
  })
  .passthrough();
const weaponSchema = z
  .object({
    name: z.string(),
    kind: weaponKindSchema,
    ammo: finite.optional(),
    reserve: finite.optional(),
    active: z.boolean().optional(),
    magSize: finite.optional(),
  })
  .passthrough();
const playerSchema = z
  .object({
    steamId: z.string(),
    name: z.string(),
    realName: shortString.optional(),
    country: shortString.optional(),
    photo: shortString.optional(),
    cam: shortString.optional(),
    team: sideSchema,
    observerSlot: finite,
    alive: z.boolean(),
    health: finite,
    armor: finite,
    helmet: z.boolean(),
    money: finite,
    equipValue: finite,
    kills: finite,
    assists: finite,
    deaths: finite,
    adr: finite.optional(),
    roundKills: finite,
    roundDamage: finite,
    hasDefuseKit: z.boolean(),
    weapons: z.array(weaponSchema).max(32),
    grenades: grenadesSchema,
    radar: radarPositionSchema.optional(),
    worldPosition: worldPositionSchema.optional(),
    flashed: finite,
    clan: shortString.optional(),
    burning: z.boolean().optional(),
    smoked: z.boolean().optional(),
    roundHeadshots: finite.optional(),
    mvps: finite.optional(),
    score: finite.optional(),
    hasBomb: z.boolean().optional(),
  })
  .passthrough();
const teamSchema = z
  .object({
    id: z.enum(['a', 'b']),
    name: z.string(),
    shortName: z.string(),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    side: sideSchema,
    score: finite,
    seriesScore: finite,
    logo: shortString.optional(),
    players: z.array(playerSchema).max(32),
    money: finite,
    equipValue: finite,
    lossBonus: finite,
    alive: finite,
    timeoutsRemaining: finite.optional(),
  })
  .passthrough();
const vetoSchema = z
  .object({
    map: z.string(),
    action: z.enum(['pick', 'ban', 'decider']),
    team: z.enum(['a', 'b']).optional(),
  })
  .passthrough();
const matchSchema = z
  .object({
    format: z.enum(['BO1', 'BO3', 'BO5']),
    mapName: z.string(),
    mapDisplayName: z.string(),
    mapNumber: finite,
    leftTeamId: z.enum(['a', 'b']),
    veto: z.array(vetoSchema).max(32),
    event: shortString.optional(),
    stage: shortString.optional(),
    sponsor: shortString.optional(),
  })
  .passthrough();
const bombSchema = z
  .object({
    state: z.enum([
      'carried',
      'planted',
      'defused',
      'exploded',
      'dropped',
      'unknown',
    ]),
    countdown: finite,
    site: z.enum(['A', 'B']).optional(),
    radar: z.object({ x: finite, y: finite }).passthrough().optional(),
    defusing: z.boolean().optional(),
    planting: z.boolean().optional(),
  })
  .passthrough();
const roundResultSchema = z
  .object({
    round: finite,
    winner: z.enum(['a', 'b', 'unknown']),
    method: z.enum(['bomb', 'defuse', 'elimination', 'time', 'unknown']),
    scoreA: finite,
    scoreB: finite,
    reason: z.string().optional(),
  })
  .passthrough();
const worldGrenadeSchema = z
  .object({
    id: z.string(),
    type: z.enum([
      'smoke',
      'inferno',
      'firebomb',
      'flash',
      'he',
      'decoy',
      'other',
    ]),
    side: sideSchema.optional(),
    inFlight: z.boolean().optional(),
    x: finite,
    y: finite,
    flames: z
      .array(z.object({ x: finite, y: finite }).passthrough())
      .max(500)
      .optional(),
    lifetime: finite.optional(),
    effectTime: finite.optional(),
  })
  .passthrough();

export const hudStateSchema = z
  .object({
    source: z.enum(['mock', 'gsi']),
    updatedAt: finite,
    round: finite,
    maxRounds: finite.min(1),
    phase: phaseSchema,
    phaseEndsIn: finite,
    focusSteamId: z.string().optional(),
    teams: z
      .object({
        a: teamSchema,
        b: teamSchema,
      })
      .passthrough(),
    match: matchSchema,
    bomb: bombSchema,
    roundHistory: z.array(roundResultSchema).max(100),
    grenades: z.array(worldGrenadeSchema).max(300),
    mapPhase: z.string().optional(),
    timeoutSide: sideSchema.optional(),
    winProbability: finite.min(0).max(1).optional(),
  })
  .passthrough();

const adrEntrySchema = z
  .object({
    damage: finite,
    rounds: finite,
  })
  .passthrough();
const adrSnapshotSchema = z
  .object({
    round: finite,
    mapName: z.string(),
    entries: z.record(z.string(), adrEntrySchema),
    pending: z.record(z.string(), finite).optional(),
    finalized: z.boolean().optional(),
  })
  .passthrough();

function isHudState(value: unknown): value is HudState {
  return hudStateSchema.safeParse(value).success;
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

    const assignment = boundTeamAssignment(
      isRecord(parsed.assignment) ? parsed.assignment : {},
    );

    const parsedAdr = adrSnapshotSchema.safeParse(parsed.adr);
    const saved: PersistedState = {
      version: STATE_VERSION,
      savedAt:
        typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
          ? parsed.savedAt
          : 0,
      state: parsed.state === null ? null : hudStateSchema.parse(parsed.state),
      assignment,
      adr: parsedAdr.success ? (parsedAdr.data as AdrSnapshot) : null,
    };
    if (parsed.match !== undefined) {
      const parsedMatch = matchOverridesSchema.safeParse(parsed.match);
      saved.match = parsedMatch.success ? parsedMatch.data : {};
    }
    return saved;
  }

  save(data: PersistedState): void {
    writeFileAtomicSync(this.filePath, JSON.stringify(data));
  }
}
