/*
 * Lifecycle + HTTP helpers for a throwaway ChudHUD server used by the visual
 * QA harness. Every run gets its own port, state file and assets directory so
 * the real `apps/server/data` and `apps/server/assets` are never touched.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, host);
  });
}

export async function findFreePort(startPort) {
  for (let port = startPort; port < startPort + 40; port += 1) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free port found in ${startPort}..${startPort + 39}`);
}

export class ServerHarness {
  /**
   * @param {object} options
   * @param {string} options.root     app root (with apps/server/src/index.ts)
   * @param {number} options.port
   * @param {string} options.dataDir  throwaway dir for state.json + assets/
   */
  constructor({ root, port, dataDir }) {
    this.root = root;
    this.port = port;
    this.dataDir = dataDir;
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.stateFile = path.join(dataDir, 'state.json');
    this.assetsDir = path.join(dataDir, 'assets');
    this.manifestFile = path.join(this.assetsDir, 'manifest.json');
    this.child = null;
    this.logLines = [];
    this.serverDir = path.join(root, 'apps', 'server');
  }

  logTail(count = 25) {
    return this.logLines.slice(-count).join('\n');
  }

  logContains(pattern) {
    return this.logLines.some((line) => line.includes(pattern));
  }

  async start() {
    if (this.child) throw new Error('Server is already running');
    mkdirSync(this.assetsDir, { recursive: true });

    const env = { ...process.env };
    // Never inherit operator secrets / switches from the parent shell.
    delete env.STEAM_API_KEY;
    delete env.CAPTURE_GSI;
    Object.assign(env, {
      PORT: String(this.port),
      HOST: '127.0.0.1',
      MOCK: '0',
      STATE_FILE: this.stateFile,
      ASSETS_DIR: this.assetsDir,
      ASSETS_MANIFEST: this.manifestFile,
      OBS_WS_URL: 'off',
      CS2_CONSOLE: 'off',
    });

    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'src/index.ts'],
      {
        cwd: this.serverDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.child = child;

    const capture = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) this.logLines.push(line);
      }
      if (this.logLines.length > 400) {
        this.logLines.splice(0, this.logLines.length - 400);
      }
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);

    let exited = null;
    child.once('exit', (code, signal) => {
      exited = { code, signal };
      if (this.child === child) this.child = null;
    });

    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error(
          `ChudHUD server exited during startup (code ${exited.code}, signal ${exited.signal}).\n${this.logTail(40)}`,
        );
      }
      try {
        const response = await fetch(`${this.baseUrl}/api/health`, {
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok) {
          return await response.json();
        }
      } catch {
        // not listening yet
      }
      await sleep(150);
    }
    await this.stop();
    throw new Error(
      `Timed out waiting for ${this.baseUrl}/api/health.\n${this.logTail(40)}`,
    );
  }

  async stop() {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;

    const done = new Promise((resolve) => child.once('exit', resolve));
    try {
      child.kill('SIGTERM');
    } catch {
      // already gone
    }
    const timeout = sleep(2500).then(() => 'timeout');
    if ((await Promise.race([done, timeout])) === 'timeout') {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
      await Promise.race([done, sleep(1000)]);
    }
    // Give the socket a moment to close so the next start can bind again.
    for (let i = 0; i < 20; i += 1) {
      try {
        await fetch(`${this.baseUrl}/api/health`, {
          signal: AbortSignal.timeout(250),
        });
      } catch {
        break;
      }
      await sleep(100);
    }
  }

  /** Stop the server and wipe throwaway state + assets, then boot clean. */
  async reset() {
    await this.stop();
    rmSync(this.stateFile, { force: true });
    rmSync(this.assetsDir, { recursive: true, force: true });
    mkdirSync(this.assetsDir, { recursive: true });
    return this.start();
  }

  async request(method, urlPath, body) {
    const init = { method, signal: AbortSignal.timeout(15_000), headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`${this.baseUrl}${urlPath}`, init);
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // non-JSON response
    }
    return { status: response.status, ok: response.ok, json, text };
  }

  async getJson(urlPath) {
    const result = await this.request('GET', urlPath);
    if (!result.ok) {
      throw new Error(`GET ${urlPath} -> ${result.status}: ${result.text.slice(0, 300)}`);
    }
    return result.json;
  }

  async health() {
    return this.getJson('/api/health');
  }

  async snapshot() {
    return this.getJson('/api/state');
  }

  async state() {
    return (await this.snapshot()).state;
  }

  async postGsi(payload) {
    const result = await this.request('POST', '/gsi', payload);
    if (!result.ok) {
      throw new Error(
        `POST /gsi -> ${result.status}: ${result.text.slice(0, 300)}`,
      );
    }
    return result.json;
  }

  async putMatch(overrides) {
    const result = await this.request('PUT', '/api/match', overrides);
    if (!result.ok) {
      throw new Error(
        `PUT /api/match -> ${result.status}: ${result.text.slice(0, 300)}`,
      );
    }
    return result.json;
  }

  async patchMatch(overrides) {
    const result = await this.request('PATCH', '/api/match', overrides);
    if (!result.ok) {
      throw new Error(
        `PATCH /api/match -> ${result.status}: ${result.text.slice(0, 300)}`,
      );
    }
    return result.json;
  }

  async deleteMatch() {
    const result = await this.request('DELETE', '/api/match');
    if (!result.ok) {
      throw new Error(`DELETE /api/match -> ${result.status}`);
    }
    return result.json;
  }

  async reloadAssets() {
    const result = await this.request('POST', '/api/assets/reload');
    if (!result.ok) {
      throw new Error(
        `POST /api/assets/reload -> ${result.status}: ${result.text.slice(0, 300)}`,
      );
    }
    return result.json;
  }

  /**
   * Write generated asset files + manifest.json into the temp assets dir and
   * tell the running server to reload them.
   */
  async writeAssets({ manifest, files }) {
    rmSync(this.assetsDir, { recursive: true, force: true });
    mkdirSync(this.assetsDir, { recursive: true });
    for (const [relativePath, bytes] of Object.entries(files ?? {})) {
      const target = path.join(this.assetsDir, ...relativePath.split('/'));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    writeFileSync(this.manifestFile, JSON.stringify(manifest, null, 2));
    return this.reloadAssets();
  }

  /** Read a served asset (sanity check that /assets is wired to the temp dir). */
  async fetchAsset(relativePath) {
    const response = await fetch(
      `${this.baseUrl}/assets/${relativePath.replace(/^\/+/, '')}`,
      { signal: AbortSignal.timeout(5000) },
    );
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
  }

  /** Snapshot of asset files currently on disk (diagnostics only). */
  listDataDir() {
    if (!existsSync(this.dataDir)) return [];
    return readdirSync(this.dataDir);
  }
}
