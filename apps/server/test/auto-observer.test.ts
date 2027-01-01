import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockState, type HudState, type PlayerState } from '@chudhud/shared';
import {
  AutoObserver,
  autoObserverConfigSchema,
  mergeAutoObserverConfig,
  resolveAutoObserverConfig,
  scoreObserverCandidates,
  type AutoObserverConfig,
} from '../src/auto-observer';

function cleanState(): HudState {
  const state = createMockState();
  state.source = 'gsi';
  state.phase = 'live';
  state.round = 10;
  state.bomb = { state: 'carried', countdown: 0 };
  state.focusSteamId = undefined;
  for (const team of [state.teams.a, state.teams.b]) {
    for (const player of team.players) {
      player.alive = true;
      player.health = 100;
      player.roundKills = 0;
      player.roundDamage = 0;
      player.roundHeadshots = 0;
      player.kills = 0;
      player.deaths = 0;
      player.assists = 0;
      player.equipValue = 0;
      player.hasBomb = false;
      player.hasDefuseKit = false;
      player.weapons = [];
      player.radar = undefined;
    }
  }
  return state;
}

function playerIndex(state: HudState, team: 'a' | 'b', index: number): PlayerState {
  return state.teams[team].players[index];
}

function setup(config: AutoObserverConfig = {}) {
  let now = 100_000;
  const sent: string[] = [];
  let failures = 0;
  const observer = new AutoObserver(
    {
      enabled: true,
      mode: 'auto',
      minDwellMs: 1000,
      margin: 0.5,
      cooldownMs: 2000,
      manualHoldMs: 5000,
      ...config,
    },
    {
      now: () => now,
      sendSpec: async (name: string) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error('netcon down');
        }
        sent.push(name);
      },
    },
  );
  return {
    observer,
    sent,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    failNext: () => {
      failures += 1;
    },
  };
}

describe('auto-observer scoring', () => {
  it('only ranks alive players and uses deterministic tie-breaks', () => {
    const state = cleanState();
    playerIndex(state, 'a', 0).alive = false;
    playerIndex(state, 'a', 0).health = 0;
    playerIndex(state, 'b', 4).alive = false;
    playerIndex(state, 'b', 4).health = 0;

    const scores = scoreObserverCandidates(state);
    assert.equal(scores.length, 8);
    assert.ok(!scores.some((entry) => entry.name === 'n0va'));
    assert.ok(!scores.some((entry) => entry.name === 'onyx'));
    assert.deepEqual(
      scores.map((entry) => entry.score),
      new Array(8).fill(1),
      'idle alive players share the baseline score',
    );
    assert.equal(scores[0].name, 'zephyr', 'observer slot order breaks score ties');
    assert.equal(scoreObserverCandidates(cleanState()).length, 10);
  });

  it('returns no candidates when everyone is dead', () => {
    const state = cleanState();
    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        player.alive = false;
        player.health = 0;
      }
    }
    assert.deepEqual(scoreObserverCandidates(state), []);
  });

  it('favours round kills, damage, headshots and low-HP drama', () => {
    const base = cleanState();
    const state = cleanState();
    const killer = playerIndex(state, 'b', 1);
    killer.roundKills = 2;
    killer.roundDamage = 240;
    killer.roundHeadshots = 2;

    const scores = scoreObserverCandidates(state);
    const top = scores[0];
    assert.equal(top.name, killer.name);
    assert.ok(top.score > scoreObserverCandidates(base)[0].score);
    assert.ok(top.reasons.includes('roundKills:2'));
    assert.ok(top.reasons.includes('damage:240'));
    assert.ok(top.reasons.includes('headshots'));

    // Low HP alone is not enough; with round impact it adds drama.
    const hurt = cleanState();
    const lowHp = playerIndex(hurt, 'a', 1);
    lowHp.health = 20;
    lowHp.roundKills = 1;
    const low = scoreObserverCandidates(hurt).find(
      (entry) => entry.steamId === lowHp.steamId,
    );
    assert.ok(low?.reasons.includes('lowHpClutch'));
  });

  it('prioritises the bomb carrier, players at the planted bomb and clutches', () => {
    const carried = cleanState();
    playerIndex(carried, 'a', 2).hasBomb = true;
    const carrier = scoreObserverCandidates(carried)[0];
    assert.equal(carrier.name, playerIndex(carried, 'a', 2).name);
    assert.ok(carrier.reasons.includes('bombCarrier'));

    const planted = cleanState();
    planted.bomb = {
      state: 'planted',
      countdown: 25,
      site: 'A',
      radar: { x: 0.5, y: 0.5 },
    };
    const near = playerIndex(planted, 'b', 2);
    near.radar = { x: 0.52, y: 0.5, angle: 0 };
    near.hasDefuseKit = true;
    const far = playerIndex(planted, 'a', 1);
    far.radar = { x: 0.9, y: 0.9, angle: 0 };
    const scores = scoreObserverCandidates(planted);
    assert.equal(scores[0].steamId, near.steamId);
    assert.ok(scores[0].reasons.includes('atBomb'));
    assert.ok(scores[0].reasons.includes('defuseKit'));
    assert.ok(!scores.find((entry) => entry.steamId === far.steamId)?.reasons.includes('atBomb'));

    const clutch = cleanState();
    for (let index = 1; index < 5; index += 1) {
      playerIndex(clutch, 'a', index).alive = false;
      playerIndex(clutch, 'a', index).health = 0;
    }
    playerIndex(clutch, 'b', 3).alive = false;
    playerIndex(clutch, 'b', 3).health = 0;
    const clutchScores = scoreObserverCandidates(clutch);
    assert.equal(clutchScores[0].name, playerIndex(clutch, 'a', 0).name);
    assert.ok(clutchScores[0].reasons.includes('clutch:1v4'));
  });
});

describe('AutoObserver controller', () => {
  it('defaults to disabled, suggest-only config', () => {
    assert.deepEqual(resolveAutoObserverConfig({}), {
      enabled: false,
      mode: 'suggest',
      minDwellMs: 6000,
      margin: 0.35,
      cooldownMs: 4000,
      manualHoldMs: 15000,
    });
    assert.equal(autoObserverConfigSchema.safeParse({ mode: 'auto' }).success, true);
    assert.equal(autoObserverConfigSchema.safeParse({ mode: 'magic' }).success, false);
    assert.equal(autoObserverConfigSchema.safeParse({ margin: -1 }).success, false);
    assert.equal(
      autoObserverConfigSchema.safeParse({ extra: 1 }).success,
      false,
    );
  });

  it('computes a config patch without mutating live settings', () => {
    const { observer } = setup({
      enabled: false,
      mode: 'suggest',
      minDwellMs: 1000,
    });
    const before = observer.getConfig();
    const next = mergeAutoObserverConfig(before, {
      enabled: true,
      mode: 'auto',
      margin: 0.8,
    });
    assert.equal(next.enabled, true);
    assert.equal(next.mode, 'auto');
    assert.equal(next.margin, 0.8);
    assert.equal(next.minDwellMs, 1000);
    assert.equal(observer.getConfig().enabled, false);
    assert.equal(observer.getConfig().mode, 'suggest');
  });

  it('never sends commands while disabled or in suggest mode', async () => {
    for (const config of [
      { enabled: false, mode: 'auto' as const },
      { enabled: true, mode: 'suggest' as const },
    ]) {
      const { observer, sent, advance } = setup(config);
      const state = cleanState();
      state.focusSteamId = playerIndex(state, 'a', 0).steamId;
      playerIndex(state, 'b', 1).roundKills = 2;
      await observer.update(state);
      advance(20_000);
      const snapshot = await observer.update(state);
      assert.equal(sent.length, 0, JSON.stringify(config));
      assert.equal(snapshot.suggestion?.name, playerIndex(state, 'b', 1).name);
    }
  });

  it('switches in auto mode after dwell, then honours cooldown and confirmation', async () => {
    const { observer, sent, advance } = setup();
    const state = cleanState();
    state.focusSteamId = playerIndex(state, 'a', 0).steamId;
    const star = playerIndex(state, 'b', 1);
    star.roundKills = 2;

    let snapshot = await observer.update(state);
    assert.equal(sent.length, 0, 'waits for min dwell');
    assert.equal(snapshot.suggestion?.name, star.name);
    assert.equal(snapshot.switches, 0);

    advance(1000);
    snapshot = await observer.update(state);
    assert.deepEqual(sent, [star.name]);
    assert.equal(snapshot.switches, 1);
    assert.equal(snapshot.lastSwitchSteamId, star.steamId);
    assert.equal(snapshot.lastError, null);

    // Waiting for GSI focus confirmation: no duplicate command.
    advance(300);
    snapshot = await observer.update(state);
    assert.deepEqual(sent, [star.name]);

    // GSI focus now matches our pending target: not a manual override.
    const afterSwitch = { ...state, focusSteamId: star.steamId };
    advance(100);
    snapshot = await observer.update(afterSwitch);
    assert.equal(snapshot.manualHoldUntil, null);
    assert.equal(sent.length, 1);

    // Operator manually focuses someone else: held for manualHoldMs.
    const manual = { ...afterSwitch, focusSteamId: playerIndex(state, 'a', 0).steamId };
    advance(100);
    snapshot = await observer.update(manual);
    assert.ok(snapshot.manualHoldUntil);
    advance(1000);
    await observer.update(manual);
    assert.equal(sent.length, 1, 'manual focus hold blocks auto switch');
    advance(5000);
    await observer.update(manual);
    assert.deepEqual(sent, [star.name, star.name], 'resumes after hold + cooldown');
  });

  it('requires the challenger to beat the current candidate by the margin', async () => {
    const { observer, sent, advance } = setup({ cooldownMs: 500 });
    const state = cleanState();
    state.focusSteamId = playerIndex(state, 'a', 0).steamId;
    const first = playerIndex(state, 'b', 1);
    const second = playerIndex(state, 'b', 2);
    first.roundKills = 1;
    await observer.update(state);
    advance(1000);
    let snapshot = await observer.update(state);
    assert.deepEqual(sent, [first.name]);
    state.focusSteamId = first.steamId;
    advance(10);
    await observer.update(state);

    // Slight edge for second (tie-ish, below margin) keeps the candidate.
    second.roundKills = 1;
    second.roundDamage = 40; // +0.2, below margin 0.5
    snapshot = await observer.update(state);
    assert.equal(snapshot.suggestion?.name, first.name);

    // A decisive round (2 kills) clears the margin; dwell resets then sends.
    second.roundKills = 2;
    advance(100);
    snapshot = await observer.update(state);
    assert.equal(snapshot.suggestion?.name, second.name);
    assert.equal(sent.length, 1, 'new candidate must dwell first');
    advance(500);
    await observer.update(state);
    assert.equal(sent.length, 1, 'dwell not elapsed yet');
    advance(500);
    await observer.update(state);
    assert.deepEqual(sent, [first.name, second.name]);
  });

  it('keeps the current candidate when a challenger is higher only after dwell', async () => {
    const { observer, advance } = setup();
    const state = cleanState();
    state.focusSteamId = playerIndex(state, 'a', 0).steamId;
    const first = playerIndex(state, 'b', 1);
    const second = playerIndex(state, 'b', 2);
    first.roundKills = 1;
    await observer.update(state);
    assert.equal(observer.snapshot().suggestion?.name, first.name);

    second.roundKills = 3; // much better, but too early to switch candidate
    advance(400);
    let snapshot = await observer.update(state);
    assert.equal(snapshot.suggestion?.name, first.name);

    advance(600); // dwell elapsed
    snapshot = await observer.update(state);
    assert.equal(snapshot.suggestion?.name, second.name);
  });

  it('never suggests dead players and switches immediately when the focus dies', async () => {
    const { observer, sent, advance } = setup({ cooldownMs: 0 });
    const state = cleanState();
    const focused = playerIndex(state, 'a', 0);
    state.focusSteamId = focused.steamId;
    const backup = playerIndex(state, 'a', 1);
    backup.roundKills = 1;

    focused.alive = false;
    focused.health = 0;
    let snapshot = await observer.update(state);
    assert.equal(snapshot.suggestion?.steamId, backup.steamId);
    assert.deepEqual(sent, [backup.name], 'dead focus bypasses dwell');

    // Focus died mid-round; all alive players stay eligible, no dead entries.
    assert.ok(snapshot.candidates.every((entry) => entry.steamId !== focused.steamId));

    // Everyone dead: no suggestion and no command.
    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        player.alive = false;
        player.health = 0;
      }
    }
    advance(1000);
    snapshot = await observer.update(state);
    assert.equal(snapshot.suggestion, null);
    assert.equal(sent.length, 1);
  });

  it('fails soft when the sender rejects and retries after cooldown', async () => {
    const { observer, sent, advance, failNext } = setup({ minDwellMs: 0, cooldownMs: 1000 });
    const state = cleanState();
    state.focusSteamId = playerIndex(state, 'a', 0).steamId;
    const star = playerIndex(state, 'b', 1);
    star.roundKills = 2;

    failNext();
    let snapshot = await observer.update(state);
    assert.equal(snapshot.lastError, 'netcon down');
    assert.equal(snapshot.switches, 0);
    assert.equal(snapshot.suggestion?.name, star.name, 'suggestion survives errors');
    assert.equal(sent.length, 0);

    // Inside cooldown: no hammering.
    advance(500);
    snapshot = await observer.update(state);
    assert.equal(snapshot.lastError, 'netcon down');
    assert.equal(sent.length, 0);

    advance(600);
    snapshot = await observer.update(state);
    assert.equal(snapshot.lastError, null);
    assert.equal(snapshot.switches, 1);
    assert.deepEqual(sent, [star.name]);
  });

  it('reports a soft error when no sender is available', async () => {
    let now = 10_000;
    const observer = new AutoObserver(
      { enabled: true, mode: 'auto', minDwellMs: 0, cooldownMs: 0 },
      { now: () => now },
    );
    const state = cleanState();
    state.focusSteamId = playerIndex(state, 'a', 0).steamId;
    playerIndex(state, 'b', 1).roundKills = 2;

    const snapshot = await observer.update(state);
    assert.match(snapshot.lastError ?? '', /unavailable/);
    assert.equal(snapshot.suggestion?.name, playerIndex(state, 'b', 1).name);
    assert.equal(snapshot.switches, 0);

    const accepted = await observer.acceptSuggestion();
    assert.equal(accepted.ok, false);
    assert.equal(accepted.status, 503);
    now += 10;
    assert.equal(observer.snapshot().switches, 0);
  });

  it('applies the current suggestion once via acceptSuggestion', async () => {
    const { observer, sent, advance } = setup({
      enabled: true,
      mode: 'suggest',
    });
    const state = cleanState();
    state.focusSteamId = playerIndex(state, 'a', 0).steamId;
    const star = playerIndex(state, 'b', 2);
    star.roundKills = 1;

    await observer.update(state);
    advance(5000);
    await observer.update(state);
    assert.equal(sent.length, 0, 'suggest mode never sends automatically');

    const accepted = await observer.acceptSuggestion();
    assert.equal(accepted.ok, true);
    assert.equal(accepted.player?.steamId, star.steamId);
    assert.deepEqual(sent, [star.name]);
    const snapshot = observer.snapshot();
    assert.equal(snapshot.switches, 1);
    assert.equal(snapshot.lastSwitchSteamId, star.steamId);

    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        player.alive = false;
        player.health = 0;
      }
    }
    await observer.update(state);
    const none = await observer.acceptSuggestion();
    assert.equal(none.ok, false);
    assert.equal(none.status, 409);
  });

  it('ignores mock states and never sends observer commands for them', async () => {
    const { observer, sent, advance } = setup({
      enabled: true,
      mode: 'auto',
      minDwellMs: 0,
      cooldownMs: 0,
    });
    const state = createMockState();
    state.focusSteamId = undefined;
    playerIndex(state, 'b', 1).roundKills = 3;

    const snapshot = await observer.update(state);
    assert.equal(state.source, 'mock');
    assert.equal(snapshot.suggestion, null);
    assert.equal(snapshot.switches, 0);
    assert.deepEqual(sent, []);

    advance(10_000);
    await observer.update(state);
    assert.deepEqual(sent, []);
    assert.equal((await observer.acceptSuggestion()).ok, false);
  });

  it('merges partial config updates and can disable auto mode', async () => {
    const { observer, sent, advance } = setup();
    const state = cleanState();
    state.focusSteamId = playerIndex(state, 'a', 0).steamId;
    playerIndex(state, 'b', 1).roundKills = 2;

    const settings = observer.setConfig({ mode: 'suggest' });
    assert.equal(settings.mode, 'suggest');
    assert.equal(settings.enabled, true);
    assert.equal(settings.minDwellMs, 1000);

    advance(5000);
    await observer.update(state);
    assert.equal(sent.length, 0, 'switching to suggest stops auto sends');

    observer.setConfig({ mode: 'auto', enabled: false });
    await observer.update(state);
    assert.equal(sent.length, 0);
    assert.throws(() => observer.setConfig({ margin: -5 }));
  });
});
