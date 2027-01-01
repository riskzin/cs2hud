import {
  CT_COLOR,
  MAX_GSI_FLAMES_PER_GRENADE,
  MAX_GSI_WEAPONS,
  MAX_GSI_WORLD_GRENADES,
  T_COLOR,
  emptyGrenades,
  mapDisplayName,
  type BombState,
  type BombStatus,
  type GrenadeKind,
  type Grenades,
  type GsiPayload,
  type HudState,
  type MatchFormat,
  type Phase,
  type PlayerState,
  type Side,
  type TeamState,
  type VetoStep,
  type Weapon,
  type WeaponKind,
  type WorldGrenade,
  type WorldGrenadeType,
  type WorldPosition,
} from '@chudhud/shared';
import {
  calibrationFor,
  inferBombSite,
  radarAngle,
  radarPoint,
  type Vec3,
} from './maps';

type AnyRecord = Record<string, any>;
export type TeamAssignment = Record<string, 'a' | 'b'>;

export const MAX_TEAM_ASSIGNMENTS = 64;

/**
 * Keep sticky team assignments bounded and deterministic. Current roster IDs
 * are retained first; remaining slots preserve the oldest prior assignments.
 */
export function boundTeamAssignment(
  source: Record<string, unknown>,
  priorityIds: Iterable<string> = [],
): TeamAssignment {
  const result: TeamAssignment = {};
  let count = 0;
  const add = (steamId: string, team: unknown) => {
    if (count >= MAX_TEAM_ASSIGNMENTS) return;
    if (team !== 'a' && team !== 'b') return;
    if (
      steamId === '__proto__' ||
      steamId === 'constructor' ||
      steamId === 'prototype'
    ) {
      return;
    }
    if (Object.prototype.hasOwnProperty.call(result, steamId)) return;
    result[steamId] = team;
    count += 1;
  };
  for (const steamId of priorityIds) {
    add(steamId, source[steamId]);
  }
  for (const [steamId, team] of Object.entries(source)) {
    add(steamId, team);
  }
  return result;
}

const WEAPON_ORDER: Record<WeaponKind, number> = {
  rifle: 0,
  sniper: 1,
  smg: 2,
  lmg: 3,
  shotgun: 4,
  pistol: 5,
  grenade: 6,
  knife: 7,
  c4: 8,
  other: 9,
};

const GRENADE_BY_NAME: Record<string, GrenadeKind> = {
  'Smoke Grenade': 'smoke',
  'weapon_smokegrenade': 'smoke',
  Flashbang: 'flash',
  weapon_flashbang: 'flash',
  'High Explosive Grenade': 'he',
  weapon_hegrenade: 'he',
  Molotov: 'molotov',
  weapon_molotov: 'molotov',
  'Incendiary Grenade': 'molotov',
  weapon_incgrenade: 'molotov',
  'Decoy Grenade': 'decoy',
  weapon_decoy: 'decoy',
};

/*
 * Live CS2 sends internal weapon ids (`weapon_m4a1_silencer`), while older
 * fixture payloads used display names. Map both to the label operators see.
 */
const WEAPON_DISPLAY_NAMES: Record<string, string> = {
  weapon_ak47: 'AK-47',
  weapon_aug: 'AUG',
  weapon_awp: 'AWP',
  weapon_bizon: 'PP-Bizon',
  weapon_cz75a: 'CZ75-Auto',
  weapon_decoy: 'Decoy Grenade',
  weapon_deagle: 'Desert Eagle',
  weapon_elite: 'Dual Berettas',
  weapon_famas: 'FAMAS',
  weapon_fiveseven: 'Five-SeveN',
  weapon_flashbang: 'Flashbang',
  weapon_g3sg1: 'G3SG1',
  weapon_galilar: 'Galil AR',
  weapon_glock: 'Glock-18',
  weapon_hegrenade: 'High Explosive Grenade',
  weapon_hkp2000: 'P2000',
  weapon_incgrenade: 'Incendiary Grenade',
  weapon_m249: 'M249',
  weapon_m4a1: 'M4A4',
  weapon_m4a1_silencer: 'M4A1-S',
  weapon_mac10: 'MAC-10',
  weapon_mag7: 'MAG-7',
  weapon_molotov: 'Molotov',
  weapon_mp5sd: 'MP5-SD',
  weapon_mp7: 'MP7',
  weapon_mp9: 'MP9',
  weapon_negev: 'Negev',
  weapon_nova: 'Nova',
  weapon_p250: 'P250',
  weapon_p90: 'P90',
  weapon_revolver: 'R8 Revolver',
  weapon_sawedoff: 'Sawed-Off',
  weapon_scar20: 'SCAR-20',
  weapon_sg556: 'SG 553',
  weapon_smokegrenade: 'Smoke Grenade',
  weapon_ssg08: 'SSG 08',
  weapon_taser: 'Zeus x27',
  weapon_tec9: 'Tec-9',
  weapon_ump45: 'UMP-45',
  weapon_usp_silencer: 'USP-S',
  weapon_xm1014: 'XM1014',
};

function weaponDisplayName(name: string): string {
  const mapped = WEAPON_DISPLAY_NAMES[name];
  if (mapped) return mapped;
  if (!name.startsWith('weapon_')) return name;
  return name
    .replace(/^weapon_/, '')
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/* ------------------------------------------------------------------ *
 * Primitive coercion
 * ------------------------------------------------------------------ */

function str(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function optionalNum(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function parsePosition(value: unknown): WorldPosition | undefined {
  if (typeof value !== 'string') return undefined;
  const parts = value.split(',').map((part) => Number(part.trim()));
  if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) {
    return undefined;
  }
  return { x: parts[0], y: parts[1], z: parts[2] };
}

/**
 * GSI `forward` is a unit vector ("-0.80, -0.53, -0.28"), not a yaw angle.
 * Convert it to the radar rotation used by the overlay.
 */
function headingFromForward(value: unknown): number | undefined {
  const forward = parsePosition(value);
  if (!forward) return undefined;
  const yaw = (Math.atan2(forward.y, forward.x) * 180) / Math.PI;
  return radarAngle(yaw);
}

/* ------------------------------------------------------------------ *
 * Weapons and grenades
 * ------------------------------------------------------------------ */

function weaponKind(type: string, name: string): WeaponKind {
  const haystack = `${type} ${name}`.toLowerCase();
  if (haystack.includes('sniper')) return 'sniper';
  if (haystack.includes('submachine') || haystack.includes('smg')) return 'smg';
  if (haystack.includes('machine gun') || haystack.includes('lmg')) return 'lmg';
  if (haystack.includes('shotgun')) return 'shotgun';
  if (haystack.includes('rifle')) return 'rifle';
  if (haystack.includes('pistol')) return 'pistol';
  if (haystack.includes('knife')) return 'knife';
  if (haystack.includes('grenade')) return 'grenade';
  if (haystack.includes('c4') || haystack.includes('bomb')) return 'c4';
  return 'other';
}

function readWeapons(raw: AnyRecord | undefined): Weapon[] {
  if (!raw || typeof raw !== 'object') return [];

  const weapons: Weapon[] = [];

  for (const value of Object.values(raw).slice(0, MAX_GSI_WEAPONS)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as AnyRecord;
    const name = weaponDisplayName(str(entry.name));
    if (!name) continue;

    const kind = weaponKind(str(entry.type), name);
    if (kind === 'knife' || kind === 'c4') continue;

    const rawState = str(entry.state).toLowerCase();
    // GSI marks whatever is in hand as `active`, including a cooked grenade.
    // Grenades are not firearms, so only guns carry `active`; while a grenade
    // (or knife/C4, omitted above) is held no displayed firearm is active and
    // consumers fall back to the first weapon. A gun being reloaded is still
    // the held weapon (state "reloading").
    const active =
      kind === 'grenade'
        ? undefined
        : rawState === 'active' || rawState === 'reloading'
          ? true
          : rawState === 'holstered'
            ? false
            : undefined;
    const magSize = optionalNum(entry.ammo_clip_max);

    weapons.push({
      name,
      kind,
      ammo: optionalNum(entry.ammo_clip),
      reserve: optionalNum(entry.ammo_reserve),
      ...(active !== undefined ? { active } : {}),
      ...(magSize !== undefined ? { magSize } : {}),
    });
  }

  // Sort by kind for a stable loadout order. `active` (from GSI `state`) is
  // reported per weapon rather than reordering: when the held item is a
  // knife/C4 (omitted above) no displayed weapon is marked active, and
  // consumers fall back to the first entry.
  return weapons.sort((a, b) => WEAPON_ORDER[a.kind] - WEAPON_ORDER[b.kind]);
}

function readGrenades(weapons: Weapon[]): Grenades {
  const grenades = emptyGrenades();
  for (const weapon of weapons) {
    const kind = GRENADE_BY_NAME[weapon.name];
    if (kind) grenades[kind] += 1;
  }
  return grenades;
}

/* ------------------------------------------------------------------ *
 * Players and teams
 * ------------------------------------------------------------------ */

function hasBombWeapon(raw: AnyRecord | undefined): boolean {
  if (!raw || typeof raw !== 'object') return false;
  for (const value of Object.values(raw)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as AnyRecord;
    const type = str(entry.type).toLowerCase();
    const rawName = str(entry.name).toLowerCase();
    if (type === 'c4' || rawName === 'weapon_c4' || rawName.includes('c4')) {
      return true;
    }
  }
  return false;
}

function readPlayer(
  steamId: string,
  raw: AnyRecord,
  fallbackTeam: Side,
  fallbackObserverSlot = 0,
): PlayerState {
  const state = (raw.state ?? {}) as AnyRecord;
  const matchStats = (raw.match_stats ?? {}) as AnyRecord;
  const health = num(state.health, 0);
  const weapons = readWeapons(raw.weapons as AnyRecord | undefined);
  const team: Side =
    raw.team === 'T' ? 'T' : raw.team === 'CT' ? 'CT' : fallbackTeam;
  const rawSlot = optionalNum(raw.observer_slot);
  const clan = str(raw.clan).trim();

  return {
    steamId,
    name: str(raw.name, steamId),
    team,
    observerSlot: rawSlot !== undefined ? rawSlot : fallbackObserverSlot,
    alive: health > 0,
    health,
    armor: num(state.armor, 0),
    helmet: bool(state.helmet),
    money: num(state.money, 0),
    equipValue: num(state.equip_value, 0),
    kills: num(matchStats.kills, 0),
    assists: num(matchStats.assists, 0),
    deaths: num(matchStats.deaths, 0),
    // GSI does not expose ADR; the store fills it in from AdrTracker and omits
    // it until at least one round has been folded.
    roundKills: num(state.round_kills, 0),
    roundDamage: num(state.round_totaldmg, 0),
    hasDefuseKit: bool(state.defusekit),
    weapons,
    grenades: readGrenades(weapons),
    worldPosition: parsePosition(raw.position),
    flashed: num(state.flashed, 0),
    ...(clan ? { clan } : {}),
    burning: num(state.burning, 0) > 0,
    smoked: num(state.smoked, 0) > 0,
    roundHeadshots: num(state.round_killhs, 0),
    mvps: num(matchStats.mvps, 0),
    score: num(matchStats.score, 0),
    hasBomb: hasBombWeapon(raw.weapons as AnyRecord | undefined),
  };
}

function majoritySide(players: PlayerState[], fallback: Side): Side {
  if (players.length === 0) return fallback;
  const ct = players.filter((player) => player.team === 'CT').length;
  const t = players.length - ct;
  if (ct === t) return fallback;
  return ct > t ? 'CT' : 'T';
}

function shortNameFor(name: string, fallback: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9]/g, '');
  if (!cleaned) return fallback;
  if (name.trim().length <= 4) return name.trim().toUpperCase();
  return cleaned.slice(0, 3).toUpperCase();
}

function teamNameForSide(
  rawMap: AnyRecord,
  side: Side,
  previousName: string | undefined,
): string {
  const rawName = str(
    side === 'CT' ? rawMap.team_ct?.name : rawMap.team_t?.name,
  ).trim();
  const generic = ['ct', 't', 'counter-terrorists', 'terrorists'];

  if (rawName && !generic.includes(rawName.toLowerCase())) return rawName;
  if (previousName && !['CT', 'T'].includes(previousName)) return previousName;
  return side;
}

function scoreForSide(
  rawMap: AnyRecord,
  side: Side,
  fallback: number,
): number {
  const team = side === 'CT' ? rawMap.team_ct : rawMap.team_t;
  const score = optionalNum(team?.score);
  return score !== undefined ? score : fallback;
}

function seriesWinsForSide(rawMap: AnyRecord, side: Side): number | undefined {
  const team = side === 'CT' ? rawMap.team_ct : rawMap.team_t;
  return optionalNum(team?.matches_won_this_series);
}

/** CS2 loss bonus: 1400, 1900, 2400, 2900, 3400 for 0–4+ straight losses. */
function lossBonusForSide(rawMap: AnyRecord, side: Side): number | undefined {
  const team = side === 'CT' ? rawMap.team_ct : rawMap.team_t;
  const streakValue = optionalNum(team?.consecutive_round_losses);
  if (streakValue === undefined) return undefined;
  const streak = Math.min(4, Math.max(0, Math.floor(streakValue)));
  return 1400 + streak * 500;
}

function makeTeam(
  id: 'a' | 'b',
  name: string,
  side: Side,
  score: number,
  players: PlayerState[],
  previousTeam: TeamState | undefined,
  seriesScore: number | undefined,
  lossBonus: number | undefined,
  timeoutsRemaining: number | undefined,
): TeamState {
  const sorted = [...players].sort(
    (a, b) => a.observerSlot - b.observerSlot,
  );

  return {
    id,
    name,
    shortName: shortNameFor(name, id.toUpperCase()),
    // Team colour is sticky per team id, like the roster: the first-seen side
    // picks it, then it never swaps at halftime (CT/T stays explicit via side).
    color: previousTeam?.color ?? (side === 'CT' ? CT_COLOR : T_COLOR),
    side,
    score,
    seriesScore: seriesScore ?? previousTeam?.seriesScore ?? 0,
    logo: previousTeam?.logo,
    players: sorted,
    money: sorted.reduce((sum, player) => sum + (player.money ?? 0), 0),
    equipValue: sorted.reduce(
      (sum, player) => sum + (player.equipValue ?? 0),
      0,
    ),
    lossBonus: lossBonus ?? previousTeam?.lossBonus ?? 1400,
    alive: sorted.filter((player) => player.alive).length,
    ...(timeoutsRemaining !== undefined ? { timeoutsRemaining } : {}),
  };
}

function timeoutsForSide(
  rawMap: AnyRecord,
  side: Side,
  previous: HudState | null,
): number | undefined {
  const rawTeam = side === 'CT' ? rawMap.team_ct : rawMap.team_t;
  const fromPacket = optionalNum(rawTeam?.timeouts_remaining);
  if (fromPacket !== undefined) return fromPacket;

  if (!previous) return undefined;
  const sideTeam =
    previous.teams.a.side === side ? previous.teams.a : previous.teams.b;
  return sideTeam.timeoutsRemaining;
}

/* ------------------------------------------------------------------ *
 * Bombs and phases
 * ------------------------------------------------------------------ */

function normalizePhase(value: string): Phase {
  switch (value.toLowerCase()) {
    case 'freezetime':
      return 'freezetime';
    case 'live':
    case 'bomb':
    case 'defuse':
      return 'live';
    case 'over':
      return 'over';
    case 'gameover':
      return 'gameover';
    case 'paused':
    case 'timeout':
    case 'timeout_ct':
    case 'timeout_t':
      return 'paused';
    case 'warmup':
      return 'warmup';
    default:
      return 'unknown';
  }
}

function normalizeBomb(value: string): BombStatus {
  const normalized = value.toLowerCase();
  if (
    normalized === 'carried' ||
    normalized === 'planted' ||
    normalized === 'defused' ||
    normalized === 'exploded' ||
    normalized === 'dropped'
  ) {
    return normalized;
  }
  return 'unknown';
}

/** GSI entity type aliases -> normalized radar type. */
const WORLD_GRENADE_TYPES: Record<
  string,
  Exclude<WorldGrenadeType, 'other'>
> = {
  smoke: 'smoke',
  inferno: 'inferno',
  incgrenade: 'inferno',
  firebomb: 'firebomb',
  molotov: 'firebomb',
  incendiary: 'firebomb',
  flashbang: 'flash',
  flash: 'flash',
  frag: 'he',
  hegrenade: 'he',
  he: 'he',
  decoy: 'decoy',
};

function vectorDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * CS2 sometimes reports inferno flame positions wildly off target. The flame
 * entity id embeds a lower-precision position, so fall back to it when the
 * reported positions disagree with the id by more than 512 units.
 */
function flamePositionFromId(id: string): Vec3 | undefined {
  const parts = id
    .replace(/^flame_/i, '')
    .replace(/p/gi, '')
    .replace(/n/gi, '-')
    .split('_')
    .map((part) => Number(part));
  if (parts.length < 3) return undefined;
  const [x, y, z] = parts;
  if (![x, y, z].every((value) => Number.isFinite(value))) return undefined;
  return { x, y, z };
}

function readInfernoFlames(
  rawFlames: Record<string, unknown>,
  calibration: NonNullable<ReturnType<typeof calibrationFor>>,
): Array<{ x: number; y: number }> {
  const entries = Object.entries(rawFlames).slice(0, MAX_GSI_FLAMES_PER_GRENADE);
  if (entries.length === 0) return [];

  const reported = entries.map(([flameId, value]) => ({
    flameId,
    position: parsePosition(value),
  }));
  const firstReported = reported.find((entry) => entry.position)?.position;
  const firstRough = flamePositionFromId(entries[0][0]);
  const useIds = Boolean(
    firstRough &&
      firstReported &&
      vectorDistance(firstRough, firstReported) > 512,
  );

  const flames: Array<{ x: number; y: number }> = [];
  for (const entry of reported) {
    const position =
      (useIds ? flamePositionFromId(entry.flameId) : undefined) ??
      entry.position;
    if (position) flames.push(radarPoint(calibration, position));
  }
  return flames;
}

/**
 * GSI `grenades` (enabled with `allgrenades`) lists world grenade entities:
 * smoke, inferno (with flame positions), firebombs and in-flight utility.
 * Dropped defuse kits and weapons are not exposed at all.
 */
function readWorldGrenades(
  raw: Record<string, AnyRecord>,
  players: PlayerState[],
  calibration: ReturnType<typeof calibrationFor>,
): WorldGrenade[] {
  if (!calibration) return [];

  const sideBySteam = new Map(players.map((player) => [player.steamId, player.team]));
  const grenades: WorldGrenade[] = [];

  for (const [id, entity] of Object.entries(raw).slice(0, MAX_GSI_WORLD_GRENADES)) {
    const type = WORLD_GRENADE_TYPES[str(entity?.type).toLowerCase()];
    if (!type) continue;

    const position = parsePosition(entity.position);
    if (!position) continue;

    const velocity = parsePosition(entity.velocity);
    const inFlight =
      Boolean(velocity) &&
      (velocity!.x !== 0 || velocity!.y !== 0 || velocity!.z !== 0);

    const point = radarPoint(calibration, position);
    const side = sideBySteam.get(str(entity.owner));
    const lifetime = optionalNum(entity.lifetime);
    const effectTime = optionalNum(entity.effecttime);
    const timing = {
      ...(lifetime !== undefined ? { lifetime } : {}),
      ...(effectTime !== undefined ? { effectTime } : {}),
    };

    if (type === 'inferno') {
      const flames = readInfernoFlames(
        (entity.flames ?? {}) as Record<string, unknown>,
        calibration,
      );
      grenades.push({ id, type, side, ...point, flames, ...timing });
    } else {
      grenades.push({ id, type, side, ...point, inFlight, ...timing });
    }
  }

  return grenades;
}

/* ------------------------------------------------------------------ *
 * Main normalizer
 * ------------------------------------------------------------------ */

export interface NormalizeResult {
  state: HudState;
  assignment: TeamAssignment;
}

export function normalizeGsi(
  raw: GsiPayload,
  previous: HudState | null,
  previousAssignment: TeamAssignment = {},
): NormalizeResult {
  const rawMap = (raw.map ?? {}) as AnyRecord;
  const rawRound = (raw.round ?? {}) as AnyRecord;
  const rawPlayer = (raw.player ?? {}) as AnyRecord;
  const rawBomb = (raw.bomb ?? {}) as AnyRecord;
  const rawPhase = (raw.phase_countdowns ?? {}) as AnyRecord;
  const rawAll = (raw.allplayers ?? {}) as Record<string, AnyRecord>;
  const now = Date.now();

  const rawPlayers: Record<string, AnyRecord> =
    Object.keys(rawAll).length > 0
      ? rawAll
      : Object.keys(rawPlayer).length > 0
        ? { [str(rawPlayer.steamid, 'focus')]: rawPlayer }
        : {};
  const hasPlayerSection = Object.keys(rawPlayers).length > 0;
  const hasMapSection = raw.map !== undefined && Object.keys(rawMap).length > 0;
  const hasRoundSection =
    raw.round !== undefined && Object.keys(rawRound).length > 0;
  const hasBombSection =
    raw.bomb !== undefined && Object.keys(rawBomb).length > 0;
  const hasPhaseSection =
    raw.phase_countdowns !== undefined &&
    Object.keys(raw.phase_countdowns ?? {}).length > 0;
  const hasGrenadeSection = raw.grenades !== undefined;

  /*
   * GSI sends content-free heartbeats. Keep the last good snapshot for those,
   * but process any supplied map/round/phase/bomb/grenade section even when
   * the packet has no player data.
   */
  if (
    previous &&
    !hasPlayerSection &&
    !hasMapSection &&
    !hasRoundSection &&
    !hasBombSection &&
    !hasPhaseSection &&
    !hasGrenadeSection
  ) {
    return { state: previous, assignment: previousAssignment };
  }

  const packetMapName = str(rawMap.name).trim();
  const mapName =
    packetMapName || previous?.match.mapName || 'de_unknown';
  const calibration = calibrationFor(mapName);
  const mapChanged = Boolean(previous && previous.match.mapName !== mapName);
  const sameMapAsPrevious = !previous || !mapChanged;

  /*
   * Team identity is sticky. We assign each SteamID to team A or B once,
   * then keep that assignment across halftime side swaps. This prevents
   * the left/right strips from swapping when CT/T switch.
   */
  const baseAssignment: TeamAssignment = { ...previousAssignment };
  if (previous) {
    for (const team of [previous.teams.a, previous.teams.b]) {
      for (const player of team.players) {
        if (!baseAssignment[player.steamId]) {
          baseAssignment[player.steamId] = team.id;
        }
      }
    }
  }
  const assignment: TeamAssignment = { ...baseAssignment };
  const firstAssignment = Object.keys(baseAssignment).length === 0;

  for (const [steamId, rawP] of Object.entries(rawPlayers)) {
    if (
      steamId === '__proto__' ||
      steamId === 'constructor' ||
      steamId === 'prototype' ||
      Object.prototype.hasOwnProperty.call(assignment, steamId)
    ) {
      continue;
    }

    const side: Side = rawP.team === 'T' ? 'T' : 'CT';

    if (firstAssignment) {
      assignment[steamId] = side === 'CT' ? 'a' : 'b';
      continue;
    }

    const aSide = previous?.teams.a.side ?? 'CT';
    const bSide = previous?.teams.b.side ?? 'T';
    assignment[steamId] =
      side === aSide ? 'a' : side === bSide ? 'b' : side === 'CT' ? 'a' : 'b';
  }

  // CS2 can omit observer_slot for a packet (e.g. while a player dies or
  // disconnects); keep the last known slot so strips don't reshuffle.
  const previousSlots = new Map<string, number>();
  if (previous) {
    for (const team of [previous.teams.a, previous.teams.b]) {
      for (const player of team.players) {
        previousSlots.set(player.steamId, player.observerSlot);
      }
    }
  }

  let players: PlayerState[];
  if (hasPlayerSection) {
    players = Object.entries(rawPlayers).map(([steamId, rawP]) => {
      const player = readPlayer(
        steamId,
        rawP,
        'CT',
        previousSlots.get(steamId) ?? 0,
      );
      if (calibration && player.worldPosition) {
        const heading = headingFromForward(rawP.forward);
        player.radar = {
          ...radarPoint(calibration, player.worldPosition),
          ...(heading !== undefined ? { angle: heading } : {}),
        };
      }
      return player;
    });
  } else {
    players = previous
      ? [previous.teams.a, previous.teams.b].flatMap((team) =>
          team.players.map((player) => structuredClone(player)),
        )
      : [];
  }

  const boundedAssignment = boundTeamAssignment(
    assignment,
    hasPlayerSection
      ? Object.keys(rawPlayers)
      : players.map((player) => player.steamId),
  );

  const aPlayers = players.filter(
    (player) => boundedAssignment[player.steamId] === 'a',
  );
  const bPlayers = players.filter(
    (player) => boundedAssignment[player.steamId] === 'b',
  );

  const fallbackASide = previous?.teams.a.side ?? 'CT';
  const aSide = hasPlayerSection
    ? majoritySide(aPlayers, fallbackASide)
    : fallbackASide;
  const bSide: Side = aSide === 'CT' ? 'T' : 'CT';

  const aName = teamNameForSide(rawMap, aSide, previous?.teams.a.name);
  const bName = teamNameForSide(rawMap, bSide, previous?.teams.b.name);

  const teamA = makeTeam(
    'a',
    aName,
    aSide,
    scoreForSide(rawMap, aSide, previous?.teams.a.score ?? 0),
    aPlayers,
    previous?.teams.a,
    seriesWinsForSide(rawMap, aSide),
    lossBonusForSide(rawMap, aSide),
    timeoutsForSide(rawMap, aSide, previous),
  );
  const teamB = makeTeam(
    'b',
    bName,
    bSide,
    scoreForSide(rawMap, bSide, previous?.teams.b.score ?? 0),
    bPlayers,
    previous?.teams.b,
    seriesWinsForSide(rawMap, bSide),
    lossBonusForSide(rawMap, bSide),
    timeoutsForSide(rawMap, bSide, previous),
  );

  const focusFromPacket = str(rawPlayer.steamid);
  const focusCandidates = [focusFromPacket, previous?.focusSteamId ?? ''];
  let focusSteamId = focusCandidates.find(
    (candidate) =>
      candidate && players.some((player) => player.steamId === candidate),
  );

  if (!focusSteamId) {
    const fallback =
      aPlayers.find((player) => player.alive) ??
      bPlayers.find((player) => player.alive) ??
      aPlayers[0] ??
      bPlayers[0] ??
      players[0];
    focusSteamId = fallback?.steamId;
  }

  /*
   * CS2 `map.round` is the number of completed rounds: the displayed round is
   * `map.round + 1` while a round is live/freezetime, and `map.round` once the
   * round is over or the map is in gameover (the counter already advanced).
   */
  const rawMapRound = optionalNum(rawMap.round);
  const rawMaxRounds = optionalNum(rawMap.num_rounds);
  const maxRounds =
    rawMaxRounds !== undefined && rawMaxRounds > 0
      ? Math.max(1, Math.floor(rawMaxRounds))
      : Math.max(1, previous?.maxRounds ?? 24);
  const hasPhaseField =
    Object.prototype.hasOwnProperty.call(rawPhase, 'phase') ||
    Object.prototype.hasOwnProperty.call(rawRound, 'phase') ||
    Object.prototype.hasOwnProperty.call(rawMap, 'phase');
  const explicitPhase = Object.prototype.hasOwnProperty.call(rawPhase, 'phase')
    ? str(rawPhase.phase)
    : Object.prototype.hasOwnProperty.call(rawRound, 'phase')
      ? str(rawRound.phase)
      : str(rawMap.phase);
  const phase = hasPhaseField
    ? normalizePhase(explicitPhase)
    : previous?.phase ?? 'unknown';
  const rawPhaseName = str(rawPhase.phase).toLowerCase();
  const timeoutSide: Side | undefined =
    rawPhaseName === 'timeout_ct'
      ? 'CT'
      : rawPhaseName === 'timeout_t'
        ? 'T'
        : phase === 'paused' && previous?.phase === 'paused'
          ? previous.timeoutSide
          : undefined;
  const mapPhase =
    str(rawMap.phase) || (sameMapAsPrevious ? previous?.mapPhase : undefined);
  const roundLocked =
    explicitPhase.toLowerCase() === 'over' ||
    phase === 'over' ||
    phase === 'gameover' ||
    mapPhase === 'gameover';
  const round =
    rawMapRound !== undefined
      ? Math.max(0, Math.floor(rawMapRound)) + (roundLocked ? 0 : 1)
      : rawRound.round !== undefined
        ? num(rawRound.round, previous?.round ?? 0)
        : previous?.round ?? 0;
  const rawPhaseEndsIn = optionalNum(rawPhase.phase_ends_in);
  const phaseEndsIn =
    rawPhaseEndsIn !== undefined
      ? Math.max(0, rawPhaseEndsIn)
      : previous && phase === previous.phase
        ? previous.phaseEndsIn
        : 0;

  /*
   * GSI bomb states include `defusing` and `planting` in addition to the base
   * states. Defusing maps onto the planted bomb (timer + radar keep showing)
   * with a flag; planting maps onto carried with a flag.
   */
  let bomb: BombState;
  const explicitBombState = str(rawBomb.state).trim().toLowerCase();
  if (!explicitBombState && previous && !mapChanged) {
    bomb = structuredClone(previous.bomb);
    const rawCountdown = optionalNum(rawBomb.countdown);
    if (rawCountdown !== undefined && bomb.state === 'planted') {
      bomb.countdown = Math.max(0, rawCountdown);
    }
  } else {
    const rawBombState = explicitBombState || 'unknown';
    const bombDefusing = rawBombState === 'defusing';
    const bombPlanting = rawBombState === 'planting';
    const bombStatus = normalizeBomb(
      bombDefusing ? 'planted' : bombPlanting ? 'carried' : rawBombState,
    );

    // GSI briefly omits bomb.countdown around a defuse being cut off or the
    // explosion; estimate the remaining time from the previous snapshot.
    const rawBombCountdown = optionalNum(rawBomb.countdown);
    let bombCountdown: number;
    if (rawBombCountdown !== undefined) {
      bombCountdown = Math.max(0, rawBombCountdown);
    } else if (
      bombStatus === 'planted' &&
      previous &&
      sameMapAsPrevious &&
      previous.bomb.state === 'planted' &&
      previous.bomb.countdown > 0
    ) {
      const elapsed = Math.max(0, (now - previous.updatedAt) / 1000);
      bombCountdown = Math.max(0, previous.bomb.countdown - elapsed);
    } else {
      bombCountdown = 0;
    }

    const bombCarrier = players.find(
      (player) => player.steamId === str(rawBomb.player),
    );
    const bombWorld =
      parsePosition(rawBomb.position) ?? bombCarrier?.worldPosition;
    const previousPlanted =
      previous && sameMapAsPrevious && previous.bomb.state === 'planted'
        ? previous.bomb
        : undefined;
    const radar =
      calibration && bombWorld
        ? radarPoint(calibration, bombWorld)
        : previousPlanted?.radar;
    const site =
      bombStatus === 'planted'
        ? calibration && bombWorld
          ? inferBombSite(calibration, bombWorld)
          : previousPlanted?.site
        : undefined;

    bomb = {
      state: bombStatus,
      countdown: bombCountdown,
      ...(bombDefusing ? { defusing: true } : {}),
      ...(bombPlanting ? { planting: true } : {}),
      ...(radar ? { radar } : {}),
      ...(site ? { site } : {}),
    };
  }

  const grenades = hasGrenadeSection
    ? readWorldGrenades(
        (raw.grenades ?? {}) as Record<string, AnyRecord>,
        players,
        calibration,
      )
    : sameMapAsPrevious
      ? structuredClone(previous?.grenades ?? [])
      : [];

  const previousMatch = previous?.match;
  const veto: VetoStep[] = previousMatch?.veto ?? [];

  /*
   * Live packets carry the series shape: num_matches_to_win_series (1/2/3)
   * and per-team matches_won_this_series. Use them when present, but let the
   * control plane's persisted values win when the field is missing.
   */
  const matchesToWin = optionalNum(rawMap.num_matches_to_win_series);
  const formatFromGsi: MatchFormat | undefined =
    matchesToWin === 1
      ? 'BO1'
      : matchesToWin === 2
        ? 'BO3'
        : matchesToWin === 3
          ? 'BO5'
          : undefined;

  const format = formatFromGsi ?? previousMatch?.format ?? 'BO1';
  // A BO1 has no second map; only series formats advance on a map change.
  const mapNumber =
    format === 'BO1'
      ? 1
      : previousMatch
        ? mapChanged
          ? previousMatch.mapNumber + 1
          : previousMatch.mapNumber
        : 1;

  return {
    assignment: boundedAssignment,
    state: {
      source: 'gsi',
      updatedAt: now,
      round,
      maxRounds,
      phase,
      phaseEndsIn,
      ...(mapPhase ? { mapPhase } : {}),
      ...(timeoutSide ? { timeoutSide } : {}),
      focusSteamId,
      teams: { a: teamA, b: teamB },
      match: {
        format,
        mapName,
        mapDisplayName: mapDisplayName(mapName),
        mapNumber,
        leftTeamId: previousMatch?.leftTeamId ?? 'a',
        veto,
        event: previousMatch?.event,
        stage: previousMatch?.stage,
        sponsor: previousMatch?.sponsor,
      },
      bomb,
      roundHistory: sameMapAsPrevious
        ? structuredClone(previous?.roundHistory ?? [])
        : [],
      grenades,
    },
  };
}
