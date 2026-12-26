/*
 * Tool resolution for the visual QA harness.
 *
 * The harness deliberately does NOT add dependencies to package.json by itself.
 * It looks for playwright / pixelmatch / pngjs / jpeg-js in this order:
 *   1. --tools=<dir> (or CHUDHUD_VISUAL_TOOLS)
 *   2. the app root (once the main agent adds `playwright-core` etc. to
 *      package.json and runs `npm install`)
 *   3. the harness checkout root
 *   4. the shared tooling folder in the OS temp dir, which
 *      `node tests/visual/run.mjs --bootstrap-tools` populates without touching
 *      package.json or package-lock.json.
 *
 * Screenshots use the locally installed Microsoft Edge / Google Chrome via
 * Playwright channels, so no browser download is required.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';

export const TOOL_PACKAGES = ['playwright-core', 'pixelmatch', 'pngjs', 'jpeg-js'];
export const DEFAULT_TOOLS_DIR = path.join(
  os.tmpdir(),
  'opencode',
  'chudhud-visual-qa-tools',
);

function loadFromDir(dir) {
  if (!dir || !existsSync(dir)) return null;
  let req;
  try {
    req = createRequire(path.join(path.resolve(dir), 'package.json'));
  } catch {
    return null;
  }

  let playwright = null;
  for (const pkg of ['playwright', 'playwright-core']) {
    try {
      playwright = req(pkg);
      break;
    } catch {
      // try the next package name
    }
  }
  if (!playwright?.chromium) return null;

  try {
    const pngjs = req('pngjs');
    const jpeg = req('jpeg-js');
    const pixelmatchPath = req.resolve('pixelmatch');
    req.resolve('jpeg-js');
    return {
      dir: path.resolve(dir),
      chromium: playwright.chromium,
      PNG: pngjs.PNG,
      jpeg,
      pixelmatchUrl: pathToFileURL(pixelmatchPath).href,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve all visual-QA tooling. Returns
 * `{ chromium, PNG, jpeg, pixelmatch, dir }`.
 */
export async function loadTools({ candidates, bootstrap = false }) {
  const dirs = [...new Set(candidates.filter(Boolean).map((dir) => path.resolve(dir)))];
  let loaded = null;
  for (const dir of dirs) {
    loaded = loadFromDir(dir);
    if (loaded) break;
  }

  if (!loaded && bootstrap) {
    const dir = path.join(DEFAULT_TOOLS_DIR);
    mkdirSync(dir, { recursive: true });
    const pkgFile = path.join(dir, 'package.json');
    if (!existsSync(pkgFile)) {
      writeFileSync(
        pkgFile,
        JSON.stringify(
          { name: 'chudhud-visual-qa-tools', private: true, type: 'module' },
          null,
          2,
        ),
      );
    }
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const command = `${npm} install --prefix "${dir}" ${TOOL_PACKAGES.join(' ')} --no-audit --no-fund`;
    console.log(`[visual-qa] installing harness tooling into ${dir} (not in package.json)`);
    const result = spawnSync(command, { stdio: 'inherit', shell: true });
    if (result.status !== 0) {
      throw new Error(`npm install failed with exit code ${result.status ?? 'unknown'}`);
    }
    loaded = loadFromDir(dir);
  }

  if (!loaded) {
    throw new Error(
      [
        'Visual QA tooling is not installed.',
        'Install it without editing package.json:',
        '  node tests/visual/run.mjs --bootstrap-tools',
        '(or add playwright-core, pixelmatch, pngjs, jpeg-js as devDependencies and run npm install)',
        `Looked in: ${dirs.join(', ')}`,
      ].join('\n'),
    );
  }

  const pixelmatchModule = await import(loaded.pixelmatchUrl);
  const pixelmatch =
    typeof pixelmatchModule.default === 'function'
      ? pixelmatchModule.default
      : pixelmatchModule.default?.default;
  if (typeof pixelmatch !== 'function') {
    throw new Error(`Could not load pixelmatch from ${loaded.dir}`);
  }

  return {
    dir: loaded.dir,
    chromium: loaded.chromium,
    PNG: loaded.PNG,
    jpeg: loaded.jpeg,
    pixelmatch,
  };
}

/**
 * Some Windows images ship Edge under `Microsoft\EdgeCore\<version>\msedge.exe`
 * instead of `Microsoft\Edge\Application\msedge.exe`. Return those executables
 * (newest version first) so the harness still finds a system browser.
 */
function findEdgeCoreExecutables(platform) {
  if (process.platform !== 'win32') return [];
  const roots = [
    'C:\\Program Files (x86)\\Microsoft\\EdgeCore',
    'C:\\Program Files\\Microsoft\\EdgeCore',
  ];
  const found = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    const versions = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const version of versions) {
      for (const exe of (platform.msedge ?? []).map((p) => path.join(root, version, path.basename(p)))) {
        found.push(exe);
      }
    }
  }
  return found;
}

const BROWSER_CANDIDATES = {
  win32: {
    msedge: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
    chrome: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ],
  },
  darwin: {
    msedge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  },
  linux: {
    msedge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
    chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
  },
};

/**
 * Launch the first browser that works. Uses installed Edge/Chrome so nothing
 * has to be downloaded. `spec` can be "auto", a channel name ("msedge",
 * "chrome"), or a path to a Chromium-based executable.
 */
export async function launchBrowser(chromium, spec = 'auto', { headless = true } = {}) {
  const args = [
    '--force-color-profile=srgb',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ];

  const attempts = [];
  if (spec && spec !== 'auto') {
    if (existsSync(spec)) {
      attempts.push({ label: path.basename(spec), launch: { executablePath: spec } });
    } else {
      attempts.push({ label: spec, launch: { channel: spec } });
    }
  } else {
    const platform = BROWSER_CANDIDATES[process.platform] ?? {};
    const edgeCore = findEdgeCoreExecutables(platform);
    for (const channel of ['msedge', 'chrome']) {
      for (const exe of [...edgeCore, ...(platform[channel] ?? [])]) {
        if (existsSync(exe)) {
          attempts.push({
            label: channel,
            launch: { executablePath: exe },
          });
        }
      }
    }
    attempts.push({ label: 'msedge', launch: { channel: 'msedge' } });
    attempts.push({ label: 'chrome', launch: { channel: 'chrome' } });
  }

  const failures = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch({
        ...attempt.launch,
        headless,
        args,
      });
      return { browser, label: attempt.label, version: browser.version() };
    } catch (error) {
      failures.push(`${attempt.label}: ${String(error?.message ?? error).split('\n')[0]}`);
    }
  }

  throw new Error(
    `Could not launch a browser for visual QA (${failures.join(' | ')}). ` +
      'Pass --browser=msedge, --browser=chrome or --browser=<path to chrome/msedge>.',
  );
}
