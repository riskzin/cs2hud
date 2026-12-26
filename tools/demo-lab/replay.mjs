#!/usr/bin/env node
/*
 * ChudHUD demo-lab replay: streams a compact match JSON (from extract_demo.py)
 * into POST /gsi as GSI-shaped payloads, paced in simulated demo time.
 *
 *   node tools/demo-lab/replay.mjs --file match.json.gz --port 31982
 *   node tools/demo-lab/replay.mjs --file match.json --port 31982 --speed 20 --max-rounds 2
 *   node tools/demo-lab/replay.mjs --file match.json --port 31982 --loop
 *
 * Options:
 *   --file PATH         compact match JSON (.json or .json.gz) (required)
 *   --port N            server port on 127.0.0.1 (default 31982)
 *   --url URL           full base URL (overrides --port)
 *   --speed N           replay speed multiplier (default 1; 1 = real time, 10 Hz packets)
 *   --loop              restart from the first frame when the end is reached
 *   --max-rounds N      only replay the first N rounds present in the file
 *   --focus rotate|none|STEAMID|NAME   focused player (raw `player` section); default rotate
 *   --omit-round-wins   do not send map.round_wins (tests rounds.ts fallback)
 *   --omit-round-bomb   do not send round.bomb (tests rounds.ts fallback)
 *   --gsi-token TOKEN   add auth.token to every packet (server GSI_TOKEN)
 *   --http-timeout MS   per-POST timeout (default 5000)
 *   --dry-run           print a few payloads without POSTing
 *
 * Raw GSI shape notes:
 *   - map.round is the number of COMPLETED rounds (CS2 semantics; live round 1
 *     sends map.round=0, and the round_end packet flips map.round and scores on
 *     the same tick, exactly like the demo's m_totalRoundsPlayed).
 *   - allplayers entries follow the live CS2 shape (weapon_* ids, state, match_stats,
 *     position, forward unit vector). Ammo counts are not extracted (no ammo_clip/
 *     ammo_reserve), so the focus-bar ammo readout shows 0 / 0.
 *   - inferno flame positions are synthesized by the extractor; everything else
 *     comes from the demo.
 */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { gunzipSync } from 'node:zlib';

const TICK_RATE = 64;
const WEAPON_TYPES = {
  weapon_ak47: 'Rifle', weapon_m4a1: 'Rifle', weapon_m4a1_silencer: 'Rifle', weapon_aug: 'Rifle',
  weapon_sg556: 'Rifle', weapon_famas: 'Rifle', weapon_galilar: 'Rifle',
  weapon_awp: 'Sniper Rifle', weapon_ssg08: 'Sniper Rifle', weapon_g3sg1: 'Sniper Rifle', weapon_scar20: 'Sniper Rifle',
  weapon_mp9: 'Submachine Gun', weapon_mac10: 'Submachine Gun', weapon_mp7: 'Submachine Gun',
  weapon_mp5sd: 'Submachine Gun', weapon_ump45: 'Submachine Gun', weapon_p90: 'Submachine Gun', weapon_bizon: 'Submachine Gun',
  weapon_m249: 'Machine Gun', weapon_negev: 'Machine Gun',
  weapon_nova: 'Shotgun', weapon_xm1014: 'Shotgun', weapon_mag7: 'Shotgun', weapon_sawedoff: 'Shotgun',
  weapon_glock: 'Pistol', weapon_usp_silencer: 'Pistol', weapon_hkp2000: 'Pistol', weapon_elite: 'Pistol',
  weapon_p250: 'Pistol', weapon_tec9: 'Pistol', weapon_fiveseven: 'Pistol', weapon_cz75a: 'Pistol',
  weapon_deagle: 'Pistol', weapon_revolver: 'Pistol', weapon_taser: 'Pistol',
  weapon_flashbang: 'Grenade', weapon_smokegrenade: 'Grenade', weapon_hegrenade: 'Grenade',
  weapon_molotov: 'Grenade', weapon_incgrenade: 'Grenade', weapon_decoy: 'Grenade',
  weapon_c4: 'C4', weapon_knife: 'Knife',
};

function parseArgs(argv) {
  const opts = {
    file: '', port: 31982, url: '', speed: 1, loop: false, maxRounds: 0,
    focus: 'rotate', omitRoundWins: false, omitRoundBomb: false, httpTimeout: 5000, dryRun: false, token: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--file') opts.file = next();
    else if (arg === '--port') opts.port = Number(next());
    else if (arg === '--url') opts.url = next();
    else if (arg === '--speed') opts.speed = Number(next());
    else if (arg === '--loop') opts.loop = true;
    else if (arg === '--max-rounds') opts.maxRounds = Number(next());
    else if (arg === '--focus') opts.focus = next();
    else if (arg === '--omit-round-wins') opts.omitRoundWins = true;
    else if (arg === '--omit-round-bomb') opts.omitRoundBomb = true;
    else if (arg === '--http-timeout') opts.httpTimeout = Number(next());
    else if (arg === '--gsi-token') opts.token = next();
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') { console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]); process.exit(0); }
    else { console.error(`Unknown option: ${arg}`); process.exit(2); }
  }
  if (!opts.file) { console.error('--file is required'); process.exit(2); }
  if (!(opts.speed > 0)) { console.error('--speed must be > 0'); process.exit(2); }
  return opts;
}

function loadMatch(file) {
  const raw = readFileSync(file);
  const isGzip = raw.length > 2 && raw[0] === 0x1f && raw[1] === 0x8b;
  const text = (isGzip ? gunzipSync(raw) : raw).toString('utf8');
  const match = JSON.parse(text);
  if (match.format !== 'chudhud-demo-replay' || match.version !== 1) {
    throw new Error(`Unsupported match file format ${match.format} v${match.version}`);
  }
  return match;
}

function fmtPos(x, y, z) {
  return `${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}`;
}

class ReplayState {
  constructor(match, opts) {
    this.match = match;
    this.opts = opts;
    this.meta = match.meta;
    this.players = match.players;
    this.n = match.players.length;
    this.rounds = [...match.rounds].sort((a, b) => a.round - b.round);
    this.frames = match.frames;
    // limit frames for --max-rounds
    if (opts.maxRounds > 0 && opts.maxRounds < this.rounds.length) {
      const last = this.rounds[opts.maxRounds - 1];
      const next = this.rounds[opts.maxRounds];
      this.cutoffTick = next ? next.startTick - 1 : last.endTick + 7 * TICK_RATE;
      this.frames = this.frames.filter(([tick]) => tick <= this.cutoffTick);
      this.rounds = this.rounds.slice(0, opts.maxRounds);
    }
    this.segments = this.rounds.map((round, index) => {
      const next = this.rounds[index + 1];
      return {
        round,
        start: round.startTick,
        end: next ? next.startTick - 1 : round.endTick + 7 * TICK_RATE,
      };
    });
    this.econ = [...match.econ].sort((a, b) => a[0] - b[0]);
    this.inventory = [...match.inventory].sort((a, b) => a[0] - b[0]);
    this.kills = [...match.kills].sort((a, b) => a[0] - b[0]);
    this.damage = [...match.damage].sort((a, b) => a[0] - b[0]);
    this.bomb = [...match.bomb].sort((a, b) => a[0] - b[0]);
    this.focusPid = -1;
    if (opts.focus !== 'rotate' && opts.focus !== 'none') {
      const found = this.players.findIndex((p) => p.steamId === opts.focus || p.name === opts.focus);
      if (found >= 0) this.focusPid = found;
    }
    this.reset();
  }

  reset() {
    this.econIdx = 0; this.invIdx = 0; this.killIdx = 0; this.dmgIdx = 0; this.bombIdx = 0;
    this.money = new Array(this.n).fill(0);
    this.equip = new Array(this.n).fill(0);
    this.invIds = new Array(this.n).fill(null);
    this.invTuple = new Array(this.n).fill('');
    this.weaponsCache = new Map();
    this.cumKills = new Array(this.n).fill(0);
    this.cumDeaths = new Array(this.n).fill(0);
    this.cumAssists = new Array(this.n).fill(0);
    this.roundKills = new Array(this.n).fill(0);
    this.roundHs = new Array(this.n).fill(0);
    this.roundDmg = new Array(this.n).fill(0);
    this.roundIdx = -1;
    this.bombState = { tick: -1, code: 0, pid: -1, x: 0, y: 0, z: 0, plant: null };
    this.lastFocusTick = -1e9;
    this.focusPid = this.opts.focus !== 'rotate' && this.opts.focus !== 'none'
      ? this.players.findIndex((p) => p.steamId === this.opts.focus || p.name === this.opts.focus)
      : -1;
    this.wins = {};
    this.lastCompleted = this.rounds[0].round - 1;
  }

  segmentFor(tick) {
    for (let i = 0; i < this.segments.length; i += 1) {
      const seg = this.segments[i];
      if (tick >= seg.start && tick <= seg.end) return { seg, index: i };
    }
    return { seg: this.segments[this.segments.length - 1], index: this.segments.length - 1 };
  }

  syncEvents(tick) {
    while (this.econIdx < this.econ.length && this.econ[this.econIdx][0] <= tick) {
      const [, pid, money, equip] = this.econ[this.econIdx++];
      this.money[pid] = money; this.equip[pid] = equip;
    }
    while (this.invIdx < this.inventory.length && this.inventory[this.invIdx][0] <= tick) {
      const [, pid, ids] = this.inventory[this.invIdx++];
      this.invIds[pid] = ids;
      this.invTuple[pid] = ids.join('|');
    }
    while (this.bombIdx < this.bomb.length && this.bomb[this.bombIdx][0] <= tick) {
      const [bt, code, pid, x, y, z] = this.bomb[this.bombIdx++];
      // keep the round's plant position across defused/exploded states
      const plant = code === 2 ? { tick: bt, x, y, z } : (code >= 3 ? this.bombState.plant : null);
      this.bombState = { tick: bt, code, pid, x, y, z, plant };
    }
    while (this.killIdx < this.kills.length && this.kills[this.killIdx][0] <= tick) {
      const [, attacker, victim, assister, hs, credited] = this.kills[this.killIdx++];
      this.cumDeaths[victim] += 1;
      if (credited && attacker !== null && attacker !== undefined) {
        this.cumKills[attacker] += 1;
        this.roundKills[attacker] += 1;
        if (hs) this.roundHs[attacker] += 1;
      }
      if (assister !== null && assister !== undefined) this.cumAssists[assister] += 1;
    }
    while (this.dmgIdx < this.damage.length && this.damage[this.dmgIdx][0] <= tick) {
      const [, attacker, dmg] = this.damage[this.dmgIdx++];
      this.roundDmg[attacker] += dmg;
    }
  }

  weaponsFor(pid) {
    const ids = this.invIds[pid] || [];
    const key = ids.join('|');
    let cached = this.weaponsCache.get(key);
    if (!cached) {
      const weapons = {};
      ids.forEach((id, index) => {
        weapons[`weapon_${index}`] = { name: id, paintkit: 'default', type: WEAPON_TYPES[id] || 'Other', state: 'holstered' };
      });
      cached = weapons;
      this.weaponsCache.set(key, cached);
    }
    return cached;
  }

  payloadAt(frameIndex) {
    const [tick, states] = this.frames[frameIndex];
    const { seg, index } = this.segmentFor(tick);
    const round = seg.round;
    const isLastSegment = index === this.segments.length - 1;
    let phaseSrc;
    if (tick < round.freezeEndTick) phaseSrc = 'freezetime';
    else if (tick < round.endTick) phaseSrc = 'live';
    else if (isLastSegment && tick >= round.endTick + 5 * TICK_RATE) phaseSrc = 'gameover';
    else phaseSrc = 'over';
    const locked = phaseSrc === 'over' || phaseSrc === 'gameover';
    const completed = locked ? round.round : round.round - 1;
    // Team scores/streaks follow teams (a/b) across halftime; map.team_ct / team_t
    // describe whichever team is on that side in this round.
    const sideA = round.sideA || ((states[0][7] & 4) ? 'T' : 'CT');
    const scoreA = locked ? round.scoreAAfter : round.scoreABefore;
    const scoreB = locked ? round.scoreBAfter : round.scoreBBefore;
    const streakA = locked ? round.streakAAfter : round.streakABefore;
    const streakB = locked ? round.streakBAfter : round.streakBBefore;
    const ctScore = sideA === 'CT' ? scoreA : scoreB;
    const tScore = sideA === 'CT' ? scoreB : scoreA;
    const streakCt = sideA === 'CT' ? streakA : streakB;
    const streakT = sideA === 'CT' ? streakB : streakA;

    // reset per-round counters when the segment's round changes
    if (this.roundIdx !== round.round) {
      this.roundIdx = round.round;
      this.roundKills.fill(0); this.roundHs.fill(0); this.roundDmg.fill(0);
    }
    // map.round_wins accumulates completed rounds
    while (this.lastCompleted < completed) {
      this.lastCompleted += 1;
      const done = this.rounds.find((r) => r.round === this.lastCompleted);
      if (done) this.wins[String(done.round)] = done.reason;
    }
    this.syncEvents(tick);

    const sideOf = (pid) => ((states[pid][7] & 4) ? 'T' : 'CT');
    const ctName = sideA === 'CT' ? this.meta.teamA.name : this.meta.teamB.name;
    const tName = sideA === 'CT' ? this.meta.teamB.name : this.meta.teamA.name;

    let phaseEndsIn;
    if (phaseSrc === 'freezetime') phaseEndsIn = Math.max(0, (round.freezeEndTick - tick) / TICK_RATE);
    else if (phaseSrc === 'live') phaseEndsIn = Math.max(0, 115 - (tick - round.freezeEndTick) / TICK_RATE);
    else if (phaseSrc === 'over') {
      phaseEndsIn = isLastSegment
        ? Math.max(0, 5 - (tick - round.endTick) / TICK_RATE)
        : Math.max(0, (seg.end + 1 - tick) / TICK_RATE);
    } else phaseEndsIn = 0;

    // ---------------- bomb ----------------
    const bs = this.bombState;
    let bombPayload;
    let roundBomb;
    if (bs.code === 1) {
      bombPayload = { state: 'carried', player: this.players[bs.pid]?.steamId ?? '' };
    } else if (bs.code === 0) {
      bombPayload = { state: 'dropped', position: fmtPos(bs.x, bs.y, bs.z) };
    } else if (bs.code === 2) {
      const plantTick = bs.plant?.tick ?? bs.tick;
      const fuseTotal = round.explodeTick ? round.explodeTick - plantTick : 41 * TICK_RATE;
      const remaining = Math.max(0, (plantTick + fuseTotal - tick) / TICK_RATE);
      const countdown = Math.min(40, remaining);
      bombPayload = { state: 'planted', position: fmtPos(bs.x, bs.y, bs.z), countdown: countdown.toFixed(2) };
      roundBomb = 'planted';
    } else if (bs.code === 3) {
      bombPayload = { state: 'defused' };
      roundBomb = 'defused';
    } else if (bs.code === 4) {
      bombPayload = { state: 'exploded' };
      roundBomb = 'exploded';
    } else {
      bombPayload = { state: 'carried', player: '' };
    }

    // ---------------- grenades ----------------
    const grenades = {};
    const posOnFlight = (flight, endTick, endPos) => {
      // flight points [tick,x,y,z], optional end point
      const pts = flight;
      if (tick <= pts[0][0]) {
        return { x: pts[0][1], y: pts[0][2], z: pts[0][3], vx: 0, vy: 0, vz: 0 };
      }
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i]; const b = pts[i + 1];
        if (tick >= a[0] && tick <= b[0]) {
          const dt = b[0] - a[0] || 1;
          const f = (tick - a[0]) / dt;
          return {
            x: a[1] + (b[1] - a[1]) * f, y: a[2] + (b[2] - a[2]) * f, z: a[3] + (b[3] - a[3]) * f,
            vx: ((b[1] - a[1]) / dt) * TICK_RATE, vy: ((b[2] - a[2]) / dt) * TICK_RATE, vz: ((b[3] - a[3]) / dt) * TICK_RATE,
          };
        }
      }
      const last = pts[pts.length - 1];
      if (endTick && tick <= endTick) {
        const dt = endTick - last[0] || 1;
        const f = (tick - last[0]) / dt;
        return {
          x: last[1] + (endPos[0] - last[1]) * f, y: last[2] + (endPos[1] - last[2]) * f, z: last[3] + (endPos[2] - last[3]) * f,
          vx: ((endPos[0] - last[1]) / dt) * TICK_RATE, vy: ((endPos[1] - last[2]) / dt) * TICK_RATE, vz: ((endPos[2] - last[3]) / dt) * TICK_RATE,
        };
      }
      return { x: last[1], y: last[2], z: last[3], vx: 0, vy: 0, vz: 0 };
    };
    const ownerOf = (pid) => (pid >= 0 && pid < this.n ? this.players[pid].steamId : '');

    for (const smoke of this.match.smokes) {
      if (tick >= smoke.tick && tick < smoke.endTick) {
        grenades[`sm_${smoke.id}`] = {
          type: 'smoke', owner: ownerOf(smoke.pid), position: fmtPos(smoke.x, smoke.y, smoke.z),
          velocity: '0.00, 0.00, 0.00', lifetime: ((tick - smoke.tick) / TICK_RATE).toFixed(2),
        };
      } else if (smoke.flight.length > 0 && tick >= smoke.flight[0][0] && tick < smoke.tick) {
        const p = posOnFlight(smoke.flight, smoke.tick, [smoke.x, smoke.y, smoke.z]);
        grenades[`sm_${smoke.id}_fly`] = {
          type: 'smoke', owner: ownerOf(smoke.pid), position: fmtPos(p.x, p.y, p.z),
          velocity: `${p.vx.toFixed(2)}, ${p.vy.toFixed(2)}, ${p.vz.toFixed(2)}`, lifetime: '0.00',
        };
      }
    }
    for (const inf of this.match.infernos) {
      if (tick >= inf.tick && tick < inf.endTick) {
        const flames = {};
        inf.flames.forEach(([dx, dy, dz], i) => { flames[`flame_${inf.id}_${i}`] = fmtPos(inf.x + dx, inf.y + dy, inf.z + dz); });
        grenades[`in_${inf.id}`] = {
          type: 'inferno', owner: ownerOf(inf.pid), position: fmtPos(inf.x, inf.y, inf.z),
          velocity: '0.00, 0.00, 0.00', lifetime: ((tick - inf.tick) / TICK_RATE).toFixed(2), flames,
        };
      } else if (inf.flight.length > 0 && tick >= inf.flight[0][0] && tick < inf.tick) {
        const p = posOnFlight(inf.flight, inf.tick, [inf.x, inf.y, inf.z]);
        grenades[`in_${inf.id}_fly`] = {
          type: 'firebomb', owner: ownerOf(inf.pid), position: fmtPos(p.x, p.y, p.z),
          velocity: `${p.vx.toFixed(2)}, ${p.vy.toFixed(2)}, ${p.vz.toFixed(2)}`, lifetime: '0.00',
        };
      }
    }
    for (const th of this.match.throwables) {
      if (th.flight.length > 0 && tick >= th.flight[0][0] && tick < th.tick) {
        const p = posOnFlight(th.flight, th.tick, [th.x, th.y, th.z]);
        const type = th.type === 'he' ? 'frag' : th.type === 'flash' ? 'flashbang' : th.type;
        grenades[`th_${th.id}`] = {
          type, owner: ownerOf(th.pid), position: fmtPos(p.x, p.y, p.z),
          velocity: `${p.vx.toFixed(2)}, ${p.vy.toFixed(2)}, ${p.vz.toFixed(2)}`, lifetime: '0.00',
        };
      }
    }

    // ---------------- players ----------------
    const allplayers = {};
    for (let pid = 0; pid < this.n; pid += 1) {
      const [x, y, z, yaw, pitch, hp, armor, flags] = states[pid];
      const side = flags & 4 ? 'T' : 'CT';
      const yawRad = (yaw * Math.PI) / 180;
      const pitchRad = (pitch * Math.PI) / 180;
      const cp = Math.cos(pitchRad);
      const fx = cp * Math.cos(yawRad);
      const fy = cp * Math.sin(yawRad);
      const fz = -Math.sin(pitchRad);
      const player = this.players[pid];
      allplayers[player.steamId] = {
        clan: '',
        name: player.name,
        observer_slot: pid,
        team: side,
        match_stats: {
          kills: this.cumKills[pid], assists: this.cumAssists[pid], deaths: this.cumDeaths[pid],
          mvps: 0, score: 0,
        },
        state: {
          health: hp, armor, helmet: Boolean(flags & 1), flashed: 0, smoked: 0, burning: 0,
          money: this.money[pid], round_kills: this.roundKills[pid], round_killhs: this.roundHs[pid],
          round_totaldmg: this.roundDmg[pid], equip_value: this.equip[pid], defusekit: Boolean(flags & 2),
        },
        weapons: this.weaponsFor(pid),
        position: `${x}.00, ${y}.00, ${z}.00`,
        forward: `${fx.toFixed(2)}, ${fy.toFixed(2)}, ${fz.toFixed(2)}`,
      };
    }

    // rotating observer focus (raw `player` section)
    let focusPid = this.focusPid;
    if (this.opts.focus === 'rotate') {
      if (focusPid < 0 || tick - this.lastFocusTick >= 8 * TICK_RATE) {
        let chosen = -1;
        for (let k = 1; k <= this.n; k += 1) {
          const cand = (focusPid + k + this.n) % this.n;
          if (states[cand][5] > 0) { chosen = cand; break; }
        }
        if (chosen < 0) chosen = (focusPid + 1 + this.n) % this.n;
        focusPid = chosen;
        this.lastFocusTick = tick;
        this.focusPid = focusPid;
      }
    }
    let playerSection;
    if (this.opts.focus !== 'none' && focusPid >= 0 && focusPid < this.n) {
      const sid = this.players[focusPid].steamId;
      playerSection = { steamid: sid, ...allplayers[sid] };
    }

    const map = {
      mode: 'competitive',
      name: this.meta.mapName,
      phase: phaseSrc === 'gameover' ? 'gameover' : 'live',
      round: completed,
      team_ct: {
        score: ctScore, name: ctName, consecutive_round_losses: streakCt,
        timeouts_remaining: 3, matches_won_this_series: 0,
      },
      team_t: {
        score: tScore, name: tName, consecutive_round_losses: streakT,
        timeouts_remaining: 3, matches_won_this_series: 0,
      },
      num_matches_to_win_series: 1,
    };
    if (!this.opts.omitRoundWins) map.round_wins = { ...this.wins };

    const roundBlock = { phase: phaseSrc };
    if (!this.opts.omitRoundBomb && roundBomb) roundBlock.bomb = roundBomb;
    if (locked && (phaseSrc === 'over' || phaseSrc === 'gameover')) roundBlock.win_team = round.winnerSide;

    const payload = {
      provider: {
        name: 'Counter-Strike: Global Offensive', appid: 730, version: 14200,
        timestamp: Math.floor(Date.now() / 1000),
      },
      ...(this.opts.token ? { auth: { token: this.opts.token } } : {}),
      map,
      round: roundBlock,
      ...(playerSection ? { player: playerSection } : {}),
      allplayers,
      bomb: bombPayload,
      phase_countdowns: { phase: phaseSrc, phase_ends_in: phaseEndsIn.toFixed(2) },
      grenades,
    };
    return payload;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makePoster(baseUrl, timeoutMs) {
  const transport = baseUrl.protocol === 'https:' ? https : http;
  const agent = new transport.Agent({ keepAlive: true, maxSockets: 1 });
  return (body) => new Promise((resolve, reject) => {
    const req = transport.request(
      new URL('/gsi', baseUrl),
      {
        method: 'POST',
        agent,
        timeout: timeoutMs,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const match = loadMatch(opts.file);
  const state = new ReplayState(match, opts);
  const baseText = (opts.url || `http://127.0.0.1:${opts.port}`).replace(/\/$/, '');
  const baseUrl = new URL(baseText);
  const post = makePoster(baseUrl, opts.httpTimeout);
  const frames = state.frames;
  if (!frames.length) { console.error('No frames to replay'); process.exit(1); }
  console.log(`[replay] ${match.meta.mapDisplayName} (${match.meta.mapName}) -> ${baseText} @ ${opts.speed}x, ${frames.length} frames`);

  if (opts.dryRun) {
    const idxs = [0, Math.floor(frames.length / 2), frames.length - 1];
    for (const idx of idxs) {
      const payload = state.payloadAt(idx);
      console.log(`--- frame ${idx} tick ${frames[idx][0]} round ${payload.map.round} phase ${payload.phase_countdowns.phase} ---`);
      console.log(JSON.stringify(payload).slice(0, 1200));
    }
    return;
  }

  const tickRate = match.meta.tickRate || TICK_RATE;
  const firstTick = frames[0][0];
  const startedAt = performance.now();
  let sent = 0;
  let lastPhaseKey = '';

  for (;;) {
    state.reset();
    const loopStart = performance.now();
    for (let i = 0; i < frames.length; i += 1) {
      const tick = frames[i][0];
      const target = loopStart + ((tick - firstTick) / tickRate) * 1000 / opts.speed;
      const wait = target - performance.now();
      if (wait > 1) await sleep(wait);
      const payload = state.payloadAt(i);
      const phaseKey = `${payload.map.round}|${payload.phase_countdowns.phase}`;
      if (phaseKey !== lastPhaseKey) {
        lastPhaseKey = phaseKey;
        console.log(`[replay] tick ${tick} map.round=${payload.map.round} phase=${payload.phase_countdowns.phase} score ${payload.map.team_ct.score}-${payload.map.team_t.score} bomb=${payload.bomb.state} grenades=${Object.keys(payload.grenades).length}`);
      }
      try {
        const status = await post(JSON.stringify(payload));
        if (status !== 200) console.error(`[replay] POST /gsi -> HTTP ${status}`);
      } catch (error) {
        console.error(`[replay] POST /gsi failed at tick ${tick}: ${error.message}`);
        process.exit(1);
      }
      sent += 1;
    }
    if (!opts.loop) break;
    lastPhaseKey = '';
    const pause = Math.max(150, 1000 / opts.speed);
    await sleep(pause);
  }
  console.log(`[replay] done: ${sent} packets in ${((performance.now() - startedAt) / 1000).toFixed(1)}s`);
}

main().catch((error) => { console.error(error); process.exit(1); });
