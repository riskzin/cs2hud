import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  createMockState,
  gsiPayloadSchema,
  type GsiPayload,
} from '@chudhud/shared';
import { parseAssetManifest, resolveAssetUrl } from '../src/assets';
import { matchOverridesSchema } from '../src/match';
import { JsonStateRepository, STATE_VERSION } from '../src/persistence';
import { GameStore } from '../src/store';

const dirs: string[] = [];
function tempFile(name = 'state.json'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chudhud-sec-'));
  dirs.push(dir);
  return path.join(dir, name);
}
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('asset URL safety', () => {
  it('accepts safe local paths, https and data:image base64 URIs', () => {
    assert.equal(resolveAssetUrl('players/x.png'), '/assets/players/x.png');
    assert.equal(resolveAssetUrl('./logos/a.png'), '/assets/logos/a.png');
    assert.equal(resolveAssetUrl('/assets/x.png'), '/assets/x.png');
    assert.equal(resolveAssetUrl('https://cdn/a.png'), 'https://cdn/a.png');
    assert.equal(
      resolveAssetUrl('data:image/png;base64,AA'),
      'data:image/png;base64,AA',
    );
  });

  it('rejects protocol-relative, backslash and unsafe scheme values', () => {
    assert.equal(resolveAssetUrl('//evil.example/x.png'), '');
    assert.equal(resolveAssetUrl('/\\evil.example/x.png'), '');
    assert.equal(resolveAssetUrl('\\\\evil.example\\x.png'), '');
    assert.equal(resolveAssetUrl('data:text/html,<script>'), '');
    assert.equal(resolveAssetUrl('data:image/svg+xml;base64,AA'), '');
    assert.equal(resolveAssetUrl('javascript:alert(1)'), '');
    assert.equal(resolveAssetUrl('file:///etc/passwd'), '');
    assert.equal(resolveAssetUrl('C:\\secret.png'), '');
    assert.equal(resolveAssetUrl('   '), '');
  });

  it('rejects raw and percent-encoded traversal segments', () => {
    for (const value of [
      '../secret.png',
      '..\\secret.png',
      'players/../../secret.png',
      '%2e%2e/secret.png',
      '..%2fsecret.png',
      '%2e%2e%2fsecret.png',
      '%252e%252e/secret.png',
      'players/%2e%2e/%2e%2e/secret.png',
      'bad%00.png',
    ]) {
      assert.equal(resolveAssetUrl(value), '', value);
    }
  });

  it('parseAssetManifest rejects encoded traversal and unsafe schemes', () => {
    assert.equal(
      parseAssetManifest({ players: { x: { photo: '%2e%2e/secret.png' } } }),
      null,
    );
    assert.equal(
      parseAssetManifest({ players: { x: { photo: '..%2fsecret.png' } } }),
      null,
    );
    assert.equal(
      parseAssetManifest({ teams: { a: { logo: '//evil.example/logo.png' } } }),
      null,
    );
    assert.equal(
      parseAssetManifest({ teams: { a: { logo: '/\\evil.example/logo.png' } } }),
      null,
    );
    assert.equal(
      parseAssetManifest({
        players: { x: { cam: 'data:text/html,<script>alert(1)</script>' } },
      }),
      null,
    );
    assert.ok(
      parseAssetManifest({
        teams: { a: { logo: 'https://cdn.example/a.png' } },
        players: { x: { photo: 'players/x.png', cam: 'http://127.0.0.1:8080/cam/x' } },
      }),
    );
  });

  it('rejects oversized manifest values', () => {
    const long = `https://cdn.example/${'a'.repeat(2100)}.png`;
    assert.equal(
      parseAssetManifest({ teams: { a: { logo: long } } }),
      null,
    );
  });
});

describe('match override URL safety', () => {
  it('accepts safe asset URLs in overrides', () => {
    assert.equal(
      matchOverridesSchema.safeParse({
        teams: { a: { logo: '/assets/a.png' } },
        players: {
          p1: { photo: '/assets/p.png', cam: 'http://127.0.0.1:8080/cam/p' },
        },
      }).success,
      true,
    );
  });

  it('rejects unsafe or oversized URLs', () => {
    for (const value of [
      '//evil.example/a.png',
      '/\\evil.example/a.png',
      'javascript:alert(1)',
      'data:text/html,<script>',
      `https://cdn.example/${'a'.repeat(600)}.png`,
    ]) {
      assert.equal(
        matchOverridesSchema.safeParse({ teams: { a: { logo: value } } })
          .success,
        false,
        value,
      );
      assert.equal(
        matchOverridesSchema.safeParse({ players: { p1: { cam: value } } })
          .success,
        false,
        value,
      );
    }
  });

  it('caps the number of player override entries', () => {
    const players = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `p${index}`,
          { realName: 'X' },
        ]),
      );
    assert.equal(
      matchOverridesSchema.safeParse({ players: players(64) }).success,
      true,
    );
    assert.equal(
      matchOverridesSchema.safeParse({ players: players(65) }).success,
      false,
    );
  });
});

describe('GSI packet hardening', () => {
  it('rejects junk envelopes before they can reach the store', () => {
    assert.equal(gsiPayloadSchema.safeParse({}).success, false);
    assert.equal(gsiPayloadSchema.safeParse({ foo: 1 }).success, false);
    assert.equal(
      gsiPayloadSchema.safeParse({ provider: { appid: 730 } }).success,
      true,
    );
  });

  it('does not let a provider-only heartbeat stop mock mode', () => {
    const store = new GameStore({ mock: true });
    const before = store.getState();
    store.setGsi({ provider: { name: 'CS2', appid: 730 } } as GsiPayload);
    assert.equal(store.getSource(), 'mock');
    assert.equal(store.getState(), before);
  });

  it('keeps the GSI snapshot on a heartbeat and refreshes lastGsiAt', () => {
    const store = new GameStore({ mock: false });
    const packet: GsiPayload = {
      map: {
        name: 'de_mirage',
        round: 3,
        team_ct: { name: 'A', score: 1 },
        team_t: { name: 'B', score: 2 },
      },
      allplayers: {
        a: { name: 'a', team: 'CT', state: { health: 100 } },
      },
    };
    store.setGsi(packet);
    const before = store.getState();
    assert.ok(before);

    store.setGsi({ provider: { appid: 730 } });
    assert.equal(store.getState(), before);
    assert.equal(store.getSource(), 'gsi');
    assert.ok(store.getLastGsiAt() > 0);
  });
});

describe('persisted state validation', () => {
  it('drops invalid match overrides, assignment values and ADR on load', () => {
    const file = tempFile();
    writeFileSync(
      file,
      JSON.stringify({
        version: STATE_VERSION,
        savedAt: 123,
        state: null,
        assignment: { p1: 'a', p2: 'evil', p3: 5 },
        adr: { round: 'nope', mapName: 5, entries: {} },
        match: {
          format: 'BO3',
          teams: { a: { logo: 'javascript:alert(1)' } },
        },
      }),
    );
    const loaded = new JsonStateRepository(file).load();
    assert.ok(loaded);
    assert.deepEqual(loaded.assignment, { p1: 'a' });
    assert.equal(loaded.adr, null);
    assert.deepEqual(loaded.match, {}, 'invalid overrides are rejected, not trusted');
  });

  it('restores valid overrides and assignments', () => {
    const file = tempFile();
    writeFileSync(
      file,
      JSON.stringify({
        version: STATE_VERSION,
        savedAt: 123,
        state: createMockState(),
        assignment: { p1: 'b' },
        adr: null,
        match: {
          format: 'BO3',
          teams: { a: { name: 'Team Liquid', logo: '/assets/a.png' } },
        },
      }),
    );
    const loaded = new JsonStateRepository(file).load();
    assert.ok(loaded);
    assert.deepEqual(loaded.assignment, { p1: 'b' });
    assert.equal(loaded.match?.format, 'BO3');
    assert.equal(loaded.match?.teams?.a?.name, 'Team Liquid');
  });
});
