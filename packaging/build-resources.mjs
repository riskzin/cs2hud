#!/usr/bin/env node
/*
 * Stages the runtime files for a packaged ChudHUD build (electron-builder
 * extraResources). Run after `npm run build` (needs apps/server/public):
 *
 *   node packaging/build-resources.mjs [--out <dir>]
 *
 * Output layout (default: dist/package-resources, gitignored):
 *
 *   server/server.mjs                  esbuild bundle of apps/server (+ shared,
 *                                      express, ws, zod); runs with
 *                                      ELECTRON_RUN_AS_NODE=1 or plain node
 *   public/...                         Vite overlay build (apps/server/public)
 *   assets/README.md, manifest.example.json   local-assets seed only; real
 *                                      photos/logos are NOT bundled
 *   gsi/gamestate_integration_chudhud.cfg    GSI config for first-run setup
 *
 * The server resolves ../public, ../assets and ../data relative to
 * server.mjs via import.meta.url, so the files must stay siblings in one
 * "resources" directory (packaged at <install>/resources). Match the same
 * layout when testing:
 *
 *   $env:ELECTRON_RUN_AS_NODE = "1"
 *   .\node_modules\electron\dist\electron.exe dist\package-resources\server\server.mjs
 */

import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// express's CJS dependencies (depd) call require() on Node builtins at
// runtime. In an ESM bundle esbuild's shim throws "Dynamic require of ... is
// not supported" unless a real require exists in scope. This banner provides
// one via createRequire(import.meta.url) and keeps import.meta.url pointing
// at server.mjs for the server's ../public, ../assets and ../data lookups.
const ESM_REQUIRE_BANNER =
  "import { createRequire as __chudhudCreateRequire } from 'node:module';\n" +
  'const require = __chudhudCreateRequire(import.meta.url);';

function parseOut(argv) {
  let out = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') {
      out = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--out=')) {
      out = arg.slice('--out='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!out) return path.join(ROOT, 'dist', 'package-resources');
  if (out === '-') throw new Error('--out needs a directory');
  return path.resolve(process.cwd(), out);
}

async function assertSafeOutDir(out) {
  if (out === ROOT || path.dirname(out) === out) {
    throw new Error(`Refusing to use ${out} as the output directory`);
  }
  if (!existsSync(out)) return;
  // Only ever delete a directory that looks like previous build output.
  for (const marker of ['.git', 'package.json', 'AGENTS.md', 'package-lock.json']) {
    if (existsSync(path.join(out, marker))) {
      throw new Error(`Refusing to clean ${out}: it contains ${marker}`);
    }
  }
}

async function dirSummary(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await dirSummary(full);
      files += nested.files;
      bytes += nested.bytes;
    } else {
      files += 1;
      bytes += (await stat(full)).size;
    }
  }
  return { files, bytes };
}

async function main() {
  const out = parseOut(process.argv.slice(2));
  await assertSafeOutDir(out);

  const publicDir = path.join(ROOT, 'apps', 'server', 'public');
  const publicIndex = path.join(publicDir, 'index.html');
  if (!existsSync(publicIndex)) {
    throw new Error(
      'apps/server/public/index.html is missing. Run `npm run build` (or `npm --workspace @chudhud/overlay run build`) first.',
    );
  }

  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  // 1. Server bundle.
  await mkdir(path.join(out, 'server'), { recursive: true });
  const bundle = await build({
    absWorkingDir: ROOT,
    entryPoints: [path.join(ROOT, 'apps', 'server', 'src', 'index.ts')],
    outfile: path.join(out, 'server', 'server.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning',
    banner: { js: ESM_REQUIRE_BANNER },
  });
  if (bundle.errors.length > 0) {
    throw new Error(`esbuild reported ${bundle.errors.length} error(s)`);
  }

  // 2. Built overlay (Vite output).
  await cp(publicDir, path.join(out, 'public'), { recursive: true });

  // 3. Local-assets seed. Never copy apps/server/assets wholesale: the
  // operator's manifest.json, photos and logos are local-only and gitignored.
  const assetsOut = path.join(out, 'assets');
  await mkdir(assetsOut, { recursive: true });
  for (const name of ['README.md', 'manifest.example.json']) {
    const source = path.join(ROOT, 'apps', 'server', 'assets', name);
    if (existsSync(source)) {
      await cp(source, path.join(assetsOut, name));
    }
  }

  // 4. GSI config for first-run setup (scripts/install-gsi.ps1).
  const gsiOut = path.join(out, 'gsi');
  await mkdir(gsiOut, { recursive: true });
  await cp(
    path.join(ROOT, 'gamestate_integration_chudhud.cfg'),
    path.join(gsiOut, 'gamestate_integration_chudhud.cfg'),
  );

  // Summary.
  const total = await dirSummary(out);
  console.log(`Staged ChudHUD package resources in ${out}`);
  for (const name of ['server', 'public', 'assets', 'gsi']) {
    const summary = await dirSummary(path.join(out, name));
    console.log(
      `  ${name.padEnd(7)} ${String(summary.files).padStart(3)} file(s)  ${(summary.bytes / 1024).toFixed(1)} KB`,
    );
  }
  console.log(
    `  total   ${String(total.files).padStart(3)} file(s)  ${(total.bytes / 1024 / 1024).toFixed(2)} MB`,
  );
}

main().catch((error) => {
  console.error(`[build-resources] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
