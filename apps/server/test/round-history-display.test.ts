import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockState } from '@chudhud/shared';
import {
  roundHistoryMethod,
  roundHistoryWinner,
} from '../../overlay/src/lib/round-history';

describe('round history display helpers', () => {
  it('resolves winners by sticky team id rather than screen side', () => {
    const state = createMockState();
    state.match.leftTeamId = 'b';
    state.teams.a.name = 'AURORA';
    state.teams.b.name = 'VANTA';

    assert.equal(roundHistoryWinner({ winner: 'a' }, state.teams)?.name, 'AURORA');
    assert.equal(roundHistoryWinner({ winner: 'b' }, state.teams)?.name, 'VANTA');
    assert.equal(roundHistoryWinner({ winner: 'unknown' }, state.teams), null);
  });

  it('keeps unknown outcomes distinct from eliminations', () => {
    assert.equal(roundHistoryMethod('unknown'), 'unknown');
    assert.equal(roundHistoryMethod('mystery'), 'unknown');
    assert.equal(roundHistoryMethod('elimination'), 'elimination');
    assert.equal(roundHistoryMethod('defuse'), 'defuse');
  });
});
