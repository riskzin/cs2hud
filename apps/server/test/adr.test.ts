import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HudState, PlayerState } from '@chudhud/shared';
import { AdrTracker } from '../src/adr';

function player(steamId: string, roundDamage: number): PlayerState {
  return {
    steamId,
    name: steamId,
    team: 'CT',
    observerSlot: 0,
    alive: true,
    health: 100,
    armor: 0,
    helmet: false,
    money: 0,
    equipValue: 0,
    kills: 0,
    assists: 0,
    deaths: 0,
    roundKills: 0,
    roundDamage,
    hasDefuseKit: false,
    weapons: [],
    grenades: { smoke: 0, flash: 0, he: 0, molotov: 0, decoy: 0 },
    flashed: 0,
  };
}

function snapshot(
  round: number,
  mapName: string,
  damage: Record<string, number>,
  phase: HudState['phase'] = 'live',
): HudState {
  const players = Object.entries(damage).map(([id, value]) => player(id, value));
  const team = (id: 'a' | 'b'): HudState['teams']['a'] => ({
    id,
    name: id,
    shortName: id,
    color: '#fff',
    side: 'CT',
    score: 0,
    seriesScore: 0,
    players: id === 'a' ? players : [],
    money: 0,
    equipValue: 0,
    lossBonus: 1400,
    alive: players.length,
  });

  return {
    source: 'gsi',
    updatedAt: 0,
    round,
    maxRounds: 24,
    phase,
    phaseEndsIn: 0,
    teams: { a: team('a'), b: team('b') },
    match: {
      format: 'BO1',
      mapName,
      mapDisplayName: mapName,
      mapNumber: 1,
      leftTeamId: 'a',
      veto: [],
    },
    bomb: { state: 'carried', countdown: 0 },
    roundHistory: [],
    grenades: [],
  };
}

describe('ADR tracker', () => {
  it('has no ADR until a round completes', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), undefined);
  });

  it('keeps a real zero average distinct from missing ADR', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 0 }));
    tracker.advance(snapshot(1, 'de_mirage', { p1: 0 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 0);
  });

  it('averages damage over completed rounds', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.advance(snapshot(1, 'de_mirage', { p1: 100 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 100);

    tracker.advance(snapshot(2, 'de_mirage', { p1: 40 }), 3, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 70);

    tracker.advance(snapshot(3, 'de_mirage', { p1: 160 }), 4, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 100);
  });

  it('does not double count repeated packets in the same round', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.advance(snapshot(1, 'de_mirage', { p1: 80 }), 2, 'de_mirage');
    tracker.advance(snapshot(2, 'de_mirage', { p1: 10 }), 2, 'de_mirage');
    tracker.advance(snapshot(2, 'de_mirage', { p1: 30 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 80);
  });

  it('keeps players separate', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.advance(
      snapshot(1, 'de_mirage', { p1: 100, p2: 40 }),
      2,
      'de_mirage',
    );
    assert.equal(tracker.adrFor('p1'), 100);
    assert.equal(tracker.adrFor('p2'), 40);
    assert.equal(tracker.adrFor('unknown'), undefined);
  });

  it('starts a late joiner with only the rounds they played', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.advance(snapshot(1, 'de_mirage', { p1: 100 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p2'), undefined);

    tracker.advance(
      snapshot(2, 'de_mirage', { p1: 50, p2: 120 }),
      3,
      'de_mirage',
    );
    assert.equal(tracker.adrFor('p1'), 75);
    assert.equal(tracker.adrFor('p2'), 120, 'one completed round, not three');
  });

  it('resets on a rewind', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 5, 'de_mirage');
    tracker.advance(snapshot(5, 'de_mirage', { p1: 100 }), 6, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 100);

    tracker.advance(snapshot(6, 'de_mirage', { p1: 100 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), undefined);
  });

  it('resets on a map change', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 10, 'de_mirage');
    tracker.advance(snapshot(10, 'de_mirage', { p1: 100 }), 11, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 100);

    tracker.advance(snapshot(11, 'de_mirage', { p1: 100 }), 1, 'de_inferno');
    assert.equal(tracker.adrFor('p1'), undefined);
  });

  it('resets on a jump of more than one round', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.advance(snapshot(1, 'de_mirage', { p1: 100 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 100);

    tracker.advance(snapshot(2, 'de_mirage', { p1: 100 }), 9, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), undefined);
  });

  it('keeps the highest round damage when CS2 zeroes it on death', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 140 }));
    tracker.observe(snapshot(1, 'de_mirage', { p1: 0 })); // died: GSI zeroed the damage
    tracker.advance(snapshot(1, 'de_mirage', { p1: 0 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 140);

    tracker.observe(snapshot(2, 'de_mirage', { p1: 60 }));
    tracker.advance(snapshot(2, 'de_mirage', { p1: 60 }), 3, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 100);
  });

  it('ignores observations from another round or map', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(2, 'de_mirage', { p1: 999 }));
    tracker.observe(snapshot(1, 'de_inferno', { p1: 999 }));
    tracker.advance(snapshot(1, 'de_mirage', { p1: 50 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 50);
  });

  it('restores pending round damage from a snapshot', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 120 }));
    const saved = tracker.snapshot();
    assert.equal(saved.pending?.p1, 120);

    const restored = new AdrTracker();
    restored.restore(saved);
    restored.advance(snapshot(1, 'de_mirage', { p1: 0 }), 2, 'de_mirage');
    assert.equal(restored.adrFor('p1'), 120);
  });

  it('folds the pending final round once at gameover', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 100 }));
    tracker.advance(snapshot(1, 'de_mirage', { p1: 100 }), 2, 'de_mirage');
    tracker.observe(snapshot(2, 'de_mirage', { p1: 40 }));
    tracker.advance(snapshot(2, 'de_mirage', { p1: 40 }), 3, 'de_mirage');
    tracker.observe(snapshot(3, 'de_mirage', { p1: 100 }));
    assert.equal(tracker.adrFor('p1'), 70);

    // Gameover keeps the displayed round at 3; a packet with the final damage
    // is still only an observation, never an `advance`.
    const finalState = snapshot(3, 'de_mirage', { p1: 160 }, 'gameover');
    tracker.advance(snapshot(3, 'de_mirage', { p1: 100 }), 3, 'de_mirage');
    tracker.observe(finalState);
    tracker.finish(finalState);
    assert.equal(tracker.adrFor('p1'), 100);

    for (let i = 0; i < 3; i += 1) {
      tracker.advance(finalState, 3, 'de_mirage');
      tracker.observe(finalState);
      tracker.finish(finalState);
    }
    assert.equal(tracker.adrFor('p1'), 100, 'repeated gameover is idempotent');
    assert.deepEqual(tracker.snapshot().entries.p1, { damage: 300, rounds: 3 });
  });

  it('only folds at gameover (phase or map phase)', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 100 }));
    tracker.finish(snapshot(1, 'de_mirage', { p1: 100 }, 'live'));
    tracker.finish(snapshot(1, 'de_mirage', { p1: 100 }, 'over'));
    assert.equal(tracker.adrFor('p1'), undefined);

    const mapOver = {
      ...snapshot(1, 'de_mirage', { p1: 100 }, 'live'),
      mapPhase: 'gameover',
    };
    tracker.finish(mapOver);
    assert.equal(tracker.adrFor('p1'), 100);
  });

  it('does not fold a finalized round again when play resumes', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 100 }));
    const gameover = snapshot(1, 'de_mirage', { p1: 100 }, 'gameover');
    tracker.advance(snapshot(1, 'de_mirage', { p1: 100 }), 1, 'de_mirage');
    tracker.observe(gameover);
    tracker.finish(gameover);
    assert.equal(tracker.adrFor('p1'), 100);

    tracker.advance(gameover, 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 100, 'round 1 is not folded twice');
    tracker.observe(snapshot(2, 'de_mirage', { p1: 60 }));
    tracker.advance(snapshot(2, 'de_mirage', { p1: 60 }), 3, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 80);
  });

  it('resets after a rewind or map change following a gameover fold', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 100 }));
    tracker.advance(snapshot(1, 'de_mirage', { p1: 100 }), 2, 'de_mirage');
    tracker.observe(snapshot(2, 'de_mirage', { p1: 100 }));
    const gameover = snapshot(2, 'de_mirage', { p1: 100 }, 'gameover');
    tracker.advance(snapshot(2, 'de_mirage', { p1: 100 }), 2, 'de_mirage');
    tracker.observe(gameover);
    tracker.finish(gameover);
    assert.equal(tracker.adrFor('p1'), 100);

    // Demo rewind to round 1 clears the totals and the finalized marker.
    tracker.advance(gameover, 1, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), undefined);
    tracker.observe(snapshot(1, 'de_mirage', { p1: 20 }));
    tracker.advance(snapshot(1, 'de_mirage', { p1: 20 }), 2, 'de_mirage');
    assert.equal(tracker.adrFor('p1'), 20);

    tracker.observe(snapshot(2, 'de_mirage', { p1: 80 }));
    const gameover2 = snapshot(2, 'de_mirage', { p1: 80 }, 'gameover');
    tracker.advance(snapshot(2, 'de_mirage', { p1: 80 }), 2, 'de_mirage');
    tracker.observe(gameover2);
    tracker.finish(gameover2);
    assert.equal(tracker.adrFor('p1'), 50);

    tracker.advance(gameover2, 1, 'de_inferno');
    assert.equal(tracker.adrFor('p1'), undefined);
  });

  it('restores the finalized flag so a restart cannot refold gameover', () => {
    const tracker = new AdrTracker();
    tracker.advance(null, 1, 'de_mirage');
    tracker.observe(snapshot(1, 'de_mirage', { p1: 150 }));
    const gameover = snapshot(1, 'de_mirage', { p1: 150 }, 'gameover');
    tracker.advance(snapshot(1, 'de_mirage', { p1: 150 }), 1, 'de_mirage');
    tracker.observe(gameover);
    tracker.finish(gameover);
    assert.equal(tracker.adrFor('p1'), 150);

    const saved = tracker.snapshot();
    assert.equal(saved.finalized, true);
    assert.equal(new AdrTracker().snapshot().finalized, undefined);

    const restored = new AdrTracker();
    restored.restore(saved);
    restored.advance(gameover, 1, 'de_mirage');
    restored.observe(gameover);
    restored.finish(gameover);
    assert.equal(restored.adrFor('p1'), 150);
    assert.deepEqual(restored.snapshot().entries.p1, {
      damage: 150,
      rounds: 1,
    });
  });
});
