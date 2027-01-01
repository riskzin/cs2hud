import { z } from 'zod';

/* ------------------------------------------------------------------ *
 * Domain types
 * ------------------------------------------------------------------ */

export type Side = 'CT' | 'T';
export type MatchFormat = 'BO1' | 'BO3' | 'BO5';
export type Source = 'mock' | 'gsi';

export type Phase =
  | 'freezetime'
  | 'live'
  | 'over'
  | 'gameover'
  | 'paused'
  | 'warmup'
  | 'unknown';

export type WeaponKind =
  | 'rifle'
  | 'sniper'
  | 'smg'
  | 'pistol'
  | 'shotgun'
  | 'lmg'
  | 'knife'
  | 'grenade'
  | 'c4'
  | 'other';

export type GrenadeKind = 'smoke' | 'flash' | 'he' | 'molotov' | 'decoy';

export interface Weapon {
  name: string;
  kind: WeaponKind;
  ammo?: number;
  reserve?: number;
  /**
   * GSI per-weapon `state`: true when this is the firearm the player is
   * holding (`active`, or `reloading` while reloading it), false when
   * holstered. Absent when the packet does not say, for grenades, or when the
   * held item is a knife/C4 (which the loadout omits).
   */
  active?: boolean;
  /** GSI `ammo_clip_max`: magazine capacity for this weapon. */
  magSize?: number;
}

export interface Grenades {
  smoke: number;
  flash: number;
  he: number;
  molotov: number;
  decoy: number;
}

export interface RadarPosition {
  /** Normalized 0..1 radar coordinate. */
  x: number;
  /** Normalized 0..1 radar coordinate. */
  y: number;
  /** Facing angle in degrees; absent when the packet has no forward vector. */
  angle?: number;
}

export interface WorldPosition {
  x: number;
  y: number;
  z: number;
}

export interface PlayerState {
  steamId: string;
  name: string;
  realName?: string;
  country?: string;
  photo?: string;
  /** Webcam/feed URL (image or MJPEG). Rendered only when cams are enabled. */
  cam?: string;
  team: Side;
  observerSlot: number;
  alive: boolean;
  health: number;
  armor: number;
  helmet: boolean;
  money: number;
  equipValue: number;
  kills: number;
  assists: number;
  deaths: number;
  /**
   * Average damage per completed round, accumulated server-side from GSI
   * `round_totaldmg`. Absent until at least one round has been folded for the
   * player; a real 0 average over >= 1 completed round stays 0.
   */
  adr?: number;
  roundKills: number;
  roundDamage: number;
  hasDefuseKit: boolean;
  weapons: Weapon[];
  grenades: Grenades;
  radar?: RadarPosition;
  worldPosition?: WorldPosition;
  flashed: number;
  /** Clan tag shown in GSI (`clan`), when present. */
  clan?: string;
  /** GSI `state.burning` > 0 (standing in fire). */
  burning?: boolean;
  /** GSI `state.smoked` > 0 (inside smoke). */
  smoked?: boolean;
  /** Headshot kills this round (`state.round_killhs`). */
  roundHeadshots?: number;
  /** Round MVPs (`match_stats.mvps`). */
  mvps?: number;
  /** Scoreboard score (`match_stats.score`). */
  score?: number;
  /** True while the player carries the C4 (detected from their weapons). */
  hasBomb?: boolean;
}

export interface TeamState {
  id: 'a' | 'b';
  name: string;
  shortName: string;
  color: string;
  side: Side;
  score: number;
  seriesScore: number;
  logo?: string;
  players: PlayerState[];
  money: number;
  equipValue: number;
  /** Estimated loss bonus from consecutive round losses (1400–3400). */
  lossBonus: number;
  alive: number;
  /** Tactical timeouts left (`timeouts_remaining`), when GSI reports it. */
  timeoutsRemaining?: number;
}

export interface VetoStep {
  map: string;
  action: 'pick' | 'ban' | 'decider';
  team?: 'a' | 'b';
}

export interface MatchState {
  format: MatchFormat;
  mapName: string;
  mapDisplayName: string;
  mapNumber: number;
  leftTeamId: 'a' | 'b';
  veto: VetoStep[];
  /** Broadcast kicker line, e.g. "IEM Cologne 2023 | Day 10". */
  event?: string;
  /** Stage / match label, e.g. "Grand Final". */
  stage?: string;
  /** Sponsor text or image URL under the focused-player card. */
  sponsor?: string;
}

export type BombStatus =
  | 'carried'
  | 'planted'
  | 'defused'
  | 'exploded'
  | 'dropped'
  | 'unknown';

export interface BombState {
  state: BombStatus;
  countdown: number;
  site?: 'A' | 'B';
  radar?: { x: number; y: number };
  /**
   * GSI reports `bomb.state = "defusing"` while a CT holds the defuse. That is
   * normalized to `state: "planted"` with `defusing: true` so timers and the
   * radar keep rendering the planted bomb.
   */
  defusing?: boolean;
  /** GSI `bomb.state = "planting"` (normalized to `state: "carried"`). */
  planting?: boolean;
}

export type RoundMethod =
  | 'bomb'
  | 'defuse'
  | 'elimination'
  | 'time'
  | 'unknown';

export interface RoundResult {
  round: number;
  winner: 'a' | 'b' | 'unknown';
  method: RoundMethod;
  scoreA: number;
  scoreB: number;
  /** Raw GSI round_wins outcome, e.g. `ct_win_defuse` or `t_win_bomb`. */
  reason?: string;
}

export type WorldGrenadeType =
  | 'smoke'
  | 'inferno'
  | 'firebomb'
  | 'flash'
  | 'he'
  | 'decoy'
  | 'other';

export interface WorldGrenade {
  id: string;
  type: WorldGrenadeType;
  side?: Side;
  /** True while the projectile is still moving (velocity not zero). */
  inFlight?: boolean;
  /** Normalized 0..1 radar coordinate. */
  x: number;
  y: number;
  flames?: Array<{ x: number; y: number }>;
  /** GSI `lifetime` in seconds (age of the entity), when reported. */
  lifetime?: number;
  /** GSI `effecttime` in seconds (smoke/decoy duration), when reported. */
  effectTime?: number;
}

export interface HudState {
  source: Source;
  updatedAt: number;
  round: number;
  maxRounds: number;
  phase: Phase;
  phaseEndsIn: number;
  focusSteamId?: string;
  teams: { a: TeamState; b: TeamState };
  match: MatchState;
  bomb: BombState;
  roundHistory: RoundResult[];
  grenades: WorldGrenade[];
  /** Raw GSI `map.phase`: warmup, live, intermission, gameover. */
  mapPhase?: string;
  /** Which side called the current tactical timeout (`timeout_ct` / `timeout_t`). */
  timeoutSide?: Side;
  /**
   * Model estimate of the CT side winning the current round (0..1), computed
   * from live GSI state by `ctWinProbability` in winprob.ts. Absent when no
   * model estimate is available.
   */
  winProbability?: number;
}

/* ------------------------------------------------------------------ *
 * GSI validation
 *
 * GSI is intentionally permissive here: Valve has never published a full
 * stable schema, and the payload varies by game mode. We validate the
 * envelope and the shapes we depend on, then normalize defensively.
 *
 * `player`/`allplayers` player records are deliberately opaque `z.any()`
 * records, so nested weapon fields (including `state` and `ammo_clip_max`)
 * pass through untouched; unknown-field tolerance stays per-payload.
 * ------------------------------------------------------------------ */

export const MAX_GSI_PLAYERS = 32;
export const MAX_GSI_WEAPONS = 32;
export const MAX_GSI_WORLD_GRENADES = 256;
export const MAX_GSI_FLAMES_PER_GRENADE = 80;
export const MAX_GSI_TOTAL_FLAMES = 320;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const gsiPayloadSchema = z
  .object({
    provider: z.record(z.string(), z.any()).optional(),
    map: z.record(z.string(), z.any()).optional(),
    round: z.record(z.string(), z.any()).optional(),
    player: z.record(z.string(), z.any()).optional(),
    allplayers: z
      .record(z.string(), z.record(z.string(), z.any()))
      .optional(),
    bomb: z.record(z.string(), z.any()).optional(),
    phase_countdowns: z.record(z.string(), z.any()).optional(),
    grenades: z.record(z.string(), z.any()).optional(),
  })
  .passthrough()
  .refine(
    (payload) =>
      payload.provider !== undefined ||
      payload.map !== undefined ||
      payload.allplayers !== undefined ||
      payload.player !== undefined,
    { message: 'Not a GSI payload' },
  )
  .refine(
    (payload) =>
      !payload.allplayers ||
      Object.keys(payload.allplayers).length <= MAX_GSI_PLAYERS,
    { message: `Too many players in GSI payload (max ${MAX_GSI_PLAYERS})` },
  )
  .refine(
    (payload) => {
      const records = [
        payload.player,
        ...Object.values(payload.allplayers ?? {}),
      ].filter((record) => record !== undefined);
      return records.every((record) => {
        if (!isPlainRecord(record)) return false;
        const weapons = record.weapons;
        return (
          weapons === undefined ||
          (isPlainRecord(weapons) &&
            Object.keys(weapons).length <= MAX_GSI_WEAPONS)
        );
      });
    },
    { message: `Too many weapons in a player record (max ${MAX_GSI_WEAPONS})` },
  )
  .refine(
    (payload) => {
      if (payload.grenades === undefined) return true;
      if (!isPlainRecord(payload.grenades)) return false;
      const entities = Object.values(payload.grenades);
      if (entities.length > MAX_GSI_WORLD_GRENADES) return false;
      let totalFlames = 0;
      for (const entity of entities) {
        if (!isPlainRecord(entity)) return false;
        const flames = entity.flames;
        if (flames === undefined) continue;
        if (!isPlainRecord(flames)) return false;
        const count = Object.keys(flames).length;
        if (count > MAX_GSI_FLAMES_PER_GRENADE) return false;
        totalFlames += count;
        if (totalFlames > MAX_GSI_TOTAL_FLAMES) return false;
      }
      return true;
    },
    { message: 'Too many world grenades or flames in GSI payload' },
  );

export type GsiPayload = z.infer<typeof gsiPayloadSchema>;

/* ------------------------------------------------------------------ *
 * Constants and helpers
 * ------------------------------------------------------------------ */

/* System accent palette (Apple dark-mode blue/amber) for the broadcast HUD. */
export const CT_COLOR = '#4da3ff';
export const T_COLOR = '#ffb340';

export const MAP_NAMES: Record<string, string> = {
  de_ancient: 'Ancient',
  de_anubis: 'Anubis',
  de_cache: 'Cache',
  de_dust2: 'Dust II',
  de_inferno: 'Inferno',
  de_mirage: 'Mirage',
  de_nuke: 'Nuke',
  de_overpass: 'Overpass',
  de_train: 'Train',
  de_vertigo: 'Vertigo',
};

export function mapDisplayName(mapName: string): string {
  if (!mapName) return 'Unknown map';
  return (
    MAP_NAMES[mapName] ??
    mapName
      .replace(/^(de|cs|ar)_/, '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

export function mapShortName(mapName: string): string {
  return mapName.replace(/^(de|cs|ar)_/, '').replace(/_/g, ' ').toUpperCase();
}

export * from './winprob';

/** Series wins needed to take the match (0 for BO1, where none are shown). */
export function seriesWinsNeeded(format: MatchFormat): number {
  return format === 'BO5' ? 3 : format === 'BO3' ? 2 : 0;
}

/** CS2 overtime is MR3: six rounds per overtime, first to four wins it. */
export const OVERTIME_MAX_ROUNDS = 6;

export interface OvertimeState {
  isOvertime: boolean;
  /** 1 for the first overtime, 2 for the second, ... 0 in regulation. */
  overtime: number;
  /** Score at which a team is on match point (in regulation or this overtime). */
  matchPointAtScore: number;
  /** Round index (1..6) inside the current overtime, 0 in regulation. */
  roundInOvertime: number;
}

/**
 * Overtime position for a one-based displayed round number. Mirrors CS2's
 * MR12 regulation + MR3 overtime rules (overtime keeps counting up: 25+).
 */
export function overtimeState(
  round: number,
  maxRounds = 24,
  overtimeRounds = OVERTIME_MAX_ROUNDS,
): OvertimeState {
  const safeRound = Math.max(0, Math.floor(round));
  const safeMax = Math.max(2, Math.floor(maxRounds));
  const safeOvertime = Math.max(2, Math.floor(overtimeRounds));
  if (safeRound <= safeMax) {
    return {
      isOvertime: false,
      overtime: 0,
      matchPointAtScore: Math.floor(safeMax / 2),
      roundInOvertime: 0,
    };
  }
  const roundsInOvertime = safeRound - safeMax;
  const overtime = Math.floor((roundsInOvertime - 1) / safeOvertime) + 1;
  return {
    isOvertime: true,
    overtime,
    matchPointAtScore:
      safeMax / 2 + safeOvertime / 2 + (overtime - 1) * (safeOvertime / 2),
    roundInOvertime: ((roundsInOvertime - 1) % safeOvertime) + 1,
  };
}

export function emptyGrenades(): Grenades {
  return { smoke: 0, flash: 0, he: 0, molotov: 0, decoy: 0 };
}

/* ------------------------------------------------------------------ *
 * Mock match
 *
 * The mock is intentionally realistic enough to design against: two
 * teams, a planted bomb, one dead player per side, a focused player,
 * and radar positions. The server animates the clock and radar drift.
 * ------------------------------------------------------------------ */

function mockWeapon(
  name: string,
  kind: WeaponKind,
  ammo?: number,
  reserve?: number,
): Weapon {
  return { name, kind, ammo, reserve };
}

function mockPlayer(
  base: Pick<PlayerState, 'steamId' | 'name' | 'team'> &
    Partial<PlayerState>,
): PlayerState {
  return {
    observerSlot: 0,
    alive: true,
    health: 100,
    armor: 0,
    helmet: false,
    money: 0,
    equipValue: 0,
    kills: 0,
    assists: 0,
    deaths: 0,
    adr: 0,
    roundKills: 0,
    roundDamage: 0,
    hasDefuseKit: false,
    weapons: [],
    grenades: emptyGrenades(),
    flashed: 0,
    ...base,
  };
}

function teamTotals(players: PlayerState[]) {
  return {
    money: players.reduce((sum, player) => sum + player.money, 0),
    equipValue: players.reduce((sum, player) => sum + player.equipValue, 0),
    alive: players.filter((player) => player.alive).length,
  };
}

export function createMockState(): HudState {
  const auroraPlayers: PlayerState[] = [
    mockPlayer({
      steamId: '76561198000000001',
      name: 'n0va',
      realName: 'Noah Varga',
      country: 'SE',
      team: 'CT',
      observerSlot: 0,
      health: 100,
      armor: 100,
      helmet: true,
      money: 4700,
      equipValue: 5200,
      kills: 18,
      assists: 4,
      deaths: 9,
      adr: 92,
      roundKills: 2,
      roundDamage: 198,
      hasDefuseKit: true,
      weapons: [
        mockWeapon('M4A1-S', 'rifle', 20, 40),
        mockWeapon('USP-S', 'pistol', 12, 24),
      ],
      grenades: { ...emptyGrenades(), smoke: 1, flash: 2 },
      radar: { x: 0.33, y: 0.63, angle: 42 },
    }),
    mockPlayer({
      steamId: '76561198000000002',
      name: 'kryo',
      realName: 'Elias Berg',
      country: 'SE',
      team: 'CT',
      observerSlot: 1,
      health: 76,
      armor: 100,
      helmet: true,
      money: 3250,
      equipValue: 4100,
      kills: 14,
      assists: 7,
      deaths: 11,
      adr: 78,
      roundKills: 1,
      roundDamage: 143,
      weapons: [
        mockWeapon('AWP', 'sniper', 3, 15),
        mockWeapon('Glock-18', 'pistol', 20, 120),
      ],
      grenades: { ...emptyGrenades(), flash: 1 },
      radar: { x: 0.42, y: 0.55, angle: 180 },
    }),
    mockPlayer({
      steamId: '76561198000000003',
      name: 'm1st',
      realName: 'Milo Chen',
      country: 'US',
      team: 'CT',
      observerSlot: 2,
      health: 100,
      armor: 50,
      helmet: false,
      money: 6100,
      equipValue: 3700,
      kills: 11,
      assists: 5,
      deaths: 8,
      adr: 64,
      roundDamage: 62,
      weapons: [
        mockWeapon('M4A4', 'rifle', 18, 30),
        mockWeapon('USP-S', 'pistol', 12, 24),
      ],
      grenades: { ...emptyGrenades(), smoke: 1, he: 1 },
      radar: { x: 0.28, y: 0.72, angle: 95 },
    }),
    mockPlayer({
      steamId: '76561198000000004',
      name: 'riven',
      realName: 'Riven Patel',
      country: 'GB',
      team: 'CT',
      observerSlot: 3,
      health: 34,
      armor: 0,
      helmet: false,
      money: 1900,
      equipValue: 700,
      kills: 9,
      assists: 3,
      deaths: 13,
      adr: 52,
      roundDamage: 48,
      weapons: [mockWeapon('Desert Eagle', 'pistol', 4, 21)],
      grenades: { ...emptyGrenades(), flash: 1 },
      radar: { x: 0.51, y: 0.48, angle: 270 },
    }),
    mockPlayer({
      steamId: '76561198000000005',
      name: 'solace',
      realName: 'Sofia Almeida',
      country: 'BR',
      team: 'CT',
      observerSlot: 4,
      alive: false,
      health: 0,
      armor: 0,
      money: 2400,
      equipValue: 0,
      kills: 7,
      assists: 6,
      deaths: 14,
      adr: 45,
      weapons: [mockWeapon('MAC-10', 'smg', 0, 0)],
      radar: { x: 0.6, y: 0.58, angle: 0 },
    }),
  ];

  const vantaPlayers: PlayerState[] = [
    mockPlayer({
      steamId: '76561198000000011',
      name: 'zephyr',
      realName: 'Zane Ortiz',
      country: 'US',
      team: 'T',
      observerSlot: 0,
      health: 100,
      armor: 100,
      helmet: true,
      money: 5200,
      equipValue: 4700,
      kills: 17,
      assists: 6,
      deaths: 10,
      adr: 88,
      roundKills: 2,
      roundDamage: 186,
      weapons: [
        mockWeapon('AK-47', 'rifle', 30, 90),
        mockWeapon('Glock-18', 'pistol', 20, 120),
      ],
      grenades: { ...emptyGrenades(), smoke: 1, flash: 1 },
      radar: { x: 0.66, y: 0.37, angle: 220 },
    }),
    mockPlayer({
      steamId: '76561198000000012',
      name: 'kx',
      realName: 'Kai Nakamura',
      country: 'JP',
      team: 'T',
      observerSlot: 1,
      health: 88,
      armor: 100,
      helmet: true,
      money: 4100,
      equipValue: 3900,
      kills: 13,
      assists: 8,
      deaths: 9,
      adr: 71,
      roundKills: 1,
      roundDamage: 121,
      weapons: [
        mockWeapon('Galil AR', 'rifle', 22, 35),
        mockWeapon('Glock-18', 'pistol', 20, 120),
      ],
      grenades: { ...emptyGrenades(), he: 1 },
      radar: { x: 0.73, y: 0.43, angle: 140 },
    }),
    mockPlayer({
      steamId: '76561198000000013',
      name: 'drift',
      realName: 'Dario Rossi',
      country: 'IT',
      team: 'T',
      observerSlot: 2,
      health: 100,
      armor: 100,
      helmet: true,
      money: 2900,
      equipValue: 2400,
      kills: 10,
      assists: 4,
      deaths: 12,
      adr: 59,
      weapons: [
        mockWeapon('UMP-45', 'smg', 25, 75),
        mockWeapon('Glock-18', 'pistol', 20, 120),
      ],
      grenades: { ...emptyGrenades(), flash: 2 },
      radar: { x: 0.58, y: 0.29, angle: 310 },
    }),
    mockPlayer({
      steamId: '76561198000000014',
      name: 'veil',
      realName: 'Vera Lind',
      country: 'DK',
      team: 'T',
      observerSlot: 3,
      health: 45,
      armor: 100,
      helmet: true,
      money: 1500,
      equipValue: 1100,
      kills: 8,
      assists: 9,
      deaths: 13,
      adr: 48,
      weapons: [mockWeapon('Glock-18', 'pistol', 7, 24)],
      grenades: { ...emptyGrenades(), flash: 1 },
      radar: { x: 0.8, y: 0.53, angle: 180 },
    }),
    mockPlayer({
      steamId: '76561198000000015',
      name: 'onyx',
      realName: 'Onyeka Balogun',
      country: 'NG',
      team: 'T',
      observerSlot: 4,
      alive: false,
      health: 0,
      armor: 0,
      money: 3800,
      equipValue: 0,
      kills: 6,
      assists: 5,
      deaths: 15,
      adr: 41,
      weapons: [mockWeapon('AK-47', 'rifle', 0, 0)],
      radar: { x: 0.7, y: 0.64, angle: 0 },
    }),
  ];

  const auroraTotals = teamTotals(auroraPlayers);
  const vantaTotals = teamTotals(vantaPlayers);

  // One settled smoke (B apps) and one burning molotov area so radar utility
  // styling can be designed and reviewed without CS2 running.
  const mockFlames = Array.from({ length: 16 }, (_, index) => {
    const angle = index * 2.39996;
    const radius = 0.038 * Math.sqrt((index + 1) / 16);
    return {
      x: 0.6 + Math.cos(angle) * radius,
      y: 0.42 + Math.sin(angle) * radius * 0.85,
    };
  });

  return {
    source: 'mock',
    updatedAt: Date.now(),
    round: 13,
    maxRounds: 24,
    phase: 'live',
    phaseEndsIn: 64,
    focusSteamId: auroraPlayers[0].steamId,
    teams: {
      a: {
        id: 'a',
        name: 'AURORA',
        shortName: 'AUR',
        color: CT_COLOR,
        side: 'CT',
        score: 7,
        seriesScore: 1,
        players: auroraPlayers,
        money: auroraTotals.money,
        equipValue: auroraTotals.equipValue,
        lossBonus: 1400,
        alive: auroraTotals.alive,
      },
      b: {
        id: 'b',
        name: 'VANTA',
        shortName: 'VNT',
        color: T_COLOR,
        side: 'T',
        score: 5,
        seriesScore: 0,
        players: vantaPlayers,
        money: vantaTotals.money,
        equipValue: vantaTotals.equipValue,
        lossBonus: 1900,
        alive: vantaTotals.alive,
      },
    },
    match: {
      format: 'BO3',
      mapName: 'de_mirage',
      mapDisplayName: 'Mirage',
      mapNumber: 2,
      leftTeamId: 'a',
      event: 'AURORA INVITATIONAL 2026 | DAY 2',
      stage: 'GRAND FINAL',
      veto: [
        { map: 'de_ancient', action: 'ban', team: 'b' },
        { map: 'de_mirage', action: 'pick', team: 'a' },
        { map: 'de_dust2', action: 'decider' },
      ],
    },
    bomb: {
      state: 'planted',
      countdown: 34,
      site: 'A',
      radar: { x: 0.34, y: 0.6 },
    },
    roundHistory: [],
    grenades: [
      {
        id: 'mock-smoke',
        type: 'smoke',
        side: 'T',
        inFlight: false,
        x: 0.47,
        y: 0.52,
      },
      {
        id: 'mock-inferno',
        type: 'inferno',
        side: 'T',
        x: 0.6,
        y: 0.42,
        flames: mockFlames,
      },
    ],
  };
}
