#!/usr/bin/env node
/*
 * Guard against publishing internal notes, local data, generated build output,
 * or operator media from a working checkout.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = 'scripts/check-public-export.mjs';
const INTERNAL_HANDOFF = ['HAND', 'OFF.md'].join('');
const INTERNAL_RESEARCH = ['docs', 'research'].join('/');

function forbiddenPath(file) {
  const normalized = file.replace(/\\/g, '/');
  if (normalized === INTERNAL_HANDOFF) return 'internal handoff notes';
  if (normalized === 'AGENTS.md') return 'internal agent instructions';
  if (normalized.startsWith(`${INTERNAL_RESEARCH}/`)) {
    return 'internal research notes';
  }
  if (normalized === '.env' || /^\.env\./.test(path.posix.basename(normalized))) {
    return 'environment file';
  }
  if (
    normalized.startsWith('data/') ||
    normalized.startsWith('apps/server/data/')
  ) {
    return 'runtime state/capture data';
  }
  if (normalized.startsWith('apps/server/public/')) {
    return 'generated overlay build';
  }
  if (
    normalized.startsWith('apps/server/assets/') &&
    normalized !== 'apps/server/assets/README.md' &&
    normalized !== 'apps/server/assets/manifest.example.json'
  ) {
    return 'operator media/assets';
  }
  if (
    /(^|\/)(manifest\.json|state\.json|last-gsi\.json|steam-avatars\.json)$/.test(
      normalized,
    )
  ) {
    return 'runtime/local manifest file';
  }
  if (/\.(pem|pfx|p12|key)$/i.test(normalized)) return 'possible private key';
  return null;
}

const tracked = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  {
    cwd: ROOT,
    encoding: 'utf8',
  },
)
  .split('\0')
  .filter(Boolean);

const problems = [];
const textExtensions = /\.(md|txt|json|ya?ml|cfg|ps1|cmd|ts|tsx|js|mjs|css|html|svg)$/i;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const forbiddenContent = new RegExp(
  [INTERNAL_HANDOFF, INTERNAL_RESEARCH]
    .map((value) => escapeRegExp(value).replace('/', '[\\\\/]'))
    .join('|'),
  'i',
);

for (const file of tracked) {
  const reason = forbiddenPath(file);
  if (reason) {
    problems.push(`${file}: forbidden public-export path (${reason})`);
    continue;
  }
  if (file === SELF || !textExtensions.test(file)) continue;
  let text;
  try {
    text = readFileSync(path.join(ROOT, file), 'utf8');
  } catch {
    continue;
  }
  if (forbiddenContent.test(text)) {
    problems.push(`${file}: references internal-only content`);
  }
}

if (problems.length > 0) {
  console.error('Public export check failed:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`Public export check passed (${tracked.length} tracked files).`);
