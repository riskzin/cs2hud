import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CT_COLOR, T_COLOR, gsiPayloadSchema, type GsiPayload } from '@chudhud/shared';
import {
  boundTeamAssignment,
  MAX_TEAM_ASSIGNMENTS,
  normalizeGsi,
} from '../src/normalize';

type Raw = Record<string, any>;

/* ------------------------------------------------------------------ *
 * Payload builders
 *
 * These mirror the shape CS2 actually sends (see fixtures/gsi-mirage.json)
 * so a test failure means the normalizer changed, not that the test input
 * drifted away from reality.
 * ------------------------------------------------------------------ */

function player(
  steamId: string,
  name: string,
  team: 'CT' | 'T',
  extra: Raw = {},
): Raw {
  const { position, weapons, state, match_stats, ...rest } = extra;
  return {
    steamid: steamId,
    name,
    team,
    observer_slot: 0,
    activity: 'playing',
    state: {
      health: 100,
      armor: 100,
      helmet: true,
      money: 4000,
      equip_value: 3000,
      round_kills: 0,
      round_totaldmg: 0,
      defusekit: false,
      ...(state ?? {}),
    },
    match_stats: { kills: 10, assists: 2, deaths: 5, ...(match_stats ?? {}) },
    weapons: weapons ?? {},
    ...(position ? { position } : {}),
    ...rest,
  };
}

function roster(prefix: string, names: string[], team: 'CT' | 'T'): Raw[] {
  return names.map((name, index) =>
    player(`${prefix}${index}`, name, team, { observer_slot: index }),
  );
}

interface PacketOptions {
  mapName?: string;
  mapPhase?: string;
  round?: number;
  numRounds?: number;
  ctName?: string;
  tName?: string;
  ctScore?: number;
  tScore?: number;
  ctTimeouts?: number;
  tTimeouts?: number;
  matchesToWin?: number;
  seriesWonCt?: number;
  seriesWonT?: number;
  roundWins?: Record<string, string>;
  players?: Raw[];
  bomb?: Raw;
  grenades?: Record<string, Raw>;
  phase?: string;
  phaseEndsIn?: string;
  roundPhase?: string;
  winTeam?: string;
  roundBomb?: string;
}

function packet(options: PacketOptions = {}): GsiPayload {
  const players = options.players ?? [];
  return {
    provider: { name: 'Counter-Strike: Global Offensive', appid: 730 },
    map: {
      mode: 'competitive',
      name: options.mapName ?? 'de_mirage',
      phase: options.mapPhase ?? 'live',
      round: options.round ?? 1,
      num_rounds: options.numRounds ?? 24,
      team_ct: {
        name: options.ctName ?? '',
        score: options.ctScore ?? 0,
        ...(options.ctTimeouts !== undefined
          ? { timeouts_remaining: options.ctTimeouts }
          : {}),
        ...(options.seriesWonCt !== undefined
          ? { matches_won_this_series: options.seriesWonCt }
          : {}),
      },
      team_t: {
        name: options.tName ?? '',
        score: options.tScore ?? 0,
        ...(options.tTimeouts !== undefined
          ? { timeouts_remaining: options.tTimeouts }
          : {}),
        ...(options.seriesWonT !== undefined
          ? { matches_won_this_series: options.seriesWonT }
          : {}),
      },
      ...(options.matchesToWin !== undefined
        ? { num_matches_to_win_series: options.matchesToWin }
        : {}),
      ...(options.roundWins ? { round_wins: options.roundWins } : {}),
    },
    round: {
      phase: options.roundPhase ?? 'live',
      ...(options.winTeam ? { win_team: options.winTeam } : {}),
      ...(options.roundBomb ? { bomb: options.roundBomb } : {}),
    },
    allplayers: Object.fromEntries(
      players.map((entry) => [String(entry.steamid), entry]),
    ),
    ...(options.bomb ? { bomb: options.bomb } : {}),
    ...(options.grenades ? { grenades: options.grenades } : {}),
    phase_countdowns: {
      phase: options.phase ?? 'live',
      phase_ends_in: options.phaseEndsIn ?? '60.0',
    },
  };
}

function loadFixture(): GsiPayload {
  const raw = readFileSync(
    new URL('./fixtures/gsi-mirage.json', import.meta.url),
    'utf8',
  );
  return JSON.parse(raw) as GsiPayload;
}

const HALFTIME_A = ['n0va', 'kryo', 'm1st', 'riven', 'solace'];
const HALFTIME_B = ['zephyr', 'kx', 'drift', 'veil', 'onyx'];

/* ------------------------------------------------------------------ *
 * Envelope validation
 * ------------------------------------------------------------------ */

describe('GSI envelope schema', () => {
  it('accepts the real Mirage fixture', () => {
    assert.equal(gsiPayloadSchema.safeParse(loadFixture()).success, true);
  });

  it('rejects empty or unrelated envelopes but accepts GSI sections', () => {
    assert.equal(gsiPayloadSchema.safeParse({}).success, false);
    assert.equal(
      gsiPayloadSchema.safeParse({ extra: { anything: true } }).success,
      false,
    );
    assert.equal(
      gsiPayloadSchema.safeParse({ provider: { appid: 730 } }).success,
      true,
    );
    assert.equal(
      gsiPayloadSchema.safeParse({ map: { name: 'de_mirage' } }).success,
      true,
    );
  });

  it('caps the number of players in an allplayers section', () => {
    const players = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `p${index}`,
          { name: `p${index}` },
        ]),
      );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        allplayers: players(32),
      }).success,
      true,
    );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        allplayers: players(33),
      }).success,
      false,
    );
  });

  it('rejects a malformed allplayers section', () => {
    const result = gsiPayloadSchema.safeParse({ allplayers: { abc: 5 } });
    assert.equal(result.success, false);
  });

  it('caps per-player weapons, world grenades, and flame data', () => {
    const weapons = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `weapon_${index}`,
          { name: `weapon_${index}` },
        ]),
      );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        allplayers: { p1: { weapons: weapons(32) } },
      }).success,
      true,
    );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        allplayers: { p1: { weapons: weapons(33) } },
      }).success,
      false,
    );

    const entities = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `g${index}`,
          { type: 'smoke' },
        ]),
      );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        grenades: entities(256),
      }).success,
      true,
    );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        grenades: entities(257),
      }).success,
      false,
    );

    const flames = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `flame_${index}`,
          '0, 0, 0',
        ]),
      );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        grenades: { fire: { type: 'inferno', flames: flames(80) } },
      }).success,
      true,
    );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        grenades: { fire: { type: 'inferno', flames: flames(81) } },
      }).success,
      false,
    );
    assert.equal(
      gsiPayloadSchema.safeParse({
        map: { name: 'de_mirage' },
        grenades: Object.fromEntries(
          Array.from({ length: 5 }, (_, index) => [
            `fire${index}`,
            { type: 'inferno', flames: flames(80) },
          ]),
        ),
      }).success,
      false,
    );
  });
});

/* ------------------------------------------------------------------ *
 * Real fixture
 * ------------------------------------------------------------------ */

describe('normalizeGsi (real Mirage fixture)', () => {
  const result = normalizeGsi(loadFixture(), null);
  const state = result.state;

  it('marks the source as gsi and maps the map name', () => {
    assert.equal(state.source, 'gsi');
    assert.equal(state.match.mapName, 'de_mirage');
    assert.equal(state.match.mapDisplayName, 'Mirage');
  });

  it('reads round, phase and timer', () => {
    // CS2 map.round is zero-based (completed rounds): raw 17 live is round 18.
    assert.equal(state.round, 18);
    assert.equal(state.maxRounds, 24);
    assert.equal(state.phase, 'live');
    assert.equal(state.phaseEndsIn, 42.3);
  });

  it('splits teams by side with the raw scores and names', () => {
    assert.equal(state.teams.a.name, 'AURORA');
    assert.equal(state.teams.a.side, 'CT');
    assert.equal(state.teams.a.score, 9);
    assert.equal(state.teams.a.shortName, 'AUR');

    assert.equal(state.teams.b.name, 'VANTA');
    assert.equal(state.teams.b.side, 'T');
    assert.equal(state.teams.b.score, 7);
    assert.equal(state.teams.b.shortName, 'VAN');
  });

  it('normalizes the players present in the packet', () => {
    assert.equal(state.teams.a.players.length, 2);
    assert.equal(state.teams.b.players.length, 2);

    const n0va = state.teams.a.players.find((p) => p.name === 'n0va');
    assert.ok(n0va);
    assert.equal(n0va.health, 100);
    assert.equal(n0va.armor, 100);
    assert.equal(n0va.helmet, true);
    assert.equal(n0va.money, 4700);
    assert.equal(n0va.kills, 18);
    assert.equal(n0va.assists, 4);
    assert.equal(n0va.deaths, 9);
    assert.equal(n0va.roundDamage, 198);
    assert.equal(n0va.hasDefuseKit, true);
    assert.equal(n0va.adr, undefined, 'ADR is not available from GSI');
    assert.equal('adr' in n0va, false, 'unavailable ADR is omitted, not zero');
    assert.deepEqual(n0va.weapons.map((w) => w.name), ['M4A1-S', 'USP-S']);
    assert.deepEqual(n0va.worldPosition, { x: -123.45, y: 678.9, z: 0 });
  });

  it('maps per-weapon state and ammo_clip_max from the payload', () => {
    const n0va = state.teams.a.players.find((p) => p.name === 'n0va');
    assert.ok(n0va);
    const rifle = n0va.weapons.find((w) => w.name === 'M4A1-S');
    const pistol = n0va.weapons.find((w) => w.name === 'USP-S');
    assert.ok(rifle);
    assert.ok(pistol);
    assert.equal(rifle.active, true);
    assert.equal(rifle.magSize, 25);
    assert.equal(pistol.active, false);
    assert.equal(pistol.magSize, 12);
  });

  it('marks a 0 HP player dead and totals money/alive per team', () => {
    const onyx = state.teams.b.players.find((p) => p.name === 'onyx');
    assert.ok(onyx);
    assert.equal(onyx.alive, false);
    assert.equal(state.teams.b.alive, 1);
    assert.equal(state.teams.a.alive, 2);
    assert.equal(
      state.teams.a.money,
      state.teams.a.players.reduce((sum, p) => sum + p.money, 0),
    );
  });

  it('reads the planted bomb, countdown, and inferred site', () => {
    assert.equal(state.bomb.state, 'planted');
    assert.equal(state.bomb.countdown, 28.5);
    assert.equal(state.bomb.site, 'B', 'site is inferred from the position');
    assert.ok(state.bomb.radar, 'bomb gets a radar point');
  });

  it('picks the packet focus player', () => {
    assert.equal(state.focusSteamId, '76561198000000001');
  });

  it('derives the series shape from the map section', () => {
    assert.equal(state.match.format, 'BO3');
    assert.equal(state.match.mapNumber, 1);
    assert.deepEqual(state.match.veto, []);
    assert.equal(state.teams.a.seriesScore, 1);
    assert.equal(state.teams.b.seriesScore, 0);
  });
});

/* ------------------------------------------------------------------ *
 * Sticky identity
 * ------------------------------------------------------------------ */

describe('sticky team identity', () => {
  const first = packet({
    round: 12,
    ctName: 'AURORA',
    tName: 'VANTA',
    ctScore: 7,
    tScore: 5,
    players: [
      ...roster('a', HALFTIME_A, 'CT'),
      ...roster('b', HALFTIME_B, 'T'),
    ],
  });
  const firstResult = normalizeGsi(first, null);

  it('assigns first-seen CT players to team a and T players to team b', () => {
    assert.equal(firstResult.state.teams.a.side, 'CT');
    assert.equal(firstResult.state.teams.b.side, 'T');
    assert.deepEqual(
      firstResult.state.teams.a.players.map((p) => p.name),
      HALFTIME_A,
    );
    assert.deepEqual(
      firstResult.state.teams.b.players.map((p) => p.name),
      HALFTIME_B,
    );
  });

  it('keeps rosters on the same side after halftime sides swap', () => {
    const second = packet({
      round: 13,
      ctName: 'VANTA',
      tName: 'AURORA',
      ctScore: 9,
      tScore: 8,
      players: [
        ...roster('a', HALFTIME_A, 'T'),
        ...roster('b', HALFTIME_B, 'CT'),
      ],
    });

    const { state, assignment } = normalizeGsi(
      second,
      firstResult.state,
      firstResult.assignment,
    );

    assert.deepEqual(
      state.teams.a.players.map((p) => p.name),
      HALFTIME_A,
      'team a roster must not rotate at halftime',
    );
    assert.deepEqual(
      state.teams.b.players.map((p) => p.name),
      HALFTIME_B,
    );
    assert.equal(state.teams.a.side, 'T');
    assert.equal(state.teams.b.side, 'CT');
    assert.equal(
      state.teams.a.color,
      CT_COLOR,
      'team colour is sticky: team a keeps its first-seen CT colour at halftime',
    );
    assert.equal(
      state.teams.b.color,
      T_COLOR,
      'team colour is sticky: team b keeps its first-seen T colour at halftime',
    );
    assert.equal(state.teams.a.name, 'AURORA');
    assert.equal(state.teams.b.name, 'VANTA');
    assert.equal(state.teams.a.score, 8);
    assert.equal(state.teams.b.score, 9);
    assert.deepEqual(assignment, firstResult.assignment);
  });

  it('keeps roster order stable when players change side', () => {
    const second = packet({
      round: 13,
      ctName: 'VANTA',
      tName: 'AURORA',
      ctScore: 9,
      tScore: 8,
      players: [
        ...roster('a', HALFTIME_A, 'T').reverse(),
        ...roster('b', HALFTIME_B, 'CT'),
      ],
    });
    const { state } = normalizeGsi(
      second,
      firstResult.state,
      firstResult.assignment,
    );
    assert.deepEqual(
      state.teams.a.players.map((p) => p.name),
      HALFTIME_A,
      'observer slot ordering keeps the strip stable',
    );
  });

  it('assigns a substitute to the side that is currently on their team', () => {
    // Chain the halftime packet so "previous" reflects post-swap sides.
    const halftime = normalizeGsi(
      packet({
        round: 13,
        ctName: 'VANTA',
        tName: 'AURORA',
        ctScore: 9,
        tScore: 8,
        players: [
          ...roster('a', HALFTIME_A, 'T'),
          ...roster('b', HALFTIME_B, 'CT'),
        ],
      }),
      firstResult.state,
      firstResult.assignment,
    );

    const substitute = packet({
      round: 14,
      ctName: 'VANTA',
      tName: 'AURORA',
      ctScore: 9,
      tScore: 8,
      players: [
        ...roster('a', HALFTIME_A, 'T'),
        ...roster('b', HALFTIME_B, 'CT'),
        player('sub1', 'stand-in', 'CT'),
      ],
    });
    const { state, assignment } = normalizeGsi(
      substitute,
      halftime.state,
      halftime.assignment,
    );
    assert.ok(state.teams.b.players.some((p) => p.name === 'stand-in'));
    assert.ok(!state.teams.a.players.some((p) => p.name === 'stand-in'));
    assert.equal(assignment.sub1, 'b');
  });
});

/* ------------------------------------------------------------------ *
 * Partial data
 * ------------------------------------------------------------------ */

describe('partial packets', () => {
  const first = packet({
    ctName: 'AURORA',
    tName: 'VANTA',
    ctScore: 3,
    tScore: 2,
    players: [
      ...roster('a', HALFTIME_A, 'CT'),
      ...roster('b', HALFTIME_B, 'T'),
    ],
  });
  const firstResult = normalizeGsi(first, null);

  it('falls back to the single player section when allplayers is absent', () => {
    const single: GsiPayload = {
      map: {
        name: 'de_mirage',
        round: 6,
        team_ct: { name: 'AURORA', score: 4 },
        team_t: { name: 'VANTA', score: 2 },
      },
      player: player('76561198000000009', 'n0va', 'CT', {
        observer_slot: 0,
      }),
    };

    const { state, assignment } = normalizeGsi(
      single,
      firstResult.state,
      firstResult.assignment,
    );

    assert.equal(state.source, 'gsi');
    assert.equal(state.focusSteamId, '76561198000000009');
    assert.equal(state.teams.a.players.length, 1);
    assert.equal(state.teams.a.name, 'AURORA');
    assert.equal(state.match.mapDisplayName, 'Mirage');
    assert.deepEqual(assignment, {
      ...firstResult.assignment,
      '76561198000000009': 'a',
    });
  });

  it('retains map and identity when the packet has no map section', () => {
    const playerOnly: GsiPayload = {
      player: player('a0', 'n0va', 'T'),
    };
    const { state } = normalizeGsi(
      playerOnly,
      firstResult.state,
      firstResult.assignment,
    );

    assert.equal(state.match.mapName, 'de_mirage');
    assert.equal(state.match.mapDisplayName, 'Mirage');
    assert.equal(state.teams.a.name, 'AURORA');
    assert.equal(state.teams.b.name, 'VANTA');
  });

  it('keeps the previous focus when the packet has no focus player', () => {
    const noFocus = packet({
      round: 7,
      ctName: 'AURORA',
      tName: 'VANTA',
      ctScore: 4,
      tScore: 3,
      players: [
        ...roster('a', HALFTIME_A, 'CT'),
        ...roster('b', HALFTIME_B, 'T'),
      ],
    });
    const { state } = normalizeGsi(
      noFocus,
      firstResult.state,
      firstResult.assignment,
    );
    assert.equal(state.focusSteamId, firstResult.state.focusSteamId);
  });

  it('falls back to the first alive player when nothing is focused', () => {
    const empty = packet({ round: 8, players: [] });
    const { state } = normalizeGsi(empty, null);
    assert.equal(state.focusSteamId, undefined);
  });

  it('keeps scores, phase, and bomb when a player-only packet omits them', () => {
    const planted = normalizeGsi(
      packet({
        round: 0,
        ctScore: 3,
        tScore: 2,
        players: [
          ...roster('a', HALFTIME_A, 'CT'),
          ...roster('b', HALFTIME_B, 'T'),
        ],
        bomb: { state: 'planted', countdown: 20, position: '-440, -2168, -168' },
      }),
      null,
    );

    const playerOnly: GsiPayload = {
      player: player('a0', 'n0va', 'CT', { observer_slot: 0 }),
    };
    const result = normalizeGsi(
      playerOnly,
      planted.state,
      planted.assignment,
    );

    assert.equal(result.state.teams.a.score, 3);
    assert.equal(result.state.teams.b.score, 2);
    assert.equal(result.state.phase, 'live');
    assert.equal(result.state.bomb.state, 'planted');
    assert.equal(result.state.bomb.countdown, 20);
    assert.equal(result.state.round, 1);
  });

  it('processes a map-only round end and updates scores, phase, and bomb', () => {
    const planted = normalizeGsi(
      packet({
        round: 0,
        ctScore: 3,
        tScore: 2,
        players: [
          ...roster('a', HALFTIME_A, 'CT'),
          ...roster('b', HALFTIME_B, 'T'),
        ],
        bomb: { state: 'planted', countdown: 20, position: '-440, -2168, -168' },
      }),
      null,
    );

    const mapOnly: GsiPayload = {
      map: {
        name: 'de_mirage',
        round: 1,
        team_ct: { name: 'AURORA', score: 3 },
        team_t: { name: 'VANTA', score: 4 },
      },
      round: { phase: 'over', bomb: 'exploded' },
      phase_countdowns: { phase: 'over', phase_ends_in: '0' },
      bomb: { state: 'exploded', countdown: 0 },
    };
    const result = normalizeGsi(mapOnly, planted.state, planted.assignment);

    assert.equal(result.state.round, 1);
    assert.equal(result.state.phase, 'over');
    assert.equal(result.state.teams.a.score, 3);
    assert.equal(result.state.teams.b.score, 4);
    assert.equal(result.state.bomb.state, 'exploded');
    assert.equal(result.state.teams.a.players.length, 5);
    assert.equal(result.state.teams.b.players.length, 5);
    assert.deepEqual(result.assignment, planted.assignment);
  });
});

describe('sticky assignment lifecycle', () => {
  it('bounds runtime assignments consistently and prioritizes the current roster', () => {
    const existing: Record<string, 'a' | 'b'> = {};
    for (let index = 0; index < MAX_TEAM_ASSIGNMENTS; index += 1) {
      existing[`old${index}`] = index % 2 === 0 ? 'a' : 'b';
    }
    existing.newPlayer = 'a';
    const bounded = boundTeamAssignment(existing, ['newPlayer']);
    assert.equal(Object.keys(bounded).length, MAX_TEAM_ASSIGNMENTS);
    assert.equal(bounded.newPlayer, 'a');
    assert.equal('old63' in bounded, false);
    assert.equal('old62' in bounded, true);
  });

  it('ignores prototype-polluting keys in persisted assignments', () => {
    const unsafe = JSON.parse(
      '{"__proto__":"a","constructor":"b","prototype":"a","safe":"b"}',
    ) as Record<string, unknown>;
    const bounded = boundTeamAssignment(unsafe);
    assert.deepEqual(bounded, { safe: 'b' });
    assert.equal(Object.getPrototypeOf(bounded), Object.prototype);
  });
});

/* ------------------------------------------------------------------ *
 * Phases
 * ------------------------------------------------------------------ */

describe('phase normalization', () => {
  const cases: Array<[string, string]> = [
    ['freezetime', 'freezetime'],
    ['live', 'live'],
    ['bomb', 'live'],
    ['defuse', 'live'],
    ['over', 'over'],
    ['gameover', 'gameover'],
    ['paused', 'paused'],
    ['timeout', 'paused'],
    ['timeout_ct', 'paused'],
    ['timeout_t', 'paused'],
    ['warmup', 'warmup'],
    ['', 'unknown'],
  ];

  for (const [raw, expected] of cases) {
    it(`maps phase "${raw || '(empty)'}" to ${expected}`, () => {
      const { state } = normalizeGsi(packet({ phase: raw }), null);
      assert.equal(state.phase, expected);
    });
  }

  it('records which side called a tactical timeout', () => {
    const ct = normalizeGsi(packet({ phase: 'timeout_ct' }), null).state;
    assert.equal(ct.phase, 'paused');
    assert.equal(ct.timeoutSide, 'CT');

    const t = normalizeGsi(packet({ phase: 'timeout_t' }), null).state;
    assert.equal(t.phase, 'paused');
    assert.equal(t.timeoutSide, 'T');

    const generic = normalizeGsi(packet({ phase: 'paused' }), null).state;
    assert.equal(generic.phase, 'paused');
    assert.equal(generic.timeoutSide, undefined);
  });

  it('reads map.phase (warmup, intermission, gameover)', () => {
    const raw: GsiPayload = {
      map: {
        name: 'de_mirage',
        round: 0,
        phase: 'warmup',
        team_ct: {},
        team_t: {},
      },
      phase_countdowns: { phase: 'warmup', phase_ends_in: '-20.0' },
      allplayers: {
        a0: player('a0', 'p', 'CT'),
      },
    };
    const { state } = normalizeGsi(raw, null);
    assert.equal(state.mapPhase, 'warmup');
    assert.equal(state.phase, 'warmup');
    assert.equal(state.phaseEndsIn, 0);
  });

  it('uses the round section when phase_countdowns is missing', () => {
    const raw: GsiPayload = {
      map: { name: 'de_dust2', round: 5, team_ct: {}, team_t: {} },
      round: { phase: 'freezetime' },
    };
    const { state } = normalizeGsi(raw, null);
    assert.equal(state.phase, 'freezetime');
  });

  it('clamps a negative phase countdown to zero', () => {
    const { state } = normalizeGsi(
      packet({ phase: 'over', phaseEndsIn: '-3.5' }),
      null,
    );
    assert.equal(state.phaseEndsIn, 0);
  });
});

/* ------------------------------------------------------------------ *
 * Overtime and map changes
 * ------------------------------------------------------------------ */

describe('overtime and map changes', () => {
  it('does not clamp round numbers past regulation', () => {
    const { state } = normalizeGsi(
      packet({ round: 27, numRounds: 24, ctScore: 15, tScore: 15 }),
      null,
    );
    assert.equal(state.round, 28);
    assert.equal(state.maxRounds, 24);
  });

  it('falls back to the previous or default maxRounds when num_rounds is zero', () => {
    const withPlayer = (options: PacketOptions = {}) =>
      packet({
        ...options,
        players: [player('p1', 'p1', 'CT')],
      });

    const zero = withPlayer({ round: 3, numRounds: 0 });
    zero.map = { ...(zero.map as Raw), num_rounds: 0 };
    assert.equal(normalizeGsi(zero, null).state.maxRounds, 24);

    const stringZero = withPlayer({ round: 3 });
    stringZero.map = { ...(stringZero.map as Raw), num_rounds: '0' };
    assert.equal(normalizeGsi(stringZero, null).state.maxRounds, 24);

    const previous = normalizeGsi(
      withPlayer({ round: 3, numRounds: 30 }),
      null,
    ).state;
    assert.equal(previous.maxRounds, 30);
    assert.equal(normalizeGsi(zero, previous).state.maxRounds, 30);

    const positive = withPlayer({ round: 3, numRounds: 16 });
    assert.equal(normalizeGsi(positive, null).state.maxRounds, 16);
  });

  it('does not carry mapPhase from the previous map when the new packet omits it', () => {
    const previous = normalizeGsi(
      packet({
        mapName: 'de_mirage',
        mapPhase: 'gameover',
        round: 24,
        phase: 'over',
        roundPhase: 'over',
        players: [player('p1', 'p1', 'CT')],
      }),
      null,
    ).state;
    assert.equal(previous.mapPhase, 'gameover');

    const nextRaw = packet({
      mapName: 'de_inferno',
      round: 0,
      players: [player('p1', 'p1', 'CT')],
    });
    delete (nextRaw.map as Raw).phase;
    const next = normalizeGsi(nextRaw, previous).state;
    assert.equal(next.match.mapName, 'de_inferno');
    assert.equal(next.mapPhase, undefined);
    assert.equal(next.round, 1);
  });

  it('counts the display round from zero-based map.round', () => {
    const live = normalizeGsi(packet({ round: 0, phase: 'live' }), null);
    assert.equal(live.state.round, 1, 'raw 0 live is round 1');

    const over = normalizeGsi(packet({ round: 1, phase: 'over' }), null);
    assert.equal(over.state.round, 1, 'during round-over map.round already advanced');

    const nextFreeze = normalizeGsi(packet({ round: 1, phase: 'freezetime' }), null);
    assert.equal(nextFreeze.state.round, 2);

    const gameover = normalizeGsi(
      {
        ...packet({ round: 24, phase: 'over' }),
        map: {
          ...(packet({ round: 24 }).map as Raw),
          phase: 'gameover',
        },
      },
      null,
    );
    assert.equal(gameover.state.round, 24, 'gameover keeps the final round number');
    assert.equal(gameover.state.phase, 'over');
    assert.equal(gameover.state.mapPhase, 'gameover');
  });

  it('updates the map while preserving assignment and series metadata', () => {
    const mirage = packet({
      mapName: 'de_mirage',
      round: 24,
      ctName: 'AURORA',
      tName: 'VANTA',
      ctScore: 13,
      tScore: 11,
      players: [
        ...roster('a', HALFTIME_A, 'CT'),
        ...roster('b', HALFTIME_B, 'T'),
      ],
    });
    const first = normalizeGsi(mirage, null);

    const previous = {
      ...first.state,
      match: {
        ...first.state.match,
        format: 'BO3' as const,
        mapNumber: 1,
        veto: [
          { map: 'de_ancient', action: 'ban' as const, team: 'b' as const },
          { map: 'de_dust2', action: 'pick' as const, team: 'a' as const },
        ],
      },
    };

    const inferno = packet({
      mapName: 'de_inferno',
      round: 0,
      ctName: 'AURORA',
      tName: 'VANTA',
      ctScore: 0,
      tScore: 0,
      players: [
        ...roster('a', HALFTIME_A, 'CT'),
        ...roster('b', HALFTIME_B, 'T'),
      ],
    });

    const { state } = normalizeGsi(inferno, previous, first.assignment);
    assert.equal(state.match.mapName, 'de_inferno');
    assert.equal(state.match.mapDisplayName, 'Inferno');
    assert.equal(state.round, 1);
    assert.equal(state.match.format, 'BO3');
    assert.deepEqual(state.match.veto, previous.match.veto);
    assert.deepEqual(
      state.teams.a.players.map((p) => p.name),
      HALFTIME_A,
    );
  });
});

/* ------------------------------------------------------------------ *
 * Bomb
 * ------------------------------------------------------------------ */

describe('bomb normalization', () => {
  const statuses = [
    'carried',
    'planted',
    'defused',
    'exploded',
    'dropped',
  ];

  for (const status of statuses) {
    it(`accepts "${status}"`, () => {
      const { state } = normalizeGsi(
        packet({ bomb: { state: status, countdown: '10.5' } }),
        null,
      );
      assert.equal(state.bomb.state, status);
      assert.equal(state.bomb.countdown, 10.5);
    });
  }

  it('maps an unknown status to "unknown" instead of throwing', () => {
    const { state } = normalizeGsi(
      packet({ bomb: { state: 'teleporting' } }),
      null,
    );
    assert.equal(state.bomb.state, 'unknown');
  });

  it('normalizes "defusing" to a planted bomb flagged as defusing', () => {
    const { state } = normalizeGsi(
      packet({
        bomb: {
          state: 'defusing',
          countdown: '12.5',
          position: '-440, -2168, -168',
        },
      }),
      null,
    );
    assert.equal(state.bomb.state, 'planted');
    assert.equal(state.bomb.defusing, true);
    assert.equal(state.bomb.countdown, 12.5);
    assert.equal(state.bomb.site, 'A');
    assert.ok(state.bomb.radar);
  });

  it('normalizes "planting" to a carried bomb flagged as planting', () => {
    const { state } = normalizeGsi(
      packet({ bomb: { state: 'planting', player: 'a0' } }),
      null,
    );
    assert.equal(state.bomb.state, 'carried');
    assert.equal(state.bomb.planting, true);
    assert.equal(state.bomb.defusing, undefined);
  });

  it('keeps counting down when a defusing packet omits countdown', () => {
    const now = Date.now();
    const planted = normalizeGsi(
      packet({
        players: [player('a0', 'p', 'CT')],
        bomb: {
          state: 'planted',
          countdown: '20.0',
          position: '-440, -2168, -168',
        },
      }),
      null,
    ).state;
    planted.updatedAt = now - 2000;

    const defusing = normalizeGsi(
      packet({
        players: [player('a0', 'p', 'CT')],
        bomb: {
          state: 'defusing',
          position: '-440, -2168, -168',
        },
      }),
      planted,
    ).state;
    assert.equal(defusing.bomb.state, 'planted');
    assert.equal(defusing.bomb.defusing, true);
    assert.ok(
      defusing.bomb.countdown > 17.4 && defusing.bomb.countdown <= 18.4,
      `expected ~18s left, got ${defusing.bomb.countdown}`,
    );
  });

  it('clamps a negative countdown to zero', () => {
    const { state } = normalizeGsi(
      packet({ bomb: { state: 'exploded', countdown: '-1' } }),
      null,
    );
    assert.equal(state.bomb.countdown, 0);
  });
});

/* ------------------------------------------------------------------ *
 * Weapons, grenades and coercion
 * ------------------------------------------------------------------ */

describe('weapon and grenade normalization', () => {
  const weapons = {
    weapon_0: {
      name: 'AK-47',
      type: 'Rifle',
      ammo_clip: 30,
      ammo_reserve: 90,
    },
    weapon_1: { name: 'AWP', type: 'Sniper Rifle', ammo_clip: 5, ammo_reserve: 15 },
    weapon_2: {
      name: 'Incendiary Grenade',
      type: 'Grenade',
      ammo_clip: 1,
      ammo_reserve: 0,
    },
    weapon_3: { name: 'Smoke Grenade', type: 'Grenade' },
    weapon_4: { name: 'Flashbang', type: 'Grenade' },
    weapon_5: { name: 'High Explosive Grenade', type: 'Grenade' },
    weapon_6: { name: 'Knife', type: 'Knife' },
    weapon_7: { name: 'C4 Explosive', type: 'C4' },
    weapon_8: { name: 'MAC-10', type: 'Submachine Gun', ammo_clip: 25 },
  };

  const raw = packet({
    players: [player('a0', 'n0va', 'CT', { weapons })],
  });
  const { state } = normalizeGsi(raw, null);
  const playerState = state.teams.a.players[0];

  it('classifies weapons and sorts them by category', () => {
    assert.deepEqual(
      playerState.weapons.map((w) => `${w.name}:${w.kind}`),
      [
        'AK-47:rifle',
        'AWP:sniper',
        'MAC-10:smg',
        'Incendiary Grenade:grenade',
        'Smoke Grenade:grenade',
        'Flashbang:grenade',
        'High Explosive Grenade:grenade',
      ],
    );
  });

  it('drops the knife and the C4 from the displayed loadout', () => {
    assert.ok(!playerState.weapons.some((w) => w.kind === 'knife'));
    assert.ok(!playerState.weapons.some((w) => w.kind === 'c4'));
  });

  it('leaves active and magSize unset when the payload omits them', () => {
    for (const weapon of playerState.weapons) {
      assert.equal(weapon.active, undefined);
      assert.equal(weapon.magSize, undefined);
    }
  });

  it('counts grenades by kind, mapping incendiary to molotov', () => {
    assert.deepEqual(playerState.grenades, {
      smoke: 1,
      flash: 1,
      he: 1,
      molotov: 1,
      decoy: 0,
    });
  });

  it('coerces numeric strings and numeric booleans', () => {
    const noisy = packet({
      players: [
        player('b0', 'noisy', 'T', {
          state: {
            health: '0',
            money: '1234',
            armor: '55',
            helmet: 1,
            defusekit: '1',
            round_totaldmg: '77',
          },
          match_stats: { kills: '3', deaths: '2' },
          position: 'not-a-position',
        }),
      ],
    });
    const noisyPlayer = normalizeGsi(noisy, null).state.teams.b.players[0];

    assert.equal(noisyPlayer.alive, false);
    assert.equal(noisyPlayer.health, 0);
    assert.equal(noisyPlayer.money, 1234);
    assert.equal(noisyPlayer.armor, 55);
    assert.equal(noisyPlayer.helmet, true);
    assert.equal(noisyPlayer.hasDefuseKit, true);
    assert.equal(noisyPlayer.roundDamage, 77);
    assert.equal(noisyPlayer.kills, 3);
    assert.equal(noisyPlayer.deaths, 2);
    assert.equal(noisyPlayer.worldPosition, undefined);
  });
});

/* ------------------------------------------------------------------ *
 * Live payload shape (internal weapon ids)
 * ------------------------------------------------------------------ */

describe('internal weapon ids from a live demo', () => {
  // Shape taken from a real CS2 demo packet, not the synthetic fixture.
  const weapons = {
    weapon_0: { name: 'weapon_knife_karambit', type: 'Knife', state: 'holstered' },
    weapon_1: {
      name: 'weapon_elite',
      type: 'Pistol',
      ammo_clip: 30,
      ammo_reserve: 2,
    },
    weapon_2: {
      name: 'weapon_mp7',
      type: 'Submachine Gun',
      ammo_clip: 30,
      ammo_reserve: 3,
    },
    weapon_3: { name: 'weapon_flashbang', type: 'Grenade', ammo_reserve: 1 },
    weapon_4: { name: 'weapon_hegrenade', type: 'Grenade', ammo_reserve: 1 },
    weapon_5: { name: 'weapon_smokegrenade', type: 'Grenade', ammo_reserve: 1 },
    weapon_6: { name: 'weapon_molotov', type: 'Grenade', ammo_reserve: 1 },
    weapon_7: { name: 'weapon_incgrenade', type: 'Grenade', ammo_reserve: 1 },
    weapon_8: { name: 'weapon_decoy', type: 'Grenade', ammo_reserve: 1 },
    weapon_9: { name: 'weapon_c4', type: 'C4' },
    weapon_10: {
      name: 'weapon_m4a1_silencer',
      type: 'Rifle',
      ammo_clip: 20,
      ammo_reserve: 40,
    },
    weapon_11: {
      name: 'weapon_awp',
      type: 'SniperRifle',
      ammo_clip: 5,
      ammo_reserve: 15,
    },
  };

  const { state } = normalizeGsi(
    packet({
      players: [player('a0', 'NAF', 'CT', { weapons })],
    }),
    null,
  );
  const p = state.teams.a.players[0];

  it('renders display names instead of weapon_ ids', () => {
    assert.deepEqual(
      p.weapons.map((w) => `${w.name}:${w.kind}`),
      [
        'M4A1-S:rifle',
        'AWP:sniper',
        'MP7:smg',
        'Dual Berettas:pistol',
        'Flashbang:grenade',
        'High Explosive Grenade:grenade',
        'Smoke Grenade:grenade',
        'Molotov:grenade',
        'Incendiary Grenade:grenade',
        'Decoy Grenade:grenade',
      ],
    );
  });

  it('counts grenades from internal ids', () => {
    assert.deepEqual(p.grenades, {
      smoke: 1,
      flash: 1,
      he: 1,
      molotov: 2,
      decoy: 1,
    });
  });

  it('falls back to a readable label for unknown weapon ids', () => {
    const unknown = normalizeGsi(
      packet({
        players: [
          player('b0', 'x', 'T', {
            weapons: { weapon_0: { name: 'weapon_future_gun', type: 'Rifle' } },
          }),
        ],
      }),
      null,
    ).state.teams.b.players[0];
    assert.equal(unknown.weapons[0].name, 'Future Gun');
    assert.equal(unknown.weapons[0].kind, 'rifle');
  });
});

describe('active weapon and magazine size', () => {
  const weaponsFor = (weapons: Raw) =>
    normalizeGsi(
      packet({ players: [player('a0', 'n0va', 'CT', { weapons })] }),
      null,
    ).state.teams.a.players[0].weapons;

  it('flags the held weapon without changing kind order', () => {
    const weapons = weaponsFor({
      weapon_0: {
        name: 'weapon_knife_karambit',
        type: 'Knife',
        state: 'holstered',
      },
      weapon_1: {
        name: 'weapon_awp',
        type: 'SniperRifle',
        ammo_clip: 5,
        ammo_clip_max: 5,
        ammo_reserve: 15,
        state: 'holstered',
      },
      weapon_2: {
        name: 'weapon_usp_silencer',
        type: 'Pistol',
        ammo_clip: 12,
        ammo_clip_max: 12,
        ammo_reserve: 24,
        state: 'active',
      },
    });
    assert.deepEqual(
      weapons.map((w) => `${w.name}:${w.kind}:${w.active}:${w.magSize}`),
      ['AWP:sniper:false:5', 'USP-S:pistol:true:12'],
    );
  });

  it('leaves no displayed weapon active when a knife is held', () => {
    const weapons = weaponsFor({
      weapon_0: {
        name: 'weapon_knife_karambit',
        type: 'Knife',
        state: 'active',
      },
      weapon_1: {
        name: 'weapon_m4a1_silencer',
        type: 'Rifle',
        ammo_clip: 20,
        ammo_clip_max: 20,
        state: 'holstered',
        ammo_reserve: 40,
      },
    });
    assert.deepEqual(
      weapons.map((w) => [w.name, w.active]),
      [['M4A1-S', false]],
    );
    assert.ok(!weapons.some((w) => w.active === true));
  });

  it('omits active when GSI does not report weapon state', () => {
    const weapons = weaponsFor({
      weapon_0: {
        name: 'weapon_ak47',
        type: 'Rifle',
        ammo_clip: 30,
        ammo_clip_max: 30,
      },
    });
    assert.equal(weapons[0].name, 'AK-47');
    assert.equal(weapons[0].active, undefined);
    assert.equal(weapons[0].magSize, 30);
  });

  it('treats a reloading held firearm as active', () => {
    // Real live GSI carries state "reloading" while a player reloads; the gun
    // is still what they are holding, so it must not fall back to the
    // holstered primary.
    const weapons = weaponsFor({
      weapon_0: {
        name: 'weapon_m4a1_silencer',
        type: 'Rifle',
        ammo_clip: 0,
        ammo_clip_max: 20,
        ammo_reserve: 40,
        state: 'holstered',
      },
      weapon_1: {
        name: 'weapon_usp_silencer',
        type: 'Pistol',
        ammo_clip: 0,
        ammo_clip_max: 12,
        ammo_reserve: 24,
        state: 'reloading',
      },
    });
    assert.deepEqual(
      weapons.map((w) => `${w.name}:${w.active}`),
      ['M4A1-S:false', 'USP-S:true'],
    );
    assert.equal(weapons.find((w) => w.active === true)?.name, 'USP-S');
  });

  it('does not flag a held grenade as the active firearm', () => {
    // Real GSI packets mark the held grenade `active` and the holstered
    // rifle `holstered`; consumers must still fall back to the rifle.
    const weapons = weaponsFor({
      weapon_0: {
        name: 'weapon_m4a1_silencer',
        type: 'Rifle',
        ammo_clip: 20,
        ammo_clip_max: 20,
        ammo_reserve: 20,
        state: 'holstered',
      },
      weapon_1: {
        name: 'weapon_smokegrenade',
        type: 'Grenade',
        state: 'active',
        ammo_reserve: 1,
      },
    });
    assert.deepEqual(
      weapons.map((w) => `${w.name}:${w.kind}:${w.active}`),
      ['M4A1-S:rifle:false', 'Smoke Grenade:grenade:undefined'],
    );
    assert.ok(!weapons.some((w) => w.active === true));
    assert.equal(weapons.find((w) => w.active) ?? weapons[0], weapons[0]);
  });

  it('passes weapon state and ammo_clip_max through the GSI schema', () => {
    const raw = packet({
      players: [
        player('a0', 'n0va', 'CT', {
          weapons: {
            weapon_0: {
              name: 'weapon_m4a1_silencer',
              type: 'Rifle',
              ammo_clip: 20,
              ammo_clip_max: 25,
              ammo_reserve: 40,
              state: 'active',
            },
          },
        }),
      ],
    });
    const parsed = gsiPayloadSchema.safeParse(raw);
    assert.equal(parsed.success, true);
    const weapons = parsed.success
      ? (parsed.data.allplayers?.['a0']?.weapons as Record<
          string,
          Record<string, unknown>
        >)
      : {};
    assert.equal(weapons.weapon_0.state, 'active');
    assert.equal(weapons.weapon_0.ammo_clip_max, 25);
  });
});

/* ------------------------------------------------------------------ *
 * Real 10-player demo packet (Nuke, live)
 * ------------------------------------------------------------------ */

describe('normalizeGsi (real 10-player Nuke packet)', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/gsi-nuke-live.json', import.meta.url), 'utf8'),
  ) as GsiPayload;
  const { state } = normalizeGsi(fixture, null);
  it('parses a full 5v5 from the demo packet', () => {
    assert.equal(state.match.mapDisplayName, 'Nuke');
    assert.equal(state.round, 3, 'raw map.round 2 live is round 3');
    assert.equal(state.teams.a.side, 'CT');
    assert.equal(state.teams.a.score, 2);
    assert.equal(state.teams.b.score, 0);
    assert.equal(state.teams.a.players.length, 5);
    assert.equal(state.teams.b.players.length, 5);
    assert.equal(state.teams.a.name, 'AURORA');
    assert.equal(state.teams.b.name, 'VANTA');
  });

  it('never leaks internal weapon ids to the overlay', () => {
    const names = [state.teams.a, state.teams.b].flatMap((team) =>
      team.players.flatMap((p) => p.weapons.map((w) => w.name)),
    );
    assert.ok(names.length > 0);
    for (const name of names) {
      assert.ok(!name.startsWith('weapon_'), `${name} must be a display name`);
    }
  });

  it('counts every grenade it displays', () => {
    for (const p of [state.teams.a, state.teams.b].flatMap((t) => t.players)) {
      const counted =
        p.grenades.smoke +
        p.grenades.flash +
        p.grenades.he +
        p.grenades.molotov +
        p.grenades.decoy;
      const shown = p.weapons.filter((w) => w.kind === 'grenade').length;
      assert.equal(counted, shown, `${p.name} grenade icons`);
    }
  });

  it('gives every player a world position and radar heading', () => {    for (const p of [state.teams.a, state.teams.b].flatMap((t) => t.players)) {
      assert.ok(p.worldPosition, `${p.name} world position`);
      assert.ok(p.radar, `${p.name} radar point`);
      assert.ok(p.radar.x >= 0 && p.radar.x <= 1, `${p.name} radar x`);
      assert.ok(p.radar.y >= 0 && p.radar.y <= 1, `${p.name} radar y`);
      assert.ok(p.radar.angle !== undefined, `${p.name} heading`);
      assert.ok(
        p.radar.angle! >= 0 && p.radar.angle! < 360,
        `${p.name} heading range`,
      );
    }
  });

  it('totals team money and equipment', () => {
    for (const team of [state.teams.a, state.teams.b]) {
      assert.equal(
        team.equipValue,
        team.players.reduce((sum, p) => sum + p.equipValue, 0),
      );
      assert.equal(
        team.money,
        team.players.reduce((sum, p) => sum + p.money, 0),
      );
    }
  });

  it('exposes series clues from the map section', () => {
    assert.equal(fixture.map?.num_matches_to_win_series, 1);
    assert.equal(fixture.map?.team_ct?.matches_won_this_series, 0);
  });
});

/* ------------------------------------------------------------------ *
 * Series state and packet continuity
 * ------------------------------------------------------------------ */

describe('series state and packet continuity', () => {
  const lineup = [
    ...roster('a', HALFTIME_A, 'CT'),
    ...roster('b', HALFTIME_B, 'T'),
  ];

  it('derives the match format from num_matches_to_win_series', () => {
    const cases: Array<[number, string]> = [
      [1, 'BO1'],
      [2, 'BO3'],
      [3, 'BO5'],
    ];
    for (const [toWin, expected] of cases) {
      const { state } = normalizeGsi(
        packet({ matchesToWin: toWin, players: lineup }),
        null,
      );
      assert.equal(state.match.format, expected);
    }
  });

  it('reads series wins per team from the map section', () => {
    const { state } = normalizeGsi(
      packet({ matchesToWin: 2, seriesWonCt: 1, seriesWonT: 0, players: lineup }),
      null,
    );
    assert.equal(state.teams.a.seriesScore, 1);
    assert.equal(state.teams.b.seriesScore, 0);
  });

  it('keeps the previous series state when a packet omits it', () => {
    const first = normalizeGsi(
      packet({ matchesToWin: 2, seriesWonCt: 1, players: lineup }),
      null,
    );
    const second = normalizeGsi(
      packet({ round: 20, players: lineup }),
      first.state,
      first.assignment,
    );
    assert.equal(second.state.match.format, 'BO3');
    assert.equal(second.state.teams.a.seriesScore, 1);
  });

  it('increments mapNumber only when the map changes in a series', () => {
    const first = normalizeGsi(
      packet({ mapName: 'de_mirage', round: 24, matchesToWin: 2, players: lineup }),
      null,
    );
    const same = normalizeGsi(
      packet({ mapName: 'de_mirage', round: 24, matchesToWin: 2, players: lineup }),
      first.state,
      first.assignment,
    );
    assert.equal(same.state.match.mapNumber, 1);

    const next = normalizeGsi(
      packet({ mapName: 'de_inferno', round: 1, matchesToWin: 2, players: lineup }),
      same.state,
      same.assignment,
    );
    assert.equal(next.state.match.mapNumber, 2);
  });

  it('keeps a BO1 on map 1 when the demo switches maps', () => {
    const first = normalizeGsi(
      packet({ mapName: 'de_nuke', round: 10, matchesToWin: 1, players: lineup }),
      null,
    );
    const next = normalizeGsi(
      packet({ mapName: 'de_cache', round: 1, matchesToWin: 1, players: lineup }),
      first.state,
      first.assignment,
    );
    assert.equal(next.state.match.format, 'BO1');
    assert.equal(next.state.match.mapNumber, 1);
  });

  it('ignores heartbeat packets that carry no player data', () => {
    const first = normalizeGsi(packet({ players: lineup }), null);
    const heartbeat = normalizeGsi(
      { provider: { appid: 730 } } as GsiPayload,
      first.state,
      first.assignment,
    );
    assert.equal(heartbeat.state, first.state);
    assert.deepEqual(heartbeat.assignment, first.assignment);
  });

  it('still builds an empty state before any player data arrives', () => {
    const { state } = normalizeGsi({} as GsiPayload, null);
    assert.equal(state.source, 'gsi');
    assert.equal(state.teams.a.players.length, 0);
    assert.equal(state.match.mapDisplayName, 'Unknown');
  });
});

describe('radar calibration in normalization', () => {
  it('produces normalized coordinates and a heading', () => {
    const { state } = normalizeGsi(
      packet({
        mapName: 'de_mirage',
        players: [
          player('a0', 'p', 'CT', {
            position: '0.00, 0.00, 0.00',
            forward: '0.00, 1.00, 0.00',
          }),
        ],
      }),
      null,
    );
    const p = state.teams.a.players[0];
    assert.ok(p.radar);
    assert.equal(p.radar.x, 3230 / 5 / 1024);
    assert.equal(p.radar.y, 1713 / 5 / 1024);
    assert.equal(p.radar.angle, 0, 'facing +Y reads as up on the radar');
  });

  it('omits the heading when the packet has no forward vector', () => {
    const { state } = normalizeGsi(
      packet({
        mapName: 'de_mirage',
        players: [player('a0', 'p', 'CT', { position: '0, 0, 0' })],
      }),
      null,
    );
    assert.ok(state.teams.a.players[0].radar);
    assert.equal(state.teams.a.players[0].radar?.angle, undefined);
  });

  it('leaves radar undefined on a map without calibration', () => {
    const { state } = normalizeGsi(
      packet({
        mapName: 'de_unknown',
        players: [player('a0', 'p', 'CT', { position: '0, 0, 0' })],
      }),
      null,
    );
    assert.equal(state.teams.a.players[0].radar, undefined);
  });

  it('infers the planted site from the bomb position', () => {
    const { state } = normalizeGsi(
      packet({
        mapName: 'de_mirage',
        players: [player('a0', 'p', 'CT')],
        bomb: {
          state: 'planted',
          countdown: '30.0',
          position: '-440, -2168, -168',
        },
      }),
      null,
    );
    assert.equal(state.bomb.site, 'A');
    assert.ok(state.bomb.radar);
  });

  it('tracks the carrier while the bomb is carried', () => {
    const { state } = normalizeGsi(
      packet({
        mapName: 'de_mirage',
        players: [player('a0', 'p', 'CT', { position: '0, 0, 0' })],
        bomb: { state: 'carried', player: 'a0' },
      }),
      null,
    );
    assert.ok(state.bomb.radar);
    assert.equal(state.bomb.site, undefined);
  });
});

describe('world grenades', () => {
  const raw = packet({
    mapName: 'de_mirage',
    players: [player('a0', 'alpha', 'CT', { position: '0, 0, 0' })],
    grenades: {
      smoke: {
        type: 'smoke',
        owner: 'a0',
        position: '0, 0, 0',
        velocity: '0, 0, 0',
      },
      flyingSmoke: {
        type: 'smoke',
        owner: 'a0',
        position: '10, 10, 0',
        velocity: '5, 0, 0',
      },
      inferno: {
        type: 'inferno',
        owner: 'a0',
        position: '100, 0, 0',
        velocity: '0, 0, 0',
        flames: {
          flame_100_0: '100, 0, 0',
          flame_200_200: '200, 200, 0',
        },
      },
      firebomb: {
        type: 'firebomb',
        owner: 'a0',
        position: '50, 50, 0',
        velocity: '10, 0, 0',
      },
      flash: {
        type: 'flashbang',
        owner: 'a0',
        position: '0, 0, 0',
        velocity: '8, 0, 0',
      },
      frag: {
        type: 'frag',
        owner: 'a0',
        position: '20, 20, 0',
        velocity: '6, 0, 0',
      },
      decoy: {
        type: 'decoy',
        owner: 'a0',
        position: '30, 30, 0',
        velocity: '0, 0, 0',
      },
      unknown: {
        type: 'snowball',
        owner: 'a0',
        position: '0, 0, 0',
      },
    },
  });
  const { state } = normalizeGsi(raw, null);

  it('normalizes every known utility type and ignores unknown entities', () => {
    assert.deepEqual(
      state.grenades.map((grenade) => `${grenade.id}:${grenade.type}`).sort(),
      [
        'decoy:decoy',
        'firebomb:firebomb',
        'flash:flash',
        'flyingSmoke:smoke',
        'frag:he',
        'inferno:inferno',
        'smoke:smoke',
      ].sort(),
    );
  });

  it('marks in-flight utility and leaves settled smoke as an area', () => {
    const smoke = state.grenades.find((grenade) => grenade.id === 'smoke');
    const flying = state.grenades.find(
      (grenade) => grenade.id === 'flyingSmoke',
    );
    const flash = state.grenades.find((grenade) => grenade.id === 'flash');

    assert.equal(smoke?.inFlight, false);
    assert.equal(flying?.inFlight, true);
    assert.equal(flash?.inFlight, true);
  });

  it('tags grenades with the owner side', () => {
    for (const grenade of state.grenades) assert.equal(grenade.side, 'CT');
  });

  it('parses inferno flame positions onto the radar', () => {
    const inferno = state.grenades.find((grenade) => grenade.id === 'inferno');
    assert.ok(inferno);
    assert.equal(inferno.flames?.length, 2);
    for (const flame of inferno.flames ?? []) {
      assert.ok(flame.x >= 0 && flame.x <= 1);
      assert.ok(flame.y >= 0 && flame.y <= 1);
    }
  });
});

/* ------------------------------------------------------------------ *
 * Team naming
 * ------------------------------------------------------------------ */

describe('team naming', () => {
  it('uses the raw name and derives a short name', () => {
    const { state } = normalizeGsi(
      packet({
        ctName: 'northwind',
        tName: 'Team Liquid',
        players: [player('a0', 'p', 'CT'), player('b0', 'q', 'T')],
      }),
      null,
    );
    assert.equal(state.teams.a.name, 'northwind');
    assert.equal(state.teams.a.shortName, 'NOR');
    assert.equal(state.teams.b.name, 'Team Liquid');
    assert.equal(state.teams.b.shortName, 'TEA');
  });

  it('ignores generic side names and reuses the previous team name', () => {
    const first = normalizeGsi(
      packet({ ctName: 'AURORA', tName: 'VANTA', players: [player('a0', 'p', 'CT'), player('b0', 'q', 'T')] }),
      null,
    );
    const generic = packet({
      ctName: 'Counter-Terrorists',
      tName: 'Terrorists',
      players: [player('a0', 'p', 'CT'), player('b0', 'q', 'T')],
    });
    const { state } = normalizeGsi(generic, first.state, first.assignment);
    assert.equal(state.teams.a.name, 'AURORA');
    assert.equal(state.teams.b.name, 'VANTA');
  });

  it('maps Cache to its display name', () => {
    const { state } = normalizeGsi(packet({ mapName: 'de_cache' }), null);
    assert.equal(state.match.mapDisplayName, 'Cache');
  });
});

/* ------------------------------------------------------------------ *
 * Extended telemetry: observer slots, player/team fields, grenades
 * ------------------------------------------------------------------ */

describe('extended player and team telemetry', () => {
  it('reads burning, smoked, headshots, MVPs, score, clan, bomb carrier and timeouts', () => {
    const { state } = normalizeGsi(
      packet({
        ctTimeouts: 2,
        tTimeouts: 4,
        players: [
          player('a0', 'carrier', 'CT', {
            clan: 'AUR',
            state: {
              burning: 120,
              smoked: 64,
              round_killhs: 2,
              round_kills: 3,
              flashed: 37,
            },
            match_stats: {
              kills: 12,
              assists: 3,
              deaths: 4,
              mvps: 2,
              score: 45,
            },
            weapons: {
              weapon_0: { name: 'weapon_c4', type: 'C4' },
              weapon_1: { name: 'weapon_ak47', type: 'Rifle' },
            },
          }),
        ],
      }),
      null,
    );

    const p = state.teams.a.players[0];
    assert.equal(p.clan, 'AUR');
    assert.equal(p.burning, true);
    assert.equal(p.smoked, true);
    assert.equal(p.flashed, 37);
    assert.equal(p.roundHeadshots, 2);
    assert.equal(p.mvps, 2);
    assert.equal(p.score, 45);
    assert.equal(p.hasBomb, true);
    assert.ok(!p.weapons.some((weapon) => weapon.kind === 'c4'));
    assert.equal(state.teams.a.timeoutsRemaining, 2);
    assert.equal(state.teams.b.timeoutsRemaining, 4);
  });

  it('keeps the last known observer slot when a packet omits it', () => {
    const first = normalizeGsi(
      packet({
        players: [
          player('a0', 'p0', 'CT', { observer_slot: 4 }),
          player('a1', 'p1', 'CT', { observer_slot: 2 }),
          player('a2', 'p2', 'CT', { observer_slot: 0 }),
        ],
      }),
      null,
    );
    assert.deepEqual(
      first.state.teams.a.players.map((p) => p.name),
      ['p2', 'p1', 'p0'],
    );

    const second = normalizeGsi(
      packet({
        players: [
          player('a0', 'p0', 'CT', { observer_slot: undefined }),
          player('a1', 'p1', 'CT', { observer_slot: undefined }),
          player('a2', 'p2', 'CT', { observer_slot: 0 }),
        ],
      }),
      first.state,
      first.assignment,
    );
    const byName = new Map(second.state.teams.a.players.map((p) => [p.name, p]));
    assert.equal(byName.get('p0')?.observerSlot, 4);
    assert.equal(byName.get('p1')?.observerSlot, 2);
    assert.deepEqual(
      second.state.teams.a.players.map((p) => p.name),
      ['p2', 'p1', 'p0'],
      'strip order stays stable when slots are omitted',
    );
  });
});

describe('world grenade details', () => {
  it('keeps lifetime and effecttime for utility timers', () => {
    const { state } = normalizeGsi(
      packet({
        players: [player('a0', 'alpha', 'CT', { position: '0, 0, 0' })],
        grenades: {
          smoke: {
            type: 'smoke',
            owner: 'a0',
            position: '0, 0, 0',
            velocity: '0, 0, 0',
            lifetime: '3.5',
            effecttime: '18',
          },
          flying: {
            type: 'frag',
            owner: 'a0',
            position: '10, 10, 0',
            velocity: '5, 0, 0',
            lifetime: '0.4',
          },
        },
      }),
      null,
    );
    const smoke = state.grenades.find((g) => g.id === 'smoke');
    const flying = state.grenades.find((g) => g.id === 'flying');
    assert.equal(smoke?.effectTime, 18);
    assert.equal(smoke?.lifetime, 3.5);
    assert.equal(flying?.lifetime, 0.4);
    assert.equal(flying?.effectTime, undefined);
  });

  it('falls back to flame ids when reported inferno positions are far off', () => {
    const { state } = normalizeGsi(
      packet({
        mapName: 'de_mirage',
        players: [player('a0', 'alpha', 'CT', { position: '0, 0, 0' })],
        grenades: {
          inferno: {
            type: 'inferno',
            owner: 'a0',
            position: '100, 50, 0',
            velocity: '0, 0, 0',
            flames: {
              flame_100_50_0: '5000, 5000, 0',
              flame_200_150_0: '5100, 5000, 0',
            },
          },
        },
      }),
      null,
    );
    const inferno = state.grenades.find((g) => g.id === 'inferno');
    assert.equal(inferno?.flames?.length, 2);
    // radarPoint(de_mirage, x=100,y=50) = ((100+3230)/5/1024, (1713-50)/5/1024)
    const expectedFirst = {
      x: (100 - -3230) / 5 / 1024,
      y: (1713 - 50) / 5 / 1024,
    };
    assert.ok(
      Math.abs((inferno?.flames?.[0].x ?? 0) - expectedFirst.x) < 1e-9,
    );
    assert.ok(
      Math.abs((inferno?.flames?.[0].y ?? 0) - expectedFirst.y) < 1e-9,
    );
    const second = inferno?.flames?.[1];
    assert.ok(second && Math.abs(second.x - (200 - -3230) / 5 / 1024) < 1e-9);
  });

  it('uses reported inferno positions when they agree with the flame ids', () => {
    const { state } = normalizeGsi(
      packet({
        mapName: 'de_mirage',
        players: [player('a0', 'alpha', 'CT', { position: '0, 0, 0' })],
        grenades: {
          inferno: {
            type: 'inferno',
            owner: 'a0',
            position: '100, 50, 0',
            velocity: '0, 0, 0',
            flames: {
              flame_100_50_0: '104, 52, 0',
            },
          },
        },
      }),
      null,
    );
    const flame = state.grenades.find((g) => g.id === 'inferno')?.flames?.[0];
    assert.ok(flame);
    assert.ok(Math.abs(flame.x - (104 + 3230) / 5 / 1024) < 1e-9);
    assert.ok(Math.abs(flame.y - (1713 - 52) / 5 / 1024) < 1e-9);
  });
});
