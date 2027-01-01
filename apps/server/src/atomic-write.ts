import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

function temporaryPath(filePath: string): string {
  return `${filePath}.${process.pid}.${randomUUID()}.tmp`;
}

/** Write a complete file beside the target, then atomically replace it. */
export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const temporary = temporaryPath(filePath);
  try {
    await writeFile(temporary, data, { flag: 'wx' });
    await rename(temporary, filePath);
  } catch (error) {
    try {
      await unlink(temporary);
    } catch {
      // Best-effort cleanup; the original path is untouched.
    }
    throw error;
  }
}

/** Synchronous counterpart for small state snapshots. */
export function writeFileAtomicSync(
  filePath: string,
  data: string | Uint8Array,
): void {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const temporary = temporaryPath(filePath);
  try {
    writeFileSync(temporary, data, { flag: 'wx' });
    renameSync(temporary, filePath);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // Best-effort cleanup; the original path is untouched.
    }
    throw error;
  }
}
