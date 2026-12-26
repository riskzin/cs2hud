import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockState } from '@chudhud/shared';
import {
  applyAssetManifest,
  parseAssetManifest,
  resolveAssetUrl,
} from '../src/assets';

describe('resolveAssetUrl', () => {
  it('maps relative paths under /assets', () => {
    assert.equal(resolveAssetUrl('players/x.png'), '/assets/players/x.png');
    assert.equal(resolveAssetUrl('./logos/a.png'), '/assets/logos/a.png');
  });

  it('keeps absolute URLs and root paths intact', () => {
    assert.equal(resolveAssetUrl('https://cdn/a.png'), 'https://cdn/a.png');
    assert.equal(resolveAssetUrl('data:image/png;base64,AA'), 'data:image/png;base64,AA');
    assert.equal(resolveAssetUrl('/local/a.png'), '/local/a.png');
  });
});

describe('parseAssetManifest', () => {
  it('accepts a valid manifest and summarizes it', () => {
    const parsed = parseAssetManifest({
      teams: { a: { logo: 'logos/a.png' } },
      players: {
        '76561198000000001': { photo: 'players/one.png', cam: 'cams/one.jpg' },
      },
    });

    assert.ok(parsed);
    assert.deepEqual(parsed.summary, { teams: 1, players: 1 });
  });

  it('rejects schema violations', () => {
    assert.equal(parseAssetManifest({ players: { x: { role: 'coach' } } }), null);
    assert.equal(parseAssetManifest({ teams: { a: { color: '#fff' } } }), null);
  });

  it('rejects local paths that escape the assets directory', () => {
    assert.equal(
      parseAssetManifest({ players: { x: { photo: '../secret.png' } } }),
      null,
    );
    assert.equal(
      parseAssetManifest({ teams: { a: { logo: '..\\secret.png' } } }),
      null,
    );
    // Absolute URLs are not local paths, so traversal does not apply.
    assert.ok(
      parseAssetManifest({
        teams: { a: { logo: 'https://cdn.example/../a.png' } },
      }),
    );
  });
});

describe('applyAssetManifest', () => {
  it('fills team logos and player photos/cams without mutating the input', () => {
    const state = createMockState();
    const next = applyAssetManifest(state, {
      teams: {
        a: { logo: 'logos/aurora.png' },
        vanta: { logo: 'https://cdn.example/vanta.png' },
      },
      players: {
        '76561198000000001': {
          photo: 'players/one.png',
          cam: 'cams/one.jpg',
        },
      },
    });

    assert.ok(next);
    assert.equal(next.teams.a.logo, '/assets/logos/aurora.png');
    assert.equal(next.teams.b.logo, 'https://cdn.example/vanta.png');
    assert.equal(next.teams.a.players[0].photo, '/assets/players/one.png');
    assert.equal(next.teams.a.players[0].cam, '/assets/cams/one.jpg');

    assert.equal(state.teams.a.logo, undefined);
    assert.equal(state.teams.a.players[0].photo, undefined);
  });

  it('returns the original object when nothing matches', () => {
    const state = createMockState();
    assert.equal(
      applyAssetManifest(state, { players: { nobody: { photo: 'x.png' } } }),
      state,
    );
    assert.equal(applyAssetManifest(state, null), state);
    assert.equal(applyAssetManifest(null, {}), null);
  });
});
