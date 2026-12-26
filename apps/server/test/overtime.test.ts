import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OVERTIME_MAX_ROUNDS, overtimeState } from '@chudhud/shared';

describe('overtimeState', () => {
  it('reports regulation rounds', () => {
    assert.deepEqual(overtimeState(1, 24), {
      isOvertime: false,
      overtime: 0,
      matchPointAtScore: 12,
      roundInOvertime: 0,
    });
    assert.equal(overtimeState(24, 24).isOvertime, false);
    assert.equal(overtimeState(12, 24).matchPointAtScore, 12);
  });

  it('tracks MR3 overtime blocks', () => {
    assert.equal(OVERTIME_MAX_ROUNDS, 6);
    const ot1First = overtimeState(25, 24);
    assert.equal(ot1First.isOvertime, true);
    assert.equal(ot1First.overtime, 1);
    assert.equal(ot1First.roundInOvertime, 1);
    assert.equal(ot1First.matchPointAtScore, 15);

    const ot1Last = overtimeState(30, 24);
    assert.equal(ot1Last.overtime, 1);
    assert.equal(ot1Last.roundInOvertime, 6);

    const ot2 = overtimeState(31, 24);
    assert.equal(ot2.overtime, 2);
    assert.equal(ot2.roundInOvertime, 1);
    assert.equal(ot2.matchPointAtScore, 18);
  });

  it('handles custom round counts and degenerate input', () => {
    const mr15 = overtimeState(31, 30);
    assert.equal(mr15.isOvertime, true);
    assert.equal(mr15.overtime, 1);
    assert.equal(mr15.matchPointAtScore, 18);

    assert.equal(overtimeState(0, 24).isOvertime, false);
    assert.equal(overtimeState(-5, 24).roundInOvertime, 0);
  });
});
