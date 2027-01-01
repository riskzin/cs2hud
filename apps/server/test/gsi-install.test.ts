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
import { after, describe, it } from 'node:test';
import {
  GSI_CONFIG_FILENAME,
  buildGsiConfig,
  findCs2CfgCandidates,
  gsiConfigFile,
  installGsiConfig,
  installGsiConfigInto,
  parseLibraryFolders,
  renderGsiConfig,
} from '../src/gsi-install';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chudhud-gsi-'));
  dirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function fakeCs2CfgDir(library: string): string {
  const cfgDir = path.join(
    library,
    'steamapps',
    'common',
    'Counter-Strike Global Offensive',
    'game',
    'csgo',
    'cfg',
  );
  mkdirSync(cfgDir, { recursive: true });
  return cfgDir;
}

function writeLibraryFolders(root: string, libraries: string[]): void {
  mkdirSync(path.join(root, 'steamapps'), { recursive: true });
  const entries = libraries
    .map((library, index) => {
      const escaped = library.replace(/\\/g, '\\\\');
      return `\t"${index}"\n\t{\n\t\t"path"\t\t"${escaped}"\n\t}`;
    })
    .join('\n');
  writeFileSync(
    path.join(root, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders"\n{\n${entries}\n}\n`,
  );
}

describe('GSI config rendering', () => {
  const template = readFileSync(gsiConfigFile(), 'utf8');

  it('ships the canonical template with round outcomes enabled', () => {
    assert.match(template, /"uri"\s+"http:\/\/127\.0\.0\.1:31982\/gsi"/);
    assert.match(template, /"map_round_wins"\s+"1"/);
    assert.match(template, /"allplayers_position"\s+"1"/);
  });

  it('replaces the URI and inserts an auth token after the heartbeat', () => {
    const rendered = renderGsiConfig(template, {
      uri: 'http://127.0.0.1:4010/gsi',
      token: 's3cret-token',
    });
    assert.match(rendered, /"uri"\s+"http:\/\/127\.0\.0\.1:4010\/gsi"/);
    assert.match(rendered, /"auth"\s*\{/);
    assert.match(rendered, /"token"\s+"s3cret-token"/);
    assert.ok(
      rendered.indexOf('"heartbeat"') < rendered.indexOf('"auth"'),
      'auth block follows the heartbeat line',
    );
    assert.ok(rendered.indexOf('"auth"') < rendered.indexOf('"data"'));
  });

  it('omits the auth block when no token is configured', () => {
    const plain = renderGsiConfig(template, {
      uri: 'http://127.0.0.1:31982/gsi',
    });
    assert.ok(!/"auth"\s*\{/.test(plain));
  });

  it('updates an existing token instead of duplicating the auth block', () => {
    const once = renderGsiConfig(template, {
      uri: 'http://127.0.0.1:31982/gsi',
      token: 'first',
    });
    const twice = renderGsiConfig(once, {
      uri: 'http://127.0.0.1:31982/gsi',
      token: 'second',
    });
    assert.equal((twice.match(/"token"/g) ?? []).length, 1);
    assert.match(twice, /"token"\s+"second"/);
    assert.ok(!twice.includes('first'));

    const literal = renderGsiConfig(once, {
      uri: 'http://127.0.0.1:31982/gsi',
      token: 'sec$&ond',
    });
    assert.match(literal, /"token"\s+"sec\$&ond"/);
  });

  it('inserts a token into an existing auth block that has no token yet', () => {
    const custom = [
      '"Custom"',
      '{',
      '    "uri" "http://old/gsi"',
      '    "auth"',
      '    {',
      '        "mode" "1"',
      '    }',
      '    "data"',
      '    {',
      '    }',
      '}',
      '',
    ].join('\n');
    const rendered = renderGsiConfig(custom, {
      uri: 'http://127.0.0.1:31982/gsi',
      token: 'tok',
    });
    assert.equal((rendered.match(/"auth"/g) ?? []).length, 1);
    assert.match(rendered, /"mode"\s+"1"/);
    assert.match(rendered, /"token"\s+"tok"/);
    assert.ok(rendered.indexOf('"token"') < rendered.indexOf('"data"'));
    assert.ok(rendered.indexOf('"mode"') < rendered.indexOf('"token"'));

    const inline = '"Custom" { "uri" "http://old" "auth" { "mode" "1" } "data" { } }';
    const inlineRendered = renderGsiConfig(inline, {
      uri: 'http://new/gsi',
      token: 'tok',
    });
    assert.match(inlineRendered, /"mode"\s+"1"/);
    assert.match(inlineRendered, /"token"\s+"tok"/);
    assert.equal((inlineRendered.match(/"auth"/g) ?? []).length, 1);
  });

  it('builds the config from the repo template', async () => {
    const cfg = await buildGsiConfig({
      uri: 'http://127.0.0.1:32000/gsi',
      token: 'abc',
    });
    assert.match(cfg, /"uri"\s+"http:\/\/127\.0\.0\.1:32000\/gsi"/);
    assert.match(cfg, /"token"\s+"abc"/);
  });

  it('honours GSI_TEMPLATE for packaged builds', () => {
    const dir = tempDir();
    const template = path.join(dir, 'packaged.cfg');
    writeFileSync(template, 'packaged template');
    const previous = process.env.GSI_TEMPLATE;
    try {
      process.env.GSI_TEMPLATE = template;
      assert.ok(samePath(gsiConfigFile(), template));
      delete process.env.GSI_TEMPLATE;
      const fallback = gsiConfigFile();
      assert.equal(path.basename(fallback), GSI_CONFIG_FILENAME);
      assert.equal(existsSync(fallback), true);
    } finally {
      if (previous === undefined) delete process.env.GSI_TEMPLATE;
      else process.env.GSI_TEMPLATE = previous;
    }
  });
});

describe('Steam library detection', () => {
  it('parses library paths from libraryfolders.vdf', () => {
    const vdf = [
      '"libraryfolders"',
      '{',
      '\t"0"',
      '\t{',
      '\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"',
      '\t\t"label"\t\t""',
      '\t}',
      '\t"1"',
      '\t{',
      '\t\t"path"\t\t"D:\\\\SteamLibrary"',
      '\t}',
      '\t"2"',
      '\t{',
      '\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"',
      '\t}',
      '}',
    ].join('\n');
    assert.deepEqual(parseLibraryFolders(vdf), [
      path.normalize('C:\\Program Files (x86)\\Steam'),
      path.normalize('D:\\SteamLibrary'),
    ]);
  });

  it('finds a CS2 cfg dir through a secondary Steam library', async () => {
    const root = tempDir();
    const library = tempDir();
    const cfgDir = fakeCs2CfgDir(library);
    writeLibraryFolders(root, [library]);

    const candidates = await findCs2CfgCandidates({ steamRoots: [root] });
    const found = candidates.find((candidate) => candidate.exists);
    assert.ok(found, 'the library holding CS2 is reported');
    assert.ok(samePath(found.cfgDir, cfgDir));
    assert.ok(samePath(found.library, library));
    assert.equal(found.installed, false);
  });

  it('reports non-existing candidates for Steam roots without CS2', async () => {
    const root = tempDir();
    const candidates = await findCs2CfgCandidates({ steamRoots: [root] });
    assert.ok(candidates.length >= 1);
    assert.ok(candidates.every((candidate) => candidate.exists === false));
  });

  it('accepts a custom cfg directory', async () => {
    const cfgDir = tempDir();
    const candidates = await findCs2CfgCandidates({
      steamRoots: [],
      customCfgDir: cfgDir,
    });
    assert.equal(candidates.length, 1);
    assert.ok(samePath(candidates[0].cfgDir, cfgDir));
    assert.equal(candidates[0].exists, true);
    assert.equal(candidates[0].installed, false);
  });
});

describe('GSI config installation', () => {
  const content = renderGsiConfig(
    readFileSync(gsiConfigFile(), 'utf8'),
    { uri: 'http://127.0.0.1:31982/gsi' },
  );

  it('writes the config and is idempotent on repeat', async () => {
    const cfgDir = tempDir();
    const first = await installGsiConfigInto(cfgDir, content);
    assert.equal(first.changed, true);
    assert.equal(first.bytes, Buffer.byteLength(content, 'utf8'));
    assert.ok(samePath(first.path, path.join(cfgDir, GSI_CONFIG_FILENAME)));
    assert.equal(readFileSync(first.path, 'utf8'), content);

    const second = await installGsiConfigInto(cfgDir, content);
    assert.equal(second.changed, false);
  });

  it('reports a changed file when the content differs and backs up the old one', async () => {
    const cfgDir = tempDir();
    await installGsiConfigInto(cfgDir, 'old content');
    const updated = await installGsiConfigInto(cfgDir, content);
    assert.equal(updated.changed, true);
    assert.equal(readFileSync(updated.path, 'utf8'), content);
    assert.ok(updated.backupPath);
    assert.match(
      path.basename(updated.backupPath),
      new RegExp(`^${GSI_CONFIG_FILENAME.replace(/\./g, '\\.')}\\.bak-`),
    );
    assert.equal(readFileSync(updated.backupPath, 'utf8'), 'old content');

    const again = await installGsiConfigInto(cfgDir, content);
    assert.equal(again.changed, false);
    assert.equal(again.backupPath, undefined);
  });

  it('keeps earlier rollback copies when installing another revision', async () => {
    const cfgDir = tempDir();
    await installGsiConfigInto(cfgDir, 'first content');
    const second = await installGsiConfigInto(cfgDir, 'second content');
    const third = await installGsiConfigInto(cfgDir, 'third content');
    assert.ok(second.backupPath);
    assert.ok(third.backupPath);
    assert.notEqual(second.backupPath, third.backupPath);
    assert.equal(readFileSync(second.backupPath, 'utf8'), 'first content');
    assert.equal(readFileSync(third.backupPath, 'utf8'), 'second content');
  });

  it('reports a partial multi-install failure without hiding successful targets', async () => {
    const root = tempDir();
    const libraryA = tempDir();
    const libraryB = tempDir();
    const cfgA = fakeCs2CfgDir(libraryA);
    const cfgB = fakeCs2CfgDir(libraryB);
    mkdirSync(path.join(cfgB, GSI_CONFIG_FILENAME));
    writeLibraryFolders(root, [libraryA, libraryB]);

    const result = await installGsiConfig(content, { steamRoots: [root] });
    assert.equal(result.installed.length, 1);
    assert.equal(result.failed?.length, 1);
    assert.equal(readFileSync(path.join(cfgA, GSI_CONFIG_FILENAME), 'utf8'), content);
  });

  it('does not create a backup for a first install', async () => {
    const cfgDir = tempDir();
    const first = await installGsiConfigInto(cfgDir, content);
    assert.equal(first.backupPath, undefined);
  });

  it('refuses a cfg directory that does not exist', async () => {
    await assert.rejects(
      () => installGsiConfigInto(path.join(tempDir(), 'missing'), content),
      /does not exist/,
    );
  });

  it('installs into a custom cfg dir and marks it installed', async () => {
    const cfgDir = tempDir();
    // steamRoots: [] isolates the test from any real Steam/CS2 install on the host.
    const result = await installGsiConfig(content, { cfgDir, steamRoots: [] });
    assert.equal(result.installed.length, 1);
    assert.equal(result.installed[0].changed, true);
    const after = await findCs2CfgCandidates({
      steamRoots: [],
      customCfgDir: cfgDir,
    });
    assert.equal(after[0].installed, true);
  });

  it('installs into the custom cfg dir in addition to every detected CS2 install', async () => {
    const root = tempDir();
    const library = tempDir();
    const detectedCfg = fakeCs2CfgDir(library);
    const customCfg = tempDir();
    writeLibraryFolders(root, [library]);

    const result = await installGsiConfig(content, {
      cfgDir: customCfg,
      steamRoots: [root],
    });
    assert.equal(result.installed.length, 2);
    const targets = [detectedCfg, customCfg].map((cfgDir) =>
      path.resolve(cfgDir, GSI_CONFIG_FILENAME),
    );
    for (const target of targets) {
      assert.ok(
        result.installed.some(
          (entry) =>
            samePath(entry.path, target) && entry.changed === true,
        ),
        `expected an install at ${target}`,
      );
      assert.equal(readFileSync(target, 'utf8'), content);
    }
    // The detected-install candidate stays visible alongside the custom dir.
    assert.equal(result.candidates.filter((entry) => entry.exists).length, 2);
  });

  it('rejects an explicit cfgDir that does not exist even when a CS2 install is detected', async () => {
    const root = tempDir();
    const library = tempDir();
    const detectedCfg = fakeCs2CfgDir(library);
    writeLibraryFolders(root, [library]);
    const missingCfgDir = path.join(root, 'not-here');

    await assert.rejects(
      () =>
        installGsiConfig(content, {
          cfgDir: missingCfgDir,
          steamRoots: [root],
        }),
      /does not exist/,
    );
    // Nothing may be written to the detected install when the request is bad.
    assert.equal(existsSync(path.join(detectedCfg, GSI_CONFIG_FILENAME)), false);
    assert.equal(existsSync(missingCfgDir), false);
  });

  it('installs into every detected CS2 install', async () => {
    const root = tempDir();
    const libraryA = tempDir();
    const libraryB = tempDir();
    const cfgA = fakeCs2CfgDir(libraryA);
    const cfgB = fakeCs2CfgDir(libraryB);
    writeLibraryFolders(root, [libraryA, libraryB]);

    const result = await installGsiConfig(content, { steamRoots: [root] });
    assert.equal(result.installed.length, 2);
    const paths = result.installed.map((entry) => path.resolve(entry.path));
    for (const cfgDir of [cfgA, cfgB]) {
      const target = path.resolve(cfgDir, GSI_CONFIG_FILENAME);
      assert.ok(
        paths.some((entry) =>
          process.platform === 'win32'
            ? entry.toLowerCase() === target.toLowerCase()
            : entry === target,
        ),
      );
    }
  });

  it('throws with a helpful message when no CS2 install is found', async () => {
    const root = tempDir();
    const missingCfgDir = path.join(root, 'not-here');
    // Never fall back to defaultSteamRoots(): a real CS2 install on the host
    // would be discovered and written to, and the expected rejection would
    // not happen.
    await assert.rejects(
      () => installGsiConfig(content, { steamRoots: [root] }),
      /Could not find a Counter-Strike 2 install/,
    );
    await assert.rejects(
      () =>
        installGsiConfig(content, {
          cfgDir: missingCfgDir,
          steamRoots: [],
        }),
      /does not exist/,
    );
    assert.equal(existsSync(missingCfgDir), false);
  });
});
