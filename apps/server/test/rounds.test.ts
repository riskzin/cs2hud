import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createMockState,
  type GsiPayload,
  type HudState,
} from '@chudhud/shared';
import { updateRoundHistory } from '../src/rounds';

function snapshot(
  overrides: Partial<HudState> & {
    scoreA?: number;
    scoreB?: number;
    mapName?: string;
    bomb?: HudState['bomb'];
  } = {},
): HudState {
  const state = structuredClone(createMockState());
  if (overrides.scoreA !== undefined) state.teams.a.score = overrides.scoreA;
  if (overrides.scoreB !== undefined) state.teams.b.score = overrides.scoreB;
  if (overrides.round !== undefined) state.round = overrides.round;
  if (overrides.mapName) {
    state.match.mapName = overrides.mapName;
    state.match.mapDisplayName = overrides.mapName;
  }
  if (overrides.bomb) state.bomb = overrides.bomb;
  return state;
}

describe('round history', () => {
  it('starts empty without a previous snapshot', () => {
    assert.deepEqual(
      updateRoundHistory([], null, snapshot({ scoreA: 8 })),
      [],
    );
  });

  it('records the winner when a team scores', () => {
    const history = updateRoundHistory(
      [],
      snapshot({ scoreA: 7, scoreB: 5 }),
      snapshot({ scoreA: 8, scoreB: 5 }),
    );
    assert.deepEqual(history, [
      { round: 13, winner: 'a', method: 'unknown', scoreA: 8, scoreB: 5 },
    ]);
  });

  it('records the other team and the bomb method', () => {
    const history = updateRoundHistory(
      [],
      snapshot({ scoreA: 7, scoreB: 5, bomb: { state: 'exploded', countdown: 0 } }),
      snapshot({ scoreA: 7, scoreB: 6 }),
    );
    assert.equal(history[0].winner, 'b');
    assert.equal(history[0].method, 'bomb');
  });

  it('records a defuse', () => {
    const history = updateRoundHistory(
      [],
      snapshot({ scoreA: 7, scoreB: 5, bomb: { state: 'defused', countdown: 0 } }),
      snapshot({ scoreA: 8, scoreB: 5 }),
    );
    assert.equal(history[0].method, 'defuse');
  });

  it('does not double count the same round', () => {
    const first = updateRoundHistory(
      [],
      snapshot({ scoreA: 7, scoreB: 5 }),
      snapshot({ scoreA: 8, scoreB: 5 }),
    );
    const second = updateRoundHistory(
      first,
      snapshot({ scoreA: 8, scoreB: 5 }),
      snapshot({ scoreA: 8, scoreB: 5 }),
    );
    assert.equal(second.length, 1);
  });

  it('resets on a map change', () => {
    const history = [{ round: 13, winner: 'a' as const, method: 'unknown' as const, scoreA: 8, scoreB: 5 }];
    const next = updateRoundHistory(
      history,
      snapshot({ mapName: 'de_mirage' }),
      snapshot({ mapName: 'de_inferno', scoreA: 8 }),
    );
    assert.deepEqual(next, []);
  });

  it('resets on a rewind', () => {
    const history = [{ round: 13, winner: 'a' as const, method: 'unknown' as const, scoreA: 8, scoreB: 5 }];
    const next = updateRoundHistory(
      history,
      snapshot({ round: 13 }),
      snapshot({ round: 4, scoreA: 1 }),
    );
    assert.deepEqual(next, []);
  });

  it('resets on a jump of more than one round', () => {
    const history = [{ round: 13, winner: 'a' as const, method: 'unknown' as const, scoreA: 8, scoreB: 5 }];
    assert.deepEqual(
      updateRoundHistory(
        history,
        snapshot({ round: 4, scoreA: 1, scoreB: 0 }),
        snapshot({ round: 8, scoreA: 2, scoreB: 0 }),
      ),
      [],
    );
    assert.deepEqual(
      updateRoundHistory(
        history,
        snapshot({ round: 4, scoreA: 1, scoreB: 0 }),
        snapshot({ round: 8, scoreA: 1, scoreB: 0 }),
      ),
      [],
    );
  });

  it('keeps only the last half (12 rounds)', () => {
    let history: ReturnType<typeof updateRoundHistory> = [];
    let previous = snapshot({ round: 1, scoreA: 0, scoreB: 0 });
    for (let round = 2; round <= 20; round += 1) {
      const current = snapshot({
        round,
        scoreA: round - 1,
        scoreB: 0,
      });
      history = updateRoundHistory(history, previous, current);
      previous = current;
    }
    assert.equal(history.length, 12);
    assert.equal(history[0].round, 8);
    assert.equal(history[11].round, 19);
  });

  const raw = (data: Partial<GsiPayload>): GsiPayload => data as GsiPayload;

  it('uses map.round_wins for the outcome method and reason', () => {
    const history = updateRoundHistory(
      [],
      snapshot({ round: 5, scoreA: 3, scoreB: 2 }),
      snapshot({ round: 5, scoreA: 3, scoreB: 3 }),
      raw({ map: { round_wins: { '5': 't_win_bomb' } }, round: {} }),
    );
    assert.equal(history[0].winner, 'b');
    assert.equal(history[0].method, 'bomb');
    assert.equal(history[0].reason, 't_win_bomb');
  });

  it('records defuse, elimination and time outcomes', () => {
    const cases: Array<[string, 'a' | 'b', string]> = [
      ['ct_win_defuse', 'a', 'defuse'],
      ['ct_win_elimination', 'a', 'elimination'],
      ['t_win_elimination', 'b', 'elimination'],
      ['ct_win_time', 'a', 'time'],
    ];
    for (const [reason, winner, method] of cases) {
      const before = snapshot({ round: 5, scoreA: 3, scoreB: 2 });
      const after = snapshot({
        round: 5,
        scoreA: winner === 'a' ? 4 : 3,
        scoreB: winner === 'b' ? 3 : 2,
      });
      const history = updateRoundHistory(
        [],
        before,
        after,
        raw({ map: { round_wins: { '5': reason } }, round: {} }),
      );
      assert.equal(history[0].winner, winner, reason);
      assert.equal(history[0].method, method, reason);
      assert.equal(history[0].reason, reason);
    }
  });

  it('finds overtime outcomes when round_wins resets its keys', () => {
    const history = updateRoundHistory(
      [],
      snapshot({ round: 25, scoreA: 12, scoreB: 13 }),
      snapshot({ round: 25, scoreA: 12, scoreB: 14 }),
      raw({ map: { round_wins: { '1': 't_win_elimination' } }, round: {} }),
    );
    assert.equal(history[0].round, 25);
    assert.equal(history[0].winner, 'b');
    assert.equal(history[0].method, 'elimination');
  });

  it('does not reuse round 1 when global round_wins omits the overtime key', () => {
    const history = updateRoundHistory(
      [],
      snapshot({
        round: 25,
        scoreA: 12,
        scoreB: 13,
        bomb: { state: 'carried', countdown: 0 },
      }),
      snapshot({
        round: 25,
        scoreA: 12,
        scoreB: 14,
        bomb: { state: 'carried', countdown: 0 },
      }),
      raw({
        map: {
          round_wins: {
            '1': 't_win_defuse',
            '24': 'ct_win_elimination',
          },
        },
        round: {},
      }),
    );
    assert.equal(history[0].winner, 'b');
    assert.equal(history[0].method, 'unknown');
    assert.equal(history[0].reason, undefined);
  });

  it('ignores a reason whose side disagrees with the scoreboard winner', () => {
    const history = updateRoundHistory(
      [],
      snapshot({ round: 5, scoreA: 3, scoreB: 2 }),
      snapshot({ round: 5, scoreA: 3, scoreB: 3 }),
      raw({ map: { round_wins: { '5': 'ct_win_defuse' } }, round: {} }),
    );
    assert.equal(history[0].winner, 'b');
    assert.equal(history[0].method, 'unknown');
    assert.equal(history[0].reason, undefined);
  });

  it('falls back to round.bomb when round_wins is missing', () => {
    const exploded = updateRoundHistory(
      [],
      snapshot({ round: 5, scoreA: 3, scoreB: 2 }),
      snapshot({ round: 5, scoreA: 3, scoreB: 3 }),
      raw({ round: { bomb: 'exploded' } }),
    );
    assert.equal(exploded[0].method, 'bomb');

    const defused = updateRoundHistory(
      [],
      snapshot({ round: 5, scoreA: 3, scoreB: 2 }),
      snapshot({ round: 5, scoreA: 4, scoreB: 2 }),
      raw({ round: { bomb: 'defused' } }),
    );
    assert.equal(defused[0].method, 'defuse');
  });

  it('uses current.bomb.state when the score and bomb flip on the same packet', () => {
    const previous = snapshot({
      round: 5,
      scoreA: 3,
      scoreB: 2,
      bomb: { state: 'planted', countdown: 20 },
    });

    const exploded = updateRoundHistory(
      [],
      previous,
      snapshot({
        round: 5,
        scoreA: 3,
        scoreB: 3,
        bomb: { state: 'exploded', countdown: 0 },
      }),
      raw({ round: {} }),
    );
    assert.equal(exploded[0].winner, 'b');
    assert.equal(exploded[0].method, 'bomb');
    assert.equal(exploded[0].reason, undefined);

    const defused = updateRoundHistory(
      [],
      previous,
      snapshot({
        round: 5,
        scoreA: 4,
        scoreB: 2,
        bomb: { state: 'defused', countdown: 0 },
      }),
      raw({ round: {} }),
    );
    assert.equal(defused[0].winner, 'a');
    assert.equal(defused[0].method, 'defuse');
    assert.equal(defused[0].reason, undefined);
  });

  it('keeps round_wins authoritative over the current bomb state', () => {
    const history = updateRoundHistory(
      [],
      snapshot({
        round: 5,
        scoreA: 3,
        scoreB: 2,
        bomb: { state: 'planted', countdown: 20 },
      }),
      snapshot({
        round: 5,
        scoreA: 4,
        scoreB: 2,
        bomb: { state: 'exploded', countdown: 0 },
      }),
      raw({ map: { round_wins: { '5': 'ct_win_elimination' } }, round: {} }),
    );
    assert.equal(history[0].winner, 'a');
    assert.equal(history[0].method, 'elimination');
    assert.equal(history[0].reason, 'ct_win_elimination');
  });
});
