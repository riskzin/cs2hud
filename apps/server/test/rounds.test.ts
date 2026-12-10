import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockState, type HudState } from '@cs2-hud/shared';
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
});
