/*
 * Deterministic GSI fixtures for visual QA.
 *
 * Base payloads come from apps/server/test/fixtures/. Variants are derived in
 * memory (never written into the repo) so every state is reproducible.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const clone = (value) => JSON.parse(JSON.stringify(value));

export const NUKE_IDS = Array.from(
  { length: 10 },
  (_, index) => `76561198000001${String(index + 1).padStart(2, '0')}`,
);

/** Real names + countries used by the identity / control-room scenarios. */
export const IDENTITY_PEOPLE = [
  ['Noah Varga', 'SE'],
  ['Elias Berg', 'SE'],
  ['Milo Chen', 'US'],
  ['Riven Patel', 'GB'],
  ['Theo Lind', 'FI'],
  ['Dario Costa', 'PT'],
  ['Lukas Weber', 'DE'],
  ['Mateo Ruiz', 'ES'],
  ['Jonas Holm', 'DK'],
  ['Ilya Petrov', 'KZ'],
];

export const VETO_STEPS = [
  { map: 'de_ancient', action: 'ban', team: 'b' },
  { map: 'de_nuke', action: 'pick', team: 'a' },
  { map: 'de_mirage', action: 'pick', team: 'b' },
  { map: 'de_dust2', action: 'decider' },
];

export const BO3_OVERRIDES = {
  format: 'BO3',
  mapNumber: 2,
  teams: {
    a: { seriesScore: 1 },
    b: { seriesScore: 0 },
  },
  veto: VETO_STEPS,
};

/** BO3 + broadcast kicker lines + sponsor, used by the control-room scenario. */
export const CONTROL_OVERRIDES = {
  ...BO3_OVERRIDES,
  event: 'AURORA INVITATIONAL 2026',
  stage: 'GRAND FINAL',
  sponsor: 'CHUDHUD',
};

export const IDENTITY_OVERRIDES = {
  format: 'BO3',
  mapNumber: 2,
  event: 'AURORA INVITATIONAL 2026',
  stage: 'GRAND FINAL',
  sponsor: 'CHUDHUD',
  teams: {
    a: { seriesScore: 1 },
    b: { seriesScore: 0 },
  },
  players: Object.fromEntries(
    NUKE_IDS.map((steamId, index) => [
      steamId,
      {
        realName: IDENTITY_PEOPLE[index][0],
        country: IDENTITY_PEOPLE[index][1],
        role: 'player',
      },
    ]),
  ),
};

export function loadBaseFixtures(appRoot) {
  const dir = path.join(appRoot, 'apps', 'server', 'test', 'fixtures');
  const read = (name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
  return { nuke: read('gsi-nuke-live.json'), mirage: read('gsi-mirage.json') };
}

/* ------------------------------------------------------------------ *
 * Derived GSI payloads (all from gsi-nuke-live.json)
 * ------------------------------------------------------------------ */

/** Nuke, mid-round, bomb planted on A (calibration site A is 688.5,-719,-367.5). */
export function nukePlanted(nuke) {
  const packet = clone(nuke);
  packet.bomb = {
    state: 'planted',
    position: '700.00, -720.00, -367.50',
    countdown: '31.4',
    player: '7656119800000108',
  };
  packet.phase_countdowns = { phase: 'live', phase_ends_in: '24.6' };
  packet.map.phase = 'live';
  packet.round.phase = 'live';
  return packet;
}

/**
 * Nuke, 5 players eliminated (102, 105, 107, 108, 110): 3 CT vs 2 T alive.
 * The focused player (101) stays alive so the focus bar still shows vitals.
 */
export function nukeElimination(nuke, { deadIds, ...overrides } = {}) {
  const packet = clone(nuke);
  const dead = deadIds ?? [
    '7656119800000102',
    '7656119800000105',
    '7656119800000107',
    '7656119800000108',
    '7656119800000110',
  ];
  for (const id of dead) {
    const player = packet.allplayers[id];
    if (!player) continue;
    player.state.health = 0;
    player.state.armor = 0;
    player.state.helmet = false;
  }
  // The bomb stays carried by an alive T (106) so no bomb timer is rendered.
  const carrier = packet.allplayers['7656119800000106'];
  packet.bomb = {
    state: 'carried',
    position: carrier.position,
    player: '7656119800000106',
  };
  packet.phase_countdowns = {
    phase: 'live',
    phase_ends_in: String(overrides.phaseEndsIn ?? '48.0'),
  };
  if (overrides.round !== undefined) packet.map.round = overrides.round;
  return packet;
}

/** Nuke live, focused player 101 eliminated (focus bar must render the skull). */
export function nukeFocusDead(nuke) {
  const packet = clone(nuke);
  packet.allplayers['7656119800000101'].state.health = 0;
  packet.allplayers['7656119800000101'].state.armor = 0;
  packet.allplayers['7656119800000101'].state.helmet = false;
  packet.phase_countdowns = { phase: 'live', phase_ends_in: '60.0' };
  return packet;
}

/** Nuke, bomb dropped on A site (renders the dropped bomb timer). */
export function nukeDropped(nuke) {
  const packet = clone(nuke);
  packet.bomb = {
    state: 'dropped',
    position: '700.00, -720.00, -367.50',
    countdown: '0',
  };
  packet.phase_countdowns = { phase: 'live', phase_ends_in: '70.0' };
  return packet;
}

/** Nuke, a CT is defusing the planted bomb (GSI bomb.state = "defusing"). */
export function nukeDefusing(nuke) {
  const packet = nukePlanted(nuke);
  packet.bomb = {
    ...packet.bomb,
    state: 'defusing',
    countdown: '12.4',
  };
  packet.phase_countdowns = { phase: 'live', phase_ends_in: '18.0' };
  return packet;
}

/** Nuke, low HP on the focused player (18 HP) + urgent round clock (7.4s). */
export function nukeLowHp(nuke) {
  const packet = clone(nuke);
  const state = packet.allplayers['7656119800000101'].state;
  state.health = 18;
  state.armor = 30;
  state.helmet = false;
  packet.phase_countdowns = { phase: 'live', phase_ends_in: '7.4' };
  return packet;
}

/**
 * Nuke, 1 CT vs 2 T alive (focused player is the lone CT): the alive box must
 * switch to CLUTCH SITUATION. Dead: 102, 103, 104, 105, 107, 108, 110.
 */
export function nukeClutch(nuke) {
  return nukeElimination(nuke, {
    deadIds: [
      '7656119800000102',
      '7656119800000103',
      '7656119800000104',
      '7656119800000105',
      '7656119800000107',
      '7656119800000108',
      '7656119800000110',
    ],
    phaseEndsIn: '52.0',
  });
}

/**
 * Nuke, overtime. Raw map.round = 24 completed rounds -> display round 25;
 * num_rounds is omitted (maxRounds falls back to 24 -> "ROUND 25/24").
 */
export function nukeOvertime(nuke) {
  const packet = clone(nuke);
  packet.map.round = 24;
  packet.map.team_ct.score = 13;
  packet.map.team_t.score = 12;
  packet.map.phase = 'live';
  packet.round.phase = 'live';
  packet.phase_countdowns = { phase: 'live', phase_ends_in: '85.0' };
  return packet;
}

/** Nuke in freeze time (raw round 2 -> display round 3). */
export function nukeFreeze(nuke) {
  const packet = clone(nuke);
  packet.map.phase = 'freezetime';
  packet.round.phase = 'freezetime';
  packet.phase_countdowns = { phase: 'freezetime', phase_ends_in: '15.0' };
  return packet;
}

/**
 * Nuke, round over: raw map.round = 3 completed rounds -> display round 3
 * (the counter is locked to map.round once the round is over), score 3-0.
 */
export function nukeRoundOver(nuke) {
  const packet = clone(nuke);
  packet.map.round = 3;
  packet.map.team_ct.score = 3;
  packet.map.team_t.score = 0;
  packet.map.phase = 'over';
  packet.round.phase = 'over';
  packet.phase_countdowns = { phase: 'over', phase_ends_in: '4.0' };
  packet.bomb = { state: 'exploded', position: '700.00, -720.00, -367.50', countdown: '0' };
  return packet;
}

/** Nuke, map over: 21 completed rounds, 13-8. */
export function nukeGameOver(nuke) {
  const packet = clone(nuke);
  packet.map.round = 21;
  packet.map.team_ct.score = 13;
  packet.map.team_t.score = 8;
  packet.map.phase = 'gameover';
  packet.round.phase = 'gameover';
  packet.phase_countdowns = { phase: 'gameover', phase_ends_in: '0.0' };
  return packet;
}

/** Mirage at a tactical timeout: PAUSED, no bomb timer, round history shows. */
export function miragePaused(mirage) {
  const packet = clone(mirage);
  packet.phase_countdowns = { phase: 'timeout_ct', phase_ends_in: '28.0' };
  packet.map.phase = 'live';
  packet.round.phase = 'live';
  return packet;
}

/**
 * Round-by-round damage for the timeout sequence. Player index 0..9 follows
 * observer slot order (SteamID ...101 .. ...110).
 */
export function roundDamage(round, playerIndex) {
  return 40 + ((round * 17 + playerIndex * 23) % 100);
}

export const HISTORY_WINNERS = ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'];
/** API-level RoundMethod values (the UI renders 'unknown' as an elimination skull). */
export const HISTORY_METHODS = [
  'defuse',
  'unknown',
  'bomb',
  'bomb',
  'defuse',
  'unknown',
  'bomb',
  'defuse',
];

/**
 * Feed a full first half of nuke and pause at round 9 (4-4). The store infers
 * round history from score changes; the bomb state left in the "finish"
 * packet determines the method marker (exploded -> bomb, defused -> defuse,
 * carried -> elimination/skull). ADR accumulates from round_totaldmg.
 */
export function buildTimeoutSequence(nuke) {
  const packets = [];
  const steamIds = Object.keys(nuke.allplayers);
  const damageFor = (round) => Object.fromEntries(
    steamIds.map((id, index) => [id, roundDamage(round, index)]),
  );

  const setScores = (packet, a, b) => {
    // Sticky sides: a = CT, b = T in the nuke fixture.
    packet.map.team_ct.score = a;
    packet.map.team_t.score = b;
  };
  const setDamage = (packet, damage) => {
    for (const [id, value] of Object.entries(damage)) {
      if (packet.allplayers[id]) {
        packet.allplayers[id].state.round_totaldmg = value;
        packet.allplayers[id].state.round_kills = value > 90 ? 2 : value > 60 ? 1 : 0;
      }
    }
  };

  let scoreA = 0;
  let scoreB = 0;

  /*
   * CS2 `map.round` counts completed rounds. A live round displays
   * `map.round + 1`; an "over" packet (and gameover) displays `map.round`
   * itself. So round 1 live has map.round 0, its "over" packet has map.round 1
   * (displayed as round 1), and the next live round keeps map.round 1
   * (displayed as round 2).
   */
  const opening = clone(nuke);
  opening.map.round = 0;
  setScores(opening, 0, 0);
  opening.map.phase = 'live';
  opening.round.phase = 'live';
  opening.phase_countdowns = { phase: 'live', phase_ends_in: '100.0' };
  opening.bomb = { state: 'carried', position: opening.bomb.position, player: opening.bomb.player };
  setDamage(opening, damageFor(1));
  packets.push(opening);

  for (let index = 0; index < HISTORY_WINNERS.length; index += 1) {
    const round = index + 1;
    const winner = HISTORY_WINNERS[index];
    const method = HISTORY_METHODS[index];

    // Finish packet: round locked over, score unchanged, bomb state encodes method.
    const finish = clone(nuke);
    finish.map.round = round;
    setScores(finish, scoreA, scoreB);
    finish.map.phase = 'over';
    finish.round.phase = 'over';
    finish.phase_countdowns = { phase: 'over', phase_ends_in: '3.0' };
    finish.bomb = {
      state: method === 'bomb' ? 'exploded' : method === 'defuse' ? 'defused' : 'carried',
      position: '700.00, -720.00, -367.50',
      countdown: '0',
    };
    setDamage(finish, damageFor(round));
    packets.push(finish);

    if (winner === 'a') scoreA += 1;
    else scoreB += 1;

    if (round < HISTORY_WINNERS.length) {
      const next = clone(nuke);
      next.map.round = round;
      setScores(next, scoreA, scoreB);
      next.map.phase = 'live';
      next.round.phase = 'live';
      next.phase_countdowns = { phase: 'live', phase_ends_in: String(100 - round) };
      next.bomb = { state: 'carried', position: next.bomb.position, player: next.bomb.player };
      setDamage(next, damageFor(round + 1));
      packets.push(next);
    }
  }

  // Round 9 paused at 4-4 (map.round = 8 completed rounds; timeout_ct adds +1).
  const paused = clone(nuke);
  paused.map.round = 8;
  setScores(paused, scoreA, scoreB);
  paused.map.phase = 'live';
  paused.round.phase = 'live';
  paused.phase_countdowns = { phase: 'timeout_ct', phase_ends_in: '28.0' };
  paused.bomb = { state: 'carried', position: paused.bomb.position, player: paused.bomb.player };
  setDamage(paused, {});
  packets.push(paused);

  const expectedAdr = Math.round(
    HISTORY_WINNERS.reduce((sum, _, index) => sum + roundDamage(index + 1, 0), 0) /
      HISTORY_WINNERS.length,
  );
  return { packets, scoreA, scoreB, expectedAdr };
}

/* ------------------------------------------------------------------ *
 * Generated PNG artwork for the identity state (temp assets dir only)
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

/** Minimal deterministic RGB PNG encoder (no dependencies). */
export function makePng(width, height, pixel) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      const offset = row + 1 + x * 3;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function logoPixel(background, accent, highlight) {
  return (x, y) => {
    const border = x < 5 || y < 5 || x >= 91 || y >= 91;
    if (border) return accent;
    const dx = Math.abs(x - 47.5);
    const dy = Math.abs(y - 47.5);
    const diamond = dx + dy;
    if (diamond < 12) return highlight;
    if (diamond < 30) return accent;
    if (x + y > 150) return [background[0] + 10, background[1] + 10, background[2] + 10];
    return background;
  };
}

const PORTRAIT_TEAM_COLORS = [
  [38, 96, 140],
  [38, 96, 140],
  [38, 96, 140],
  [38, 96, 140],
  [38, 96, 140],
  [150, 108, 22],
  [150, 108, 22],
  [150, 108, 22],
  [150, 108, 22],
  [150, 108, 22],
];

function portraitPixel(index) {
  const jersey = PORTRAIT_TEAM_COLORS[index % PORTRAIT_TEAM_COLORS.length];
  const bg = [8 + (index % 3) * 4, 14 + (index % 4) * 3, 24 + (index % 5) * 5];
  const skin = [214 - (index % 4) * 12, 168 - (index % 3) * 10, 132 - (index % 5) * 8];
  const hair = [38 + (index % 3) * 10, 30 + (index % 4) * 6, 26 + (index % 2) * 8];
  return (x, y) => {
    const headDist = Math.hypot(x - 46, y - 38);
    if (headDist < 17) {
      if (y < 34 || headDist > 15.5) return hair;
      return skin;
    }
    const shoulder = Math.hypot((x - 46) / 31, (y - 96) / 36);
    if (shoulder < 1) return jersey;
    return bg;
  };
}

function camPixel() {
  return (x, y) => {
    if (x < 4 || y < 4 || x >= 172 || y >= 96) return [64, 201, 240];
    if (y < 16 && x < 26) return [255, 90, 79];
    if (Math.hypot(x - 132, y - 36) < 16) return [238, 244, 250];
    if (x > 18 && x < 88 && y > 30 && y < 74) return [76, 201, 240];
    if (y % 6 === 0) return [26, 38, 52];
    return [14, 22, 32];
  };
}

/**
 * Generated team logos, ten player photos and one webcam still in the shape
 * the assets manifest expects. Files are written to the throwaway
 * ASSETS_DIR; the repo's apps/server/assets is never touched.
 */
export function buildAssetBundle() {
  const files = {};
  const manifest = { teams: {}, players: {} };

  files['teams/aurora.png'] = makePng(96, 96, logoPixel([10, 34, 54], [76, 201, 240], [238, 244, 250]));
  files['teams/vanta.png'] = makePng(96, 96, logoPixel([52, 36, 6], [240, 192, 74], [255, 243, 208]));
  manifest.teams.a = { logo: 'teams/aurora.png' };
  manifest.teams.b = { logo: 'teams/vanta.png' };

  NUKE_IDS.forEach((steamId, index) => {
    const file = `players/p${String(index + 1).padStart(2, '0')}.png`;
    files[file] = makePng(92, 92, portraitPixel(index));
    manifest.players[steamId] = { photo: file };
  });

  files['cams/cam-focus.png'] = makePng(176, 100, camPixel());
  manifest.players[NUKE_IDS[0]].cam = 'cams/cam-focus.png';

  return { manifest, files };
}
