#!/usr/bin/env node
/*
 * ChudHUD visual QA / screenshot regression harness.
 *
 *   node tests/visual/run.mjs                 # compare against tests/visual/baselines
 *   node tests/visual/run.mjs --update        # regenerate baselines
 *   node tests/visual/run.mjs --only=hud-live # run one scenario group
 *   node tests/visual/run.mjs --bootstrap-tools  # install tooling in temp dir
 *
 * The harness tooling (playwright-core, pixelmatch, pngjs, jpeg-js) is declared
 * in the root devDependencies; it can also be resolved from --tools or a temp
 * tooling dir (see lib/tools.mjs). Everything runs against the built client
 * (apps/server/public) through a throwaway server on a spare port with MOCK=0,
 * a temp STATE_FILE and a temp ASSETS_DIR. No CS2, OBS or Steam needed.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

import {
  DEFAULT_TOOLS_DIR,
  launchBrowser,
  loadTools,
} from './lib/tools.mjs';
import { ServerHarness, findFreePort } from './lib/server.mjs';
import { Recorder, createT, watchPage } from './lib/checks.mjs';
import { loadBaseFixtures } from './lib/fixtures.mjs';
import { SCENARIOS } from './lib/scenarios.mjs';
import { prepareOwnedDirectory } from '../../scripts/lib/safe-dir.mjs';

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_REPO_ROOT = path.resolve(HARNESS_DIR, '..', '..');
const BASELINES_DIR = path.join(HARNESS_DIR, 'baselines');
const ARTIFACTS_DIR = path.join(HARNESS_DIR, 'artifacts');

function parseArgs(argv) {
  const opts = {
    update: false,
    only: [],
    port: 31992,
    root: HARNESS_REPO_ROOT,
    tools: null,
    bootstrapTools: false,
    build: false,
    browser: 'auto',
    headed: false,
    verbose: false,
    list: false,
    help: false,
    label: null,
    maxDiff: null,
    dataDir: path.join(os.tmpdir(), 'chudhud-visual-qa'),
  };

  for (const arg of argv) {
    if (arg === '--update' || arg === '-u') opts.update = true;
    else if (arg === '--bootstrap-tools') opts.bootstrapTools = true;
    else if (arg === '--build') opts.build = true;
    else if (arg === '--headed') opts.headed = true;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg === '--list') opts.list = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--only=')) {
      opts.only.push(
        ...arg
          .slice('--only='.length)
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      );
    } else if (arg.startsWith('--port=')) opts.port = Number(arg.slice(7));
    else if (arg.startsWith('--root=')) opts.root = path.resolve(arg.slice(7));
    else if (arg.startsWith('--tools=')) opts.tools = path.resolve(arg.slice(8));
    else if (arg.startsWith('--browser=')) opts.browser = arg.slice(10);
    else if (arg.startsWith('--label=')) opts.label = arg.slice(8);
    else if (arg.startsWith('--data-dir=')) opts.dataDir = path.resolve(arg.slice(11));
    else if (arg.startsWith('--max-diff=')) opts.maxDiff = Number(arg.slice(11));
    else if (arg.startsWith('--only')) {
      // tolerate `--only xyz`? Not supported; keep strict.
      throw new Error(`Unknown option: ${arg}`);
    } else {
      throw new Error(`Unknown option: ${arg} (try --help)`);
    }
  }

  if (!Number.isFinite(opts.port) || opts.port < 1024) {
    throw new Error(`Invalid --port: ${opts.port}`);
  }
  if (opts.maxDiff !== null && !(opts.maxDiff >= 0 && opts.maxDiff <= 1)) {
    throw new Error(`Invalid --max-diff: ${opts.maxDiff}`);
  }
  return opts;
}

function printHelp() {
  console.log(`ChudHUD visual QA harness

Usage: node tests/visual/run.mjs [options]

Options:
  --update, -u          Regenerate baselines from this run (screenshots are
                        written to tests/visual/baselines/)
  --only=<ids>          Comma-separated scenario ids (see --list)
  --port=<n>            Base port for the throwaway server (default 31992;
                        the next free port is used if it is taken)
  --root=<dir>          App root to test (default: this checkout). Point it at
                        a clean export of a commit to test that commit.
  --tools=<dir>         Directory that has playwright-core/pixelmatch/pngjs/
                        jpeg-js in node_modules
  --bootstrap-tools     Install the harness tooling into
                        ${DEFAULT_TOOLS_DIR} (not package.json) if missing
  --build               Run "npm run build" in the app root before testing
  --browser=<spec>      auto (default), msedge, chrome, or an executable path
  --headed              Show the browser window (default: headless)
  --max-diff=<ratio>    Override allowed differing-pixel ratio for baselines
                        (default 0.0005 per screenshot)
  --data-dir=<dir>      Throwaway dir for state.json + generated assets; cleaned
                        only when empty/new or marked by a prior harness run
                        (default: ${path.join(os.tmpdir(), 'chudhud-visual-qa')})
  --verbose, -v         Print every check, not just failures
  --list                List scenarios and exit
  --label=<text>        Free-form label recorded in the run report
  --help, -h            Show this help

Baselines live in tests/visual/baselines (JPEG/PNG). Every capture, diff image
and report.json lands in tests/visual/artifacts (gitignored).
`);
}

function readIndexFingerprint(appRoot) {
  const publicDir = path.join(appRoot, 'apps', 'server', 'public');
  const indexFile = path.join(publicDir, 'index.html');
  if (!existsSync(indexFile)) return null;
  const html = readFileSync(indexFile, 'utf8');
  const assets = [...html.matchAll(/\/assets\/[A-Za-z0-9._-]+/g)].map((m) => m[0]);
  const stats = assets.map((asset) => {
    const file = path.join(publicDir, 'assets', path.basename(asset));
    return {
      asset,
      bytes: existsSync(file) ? statSync(file).size : null,
    };
  });
  return { indexFile, assets: stats, builtAt: statSync(indexFile).mtime.toISOString() };
}

function gitInfo(cwd) {
  try {
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const status = execFileSync('git', ['status', '--porcelain'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { head, dirty: status.trim().length > 0 };
  } catch {
    return { head: null, dirty: null };
  }
}

function decodeImage(tools, buffer, format) {
  if (format === 'jpeg') {
    const image = tools.jpeg.decode(buffer, {
      useTArray: true,
      formatAsRGBA: true,
      maxMemoryUsageInMB: 256,
    });
    return { width: image.width, height: image.height, data: image.data };
  }
  const image = tools.PNG.sync.read(buffer);
  return { width: image.width, height: image.height, data: image.data };
}

function extFor(format) {
  return format === 'jpeg' ? 'jpg' : 'png';
}

function formatForFile(file) {
  return /\.jpe?g$/i.test(file) ? 'jpeg' : 'png';
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function kb(bytes) {
  return `${(bytes / 1024).toFixed(0)} KB`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return 0;
  }

  if (opts.list) {
    for (const scenario of SCENARIOS) {
      console.log(`${scenario.id.padEnd(14)} ${scenario.title}`);
    }
    return 0;
  }

  const appRoot = opts.root;
  const built = readIndexFingerprint(appRoot);
  if (opts.build) {
    console.log(`[visual-qa] building app in ${appRoot} ...`);
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = spawnSync(`${npm} run build`, {
      cwd: appRoot,
      stdio: 'inherit',
      shell: true,
    });
    if (result.status !== 0) {
      throw new Error('Build failed; visual QA needs a successful build.');
    }
  }
  const fingerprint = readIndexFingerprint(appRoot);
  if (!fingerprint || fingerprint.assets.length === 0) {
    throw new Error(
      `Built client not found at ${path.join(appRoot, 'apps', 'server', 'public')}.\n` +
        'Run `npm.cmd run build` first (or pass --build).',
    );
  }

  const selected = opts.only.length
    ? SCENARIOS.filter((scenario) => opts.only.includes(scenario.id))
    : [...SCENARIOS];
  if (opts.only.length) {
    const known = new Set(SCENARIOS.map((scenario) => scenario.id));
    const unknown = opts.only.filter((id) => !known.has(id));
    if (unknown.length) {
      throw new Error(`Unknown scenario id(s): ${unknown.join(', ')}. Try --list.`);
    }
  }
  if (selected.length === 0) throw new Error('No scenarios selected.');

  const needsBrowser = selected.some((scenario) => scenario.browser !== false);

  const startedAt = new Date();
  const fixedPageTime = new Date(Date.now() - 30 * 24 * 3600 * 1000);

  // Fresh artifacts + throwaway data dir for a deterministic run.
  rmSync(ARTIFACTS_DIR, { recursive: true, force: true });
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  mkdirSync(BASELINES_DIR, { recursive: true });
  prepareOwnedDirectory(opts.dataDir, {
    marker: '.chudhud-visual-data',
    markerContent: 'chudhud visual QA throwaway data\n',
    protectedPaths: [appRoot, HARNESS_REPO_ROOT, os.homedir()],
  });

  let tools = null;
  let browserInfo = null;
  let browser = null;
  let server = null;

  const recorder = new Recorder();
  const report = {
    harness: 'chudhud-visual-qa',
    version: 1,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    durationMs: null,
    label: opts.label,
    target: {
      appRoot,
      head: gitInfo(appRoot).head,
      dirty: gitInfo(appRoot).dirty,
      harnessRepoHead: gitInfo(HARNESS_REPO_ROOT).head,
      builtClient: fingerprint,
    },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      browser: null,
      viewportScale: '1080p primary; 720p secondary',
      clock: 'Date.now fixed 30 days before run start; reduced motion emulated for screenshots',
    },
    options: {
      update: opts.update,
      only: opts.only,
      port: opts.port,
      maxDiff: opts.maxDiff,
      headed: opts.headed,
    },
    scenarios: selected.map((scenario) => scenario.id),
    summary: null,
    checks: recorder.checks,
    shots: recorder.shots,
    notes: recorder.notes,
    serverLogTail: [],
  };

  let exitCode = 1;
  try {
    // Optional tooling (only browser scenarios need it).
    if (needsBrowser) {
      tools = await loadTools({
        candidates: [
          opts.tools,
          process.env.CHUDHUD_VISUAL_TOOLS,
          appRoot,
          HARNESS_REPO_ROOT,
          DEFAULT_TOOLS_DIR,
        ],
        bootstrap: opts.bootstrapTools,
      });
      const launched = await launchBrowser(tools.chromium, opts.browser, {
        headless: !opts.headed,
      });
      browser = launched.browser;
      browserInfo = `${launched.label} ${launched.version}`;
      report.environment.browser = browserInfo;
      console.log(`[visual-qa] tools: ${tools.dir}`);
      console.log(`[visual-qa] browser: ${browserInfo}`);
    }

    const port = await findFreePort(opts.port);
    server = new ServerHarness({ root: appRoot, port, dataDir: opts.dataDir });
    await server.start();
    console.log(`[visual-qa] server: ${server.baseUrl} (MOCK=0, temp state + assets)`);
    console.log(
      `[visual-qa] target: ${appRoot} | client ${fingerprint.assets.map((a) => a.asset).join(', ')}`,
    );

    const fixtures = loadBaseFixtures(appRoot);

    const openPage = async (scenario, route, width = 1920, height = 1080) => {
      if (!browser) throw new Error('Browser is not available for this scenario');
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
        colorScheme: 'dark',
        locale: 'en-US',
        timezoneId: 'UTC',
      });
      await context.clock.setFixedTime(fixedPageTime);
      const page = await context.newPage();
      const diag = watchPage(page, server.baseUrl);
      const url = `${server.baseUrl}${route}`;
      await page.goto(url, { waitUntil: 'load', timeout: 25_000 });
      return {
        route,
        width,
        height,
        context,
        page,
        diag,
        async close() {
          await context.close().catch(() => {});
        },
      };
    };

    /**
     * Capture a screenshot into artifacts and (for baseline shots) compare it
     * with tests/visual/baselines or write a new baseline with --update.
     */
    const capture = async (scenario, page, spec) => {
      const {
        name,
        baseline = true,
        format = 'png',
        quality = 90,
        maxDiffRatio = opts.maxDiff ?? 0.0005,
        mask = null,
        fullPage = false,
        artifactName = null,
      } = spec;
      const ext = extFor(format);
      const artifactPath = path.join(ARTIFACTS_DIR, `${artifactName ?? name}.${ext}`);
      const screenshotOptions = {
        path: artifactPath,
        type: format,
        animations: 'disabled',
        caret: 'hide',
        fullPage,
      };
      if (format === 'jpeg') screenshotOptions.quality = quality;
      if (mask && mask.length) {
        screenshotOptions.mask = mask;
        screenshotOptions.maskColor = '#18222e';
      }

      const buffer = await page.screenshot(screenshotOptions);
      const actual = decodeImage(tools, buffer, format);
      const shot = {
        scenario,
        name,
        baseline,
        format,
        width: actual.width,
        height: actual.height,
        bytes: buffer.length,
        sha256: sha256(buffer),
        diffPixels: null,
        diffRatio: null,
        maxDiffRatio: baseline ? maxDiffRatio : null,
        status: 'artifact',
        artifact: path.relative(HARNESS_REPO_ROOT, artifactPath).replace(/\\/g, '/'),
        baselineFile: null,
        diffFile: null,
      };

      if (baseline) {
        const altExt = ext === 'png' ? 'jpg' : 'png';
        const altFile = path.join(BASELINES_DIR, `${name}.${altExt}`);
        const baselineFile = path.join(BASELINES_DIR, `${name}.${ext}`);
        shot.baselineFile = path.relative(HARNESS_REPO_ROOT, baselineFile).replace(/\\/g, '/');

        if (opts.update) {
          if (existsSync(altFile)) rmSync(altFile, { force: true });
          const existed = existsSync(baselineFile);
          writeFileSync(baselineFile, buffer);
          shot.status = existed ? 'updated' : 'created';
        } else if (!existsSync(baselineFile)) {
          shot.status = 'missing';
          shot.error = `baseline ${shot.baselineFile} is missing; run with --update`;
        } else {
          const baselineBuffer = readFileSync(baselineFile);
          const expected = decodeImage(tools, baselineBuffer, formatForFile(baselineFile));
          if (expected.width !== actual.width || expected.height !== actual.height) {
            shot.status = 'fail';
            shot.error = `dimension mismatch: baseline ${expected.width}x${expected.height}, actual ${actual.width}x${actual.height}`;
          } else {
            const diff = new tools.PNG({ width: actual.width, height: actual.height });
            const diffPixels = tools.pixelmatch(
              actual.data,
              expected.data,
              diff.data,
              actual.width,
              actual.height,
              { threshold: 0.1, includeAA: false },
            );
            const total = actual.width * actual.height;
            const ratio = diffPixels / total;
            shot.diffPixels = diffPixels;
            shot.diffRatio = ratio;
            shot.baselineBytes = baselineBuffer.length;
            if (ratio <= maxDiffRatio) {
              shot.status = 'pass';
            } else {
              shot.status = 'fail';
              const diffPath = path.join(ARTIFACTS_DIR, `${name}.diff.png`);
              writeFileSync(diffPath, tools.PNG.sync.write(diff));
              shot.diffFile = path.relative(HARNESS_REPO_ROOT, diffPath).replace(/\\/g, '/');
              shot.error = `${diffPixels} pixels differ (${(ratio * 100).toFixed(3)}% > ${(maxDiffRatio * 100).toFixed(3)}% allowed)`;
            }
          }
        }
      }

      recorder.shots.push(shot);
      return shot;
    };

    for (const scenario of selected) {
      const t = createT(scenario.id, recorder);
      const before = Date.now();
      if (opts.verbose) console.log(`\n[visual-qa] scenario ${scenario.id}: ${scenario.title}`);
      await scenario.run({
        t,
        opts,
        fixtures,
        server,
        baseUrl: server.baseUrl,
        open: (route, width, height) => openPage(scenario.id, route, width, height),
        capture: (page, spec) => capture(scenario.id, page, spec),
        resetServer: () => server.reset(),
        fixedPageTime,
        recorder,
        scenarioId: scenario.id,
        maxDiff: opts.maxDiff,
      });
      const ms = Date.now() - before;
      const scenarioChecks = recorder.checks.filter((check) => check.scenario === scenario.id);
      const failed = scenarioChecks.filter((check) => check.status === 'fail').length;
      const known = scenarioChecks.filter((check) => check.status === 'known-bug').length;
      const scenarioShots = recorder.shots.filter((shot) => shot.scenario === scenario.id);
      const failedShots = scenarioShots.filter((shot) => shot.status === 'fail' || shot.status === 'missing').length;
      console.log(
        `[visual-qa] ${scenario.id.padEnd(12)} ${failed + failedShots === 0 ? 'OK  ' : 'FAIL'} ` +
          `(${scenarioChecks.length} checks${known ? `, ${known} known bug${known === 1 ? '' : 's'}` : ''}, ` +
          `${scenarioShots.length} captures, ${(ms / 1000).toFixed(1)}s)`,
      );
    }

    exitCode = recorder.ok() ? 0 : 1;
  } catch (error) {
    console.error(`\n[visual-qa] run aborted: ${error?.stack || error}`);
    recorder.notes.push({ scenario: 'harness', text: `run aborted: ${error?.message ?? error}` });
    exitCode = 2;
  } finally {
    if (server) {
      report.serverLogTail = server.logLines.slice(-40);
      await server.stop().catch(() => {});
    }
    if (browser) await browser.close().catch(() => {});
  }

  const finishedAt = new Date();
  report.finishedAt = finishedAt.toISOString();
  report.durationMs = finishedAt.getTime() - startedAt.getTime();
  const checkSummary = recorder.checkSummary();
  const shotSummary = recorder.shotSummary();
  report.summary = {
    checks: checkSummary,
    shots: shotSummary,
    ok: recorder.ok() && exitCode === 0,
  };
  writeFileSync(
    path.join(ARTIFACTS_DIR, 'report.json'),
    JSON.stringify(report, null, 2),
  );

  // ---------------------------------------------------------------- summary
  console.log('');
  const failures = recorder.checks.filter((check) => check.status === 'fail');
  const knownBugs = recorder.checks.filter((check) => check.status === 'known-bug');
  const fixed = recorder.checks.filter((check) => check.status === 'fixed');
  if (opts.verbose) {
    for (const check of recorder.checks.filter((entry) => entry.status === 'pass')) {
      console.log(`  PASS  ${check.scenario} / ${check.name}`);
    }
  }
  for (const check of fixed) {
    console.log(`  FIXED ${check.scenario} / ${check.name} (known issue ${check.knownIssue} now passes — remove the tag)`);
  }
  for (const check of knownBugs) {
    console.log(`  KNOWN ${check.scenario} / ${check.name} [${check.knownIssue}]`);
    if (check.detail) console.log(`        ${check.detail}`);
  }
  for (const check of failures) {
    console.log(`  FAIL  ${check.scenario} / ${check.name}`);
    if (check.detail) console.log(`        ${check.detail}`);
  }

  console.log('\nScreenshots:');
  for (const shot of recorder.shots) {
    const label = shot.baseline ? 'baseline' : 'artifact';
    const detail =
      shot.status === 'pass'
        ? `diff ${shot.diffPixels}/${shot.width * shot.height} px (${(shot.diffRatio * 100).toFixed(3)}%)`
        : shot.status === 'fail' || shot.status === 'missing'
          ? shot.error
          : `${label} ${shot.baselineFile ?? shot.artifact}`;
    console.log(
      `  ${shot.status.toUpperCase().padEnd(8)} ${shot.name.padEnd(26)} ${shot.width}x${shot.height} ${kb(shot.bytes).padStart(8)}  ${detail ?? ''}`,
    );
  }

  console.log('\nNotes:');
  for (const note of recorder.notes) console.log(`  - [${note.scenario}] ${note.text}`);

  console.log(
    `\nSummary: checks ${checkSummary.pass} pass, ${checkSummary.fail} fail, ` +
      `${checkSummary['known-bug']} known bug (expected), ${checkSummary.fixed} fixed; ` +
      `shots ${shotSummary.pass} pass, ${shotSummary.fail} fail, ${shotSummary.missing} missing, ` +
      `${shotSummary.updated} updated, ${shotSummary.created} created, ${shotSummary.artifact} artifacts` +
      `${opts.update ? ' (baseline update mode)' : ''}`,
  );
  console.log(
    `Report: ${path.relative(HARNESS_REPO_ROOT, path.join(ARTIFACTS_DIR, 'report.json'))} | ` +
      `exit ${exitCode} | ${(report.durationMs / 1000).toFixed(1)}s`,
  );
  return exitCode;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error?.stack || error);
    process.exitCode = 2;
  });
