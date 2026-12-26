import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { SteamAvatars } from '../src/steam';

const dirs: string[] = [];

function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chudhud-steam-'));
  dirs.push(dir);
  return path.join(dir, 'steam-avatars.json');
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fakeFetch(
  players: Array<{ steamid: string; avatarfull: string }>,
  status = 200,
): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ response: { players } }), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
}

describe('SteamAvatars', () => {
  it('does nothing without an API key', async () => {
    const file = tempFile();
    const avatars = new SteamAvatars(file, undefined);
    const result = await avatars.refresh(['76561198000000001']);
    assert.equal(result.skipped, 'no-api-key');
    assert.equal(avatars.get('76561198000000001'), undefined);
  });

  it('skips the request when there are no players', async () => {
    const avatars = new SteamAvatars(
      tempFile(),
      'key',
      fakeFetch([]),
    );
    const result = await avatars.refresh([]);
    assert.equal(result.skipped, 'no-players');
  });

  it('caches avatars to disk and reloads them', async () => {
    const file = tempFile();
    const avatars = new SteamAvatars(
      file,
      'key',
      fakeFetch([
        { steamid: 'p1', avatarfull: 'https://cdn/p1.jpg' },
        { steamid: 'p2', avatarfull: 'https://cdn/p2.jpg' },
      ]),
    );

    const result = await avatars.refresh(['p1', 'p2', 'p1']);
    assert.equal(result.updated, 2);
    assert.equal(result.cached, 2);
    assert.equal(avatars.get('p1'), 'https://cdn/p1.jpg');

    const reloaded = new SteamAvatars(file, 'key');
    assert.equal(reloaded.get('p2'), 'https://cdn/p2.jpg');
    assert.deepEqual(
      JSON.parse(readFileSync(file, 'utf8')),
      {
        p1: 'https://cdn/p1.jpg',
        p2: 'https://cdn/p2.jpg',
      },
    );
  });

  it('surfaces Steam API failures', async () => {
    const avatars = new SteamAvatars(
      tempFile(),
      'key',
      fakeFetch([], 500),
    );
    await assert.rejects(
      () => avatars.refresh(['p1']),
      /Steam API responded 500/,
    );
  });

  it('times out a stalled Steam request', async () => {
    const hangingFetch = ((_input: any, init?: any) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal.reason ?? new Error('aborted')),
        );
      })) as typeof fetch;
    const avatars = new SteamAvatars(
      tempFile(),
      'key',
      hangingFetch,
      25,
    );
    await assert.rejects(
      () => avatars.refresh(['p1']),
      /Steam API request timed out after 25 ms/,
    );
  });

  it('ignores a corrupt cache file', () => {
    const file = tempFile();
    writeFileSync(file, 'not json');
    const avatars = new SteamAvatars(file, 'key');
    assert.deepEqual(avatars.all(), {});
  });
});
