import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DEFAULT_TRIGGERS, loadTriggers } from '../src/triggers';

const dirs: string[] = [];

function tempFile(content?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chudhud-triggers-'));
  dirs.push(dir);
  const file = path.join(dir, 'triggers.json');
  if (content !== undefined) writeFileSync(file, content);
  return file;
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('trigger definitions', () => {
  it('returns built-in triggers when the file is missing', async () => {
    const entries = await loadTriggers(tempFile());
    assert.deepEqual(
      entries.map((entry) => entry.id),
      DEFAULT_TRIGGERS.map((entry) => entry.id),
    );
    assert.ok(entries.every((entry) => entry.builtIn === true));
  });

  it('merges custom triggers and overrides built-ins by id', async () => {
    const file = tempFile(
      JSON.stringify({
        triggers: {
          refresh: { label: 'Force refresh', action: 'refresh' },
          'scene-live': { label: 'OBS live', action: 'scene', scene: 'HUD Live' },
          'focus-n0va': {
            action: 'observer-focus',
            steamId: '76561198000000001',
          },
          'next': { action: 'observer-step', direction: 'next' },
        },
      }),
    );
    const entries = await loadTriggers(file);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));

    assert.equal(byId.get('refresh')?.label, 'Force refresh');
    assert.equal(byId.get('refresh')?.builtIn, undefined);
    assert.equal(byId.get('scene-live')?.scene, 'HUD Live');
    assert.equal(byId.get('focus-n0va')?.steamId, '76561198000000001');
    assert.equal(byId.get('next')?.direction, 'next');
    assert.ok(entries.some((entry) => entry.id === 'observer-next'));
    assert.ok(entries.some((entry) => entry.id === 'assets-reload'));
  });

  it('rejects malformed JSON and schema violations', async () => {
    await assert.rejects(
      () => loadTriggers(tempFile('{ nope')),
      /not valid JSON/,
    );
    await assert.rejects(
      () =>
        loadTriggers(
          tempFile(JSON.stringify({ triggers: { bad: { action: 'scene' } } })),
        ),
      /scene is required/,
    );
    await assert.rejects(
      () =>
        loadTriggers(
          tempFile(
            JSON.stringify({ triggers: { bad: { action: 'observer-step' } } }),
          ),
        ),
      /direction must be/,
    );
    await assert.rejects(
      () =>
        loadTriggers(
          tempFile(
            JSON.stringify({
              triggers: { bad: { action: 'observer-focus' } },
            }),
          ),
        ),
      /steamId is required/,
    );
    await assert.rejects(
      () =>
        loadTriggers(
          tempFile(
            JSON.stringify({
              triggers: { 'bad id!': { action: 'refresh' } },
            }),
          ),
        ),
      /Invalid key in record|invalid trigger id/,
    );
    await assert.rejects(
      () =>
        loadTriggers(
          tempFile(JSON.stringify({ triggers: { x: { action: 'nope' } } })),
        ),
      /does not match the schema/,
    );
    await assert.rejects(
      () =>
        loadTriggers(
          tempFile(
            JSON.stringify({
              triggers: { x: { action: 'refresh', extra: 1 } },
            }),
          ),
        ),
      /does not match the schema/,
    );
  });
});
