import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { gsiPayloadSchema } from '@chudhud/shared';
import { GameStore } from './store';
import { matchOverridesSchema } from './match';
import { JsonStateRepository } from './persistence';
import { SteamAvatars } from './steam';
import { createObsClientFromEnv } from './obs';
import { AssetLibrary } from './assets';
import {
  GSI_CONFIG_FILENAME,
  buildGsiConfig,
  findCs2CfgCandidates,
  installGsiConfig,
} from './gsi-install';
import {
  isAllowedLocalRequest,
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

const PORT = Number(process.env.PORT ?? 31982);
const HOST = process.env.HOST ?? '127.0.0.1';
const MOCK = process.env.MOCK !== '0';
const GSI_TOKEN = process.env.GSI_TOKEN;
const GSI_URI = process.env.GSI_URI ?? `http://127.0.0.1:${PORT}/gsi`;

const dataDir = fileURLToPath(new URL('../data', import.meta.url));
const stateFile = process.env.STATE_FILE ?? path.join(dataDir, 'state.json');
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
const app = express();

app.disable('x-powered-by');

/*
 * Local-only default: reject requests whose Host/Origin is not loopback so a
 * malicious web page cannot reach the control plane via DNS rebinding. LAN
 * mode (HOST=0.0.0.0) deliberately skips this check.
 */
const loopbackOnly = isLoopbackBind(HOST);
app.use((req, res, next) => {
  if (
    loopbackOnly &&
    !isAllowedLocalRequest(req.headers.host, req.headers.origin)
  ) {
    res.status(403).json({ ok: false, error: 'Loopback host required' });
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

function broadcast(): void {
  if (!wss) return;
  const payload = JSON.stringify(snapshot());
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}

function broadcastRefresh(): number {
  if (!wss) return 0;
  const payload = JSON.stringify({ type: 'refresh' });
  let sent = 0;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
      sent += 1;
    }
  }
  return sent;
}

app.post('/gsi', (req, res) => {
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

const OFFLINE_OBS = {
  configured: false,
  connected: false,
  url: 'off',
  scenes: [] as string[],
  currentScene: null as string | null,
  error: null as string | null,
};

app.get('/api/production', (_req, res) => {
  res.json({ ok: true, obs: obs ? obs.status() : OFFLINE_OBS });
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
    res.status(503).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Scene switch failed',
      obs: obs.status(),
    });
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

app.get('/api/config', (_req, res) => {
  res.json({
    theme: 'broadcast-dark',
    identity: {
      photos: false,
      logos: false,
      flags: false,
      realNames: false,
    },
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

app.get('/api/gsi/config', async (_req, res) => {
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

/* ------------------------------------------------------------------ *
 * HTTP + WebSocket
 * ------------------------------------------------------------------ */

const server = http.createServer(app);
wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (socket) => {
  socket.send(JSON.stringify(snapshot()));
});

store.on('state', broadcast);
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
