import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { gsiPayloadSchema, type HudState } from '@chudhud/shared';
import { GameStore } from './store';
import { matchOverridesSchema } from './match';
import { JsonStateRepository } from './persistence';
import { SteamAvatars } from './steam';
import {
  ObsRequestError,
  createObsClientFromEnv,
  type ObsStatus,
} from './obs';
import { AssetLibrary } from './assets';
import {
  AutoObserver,
  autoObserverConfigSchema,
  mergeAutoObserverConfig,
} from './auto-observer';
import { writeFileAtomic } from './atomic-write';
import {
  autoSceneConfigSchema,
  autoSceneEvent,
  resolveAutoScene,
  resolveSceneTarget,
  type AutoSceneConfig,
  type AutoSceneEvent,
} from './auto-scene';
import {
  GSI_CONFIG_FILENAME,
  buildGsiConfig,
  findCs2CfgCandidates,
  installGsiConfig,
} from './gsi-install';
import {
  evaluateGsiConfigAccess,
  evaluateRequest,
  isAuthorizedGsiToken,
  isLoopbackBind,
} from './guard';
import {
  Cs2Console,
  buildObserverStepCommand,
  buildSpecPlayerCommand,
  consoleConfigFromEnv,
  type ObserverStep,
} from './telnet';
import { loadTriggers, type TriggerDef } from './triggers';

const PORT = Number(process.env.PORT ?? 31982);
const HOST = process.env.HOST ?? '127.0.0.1';
const MOCK = process.env.MOCK !== '0';
const GSI_TOKEN = process.env.GSI_TOKEN;
const GSI_URI = process.env.GSI_URI ?? `http://127.0.0.1:${PORT}/gsi`;
const CONTROL_TOKEN = process.env.CONTROL_TOKEN;
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS ?? '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);
if (HOST !== '0.0.0.0' && HOST !== '::') ALLOWED_HOSTS.push(HOST);

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : fileURLToPath(new URL('../data', import.meta.url));
const stateFile = process.env.STATE_FILE ?? path.join(dataDir, 'state.json');
const triggersFile = process.env.TRIGGERS_FILE ?? path.join(dataDir, 'triggers.json');
const autoSceneFile =
  process.env.AUTO_SCENE_FILE ?? path.join(dataDir, 'auto-scene.json');
const autoObserverFile =
  process.env.AUTO_OBSERVER_FILE ?? path.join(dataDir, 'auto-observer.json');
const assetsDir = process.env.ASSETS_DIR
  ? path.resolve(process.env.ASSETS_DIR)
  : fileURLToPath(new URL('../assets', import.meta.url));
const assetsManifestFile =
  process.env.ASSETS_MANIFEST ?? path.join(assetsDir, 'manifest.json');

const store = new GameStore({
  mock: MOCK,
  repository: new JsonStateRepository(stateFile),
});
const steamAvatars = new SteamAvatars(
  path.join(dataDir, 'steam-avatars.json'),
  process.env.STEAM_API_KEY,
);
store.setSteamPhotos(steamAvatars.all());
const obs = createObsClientFromEnv();
obs?.start();
const assets = new AssetLibrary(assetsManifestFile, assetsDir);
const consoleConfig = consoleConfigFromEnv();
const cs2Console = consoleConfig
  ? new Cs2Console(consoleConfig.host, consoleConfig.port)
  : null;
const autoObserver = new AutoObserver(
  {},
  cs2Console
    ? {
        sendSpec: (playerName: string) =>
          cs2Console.send(buildSpecPlayerCommand(playerName)),
      }
    : {},
);
const app = express();

app.disable('x-powered-by');
app.set('env', 'production');

/* Security headers for every response (API, overlays, control room). */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "media-src 'self' blob: https: http:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=()',
  );
  next();
});

const loopbackOnly = isLoopbackBind(HOST);

function presentedControlToken(req: express.Request): string | undefined {
  const header = req.headers['x-control-token'];
  if (Array.isArray(header)) return header[0];
  if (typeof header === 'string') return header;
  const query = req.query.token;
  return typeof query === 'string' ? query : undefined;
}

/*
 * Unified request guard for every HTTP request: Host allowlist (blocks DNS
 * rebinding in every mode), framing/cross-site rejection, Origin checks and
 * CONTROL_TOKEN for non-loopback writes. WebSocket upgrades use the same
 * evaluator below.
 */
app.use((req, res, next) => {
  const decision = evaluateRequest({
    method: req.method,
    hostHeader: req.headers.host,
    originHeader: req.headers.origin,
    secFetchSite: req.headers['sec-fetch-site'],
    secFetchDest: req.headers['sec-fetch-dest'],
    remoteAddress: req.socket.remoteAddress,
    loopbackOnly,
    allowedHosts: ALLOWED_HOSTS,
    allowedOrigins: ALLOWED_ORIGINS,
    ...(CONTROL_TOKEN ? { controlToken: CONTROL_TOKEN } : {}),
    presentedToken: presentedControlToken(req),
    path: req.path,
  });
  if (!decision.ok) {
    res.status(decision.status ?? 403).json({
      ok: false,
      error: decision.error ?? 'Forbidden',
    });
    return;
  }
  next();
});

app.use(express.json({ limit: '2mb' }));

let wss: WebSocketServer | undefined;

function snapshot() {
  return {
    type: 'state' as const,
    state: store.getState(),
    source: store.getSource(),
    lastGsiAt: store.getLastGsiAt(),
  };
}

const MAX_BUFFERED_BYTES = 512 * 1024;

function broadcast(): void {
  if (!wss) return;
  const payload = JSON.stringify(snapshot());
  for (const client of wss.clients) {
    if (
      client.readyState === WebSocket.OPEN &&
      client.bufferedAmount < MAX_BUFFERED_BYTES
    ) {
      client.send(payload);
    }
  }
}

function broadcastRefresh(): number {
  if (!wss) return 0;
  const payload = JSON.stringify({ type: 'refresh' });
  let sent = 0;
  for (const client of wss.clients) {
    if (
      client.readyState === WebSocket.OPEN &&
      client.bufferedAmount < MAX_BUFFERED_BYTES
    ) {
      client.send(payload);
      sent += 1;
    }
  }
  return sent;
}

/* ------------------------------------------------------------------ *
 * Shared trigger / auto-scene helpers
 * ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function runTrigger(
  trigger: TriggerDef,
): Promise<Record<string, unknown>> {
  switch (trigger.action) {
    case 'refresh':
      return { refreshed: broadcastRefresh() };
    case 'assets-reload': {
      const summary = await assets.reload();
      store.setAssets(assets.getManifest());
      return { summary };
    }
    case 'scene': {
      if (!obs) {
        throw new HttpError(503, 'OBS control is disabled (OBS_WS_URL=off)');
      }
      await obs.setScene(trigger.scene ?? '');
      return { scene: trigger.scene, obs: obs.status() };
    }
    case 'item': {
      if (!obs) {
        throw new HttpError(503, 'OBS control is disabled (OBS_WS_URL=off)');
      }
      const sceneName = trigger.sceneName ?? '';
      const sourceName = trigger.sourceName ?? '';
      let enabled = trigger.enabled;
      if (enabled === undefined) {
        // Toggle semantics when no explicit state is configured.
        const items = await obs.getSceneItems(sceneName);
        const current = items.find((item) => item.sourceName === sourceName);
        if (!current) {
          throw new HttpError(
            404,
            `Scene item "${sourceName}" was not found in scene "${sceneName}"`,
          );
        }
        enabled = !current.enabled;
      }
      const item = await obs.setSceneItemEnabled(sceneName, sourceName, enabled);
      return { item, state: { on: item.enabled }, obs: obs.status() };
    }
    case 'input-refresh': {
      if (!obs) {
        throw new HttpError(503, 'OBS control is disabled (OBS_WS_URL=off)');
      }
      await obs.refreshInput(trigger.inputName ?? '');
      return { inputName: trigger.inputName, refreshed: true };
    }
    case 'observer-step': {
      if (!cs2Console) {
        throw new HttpError(
          503,
          'Observer control is disabled (CS2_CONSOLE=off)',
        );
      }
      const command = buildObserverStepCommand(trigger.direction ?? 'next');
      const output = await cs2Console.send(command);
      return { command, output };
    }
    case 'observer-focus': {
      if (!cs2Console) {
        throw new HttpError(
          503,
          'Observer control is disabled (CS2_CONSOLE=off)',
        );
      }
      const state = store.getState();
      const player = state
        ? [state.teams.a, state.teams.b]
            .flatMap((team) => team.players)
            .find((candidate) => candidate.steamId === trigger.steamId)
        : undefined;
      if (!player) throw new HttpError(404, 'Player is not in the roster');
      const command = buildSpecPlayerCommand(player.name);
      const output = await cs2Console.send(command);
      return { command, player: player.name, output };
    }
    case 'gsi-install': {
      const cfg = await buildGsiConfig(gsiInstallOptions());
      const result = await installGsiConfig(cfg);
      return { installed: result.installed, failed: result.failed };
    }
    default:
      throw new HttpError(400, 'Unsupported trigger action');
  }
}

interface AutoSceneLast {
  at: number;
  event: AutoSceneEvent;
  target: string;
  scene: string;
  preset: string | null;
}

let autoScene: AutoSceneConfig = {};
let autoSceneLastState: HudState | null = null;
let autoSceneLastSwitchAt = 0;
let autoSceneLast: AutoSceneLast | null = null;
let autoSceneWarning: string | null = null;

async function evaluateAutoScene(current: HudState): Promise<void> {
  const previous = autoSceneLastState;
  autoSceneLastState = current;

  // Never drive OBS from mock/dev data or across the mock -> GSI boundary.
  if (!previous || current.source === 'mock' || previous.source === 'mock') {
    return;
  }

  const event = autoSceneEvent(previous, current);
  if (!event) return;

  const target = resolveAutoScene(autoScene, event);
  if (!target || !obs) return;
  if (!obs.status().connected) return;

  const resolved = resolveSceneTarget(target, current.match.mapNumber);
  if (!resolved) {
    autoSceneWarning = `Unknown preset target: ${target}`;
    console.warn(`[auto-scene] ${autoSceneWarning}`);
    return;
  }
  const status = obs.status();
  if (status.scenes.length > 0 && !status.scenes.includes(resolved.scene)) {
    autoSceneWarning = `Scene "${resolved.scene}" (from ${target}) is not in OBS`;
    return;
  }
  if (Date.now() - autoSceneLastSwitchAt < (autoScene.minIntervalMs ?? 1000)) {
    return;
  }

  try {
    await obs.setScene(resolved.scene);
    autoSceneLastSwitchAt = Date.now();
    autoSceneWarning = null;
    autoSceneLast = {
      at: autoSceneLastSwitchAt,
      event,
      target,
      scene: resolved.scene,
      preset: resolved.preset,
    };
    console.log(
      `[auto-scene] ${event} -> ${resolved.scene}${
        resolved.preset ? ` (preset:${resolved.preset})` : ''
      }`,
    );
  } catch (error) {
    autoSceneWarning =
      error instanceof Error ? error.message : 'OBS scene switch failed';
    console.warn('[auto-scene] switch failed:', autoSceneWarning);
  }
}

app.post('/gsi', (req, res) => {
  if (!req.is('application/json')) {
    res.status(415).json({ ok: false, error: 'Expected application/json' });
    return;
  }
  const parsed = gsiPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid GSI payload' });
    return;
  }

  const auth = (parsed.data.auth ?? {}) as { token?: unknown };
  if (!isAuthorizedGsiToken(auth.token, GSI_TOKEN)) {
    res.status(401).json({ ok: false, error: 'Invalid GSI token' });
    return;
  }

  store.setGsi(parsed.data);
  res.json({ ok: true });
});

app.get('/api/state', (_req, res) => {
  res.json(snapshot());
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    source: store.getSource(),
    lastGsiAt: store.getLastGsiAt(),
    clients: wss?.clients.size ?? 0,
    uptime: process.uptime(),
  });
});

/* Ask every connected overlay to reload itself (after edits, assets, etc.). */
app.post('/api/refresh', (_req, res) => {
  res.json({ ok: true, refreshed: broadcastRefresh() });
});

/* ------------------------------------------------------------------ *
 * OBS production control (obs-websocket v5)
 *
 * OBS_WS_URL defaults to ws://127.0.0.1:4455; set it to "off" to disable.
 * Scenes come from OBS, so the control room always lists the real collection.
 * ------------------------------------------------------------------ */

const OFFLINE_OBS: ObsStatus = {
  configured: false,
  connected: false,
  url: 'off',
  scenes: [],
  currentScene: null,
  previewScene: null,
  studioMode: false,
  sceneItems: {},
  inputs: [],
  obsStudioVersion: null,
  obsWebSocketVersion: null,
  negotiatedRpcVersion: null,
  error: null,
  errorCode: null,
};

function obsErrorResponse(error: unknown): {
  status: number;
  body: Record<string, unknown>;
} {
  const status = obs?.status() ?? OFFLINE_OBS;
  if (error instanceof ObsRequestError) {
    const http =
      error.code === 600
        ? 404
        : error.code >= 500 && error.code <= 506
          ? 409
          : error.code === 207
            ? 503
            : error.code === 204
              ? 501
              : 502;
    return {
      status: http,
      body: {
        ok: false,
        error: error.message,
        obsCode: error.code,
        ...(error.code === 207 ? { retry: true } : {}),
        obs: status,
      },
    };
  }
  return {
    status: 503,
    body: {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not reach OBS',
      obs: status,
    },
  };
}

const autoSceneStatus = () => ({
  config: autoScene,
  lastAutoScene: autoSceneLast,
  warning: autoSceneWarning,
});

app.get('/api/production', (_req, res) => {
  res.json({
    ok: true,
    obs: obs ? obs.status() : OFFLINE_OBS,
    autoScene: autoSceneStatus(),
  });
});

app.post('/api/production/scene', async (req, res) => {
  const scene =
    typeof req.body?.scene === 'string' ? req.body.scene.trim() : '';

  if (!obs) {
    res.status(503).json({
      ok: false,
      error: 'OBS control is disabled (OBS_WS_URL=off)',
      obs: OFFLINE_OBS,
    });
    return;
  }

  if (!scene) {
    res.status(400).json({ ok: false, error: 'scene is required' });
    return;
  }

  try {
    await obs.setScene(scene);
    res.json({ ok: true, obs: obs.status() });
  } catch (error) {
    const mapped = obsErrorResponse(error);
    res.status(mapped.status).json(mapped.body);
  }
});

app.get('/api/production/scene-items', async (req, res) => {
  if (!obs) {
    res.status(503).json({
      ok: false,
      error: 'OBS control is disabled (OBS_WS_URL=off)',
      obs: OFFLINE_OBS,
    });
    return;
  }
  const scene = typeof req.query.scene === 'string' ? req.query.scene.trim() : '';
  if (!scene) {
    res.status(400).json({ ok: false, error: 'scene query parameter is required' });
    return;
  }
  try {
    const sceneItems = await obs.getSceneItems(scene);
    res.json({ ok: true, scene, sceneItems, obs: obs.status() });
  } catch (error) {
    const mapped = obsErrorResponse(error);
    res.status(mapped.status).json(mapped.body);
  }
});

app.post('/api/production/item', async (req, res) => {
  if (!obs) {
    res.status(503).json({
      ok: false,
      error: 'OBS control is disabled (OBS_WS_URL=off)',
      obs: OFFLINE_OBS,
    });
    return;
  }
  const sceneName =
    typeof req.body?.sceneName === 'string' ? req.body.sceneName.trim() : '';
  const sourceName =
    typeof req.body?.sourceName === 'string' ? req.body.sourceName.trim() : '';
  const enabled = req.body?.enabled;
  if (!sceneName || !sourceName || typeof enabled !== 'boolean') {
    res.status(400).json({
      ok: false,
      error: 'sceneName, sourceName (strings) and enabled (boolean) are required',
    });
    return;
  }
  try {
    const item = await obs.setSceneItemEnabled(sceneName, sourceName, enabled);
    res.json({ ok: true, item, obs: obs.status() });
  } catch (error) {
    const mapped = obsErrorResponse(error);
    res.status(mapped.status).json(mapped.body);
  }
});

app.post('/api/production/input/refresh', async (req, res) => {
  if (!obs) {
    res.status(503).json({
      ok: false,
      error: 'OBS control is disabled (OBS_WS_URL=off)',
      obs: OFFLINE_OBS,
    });
    return;
  }
  const inputName =
    typeof req.body?.inputName === 'string' ? req.body.inputName.trim() : '';
  if (!inputName) {
    res.status(400).json({ ok: false, error: 'inputName is required' });
    return;
  }
  try {
    await obs.refreshInput(inputName);
    res.json({ ok: true, inputName, obs: obs.status() });
  } catch (error) {
    const mapped = obsErrorResponse(error);
    res.status(mapped.status).json(mapped.body);
  }
});

/* ------------------------------------------------------------------ *
 * Local assets manifest
 *
 * Photos/logos/cams can be files under apps/server/assets. The manifest is
 * re-read on demand, so an operator can drop in assets mid-event.
 * ------------------------------------------------------------------ */

app.get('/api/assets', (_req, res) => {
  res.json({
    ok: true,
    manifestFile: assets.getManifestFile(),
    assetsDir: assets.getAssetsDir(),
    summary: assets.summary(),
    manifest: assets.getManifest(),
  });
});

app.post('/api/assets/reload', async (_req, res) => {
  try {
    const summary = await assets.reload();
    store.setAssets(assets.getManifest());
    res.json({
      ok: true,
      summary,
      manifestFile: assets.getManifestFile(),
      assetsDir: assets.getAssetsDir(),
      manifest: assets.getManifest(),
    });
  } catch (error) {
    res.status(400).json({
      ok: false,
      error:
        error instanceof Error ? error.message : 'Could not reload assets',
    });
  }
});

/* ------------------------------------------------------------------ *
 * Observer control (CS2 netcon)
 *
 * The game must be launched with `-netconport 2020` (or CS2_CONSOLE_PORT).
 * We only expose focus/step so the HUD can never send arbitrary commands.
 * ------------------------------------------------------------------ */

const OBSERVER_STATUS = {
  configured: false,
  host: null as string | null,
  port: null as number | null,
};

app.get('/api/observer', (_req, res) => {
  res.json({
    ok: true,
    observer: consoleConfig
      ? {
          configured: true,
          host: consoleConfig.host,
          port: consoleConfig.port,
          launch: `-netconport ${consoleConfig.port}`,
        }
      : OBSERVER_STATUS,
  });
});

app.post('/api/observer/focus', async (req, res) => {
  if (!cs2Console) {
    res.status(503).json({
      ok: false,
      error: 'Observer control is disabled (CS2_CONSOLE=off)',
    });
    return;
  }

  const steamId =
    typeof req.body?.steamId === 'string' ? req.body.steamId.trim() : '';
  const state = store.getState();
  const player = state
    ? [state.teams.a, state.teams.b]
        .flatMap((team) => team.players)
        .find((candidate) => candidate.steamId === steamId)
    : undefined;

  if (!player) {
    res.status(404).json({ ok: false, error: 'Player is not in the roster' });
    return;
  }

  try {
    const command = buildSpecPlayerCommand(player.name);
    const output = await cs2Console.send(command);
    res.json({ ok: true, command, player: player.name, output });
  } catch (error) {
    res.status(503).json({
      ok: false,
      command: buildSpecPlayerCommand(player.name),
      error:
        error instanceof Error ? error.message : 'Could not reach CS2 netcon',
    });
  }
});

app.post('/api/observer/step', async (req, res) => {
  if (!cs2Console) {
    res.status(503).json({
      ok: false,
      error: 'Observer control is disabled (CS2_CONSOLE=off)',
    });
    return;
  }

  const direction = req.body?.direction as ObserverStep | undefined;
  if (direction !== 'next' && direction !== 'prev') {
    res.status(400).json({ ok: false, error: 'direction must be next or prev' });
    return;
  }

  try {
    const command = buildObserverStepCommand(direction);
    const output = await cs2Console.send(command);
    res.json({ ok: true, command, output });
  } catch (error) {
    res.status(503).json({
      ok: false,
      command: buildObserverStepCommand(direction),
      error:
        error instanceof Error ? error.message : 'Could not reach CS2 netcon',
    });
  }
});

/* ------------------------------------------------------------------ *
 * Heuristic auto-observer (default off / suggest-only)
 * ------------------------------------------------------------------ */

app.get('/api/observer/auto', (_req, res) => {
  res.json({
    ok: true,
    file: autoObserverFile,
    status: autoObserver.snapshot(),
  });
});

app.put('/api/observer/auto', async (req, res) => {
  const parsed = autoObserverConfigSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      ok: false,
      error: 'Invalid auto-observer config',
      issues: parsed.error.issues,
    });
    return;
  }

  const previous = autoObserver.getConfig();
  const next = mergeAutoObserverConfig(previous, parsed.data);
  try {
    await writeFileAtomic(
      autoObserverFile,
      JSON.stringify(next, null, 2),
    );
  } catch (error) {
    res.status(500).json({
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'Could not save auto-observer config',
      config: autoObserver.getConfig(),
      status: autoObserver.snapshot(),
    });
    return;
  }

  const settings = autoObserver.setConfig(next);
  res.json({
    ok: true,
    file: autoObserverFile,
    config: settings,
    status: autoObserver.snapshot(),
  });
});

app.post('/api/observer/auto/accept', async (_req, res) => {
  const result = await autoObserver.acceptSuggestion();
  const status = result.ok ? 200 : (result.status ?? 500);
  res.status(status).json({
    ...result,
    ok: result.ok,
    snapshot: autoObserver.snapshot(),
  });
});

/* ------------------------------------------------------------------ *
 * GSI config helper
 *
 * Locates the CS2 `game/csgo/cfg` directory through Steam's library index
 * and installs the generated config (active port + optional GSI_TOKEN) so
 * operators do not have to copy the cfg by hand.
 * ------------------------------------------------------------------ */

function gsiInstallOptions() {
  return {
    uri: GSI_URI,
    ...(GSI_TOKEN ? { token: GSI_TOKEN } : {}),
  };
}

app.get('/api/gsi/config', async (req, res) => {
  const presentedToken = presentedControlToken(req);
  const access = evaluateGsiConfigAccess({
    remoteAddress: req.socket.remoteAddress,
    gsiTokenConfigured: Boolean(GSI_TOKEN),
    ...(CONTROL_TOKEN ? { controlToken: CONTROL_TOKEN } : {}),
    ...(presentedToken !== undefined ? { presentedToken } : {}),
  });
  if (!access.ok) {
    res.status(access.status ?? 403).json({
      ok: false,
      error: access.error ?? 'Forbidden',
    });
    return;
  }

  try {
    const cfg = await buildGsiConfig(gsiInstallOptions());
    res.json({
      ok: true,
      filename: GSI_CONFIG_FILENAME,
      uri: GSI_URI,
      tokenRequired: Boolean(GSI_TOKEN),
      cfg,
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error:
        error instanceof Error ? error.message : 'Could not build GSI config',
    });
  }
});

app.get('/api/gsi/install', async (_req, res) => {
  try {
    const candidates = await findCs2CfgCandidates();
    res.json({
      ok: true,
      filename: GSI_CONFIG_FILENAME,
      uri: GSI_URI,
      tokenRequired: Boolean(GSI_TOKEN),
      candidates,
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'Could not locate a CS2 install',
    });
  }
});

app.post('/api/gsi/install', async (req, res) => {
  const rawDir = req.body?.cfgDir;
  if (rawDir !== undefined && typeof rawDir !== 'string') {
    res.status(400).json({ ok: false, error: 'cfgDir must be a string' });
    return;
  }
  const cfgDir = typeof rawDir === 'string' ? rawDir.trim() : undefined;
  if (rawDir !== undefined && !cfgDir) {
    res.status(400).json({ ok: false, error: 'cfgDir must not be empty' });
    return;
  }
  if (cfgDir && cfgDir.length > 1000) {
    res.status(400).json({ ok: false, error: 'cfgDir is too long' });
    return;
  }

  try {
    const cfg = await buildGsiConfig(gsiInstallOptions());
    const result = await installGsiConfig(cfg, cfgDir ? { cfgDir } : {});
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({
      ok: false,
      error:
        error instanceof Error ? error.message : 'Could not install GSI config',
    });
  }
});

/* ------------------------------------------------------------------ *
 * Keyed HTTP triggers (Stream Deck / Companion / macros)
 * ------------------------------------------------------------------ */

app.get('/api/triggers', async (_req, res) => {
  try {
    const triggers = await loadTriggers(triggersFile);
    res.json({ ok: true, file: triggersFile, triggers });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not load triggers',
    });
  }
});

app.post('/api/trigger/:id', async (req, res) => {
  try {
    const triggers = await loadTriggers(triggersFile);
    const trigger = triggers.find((entry) => entry.id === req.params.id);
    if (!trigger) {
      res
        .status(404)
        .json({ ok: false, error: `Unknown trigger: ${req.params.id}` });
      return;
    }
    const result = await runTrigger(trigger);
    res.json({
      ok: true,
      id: trigger.id,
      action: trigger.action,
      label: trigger.label,
      ...result,
    });
  } catch (error) {
    if (error instanceof ObsRequestError) {
      const mapped = obsErrorResponse(error);
      res.status(mapped.status).json({
        ...mapped.body,
        id: req.params.id,
      });
      return;
    }
    const status = error instanceof HttpError ? error.status : 500;
    res.status(status).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Trigger failed',
    });
  }
});

/* ------------------------------------------------------------------ *
 * Auto OBS scene switching
 * ------------------------------------------------------------------ */

app.get('/api/production/auto-scene', (_req, res) => {
  res.json({
    ok: true,
    file: autoSceneFile,
    config: autoScene,
    lastAutoScene: autoSceneLast,
    warning: autoSceneWarning,
  });
});

app.put('/api/production/auto-scene', async (req, res) => {
  const parsed = autoSceneConfigSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      ok: false,
      error: 'Invalid auto-scene config',
      issues: parsed.error.issues,
    });
    return;
  }

  try {
    await writeFileAtomic(
      autoSceneFile,
      JSON.stringify(parsed.data, null, 2),
    );
    autoScene = parsed.data;
    res.json({
      ok: true,
      file: autoSceneFile,
      config: autoScene,
      lastAutoScene: autoSceneLast,
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'Could not save auto-scene config',
      config: autoScene,
    });
  }
});

app.delete('/api/production/auto-scene', async (_req, res) => {
  try {
    await writeFileAtomic(autoSceneFile, JSON.stringify({}, null, 2));
    autoScene = {};
    res.json({ ok: true, file: autoSceneFile, config: autoScene });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'Could not clear auto-scene config',
      config: autoScene,
    });
  }
});

/* ------------------------------------------------------------------ *
 * Match control plane
 *
 * PUT replaces the overrides, PATCH merges into them, DELETE clears them.
 * Empty overrides mean "render whatever GSI says".
 * ------------------------------------------------------------------ */

app.get('/api/match', (_req, res) => {
  res.json({ ok: true, match: store.getMatch() });
});

app.put('/api/match', (req, res) => {
  const parsed = matchOverridesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      ok: false,
      error: 'Invalid match overrides',
      issues: parsed.error.issues,
    });
    return;
  }
  store.setMatch(parsed.data);
  res.json({ ok: true, match: store.getMatch() });
});

app.patch('/api/match', (req, res) => {
  const parsed = matchOverridesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      ok: false,
      error: 'Invalid match overrides',
      issues: parsed.error.issues,
    });
    return;
  }
  store.patchMatch(parsed.data);
  res.json({ ok: true, match: store.getMatch() });
});

app.delete('/api/match', (_req, res) => {
  store.setMatch({});
  res.json({ ok: true, match: store.getMatch() });
});

app.post('/api/match/reset-live', (_req, res) => {
  store.resetLiveState();
  res.json({
    ok: true,
    match: store.getMatch(),
    source: store.getSource(),
    state: store.getState(),
  });
});

/* ------------------------------------------------------------------ *
 * Player photos
 *
 * Manual photos come from `players[steamId].photo` in /api/match.
 * Steam avatars are cached and refreshed on demand, never per packet.
 * ------------------------------------------------------------------ */

app.get('/api/photos/steam', (_req, res) => {
  res.json({
    ok: true,
    hasApiKey: Boolean(process.env.STEAM_API_KEY),
    cached: Object.keys(steamAvatars.all()).length,
  });
});

app.post('/api/photos/steam', async (_req, res) => {
  const state = store.getState();
  const steamIds = state
    ? [state.teams.a, state.teams.b].flatMap((team) =>
        team.players.map((player) => player.steamId),
      )
    : [];

  try {
    const result = await steamAvatars.refresh(steamIds);
    store.setSteamPhotos(steamAvatars.all());
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(502).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Steam request failed',
    });
  }
});

/* Unknown API routes/methods get JSON 404s instead of the SPA fallback. */
app.all('/api/*', (_req, res) => {
  res.status(404).json({ ok: false, error: 'Not found' });
});

/* ------------------------------------------------------------------ *
 * Overlay build (production) and SPA fallback
 * ------------------------------------------------------------------ */

const publicDir = fileURLToPath(new URL('../public', import.meta.url));

/* mime@1.6 (via express 4) predates AVIF; serve it explicitly so `nosniff` allows <img> to draw it. */
const ASSET_CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
};

/* User-provided assets are never allowed to run as documents/scripts. */
app.use('/assets', (req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const contentType = ASSET_CONTENT_TYPES[path.extname(req.path).toLowerCase()];
  if (contentType) res.setHeader('Content-Type', contentType);
  next();
});
app.use('/assets', express.static(assetsDir, { index: false }));
app.use(express.static(publicDir));

app.get('*', (req, res) => {
  if (
    req.path.startsWith('/api') ||
    req.path.startsWith('/assets') ||
    req.path === '/gsi' ||
    req.path === '/ws'
  ) {
    res.status(404).json({ ok: false, error: 'Not found' });
    return;
  }

  res.sendFile(path.join(publicDir, 'index.html'), (error) => {
    if (error && !res.headersSent) {
      res
        .status(404)
        .type('text/plain')
        .send(
          'Overlay build not found. Run `npm run build` first, or use the Vite dev server at http://localhost:5173/hud.',
        );
    }
  });
});

/* JSON error handler: never leak stack traces or filesystem paths. */
app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (res.headersSent) {
      _next(error);
      return;
    }
    const err = error as {
      status?: number;
      statusCode?: number;
      type?: string;
      message?: string;
    };
    const rawStatus =
      typeof err?.status === 'number' ? err.status : err?.statusCode;
    const status =
      rawStatus && rawStatus >= 400 && rawStatus < 500 ? rawStatus : 500;
    const message =
      status === 413 || err?.type === 'entity.too.large'
        ? 'Request body too large'
        : status === 400
          ? 'Invalid JSON body'
          : status === 415
            ? 'Unsupported content type'
            : 'Internal server error';
    if (status >= 500) {
      console.error('[chudhud] request failed:', err?.message ?? err);
    }
    res.status(status).json({ ok: false, error: message });
  },
);

/* ------------------------------------------------------------------ *
 * HTTP + WebSocket
 *
 * Upgrades bypass Express middleware, so the /ws upgrade is guarded
 * explicitly with the same evaluator as HTTP requests. Frames are capped at
 * 16 KiB (the hub is read-only) and a ping/pong heartbeat drops dead peers.
 * ------------------------------------------------------------------ */

const server = http.createServer(app);
const MAX_WS_CLIENTS = 64;
wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
const aliveClients = new WeakSet<WebSocket>();

server.on('upgrade', (req, socket, head) => {
  const reject = (status: number, reason: string) => {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };

  let pathname: string;
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    reject(400, 'Bad Request');
    return;
  }
  if (pathname !== '/ws') {
    reject(404, 'Not Found');
    return;
  }

  const decision = evaluateRequest({
    method: 'GET',
    hostHeader: req.headers.host,
    originHeader: req.headers.origin,
    secFetchSite: req.headers['sec-fetch-site'],
    secFetchDest: req.headers['sec-fetch-dest'],
    remoteAddress: req.socket.remoteAddress,
    loopbackOnly,
    allowedHosts: ALLOWED_HOSTS,
    allowedOrigins: ALLOWED_ORIGINS,
  });
  if (!decision.ok) {
    const status = decision.status ?? 403;
    reject(status, status === 401 ? 'Unauthorized' : 'Forbidden');
    return;
  }

  if ((wss?.clients.size ?? 0) >= MAX_WS_CLIENTS) {
    reject(503, 'Service Unavailable');
    return;
  }

  wss!.handleUpgrade(req, socket, head, (ws) => {
    wss!.emit('connection', ws, req);
  });
});

wss.on('connection', (socket) => {
  aliveClients.add(socket);
  socket.on('pong', () => aliveClients.add(socket));
  socket.on('error', () => socket.terminate());
  socket.on('message', () => {
    // Read-only hub: ignore any client frames.
  });
  socket.send(JSON.stringify(snapshot()));
});

const heartbeatTimer = setInterval(() => {
  if (!wss) return;
  for (const client of wss.clients) {
    if (!aliveClients.has(client)) {
      client.terminate();
      continue;
    }
    aliveClients.delete(client);
    try {
      client.ping();
    } catch {
      client.terminate();
    }
  }
}, 30_000);
heartbeatTimer.unref?.();

store.on('state', broadcast);
store.on('state', (state: HudState) => {
  void evaluateAutoScene(state);
  void autoObserver.update(state);
});
store.on('source', (source: string) => {
  console.log(`[chudhud] source changed to ${source}`);
});

/* ------------------------------------------------------------------ *
 * GSI diagnostics + optional fixture capture
 * ------------------------------------------------------------------ */

let lastCaptureAt = 0;
let lastPacketSummary = '';

store.on('gsi', (raw: Record<string, any>) => {
  const mapName = raw?.map?.name ?? 'unknown';
  const phase =
    raw?.phase_countdowns?.phase ?? raw?.round?.phase ?? 'unknown';
  const playerCount = Object.keys(raw?.allplayers ?? {}).length;
  const summary = `${mapName}|${phase}|${playerCount}`;

  // Packets arrive continuously; log transitions, not every frame.
  if (summary !== lastPacketSummary) {
    lastPacketSummary = summary;
    console.log(`[gsi] ${mapName} phase=${phase} players=${playerCount}`);
  }

  if (process.env.CAPTURE_GSI === '1' && Date.now() - lastCaptureAt > 2000) {
    lastCaptureAt = Date.now();
    void mkdir(dataDir, { recursive: true })
      .then(() =>
        writeFile(
          path.join(dataDir, 'last-gsi.json'),
          JSON.stringify(raw, null, 2),
        ),
      )
      .catch((error) => console.warn('[gsi] capture failed:', error));
  }
});

/* ------------------------------------------------------------------ *
 * Lifecycle
 * ------------------------------------------------------------------ */

server.listen(PORT, HOST, () => {
  const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log('');
  console.log('  ChudHUD (CS2 HUD)');
  console.log(`  Server:  http://${displayHost}:${PORT}`);
  console.log(`  HUD:     http://${displayHost}:${PORT}/hud`);
  console.log(`  Control: http://${displayHost}:${PORT}/control`);
  console.log(`  Mock:    ${MOCK ? 'on until the first GSI packet' : 'off'}`);
  console.log(
    `  GSI auth: ${GSI_TOKEN ? 'token required (GSI_TOKEN)' : 'off (no GSI_TOKEN)'}`,
  );
  console.log(
    `  Control token: ${
      CONTROL_TOKEN
        ? 'required for non-loopback writes (CONTROL_TOKEN)'
        : 'off (loopback trusted)'
    }`,
  );
  console.log(
    `  OBS:     ${
      obs
        ? `${process.env.OBS_WS_URL ?? 'ws://127.0.0.1:4455'} (scene control)`
        : 'off (OBS_WS_URL=off)'
    }`,
  );
  console.log(
    `  Observer: ${
      consoleConfig
        ? `${consoleConfig.host}:${consoleConfig.port} (launch CS2 with -netconport ${consoleConfig.port})`
        : 'off (CS2_CONSOLE=off)'
    }`,
  );
  console.log('');
  console.log('  Dev overlay: http://localhost:5173/hud?bg=1');
  console.log('  GSI config:  copy gamestate_integration_chudhud.cfg into CS2');
  console.log('');
});

function shutdown(): void {
  console.log('\n[chudhud] shutting down');
  clearInterval(heartbeatTimer);
  obs?.stop();
  store.flush();
  for (const client of wss?.clients ?? []) client.terminate();
  wss?.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

void assets
  .reload()
  .then((summary) => {
    store.setAssets(assets.getManifest());
    console.log(
      `[assets] ${summary.teams} team(s), ${summary.players} player(s) from ${assets.getManifestFile()}`,
    );
  })
  .catch((error) => {
    console.warn(
      '[assets] could not load manifest:',
      error instanceof Error ? error.message : error,
    );
  });

void readFile(autoSceneFile, 'utf8')
  .then((text) => {
    const parsed = autoSceneConfigSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      console.warn(`[auto-scene] ignoring invalid config: ${autoSceneFile}`);
      return;
    }
    autoScene = parsed.data;
    console.log(`[auto-scene] loaded ${autoSceneFile}`);
  })
  .catch((error) => {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn(
        '[auto-scene] could not load config:',
        error instanceof Error ? error.message : error,
      );
    }
  });

void readFile(autoObserverFile, 'utf8')
  .then((text) => {
    const parsed = autoObserverConfigSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      console.warn(
        `[auto-observer] ignoring invalid config: ${autoObserverFile}`,
      );
      return;
    }
    const settings = autoObserver.setConfig(parsed.data);
    console.log(
      `[auto-observer] loaded ${autoObserverFile} (enabled=${settings.enabled}, mode=${settings.mode})`,
    );
  })
  .catch((error) => {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn(
        '[auto-observer] could not load config:',
        error instanceof Error ? error.message : error,
      );
    }
  });
