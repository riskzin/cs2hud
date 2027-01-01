import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { prepareOwnedDirectory } from '../../../scripts/lib/safe-dir.mjs';
import { stageNotices } from '../../../packaging/notices.mjs';
import { writeFileAtomic } from '../src/atomic-write';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chudhud-tooling-'));
  dirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('safe owned directory cleanup', () => {
  it('refuses to clean an unmarked non-empty directory', () => {
    const dir = tempDir();
    const victim = path.join(dir, 'victim.txt');
    writeFileSync(victim, 'keep me');
    assert.throws(
      () => prepareOwnedDirectory(dir, { marker: '.chudhud-owned' }),
      /missing ownership marker/,
    );
    assert.equal(readFileSync(victim, 'utf8'), 'keep me');
  });

  it('cleans and recreates a marked directory', () => {
    const dir = tempDir();
    prepareOwnedDirectory(dir, { marker: '.chudhud-owned' });
    writeFileSync(path.join(dir, 'stale.txt'), 'old');
    prepareOwnedDirectory(dir, { marker: '.chudhud-owned' });
    assert.equal(existsSync(path.join(dir, 'stale.txt')), false);
    assert.equal(existsSync(path.join(dir, '.chudhud-owned')), true);
  });

  it('refuses directories that contain a protected path', () => {
    const dir = tempDir();
    const protectedDir = path.join(dir, 'repo');
    mkdirSync(protectedDir);
    assert.throws(
      () =>
        prepareOwnedDirectory(dir, {
          marker: '.chudhud-owned',
          protectedPaths: [protectedDir],
        }),
      /protected path/,
    );
  });
});

describe('atomic file writes', () => {
  it('replaces a file without leaving its temporary sibling', async () => {
    const dir = tempDir();
    const target = path.join(dir, 'config.json');
    await writeFileAtomic(target, '{"version":1}');
    await writeFileAtomic(target, '{"version":2}');
    assert.equal(readFileSync(target, 'utf8'), '{"version":2}');
    assert.deepEqual(
      (await import('node:fs')).readdirSync(dir),
      ['config.json'],
    );
  });

  it('fails cleanly when the parent path is not a directory', async () => {
    const dir = tempDir();
    const parentFile = path.join(dir, 'not-a-dir');
    writeFileSync(parentFile, 'original');
    await assert.rejects(() =>
      writeFileAtomic(path.join(parentFile, 'child.json'), 'data'),
    );
    assert.equal(readFileSync(parentFile, 'utf8'), 'original');
  });
});

describe('packaged license notices', () => {
  it('stages project notices and a bundled npm package inventory', async () => {
    const root = path.resolve(
      fileURLToPath(new URL('../../..', import.meta.url)),
    );
    const out = tempDir();
    const packages = await stageNotices(root, out);
    assert.equal(existsSync(path.join(out, 'LICENSE')), true);
    assert.equal(existsSync(path.join(out, 'THIRD_PARTY_NOTICES.md')), true);
    const inventory = JSON.parse(
      readFileSync(path.join(out, 'licenses', 'npm-dependencies.json'), 'utf8'),
    ) as { packages: Array<{ name: string; licenseFile: string | null }> };
    assert.ok(packages.some((entry) => entry.name === 'express'));
    assert.ok(packages.some((entry) => entry.name === 'ws'));
    assert.ok(packages.some((entry) => entry.name === 'zod'));
    assert.equal(inventory.packages.length, packages.length);
    assert.ok(packages.some((entry) => entry.licenseFile));
  });
});
