import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import type { GsiPayload } from '@chudhud/shared';
import type { PersistedState, StateRepository } from '../src/persistence';
import { GameStore } from '../src/store';

function loadFixture(): GsiPayload {
  const raw = readFileSync(
    new URL('./fixtures/gsi-mirage.json', import.meta.url),
    'utf8',
  );
  return JSON.parse(raw) as GsiPayload;
}

describe('GameStore lifecycle', () => {
  it('starts in mock mode with a renderable state', () => {
    const store = new GameStore({ mock: true });
    assert.equal(store.getSource(), 'mock');
    assert.equal(store.getState()?.source, 'mock');
    assert.equal(store.getLastGsiAt(), 0);
    assert.equal(store.getState()?.teams.a.players[0].adr, 92);
  });

  it('starts empty when mock is disabled', () => {
    const store = new GameStore({ mock: false });
    assert.equal(store.getSource(), 'gsi');
    assert.equal(store.getState(), null);
  });

  it('switches to GSI on the first packet and records the timestamp', () => {
    const store = new GameStore({ mock: true });
    const before = Date.now();

    store.setGsi(loadFixture());

    assert.equal(store.getSource(), 'gsi');
    assert.equal(store.getState()?.source, 'gsi');
    assert.ok(store.getLastGsiAt() >= before);

    const state = store.getState();
    assert.equal(state?.match.mapDisplayName, 'Mirage');
    assert.equal(state?.round, 18, 'raw map.round 17 live displays as round 18');
    assert.equal(state?.teams.a.name, 'AURORA');
    assert.equal(state?.bomb.state, 'planted');
  });

  it('emits a state event per packet', () => {
    const store = new GameStore({ mock: false });
    const seen: number[] = [];
    store.on('state', (state: { round: number }) => seen.push(state.round));

    store.setGsi(loadFixture());
    store.setGsi({ ...loadFixture(), map: { ...loadFixture().map, round: 18 } });

    assert.deepEqual(seen, [18, 19]);
  });

  it('keeps the last GSI state after packets stop', () => {
    const store = new GameStore({ mock: false });
    store.setGsi(loadFixture());
    const last = store.getState();

    assert.equal(store.getState(), last, 'store must not fall back to mock data');
    assert.equal(store.getSource(), 'gsi');
  });

  it('keeps the snapshot when a heartbeat packet arrives', () => {
    const store = new GameStore({ mock: false });
    store.setGsi(loadFixture());
    const before = store.getState();

    store.setGsi({ provider: { appid: 730 } });

    assert.equal(store.getState(), before);
    assert.equal(store.getSource(), 'gsi');
  });

  it('accumulates ADR across round transitions', () => {    const store = new GameStore({ mock: false });
    const packet = (round: number, damage: number): GsiPayload => ({
      map: {
        name: 'de_mirage',
        round,
        team_ct: { name: 'AURORA', score: 0 },
        team_t: { name: 'VANTA', score: 0 },
      },
      allplayers: {
        p1: {
          name: 'p1',
          team: 'CT',
          state: { health: 100, round_totaldmg: damage },
        },
      },
    });

    store.setGsi(packet(1, 100));
    assert.equal(store.getState()?.teams.a.players[0].adr, undefined);

    store.setGsi(packet(2, 40));
    assert.equal(store.getState()?.teams.a.players[0].adr, 100);

    store.setGsi(packet(3, 40));
    assert.equal(store.getState()?.teams.a.players[0].adr, 70);
  });

  it('keeps ADR when GSI zeroes round damage on death', () => {
    const store = new GameStore({ mock: false });
    const packet = (
      round: number,
      damage: number,
      health = 100,
    ): GsiPayload => ({
      map: {
        name: 'de_mirage',
        round,
        team_ct: { name: 'AURORA', score: 0 },
        team_t: { name: 'VANTA', score: 0 },
      },
      allplayers: {
        p1: {
          name: 'p1',
          team: 'CT',
          state: { health, round_totaldmg: damage },
        },
      },
    });

    store.setGsi(packet(0, 100)); // round 1 live
    store.setGsi(packet(0, 0, 0)); // death zeroes GSI's round_totaldmg
    store.setGsi(packet(1, 40)); // round 2 live
    assert.equal(store.getState()?.teams.a.players[0].adr, 100);

    store.setGsi(packet(2, 40)); // round 3 live
    assert.equal(store.getState()?.teams.a.players[0].adr, 70);
  });

  it('distinguishes missing ADR from a real zero average', () => {
    const store = new GameStore({ mock: false });
    const packet = (round: number, damage: number): GsiPayload => ({
      map: {
        name: 'de_mirage',
        round,
        team_ct: { name: 'AURORA', score: 0 },
        team_t: { name: 'VANTA', score: 0 },
      },
      allplayers: {
        p1: {
          name: 'p1',
          team: 'CT',
          state: { health: 100, round_totaldmg: damage },
        },
      },
    });

    store.setGsi(packet(0, 0)); // round 1 live, no completed round yet
    const player = store.getState()?.teams.a.players[0];
    assert.ok(player);
    assert.equal(player.adr, undefined);
    assert.equal('adr' in player, false, 'missing ADR is omitted, not zero');

    store.setGsi(packet(1, 0)); // round 2 live; round 1 was a real 0
    assert.equal(store.getState()?.teams.a.players[0].adr, 0);
  });

  it('folds the final round into ADR once the map reaches gameover', () => {
    const store = new GameStore({ mock: false });
    const packet = (
      rawRound: number,
      damage: number,
      phase: 'live' | 'over' | 'gameover',
    ): GsiPayload => ({
      map: {
        name: 'de_mirage',
        round: rawRound,
        team_ct: { name: 'AURORA', score: 0 },
        team_t: { name: 'VANTA', score: 0 },
      },
      round: { phase },
      allplayers: {
        p1: {
          name: 'p1',
          team: 'CT',
          state: { health: 100, round_totaldmg: damage },
        },
      },
    });

    store.setGsi(packet(0, 100, 'live')); // round 1 live
    store.setGsi(packet(1, 100, 'over')); // round 1 over (round stays 1)
    store.setGsi(packet(1, 40, 'live')); // round 2 live -> folds round 1
    assert.equal(store.getState()?.round, 2);
    assert.equal(store.getState()?.teams.a.players[0].adr, 100);

    store.setGsi(packet(2, 160, 'live')); // round 3 live -> folds round 2
    assert.equal(store.getState()?.round, 3);
    assert.equal(store.getState()?.teams.a.players[0].adr, 70);

    store.setGsi(packet(3, 160, 'gameover')); // final round, round stays 3
    assert.equal(store.getState()?.round, 3);
    assert.equal(store.getState()?.teams.a.players[0].adr, 100);

    store.setGsi(packet(3, 160, 'gameover')); // repeated gameover packets
    store.setGsi(packet(3, 160, 'gameover'));
    assert.equal(store.getState()?.teams.a.players[0].adr, 100);
  });

  it('persists the finalized gameover fold without double counting', () => {
    const saved: PersistedState[] = [];
    const repository: StateRepository = {
      load: () =>
        saved.length > 0 ? structuredClone(saved[saved.length - 1]) : null,
      save: (data) => {
        saved.push(structuredClone(data));
      },
    };
    const packet = (
      rawRound: number,
      damage: number,
      phase: 'live' | 'over' | 'gameover',
    ): GsiPayload => ({
      map: {
        name: 'de_mirage',
        round: rawRound,
        team_ct: { name: 'AURORA', score: 0 },
        team_t: { name: 'VANTA', score: 0 },
      },
      round: { phase },
      allplayers: {
        p1: {
          name: 'p1',
          team: 'CT',
          state: { health: 100, round_totaldmg: damage },
        },
      },
    });

    const first = new GameStore({ mock: false, repository });
    first.setGsi(packet(0, 100, 'live'));
    first.setGsi(packet(1, 40, 'live'));
    first.setGsi(packet(2, 160, 'live'));
    first.setGsi(packet(3, 160, 'gameover'));
    assert.equal(first.getState()?.teams.a.players[0].adr, 100);
    first.flush();
    assert.equal(saved[saved.length - 1]?.adr?.finalized, true);

    const second = new GameStore({ mock: false, repository });
    assert.equal(second.getState()?.teams.a.players[0].adr, 100);
    second.setGsi(packet(3, 160, 'gameover'));
    assert.equal(second.getState()?.teams.a.players[0].adr, 100);
  });

  it('records round history from GSI round_wins', () => {
    const store = new GameStore({ mock: false });
    const packet = (
      round: number,
      scoreA: number,
      scoreB: number,
    ): GsiPayload => ({
      map: {
        name: 'de_mirage',
        round,
        team_ct: { name: 'AURORA', score: scoreA },
        team_t: { name: 'VANTA', score: scoreB },
      },
      round: { phase: round === 0 ? 'live' : 'over' },
      phase_countdowns: { phase: round === 0 ? 'live' : 'over', phase_ends_in: '0' },
      allplayers: {
        p1: { name: 'p1', team: 'CT' },
      },
    });

    store.setGsi(packet(0, 0, 0));
    const ended = packet(1, 1, 0);
    ended.map = { ...ended.map, round_wins: { '1': 'ct_win_defuse' } };
    store.setGsi(ended);

    const history = store.getState()?.roundHistory ?? [];
    assert.equal(history.length, 1);
    assert.equal(history[0].round, 1);
    assert.equal(history[0].winner, 'a');
    assert.equal(history[0].method, 'defuse');
    assert.equal(history[0].reason, 'ct_win_defuse');
  });

  it('keeps sticky identity across halftime through the store', () => {
    const store = new GameStore({ mock: false });
    store.setGsi(loadFixture());

    const first = store.getState();
    assert.ok(first);
    const aNames = first.teams.a.players.map((p) => p.name);
    const bNames = first.teams.b.players.map((p) => p.name);

    // Halftime: every player swaps side, team names swap with them.
    const swapped = loadFixture();
    const allplayers = swapped.allplayers ?? {};
    for (const entry of Object.values(allplayers)) {
      entry.team = entry.team === 'CT' ? 'T' : 'CT';
    }
    swapped.map = {
      ...swapped.map,
      round: 18,
      team_ct: { name: 'VANTA', score: 8 },
      team_t: { name: 'AURORA', score: 10 },
    };
    store.setGsi(swapped);

    const second = store.getState();
    assert.ok(second);
    assert.deepEqual(second.teams.a.players.map((p) => p.name), aNames);
    assert.deepEqual(second.teams.b.players.map((p) => p.name), bNames);
    assert.equal(second.teams.a.side, 'T');
    assert.equal(second.teams.b.side, 'CT');
    assert.equal(second.teams.a.name, 'AURORA');
    assert.equal(second.teams.b.name, 'VANTA');
  });

  it('applies match overrides immediately and clears back to GSI', () => {
    const store = new GameStore({ mock: false });
    store.setGsi(loadFixture());

    store.setMatch({
      format: 'BO3',
      teams: { a: { name: 'Team Liquid', shortName: 'TL' } },
    });
    assert.equal(store.getState()?.teams.a.name, 'Team Liquid');
    assert.equal(store.getState()?.teams.a.shortName, 'TL');
    assert.equal(store.getState()?.match.format, 'BO3');

    store.setMatch({});
    assert.equal(store.getState()?.teams.a.name, 'AURORA');
  });

  it('keeps manifest assets across packets and lets overrides win', () => {
    const store = new GameStore({ mock: false });
    store.setGsi(loadFixture());

    const team = store.getState()?.teams.a;
    assert.ok(team);
    const playerId = team.players[0].steamId;

    store.setAssets({
      teams: { a: { logo: 'logos/a.png' } },
      players: {
        [playerId]: { photo: 'players/p.png', cam: 'cams/p.jpg' },
      },
    });

    assert.equal(store.getState()?.teams.a.logo, '/assets/logos/a.png');
    assert.equal(store.getState()?.teams.a.players[0].photo, '/assets/players/p.png');

    // The next GSI packet must not drop manifest values.
    store.setGsi({ ...loadFixture(), map: { ...loadFixture().map, round: 18 } });
    assert.equal(store.getState()?.teams.a.logo, '/assets/logos/a.png');
    assert.equal(store.getState()?.teams.a.players[0].cam, '/assets/cams/p.jpg');

    // Control-plane overrides still beat the manifest.
    store.setMatch({ teams: { a: { logo: 'https://cdn/x.png' } } });
    assert.equal(store.getState()?.teams.a.logo, 'https://cdn/x.png');
  });

  it('merges patches without dropping earlier overrides', () => {
    const store = new GameStore({ mock: false });
    store.setGsi(loadFixture());

    store.setMatch({ teams: { a: { name: 'Team Liquid' } } });
    store.patchMatch({ teams: { a: { color: '#123456' } } });

    assert.equal(store.getState()?.teams.a.name, 'Team Liquid');
    assert.equal(store.getState()?.teams.a.color, '#123456');
  });

  it('emits a state event when overrides change', () => {
    const store = new GameStore({ mock: false });
    store.setGsi(loadFixture());
    const seen: string[] = [];
    store.on('state', (state: { teams: { a: { name: string } } }) =>
      seen.push(state.teams.a.name),
    );

    store.setMatch({ teams: { a: { name: 'Team Liquid' } } });
    assert.deepEqual(seen, ['Team Liquid']);
  });

  it('applies overrides and manifest assets to mock data', () => {
    const store = new GameStore({ mock: true });
    const playerId = store.getState()?.teams.a.players[0].steamId;
    assert.ok(playerId);

    store.setMatch({ teams: { a: { name: 'Team Liquid' } } });
    store.setAssets({
      teams: { a: { logo: 'logos/a.png' } },
      players: { [playerId]: { photo: 'players/p.png' } },
    });

    assert.equal(store.getState()?.teams.a.name, 'Team Liquid');
    assert.equal(store.getState()?.teams.a.logo, '/assets/logos/a.png');
    assert.equal(
      store.getState()?.teams.a.players[0].photo,
      '/assets/players/p.png',
    );
  });

  it('keeps overrides and assets after a mock tick', () => {
    mock.timers.enable({ apis: ['setInterval'] });
    try {
      const store = new GameStore({ mock: true });
      store.setMatch({ teams: { a: { name: 'Team Liquid' } } });
      store.setAssets({ teams: { a: { logo: 'logos/a.png' } } });

      mock.timers.tick(500);

      assert.equal(store.getState()?.teams.a.name, 'Team Liquid');
      assert.equal(store.getState()?.teams.a.logo, '/assets/logos/a.png');
    } finally {
      mock.timers.reset();
    }
  });

  it('does not crash when persistence fails and keeps serving memory state', () => {
    let attempts = 0;
    const repository: StateRepository = {
      load: () => null,
      save: () => {
        attempts += 1;
        throw new Error('disk full');
      },
    };
    const store = new GameStore({
      mock: false,
      repository,
      saveThrottleMs: 60_000,
    });
    store.setGsi(loadFixture());
    const before = store.getState();
    assert.doesNotThrow(() => store.flush());
    assert.equal(store.flush(), false);
    assert.ok(attempts >= 1);
    assert.equal(store.getState(), before);
    assert.equal(store.getSource(), 'gsi');
  });

  it('retries a failed persistence write and then saves successfully', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let attempts = 0;
      let saved = 0;
      const repository: StateRepository = {
        load: () => null,
        save: () => {
          attempts += 1;
          if (attempts === 1) throw new Error('temporary lock');
          saved += 1;
        },
      };
      const store = new GameStore({
        mock: false,
        repository,
        saveThrottleMs: 50,
      });
      store.setGsi(loadFixture());
      mock.timers.tick(50);
      assert.equal(attempts, 1);
      assert.equal(saved, 0);
      assert.ok(store.getState());
      mock.timers.tick(1000);
      assert.equal(attempts, 2);
      assert.equal(saved, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it('starts clean when loading persisted state throws', () => {
    const repository: StateRepository = {
      load: () => {
        throw new Error('permission denied');
      },
      save: () => undefined,
    };
    assert.doesNotThrow(() => new GameStore({ mock: false, repository }));
    const store = new GameStore({ mock: false, repository });
    assert.equal(store.getState(), null);
  });

  it('resets live identity, ADR, and history while keeping overrides', () => {
    const saved: PersistedState[] = [];
    const repository: StateRepository = {
      load: () => null,
      save: (data) => saved.push(structuredClone(data)),
    };
    const store = new GameStore({ mock: false, repository });
    store.setGsi(loadFixture());
    store.setMatch({ format: 'BO3', teams: { a: { name: 'Team Liquid' } } });
    assert.ok(store.getState()?.roundHistory !== undefined);

    store.resetLiveState();
    assert.equal(store.getState(), null);
    assert.equal(store.getSource(), 'gsi');
    assert.equal(store.getMatch().format, 'BO3');
    assert.equal(store.getMatch().teams?.a?.name, 'Team Liquid');
    const persisted = saved[saved.length - 1];
    assert.equal(persisted.state, null);
    assert.deepEqual(persisted.assignment, {});
    assert.equal(persisted.match?.format, 'BO3');
  });

  it('uses a control-plane format override for map-number progression', () => {
    const store = new GameStore({ mock: false });
    const fixture = loadFixture();
    const noSeries: GsiPayload = {
      ...fixture,
      map: { ...fixture.map, num_matches_to_win_series: undefined },
    };
    store.setGsi(noSeries);
    store.setMatch({ format: 'BO3' });
    assert.equal(store.getState()?.match.mapNumber, 1);

    store.setGsi({
      ...noSeries,
      map: { ...noSeries.map, name: 'de_inferno', round: 1 },
    });
    assert.equal(store.getState()?.match.format, 'BO3');
    assert.equal(store.getState()?.match.mapNumber, 2);
  });
});
