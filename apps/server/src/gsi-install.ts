import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { writeFileAtomic } from './atomic-write';

/**
 * CS2 GSI config installation.
 *
 * Every CS2 HUD needs the same manual step: copy a gamestate_integration
 * `.cfg` into the game's `game/csgo/cfg` folder. This module locates the CS2
 * install through Steam's library index (and the Windows registry) so the
 * control room can install/update the config with one click, and renders the
 * canonical repo config with the active port and optional auth token.
 */

export const GSI_CONFIG_FILENAME = 'gamestate_integration_chudhud.cfg';
export const DEFAULT_GSI_URI = 'http://127.0.0.1:31982/gsi';

export interface GsiInstallOptions {
  uri: string;
  token?: string;
}

export interface Cs2InstallCandidate {
  /** Directory where the GSI cfg belongs (…/game/csgo/cfg). */
  cfgDir: string;
  /** Steam library root that holds the game install. */
  library: string;
  /** Whether the cfg directory currently exists on disk. */
  exists: boolean;
  /** Whether our config file is already present in that directory. */
  installed: boolean;
}

export interface GsiInstallResult {
  path: string;
  changed: boolean;
  bytes: number;
  /** Where the previous config was backed up before an overwrite. */
  backupPath?: string;
}

export interface GsiInstallFailure {
  cfgDir: string;
  path: string;
  error: string;
}

const execFileAsync = promisify(execFile);

/** Canonical GSI cfg shipped in the repository root (GSI_TEMPLATE overrides for packaged builds). */
export function gsiConfigFile(): string {
  const override = process.env.GSI_TEMPLATE?.trim();
  if (override) return path.resolve(override);
  return fileURLToPath(
    new URL(`../../../${GSI_CONFIG_FILENAME}`, import.meta.url),
  );
}

/** Render the repo cfg template for a URI and optional shared token. */
export function renderGsiConfig(
  template: string,
  options: GsiInstallOptions,
): string {
  let text = template.replace(
    /("uri"\s+)"[^"]*"/,
    (_match, prefix: string) => `${prefix}"${options.uri.replace(/"/g, '')}"`,
  );

  const token = options.token?.trim();
  if (!token) return text;

  const safeToken = token.replace(/["\r\n]/g, '');
  const authBlock = /("auth"\s*\{)([\s\S]*?)(\})/.exec(text);
  if (authBlock) {
    const [whole, open, body, close] = authBlock;
    let nextBody: string;
    const tokenPattern = /("token"\s+)"[^"]*"/;
    if (tokenPattern.test(body)) {
      nextBody = body.replace(
        tokenPattern,
        (_match, prefix: string) => `${prefix}"${safeToken}"`,
      );
    } else {
      const newline = text.includes('\r\n') ? '\r\n' : '\n';
      const lineStart = text.lastIndexOf('\n', authBlock.index) + 1;
      const authIndent = /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
      const trimmed = body.replace(/\s*$/, '');
      const trailing = body.slice(trimmed.length);
      if (trimmed.trim() === '') {
        nextBody = `${newline}${authIndent}    "token"       "${safeToken}"${newline}${authIndent}`;
      } else if (trimmed.includes('\n')) {
        const innerIndent =
          /\n([ \t]*)\S/.exec(trimmed)?.[1] ?? `${authIndent}    `;
        nextBody = `${trimmed}${newline}${innerIndent}"token"       "${safeToken}"${trailing}`;
      } else {
        nextBody = `${trimmed} "token" "${safeToken}" `;
      }
    }
    return (
      text.slice(0, authBlock.index) +
      open +
      nextBody +
      close +
      text.slice(authBlock.index + whole.length)
    );
  }

  const newAuthBlock = `    "auth"\n    {\n        "token"       "${safeToken}"\n    }\n`;
  if (/"heartbeat"\s+"[^"]*"\s*\n/.test(text)) {
    text = text.replace(
      /("heartbeat"\s+"[^"]*"\s*\n)/,
      (_match, line: string) => `${line}${newAuthBlock}`,
    );
  } else {
    text = text.replace(
      /(    "data"\s*\n)/,
      (_match, line: string) => `${newAuthBlock}${line}`,
    );
  }
  return text;
}

/** Extract Steam library folders from a `libraryfolders.vdf` document. */
export function parseLibraryFolders(vdf: string): string[] {
  const libraries: string[] = [];
  const seen = new Set<string>();
  const pattern = /"path"\s+"((?:[^"\\]|\\.)*)"/g;
  for (const match of vdf.matchAll(pattern)) {
    const raw = match[1];
    if (!raw) continue;
    const value = raw.replace(/\\\\/g, '\\').replace(/\\"/g, '"');
    const normalized = path.normalize(value);
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    libraries.push(normalized);
  }
  return libraries;
}

async function steamRootFromRegistry(): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await execFileAsync(
      'reg',
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { timeout: 1500, windowsHide: true },
    );
    const match = stdout.match(/SteamPath\s+REG_SZ\s+(.+)\s*$/m);
    const value = match?.[1]?.trim();
    return value ? path.normalize(value) : null;
  } catch {
    return null;
  }
}

/** Well-known Steam install roots for the current platform. */
export async function defaultSteamRoots(): Promise<string[]> {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | undefined | null) => {
    if (!value || !value.trim()) return;
    const normalized = path.normalize(value.trim());
    const key =
      process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(normalized);
  };

  const env = process.env;
  if (process.platform === 'win32') {
    add(await steamRootFromRegistry());
    add(
      env['ProgramFiles(x86)']
        ? path.join(env['ProgramFiles(x86)'], 'Steam')
        : null,
    );
    add(env.ProgramFiles ? path.join(env.ProgramFiles, 'Steam') : null);
  } else if (process.platform === 'darwin') {
    add(path.join(homedir(), 'Library', 'Application Support', 'Steam'));
  } else {
    add(path.join(homedir(), '.steam', 'steam'));
    add(path.join(homedir(), '.steam', 'root'));
    add(path.join(homedir(), '.local', 'share', 'Steam'));
  }

  return roots;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function directoryExists(dirPath: string): Promise<boolean> {
  try {
    return (await stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}

async function librariesForRoot(root: string): Promise<string[]> {
  const libraries = new Set<string>();
  const key = (value: string) =>
    process.platform === 'win32' ? value.toLowerCase() : value;
  libraries.add(root);

  for (const relative of [
    path.join('steamapps', 'libraryfolders.vdf'),
    path.join('config', 'libraryfolders.vdf'),
  ]) {
    try {
      const text = await readFile(path.join(root, relative), 'utf8');
      for (const library of parseLibraryFolders(text)) {
        libraries.add(library);
      }
      break;
    } catch {
      // Try the next well-known location.
    }
  }

  const result: string[] = [];
  const seen = new Set<string>();
  for (const library of libraries) {
    if (seen.has(key(library))) continue;
    seen.add(key(library));
    result.push(library);
  }
  return result;
}

function cs2CfgDirForLibrary(library: string): string {
  return path.join(
    library,
    'steamapps',
    'common',
    'Counter-Strike Global Offensive',
    'game',
    'csgo',
    'cfg',
  );
}

async function candidateFor(
  library: string,
  cfgDir = cs2CfgDirForLibrary(library),
): Promise<Cs2InstallCandidate> {
  const exists = await directoryExists(cfgDir);
  return {
    cfgDir,
    library,
    exists,
    installed: exists && (await fileExists(path.join(cfgDir, GSI_CONFIG_FILENAME))),
  };
}

/**
 * Find CS2 cfg directories from custom hints and Steam library indexes.
 * Candidates that do not exist on disk are still reported (exists: false) so
 * the control room can explain what was searched.
 */
export async function findCs2CfgCandidates(options: {
  steamRoots?: string[];
  customCfgDir?: string;
} = {}): Promise<Cs2InstallCandidate[]> {
  const candidates: Cs2InstallCandidate[] = [];
  const seen = new Set<string>();
  const key = (value: string) =>
    process.platform === 'win32'
      ? path.resolve(value).toLowerCase()
      : path.resolve(value);

  const push = (candidate: Cs2InstallCandidate) => {
    const id = key(candidate.cfgDir);
    if (seen.has(id)) return;
    seen.add(id);
    candidates.push(candidate);
  };

  if (options.customCfgDir?.trim()) {
    const custom = path.resolve(options.customCfgDir.trim());
    push({
      cfgDir: custom,
      library: '',
      exists: await directoryExists(custom),
      installed:
        (await directoryExists(custom)) &&
        (await fileExists(path.join(custom, GSI_CONFIG_FILENAME))),
    });
  }

  const roots = options.steamRoots ?? (await defaultSteamRoots());
  for (const root of roots) {
    for (const library of await librariesForRoot(root)) {
      const libraryExists = await directoryExists(library);
      if (!libraryExists) continue;
      push(await candidateFor(library));
    }
  }

  return candidates;
}

/** Load the repo GSI template and render it for the server's URI/token. */
export async function buildGsiConfig(
  options: GsiInstallOptions = { uri: DEFAULT_GSI_URI },
): Promise<string> {
  const template = await readFile(gsiConfigFile(), 'utf8');
  return renderGsiConfig(template, options);
}

/** Write the rendered config into one existing CS2 cfg directory. */
export async function installGsiConfigInto(
  cfgDir: string,
  content: string,
): Promise<GsiInstallResult> {
  const resolved = path.resolve(cfgDir);
  if (!(await directoryExists(resolved))) {
    throw new Error(`CS2 cfg directory does not exist: ${resolved}`);
  }

  const target = path.join(resolved, GSI_CONFIG_FILENAME);
  let previous: string | null = null;
  try {
    previous = await readFile(target, 'utf8');
  } catch {
    previous = null;
  }

  const changed = previous !== content;
  let backupPath: string | undefined;
  if (changed) {
    if (previous !== null) {
      backupPath = `${target}.bak-${Date.now()}-${randomUUID().slice(0, 8)}`;
      await writeFile(backupPath, previous, { encoding: 'utf8', flag: 'wx' });
    }
    await writeFileAtomic(target, content);
  }
  return {
    path: target,
    changed,
    bytes: Buffer.byteLength(content, 'utf8'),
    ...(backupPath ? { backupPath } : {}),
  };
}

/** Install the rendered config into a specific dir or every detected install. */
export async function installGsiConfig(
  content: string,
  options: { cfgDir?: string; steamRoots?: string[] } = {},
): Promise<{
  installed: GsiInstallResult[];
  failed: GsiInstallFailure[];
  candidates: Cs2InstallCandidate[];
}> {
  // An explicitly supplied cfgDir must exist; otherwise a typo would silently
  // install only into auto-detected installs instead of failing with 400.
  const customCfgDir = options.cfgDir?.trim();
  if (customCfgDir && !(await directoryExists(path.resolve(customCfgDir)))) {
    throw new Error(
      `CS2 cfg directory does not exist: ${path.resolve(customCfgDir)}`,
    );
  }
  const candidates = await findCs2CfgCandidates({
    steamRoots: options.steamRoots,
    customCfgDir: options.cfgDir,
  });
  const targets = candidates.filter((candidate) => candidate.exists);
  if (targets.length === 0) {
    throw new Error(
      options.cfgDir
        ? `CS2 cfg directory does not exist: ${path.resolve(options.cfgDir)}`
        : 'Could not find a Counter-Strike 2 install. Pass cfgDir or copy the config manually.',
    );
  }

  const installed: GsiInstallResult[] = [];
  const failed: GsiInstallFailure[] = [];
  for (const candidate of targets) {
    try {
      installed.push(await installGsiConfigInto(candidate.cfgDir, content));
    } catch (error) {
      failed.push({
        cfgDir: candidate.cfgDir,
        path: path.join(candidate.cfgDir, GSI_CONFIG_FILENAME),
        error: error instanceof Error ? error.message : 'Install failed',
      });
    }
  }
  if (installed.length === 0 && failed.length > 0) {
    const details = failed
      .map((entry) => `${entry.path}: ${entry.error}`)
      .join('; ');
    throw new Error(`Could not install GSI config: ${details}`);
  }
  return { installed, failed, candidates };
}
