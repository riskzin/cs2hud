import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockState } from '@chudhud/shared';
import {
  applyMatchOverrides,
  mergeMatchOverrides,
  matchOverridesSchema,
} from '../src/match';

describe('match override validation', () => {
  it('accepts an empty override set', () => {
    assert.equal(matchOverridesSchema.safeParse({}).success, true);
  });

  it('rejects unknown keys so typos fail loudly', () => {
    const result = matchOverridesSchema.safeParse({ team: { a: {} } });
    assert.equal(result.success, false);
  });

  it('rejects invalid colors and formats', () => {
    assert.equal(
      matchOverridesSchema.safeParse({ teams: { a: { color: 'red' } } }).success,
      false,
    );
    assert.equal(matchOverridesSchema.safeParse({ format: 'BO7' }).success, false);
  });

  it('accepts a realistic control-plane patch', () => {
    const result = matchOverridesSchema.safeParse({
      format: 'BO3',
      mapNumber: 2,
      leftTeamId: 'b',
      event: 'IEM Cologne 2023 | Day 10',
      stage: 'Grand Final',
      sponsor: 'DHL',
      veto: [
        { map: 'de_ancient', action: 'ban', team: 'a' },
        { map: 'de_mirage', action: 'pick', team: 'b' },
        { map: 'de_dust2', action: 'decider' },
      ],
      teams: {
        a: { name: 'Team Liquid', shortName: 'TL', color: '#4cc9f0' },
        b: { name: 'GOSH', seriesScore: 1 },
      },
      players: {
        '76561198000000001': { realName: 'Noah Varga', country: 'SE' },
      },
    });
    assert.equal(result.success, true);
  });
});

describe('applyMatchOverrides', () => {
  it('returns the same state when there is nothing to apply', () => {
    const state = createMockState();
    assert.equal(applyMatchOverrides(state, {}), state);
  });

  it('overrides team identity and series metadata', () => {
    const state = applyMatchOverrides(createMockState(), {
      format: 'BO3',
      mapNumber: 2,
      leftTeamId: 'b',
      event: 'IEM Cologne 2023 | Day 10',
      stage: 'Grand Final',
      sponsor: 'DHL',
      veto: [{ map: 'de_inferno', action: 'decider' }],
      teams: {
        a: { name: 'Team Liquid', shortName: 'TL', color: '#123456' },
        b: { seriesScore: 1 },
      },
    });

    assert.equal(state.teams.a.name, 'Team Liquid');
    assert.equal(state.teams.a.shortName, 'TL');
    assert.equal(state.teams.a.color, '#123456');
    assert.equal(state.teams.b.seriesScore, 1);
    assert.equal(state.match.format, 'BO3');
    assert.equal(state.match.mapNumber, 2);
    assert.equal(state.match.leftTeamId, 'b');
    assert.equal(state.match.event, 'IEM Cologne 2023 | Day 10');
    assert.equal(state.match.stage, 'Grand Final');
    assert.equal(state.match.sponsor, 'DHL');
    assert.deepEqual(state.match.veto, [
      { map: 'de_inferno', action: 'decider' },
    ]);
  });

  it('enriches players from the roster map', () => {
    const state = applyMatchOverrides(createMockState(), {
      players: {
        '76561198000000001': {
          realName: 'Noah Varga',
          country: 'SE',
          photo: '/assets/n0va.png',
          cam: 'http://127.0.0.1:8080/cam/n0va',
        },
      },
    });
    const player = state.teams.a.players[0];
    assert.equal(player.realName, 'Noah Varga');
    assert.equal(player.country, 'SE');
    assert.equal(player.photo, '/assets/n0va.png');
    assert.equal(player.cam, 'http://127.0.0.1:8080/cam/n0va');
  });

  it('hides coaches and observers from the player strips', () => {
    const before = createMockState();
    const coachId = before.teams.a.players[1].steamId;
    const coachMoney = before.teams.a.players[1].money;

    const state = applyMatchOverrides(before, {
      players: { [coachId]: { role: 'coach' } },
    });

    assert.equal(state.teams.a.players.length, 4);
    assert.ok(!state.teams.a.players.some((p) => p.steamId === coachId));
    assert.equal(state.teams.a.money, before.teams.a.money - coachMoney);
    assert.equal(state.teams.a.alive, state.teams.a.players.filter((p) => p.alive).length);
  });

  it('does not mutate the input snapshot', () => {
    const before = createMockState();
    applyMatchOverrides(before, { teams: { a: { name: 'Changed' } } });
    assert.equal(before.teams.a.name, 'AURORA');
  });
});

describe('mergeMatchOverrides', () => {
  it('merges nested teams and roster entries instead of replacing them', () => {
    const current = {
      teams: { a: { name: 'A' }, b: { name: 'B' } },
      players: { p1: { realName: 'One' } },
    };
    const merged = mergeMatchOverrides(current, {
      teams: { a: { color: '#ffffff' } },
      players: { p2: { country: 'DK' } },
    });

    assert.deepEqual(merged.teams?.a, { name: 'A', color: '#ffffff' });
    assert.deepEqual(merged.teams?.b, { name: 'B' });
    assert.deepEqual(merged.players, {
      p1: { realName: 'One' },
      p2: { country: 'DK' },
    });
  });
});
