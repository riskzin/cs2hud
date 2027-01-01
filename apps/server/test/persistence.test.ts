import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { GsiPayload, HudState } from '@chudhud/shared';
import { createMockState } from '@chudhud/shared';
import { GameStore } from '../src/store';
import {
  JsonStateRepository,
  STATE_VERSION,
  type PersistedState,
} from '../src/persistence';

const dirs: string[] = [];

function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chudhud-state-'));
  dirs.push(dir);
  return path.join(dir, 'state.json');
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function packet(
  round: number,
  damage: number,
  options: { mapName?: string; team?: 'CT' | 'T' } = {},
): GsiPayload {
  return {
    map: {
      name: options.mapName ?? 'de_mirage',
      round,
      team_ct: { name: 'AURORA', score: 1 },
      team_t: { name: 'VANTA', score: 0 },
    },
    allplayers: {
      p1: {
        name: 'p1',
        team: options.team ?? 'CT',
        state: { health: 100, round_totaldmg: damage },
      },
    },
  };
}

function record(state: HudState | null): PersistedState {
  return {
    version: STATE_VERSION,
    savedAt: 123,
    state,
    assignment: { p1: 'a' },
    adr: { round: 4, mapName: 'de_mirage', entries: {} },
  };
}

describe('JsonStateRepository', () => {
  it('round-trips a snapshot', () => {
    const file = tempFile();
    const repo = new JsonStateRepository(file);
    const data = record(createMockState());
    repo.save(data);
    assert.deepEqual(repo.load(), data);
  });

  it('returns null when the file is missing', () => {
    const repo = new JsonStateRepository(tempFile());
    assert.equal(repo.load(), null);
  });

  it('returns null for corrupt JSON', () => {
    const file = tempFile();
    writeFileSync(file, '{ not json');
    assert.equal(new JsonStateRepository(file).load(), null);
  });

  it('ignores a different schema version', () => {
    const file = tempFile();
    const repo = new JsonStateRepository(file);
    repo.save({ ...record(createMockState()), version: STATE_VERSION + 1 });
    assert.equal(repo.load(), null);
  });

  it('creates missing parent directories', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'chudhud-state-'));
    dirs.push(dir);
    const file = path.join(dir, 'nested', 'deeper', 'state.json');
    const repo = new JsonStateRepository(file);
    repo.save(record(createMockState()));
    assert.ok(repo.load());
  });
});

describe('restart recovery', () => {
  it('restores the last snapshot and source on boot', () => {
    const repo = new JsonStateRepository(tempFile());

    const first = new GameStore({ mock: false, repository: repo });
    first.setGsi(packet(5, 80));
    first.flush();

    const second = new GameStore({ mock: false, repository: repo });
    assert.equal(second.getSource(), 'gsi');
    assert.equal(second.getState()?.round, 6, 'raw map.round 5 live displays as 6');
    assert.equal(second.getState()?.teams.a.name, 'AURORA');
    assert.equal(second.getState()?.teams.a.players[0].name, 'p1');
  });

  it('keeps team identity across a restart', () => {
    const repo = new JsonStateRepository(tempFile());

    const first = new GameStore({ mock: false, repository: repo });
    first.setGsi(packet(5, 0));
    first.flush();

    const second = new GameStore({ mock: false, repository: repo });
    // After a restart the same player is now on T; identity must stay team a.
    second.setGsi(packet(6, 0, { team: 'T' }));
    assert.equal(second.getState()?.teams.a.players[0].name, 'p1');
    assert.equal(second.getState()?.teams.b.players.length, 0);
  });

  it('restores ADR totals', () => {
    const repo = new JsonStateRepository(tempFile());

    const first = new GameStore({ mock: false, repository: repo });
    first.setGsi(packet(1, 100));
    first.setGsi(packet(2, 0));
    assert.equal(first.getState()?.teams.a.players[0].adr, 100);
    first.flush();

    const second = new GameStore({ mock: false, repository: repo });
    assert.equal(second.getState()?.teams.a.players[0].adr, 100);

    second.setGsi(packet(3, 100));
    assert.equal(
      second.getState()?.teams.a.players[0].adr,
      50,
      'round 2 damage joins the restored totals',
    );
  });

  it('restores match overrides', () => {
    const repo = new JsonStateRepository(tempFile());

    const first = new GameStore({ mock: false, repository: repo });
    first.setGsi(packet(2, 0));
    first.setMatch({
      format: 'BO3',
      teams: { a: { name: 'Team Liquid', shortName: 'TL' } },
    });
    first.flush();

    const second = new GameStore({ mock: false, repository: repo });
    assert.equal(second.getMatch().format, 'BO3');
    assert.equal(second.getState()?.teams.a.name, 'Team Liquid');
    assert.equal(second.getState()?.teams.a.shortName, 'TL');
  });

  it('does not persist mock data', () => {
    const file = tempFile();
    const repo = new JsonStateRepository(file);
    const store = new GameStore({ mock: true, repository: repo });
    store.flush();
    assert.equal(repo.load(), null);
  });

  it('ignores a corrupt state file and starts clean', () => {
    const file = tempFile();
    writeFileSync(file, 'garbage');
    const store = new GameStore({
      mock: false,
      repository: new JsonStateRepository(file),
    });
    assert.equal(store.getState(), null);
    assert.equal(store.getSource(), 'gsi');
  });

  it('persists match overrides before any GSI packet arrives', () => {
    const repo = new JsonStateRepository(tempFile());

    const first = new GameStore({ mock: false, repository: repo });
    first.setMatch({
      format: 'BO3',
      teams: { a: { name: 'Team Liquid' } },
    });
    first.flush();

    const second = new GameStore({ mock: false, repository: repo });
    assert.equal(second.getState(), null);
    assert.equal(second.getMatch().format, 'BO3');

    second.setGsi(packet(1, 0));
    assert.equal(second.getState()?.teams.a.name, 'Team Liquid');
  });

  it('recovers a saved snapshot even when mock mode is on', () => {
    const repo = new JsonStateRepository(tempFile());

    const first = new GameStore({ mock: false, repository: repo });
    first.setGsi(packet(5, 0));
    first.flush();

    const second = new GameStore({ mock: true, repository: repo });
    assert.equal(second.getSource(), 'gsi');
    assert.equal(second.getState()?.source, 'gsi');
    assert.equal(second.getState()?.teams.a.name, 'AURORA');
  });

  it('applies saved overrides on top of mock data when no snapshot exists', () => {
    const repo = new JsonStateRepository(tempFile());

    const first = new GameStore({ mock: false, repository: repo });
    first.setMatch({ teams: { a: { name: 'Team Liquid' } } });
    first.flush();

    const second = new GameStore({ mock: true, repository: repo });
    assert.equal(second.getSource(), 'mock');
    assert.equal(second.getState()?.source, 'mock');
    assert.equal(second.getState()?.teams.a.name, 'Team Liquid');
  });

  it('rejects a saved state with an invalid snapshot shape', () => {
    const repo = new JsonStateRepository(tempFile());
    repo.save({
      ...record(createMockState()),
      state: { round: 1 } as never,
    });
    assert.equal(repo.load(), null);
  });

  it('rejects a snapshot with missing nested bomb or malformed player data', () => {
    const missingBomb = createMockState() as unknown as Record<string, unknown>;
    delete missingBomb.bomb;
    const badPlayer = createMockState();
    (badPlayer.teams.a.players[0] as unknown as Record<string, unknown>).health =
      'full';
    for (const state of [missingBomb, badPlayer]) {
      const repo = new JsonStateRepository(tempFile());
      repo.save({ ...record(createMockState()), state: state as HudState });
      assert.equal(repo.load(), null);
    }
  });

  it('does not throw when a custom repository returns an invalid snapshot', () => {
    const bad = {
      ...createMockState(),
      bomb: null,
    } as unknown as HudState;
    const repository = {
      load: () => record(bad),
      save: () => undefined,
    };
    assert.doesNotThrow(
      () => new GameStore({ mock: false, repository }),
    );
    assert.equal(new GameStore({ mock: false, repository }).getState(), null);
  });
});
