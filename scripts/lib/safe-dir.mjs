import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

function isSameOrAncestor(candidate, protectedPath) {
  const relative = path.relative(candidate, protectedPath);
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

export function assertSafeOwnedDirectory(
  dir,
  { marker, protectedPaths = [] },
) {
  if (!marker) throw new Error('A directory ownership marker is required');
  const resolved = path.resolve(dir);
  if (resolved === path.parse(resolved).root) {
    throw new Error(`Refusing to clean filesystem root: ${resolved}`);
  }
  for (const protectedPath of protectedPaths) {
    if (isSameOrAncestor(resolved, path.resolve(protectedPath))) {
      throw new Error(
        `Refusing to clean ${resolved}: it contains protected path ${protectedPath}`,
      );
    }
  }
  if (!existsSync(resolved)) return resolved;

  const stat = lstatSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Refusing to clean ${resolved}: not a directory`);
  }
  const entries = readdirSync(resolved);
  if (entries.length === 0) return resolved;
  if (!existsSync(path.join(resolved, marker))) {
    throw new Error(
      `Refusing to clean ${resolved}: missing ownership marker ${marker}`,
    );
  }
  return resolved;
}

export function prepareOwnedDirectory(
  dir,
  { marker, markerContent = 'chudhud-owned-directory\n', protectedPaths = [] },
) {
  const resolved = assertSafeOwnedDirectory(dir, { marker, protectedPaths });
  if (existsSync(resolved)) {
    rmSync(resolved, { recursive: true, force: true });
  }
  mkdirSync(resolved, { recursive: true });
  writeFileSync(path.join(resolved, marker), markerContent, 'utf8');
  return resolved;
}
