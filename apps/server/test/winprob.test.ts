import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ctWinProbability,
  engineerWinProb,
  predictCtWinProbability,
  winProbInputFromState,
  type HudState,
} from '@chudhud/shared';
import { createMockState } from '@chudhud/shared';
import { GameStore } from '../src/store';

/*
 * Reference probabilities computed by the original model's Python fit.
 * The adapted model and fixtures are ISC-licensed; see THIRD_PARTY_NOTICES.md.
 */
const REFERENCE_CASES: Array<{ x: number[]; pCt: number }> = [
  { x: [5, 5, 5.0, 5.0, 1.0, 0, 0, 20.0, 18.5, 0, 0.529], pCt: 0.5132689561457032 },
  { x: [5, 5, 5.0, 5.0, 0.5, 0, 0, 20.0, 18.5, 0, 0.529], pCt: 0.5359984195921502 },
  { x: [4, 5, 3.2, 4.6, 0.7, 0, 0, 20.0, 18.5, 0, 0.521], pCt: 0.23694652529321572 },
  { x: [5, 4, 4.8, 2.9, 0.6, 0, 0, 20.0, 18.5, 0, 0.51], pCt: 0.801707069974964 },
  { x: [2, 3, 1.6, 2.7, 0.0, 1, 0.8, 20.0, 18.5, 0, 0.542], pCt: 0.07188333710482159 },
  { x: [1, 3, 0.9, 2.0, 0.0, 1, 0.4, 20.0, 18.5, 0, 0.517], pCt: 0.008570925976962199 },
  { x: [3, 1, 2.5, 0.4, 0.0, 1, 0.9, 20.0, 18.5, 0, 0.517], pCt: 0.9646916893578282 },
  { x: [5, 5, 5.0, 5.0, 1.0, 0, 0, 4.3, 3.6, 1, 0.529], pCt: 0.5041122666324218 },
  { x: [0, 3, 0.0, 2.2, 0.0, 1, 0.5, 20.0, 18.5, 0, 0.517], pCt: 0.052465085431183285 },
];

function testState(overrides: Partial<HudState> = {}): HudState {
  const state = createMockState();
  state.round = 5;
  state.phase = 'live';
  state.phaseEndsIn = 80.5;
  state.bomb = { state: 'carried', countdown: 0 };
  state.match.mapName = 'de_mirage';
  state.match.mapDisplayName = 'Mirage';
  for (const team of [state.teams.a, state.teams.b]) {
    team.side = team.id === 'a' ? 'CT' : 'T';
    team.score = 0;
    for (const player of team.players) {
      player.alive = true;
      player.health = 100;
      player.equipValue = 4000;
      player.team = team.side;
    }
  }
  return { ...state, ...overrides };
}

describe('win probability model', () => {
  it('reproduces the fitted reference probabilities', () => {
    for (const { x, pCt } of REFERENCE_CASES) {
      const p = predictCtWinProbability(x);
      assert.ok(
        Math.abs(p - pCt) < 1e-6,
        `expected ${pCt}, got ${p} for ${JSON.stringify(x)}`,
      );
    }
    assert.equal(engineerWinProb(REFERENCE_CASES[0].x).length, 51);
  });

  it('builds the 11 features from a live snapshot', () => {
    const x = winProbInputFromState(testState());
    assert.deepEqual(x.slice(0, 4), [5, 5, 5, 5]);
    assert.ok(Math.abs(x[4] - 80.5 / 115) < 1e-9);
    assert.equal(x[5], 0);
    assert.equal(x[6], 0);
    assert.equal(x[7], 20);
    assert.equal(x[8], 20);
    assert.equal(x[9], 0);
    assert.ok(Math.abs(x[10] - 0.529) < 1e-9);
  });

  it('replaces the round clock with the bomb countdown when planted', () => {
    const planted = testState({
      bomb: { state: 'planted', countdown: 30, site: 'A' },
    });
    const x = winProbInputFromState(planted);
    assert.equal(x[5], 1);
    assert.ok(Math.abs(x[6] - 0.75) < 1e-9);
    assert.equal(x[4], 0);

    const open = ctWinProbability(testState());
    const afterPlant = ctWinProbability(planted);
    assert.ok(
      afterPlant < open,
      `5v5 post-plant (${afterPlant}) should favour T over open (${open})`,
    );
  });

  it('moves with man advantages and health', () => {
    const ctUp = testState();
    ctUp.teams.b.players[0].alive = false;
    ctUp.teams.b.players[0].health = 0;
    ctUp.teams.b.players[1].alive = false;
    ctUp.teams.b.players[1].health = 0;
    const p = ctWinProbability(ctUp);
    assert.ok(p > 0.75 && p < 0.99, `5v3 CT edge, got ${p}`);

    const tUp = testState();
    tUp.teams.a.players[0].alive = false;
    tUp.teams.a.players[0].health = 0;
    tUp.teams.a.players[1].alive = false;
    tUp.teams.a.players[1].health = 0;
    tUp.teams.a.players[2].alive = false;
    tUp.teams.a.players[2].health = 0;
    assert.ok(ctWinProbability(tUp) < 0.2);
  });

  it('honours pistol rounds, map base rates and equipment at round start', () => {
    const pistol = testState({
      round: 1,
      match: { ...testState().match, mapName: 'de_inferno' },
    });
    const x = winProbInputFromState(pistol, {
      equipAtStart: { ct: 4300, t: 3600 },
    });
    assert.equal(x[9], 1);
    assert.ok(Math.abs(x[7] - 4.3) < 1e-9);
    assert.ok(Math.abs(x[8] - 3.6) < 1e-9);
    assert.ok(Math.abs(x[10] - 0.51) < 1e-9);
    assert.ok(ctWinProbability(pistol) > 0 && ctWinProbability(pistol) < 1);

    // Second-half pistol round is round 13, overtime rounds are not pistol.
    assert.equal(winProbInputFromState(testState({ round: 13 }))[9], 1);
    assert.equal(winProbInputFromState(testState({ round: 25 }))[9], 0);
  });

  it('is computed for GSI snapshots and mock ticks in the store', () => {
    const store = new GameStore({ mock: false });
    store.setGsi({
      map: {
        name: 'de_mirage',
        round: 5,
        team_ct: { name: 'A', score: 0 },
        team_t: { name: 'B', score: 0 },
      },
      phase_countdowns: { phase: 'live', phase_ends_in: '40' },
      allplayers: {
        a: {
          name: 'a',
          team: 'CT',
          state: { health: 100, equip_value: 4000 },
        },
        b: {
          name: 'b',
          team: 'T',
          state: { health: 100, equip_value: 4000 },
        },
      },
    });
    const gsiProb = store.getState()?.winProbability;
    assert.equal(typeof gsiProb, 'number');
    assert.ok((gsiProb ?? 0) > 0 && (gsiProb ?? 0) < 1);

    // A planted bomb lowers the CT estimate for the same 1v1.
    store.setGsi({
      map: {
        name: 'de_mirage',
        round: 5,
        team_ct: { name: 'A', score: 0 },
        team_t: { name: 'B', score: 0 },
      },
      phase_countdowns: { phase: 'live', phase_ends_in: '40' },
      bomb: { state: 'planted', countdown: '30', position: '0, 0, 0' },
      allplayers: {
        a: {
          name: 'a',
          team: 'CT',
          state: { health: 100, equip_value: 4000 },
        },
        b: {
          name: 'b',
          team: 'T',
          state: { health: 100, equip_value: 4000 },
        },
      },
    });
    assert.ok((store.getState()?.winProbability ?? 1) < (gsiProb ?? 0));

    const mock = new GameStore({ mock: true });
    assert.equal(typeof mock.getState()?.winProbability, 'number');
  });

  it('captures freezetime equipment for the live round estimate', () => {
    const packet = (
      phase: 'freezetime' | 'live',
      ctEquip: number,
      tEquip: number,
    ) => ({
      map: {
        name: 'de_mirage',
        round: 5,
        team_ct: { name: 'A', score: 0 },
        team_t: { name: 'B', score: 0 },
      },
      phase_countdowns: {
        phase,
        phase_ends_in: phase === 'freezetime' ? '15' : '110',
      },
      allplayers: {
        a: {
          name: 'a',
          team: 'CT',
          state: { health: 100, equip_value: ctEquip },
        },
        b: {
          name: 'b',
          team: 'T',
          state: { health: 100, equip_value: tEquip },
        },
      },
    });

    const withFreeze = new GameStore({ mock: false });
    withFreeze.setGsi(packet('freezetime', 5000, 0));
    withFreeze.setGsi(packet('live', 0, 0));
    const freezetimeProb = withFreeze.getState()?.winProbability;

    const withoutFreeze = new GameStore({ mock: false });
    withoutFreeze.setGsi(packet('live', 0, 0));

    assert.ok(freezetimeProb !== undefined);
    assert.notEqual(
      freezetimeProb,
      withoutFreeze.getState()?.winProbability,
      'freezetime equipment must feed the live-round estimate',
    );
  });
});
