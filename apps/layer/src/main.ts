import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  screen,
  shell,
} from 'electron';

/*
 * Local HUD windows, no OBS required.
 *
 * `--control` opens the operator page in a normal window. The default mode is
 * a frameless, transparent, click-through window pinned above everything, so
 * the overlay can sit directly on top of CS2.
 *
 * CS2 must run in Windowed or Fullscreen Windowed mode: exclusive fullscreen
 * bypasses the desktop compositor, so no external overlay can draw over it.
 */

const DEFAULT_SERVER = 'http://127.0.0.1:31982';
const mode: 'layer' | 'control' = hasFlag('control') ? 'control' : 'layer';

function flagValue(name: string): string | undefined {
  const inline = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0) return process.argv[index + 1];
  return undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

if (mode === 'control') {
  // Separate userData so the control window and the layer can run together
  // despite Electron's single-instance lock.
  app.setName('chudhud-control');
  app.setPath('userData', path.join(app.getPath('appData'), 'chudhud-control'));
} else {
  app.setName('chudhud-layer');
  app.setPath('userData', path.join(app.getPath('appData'), 'chudhud-layer'));
}

function ensureHttpUrl(value: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid http(s) URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use http:// or https:// (got ${parsed.protocol})`);
  }
  return parsed;
}

function isLoopbackHostname(hostname: string): boolean {
  const value = hostname.toLowerCase();
  return (
    value === 'localhost' ||
    value === '127.0.0.1' ||
    value === '::1' ||
    value === '[::1]'
  );
}

const server = flagValue('server') ?? process.env.HUD_SERVER ?? DEFAULT_SERVER;
const serverUrl = ensureHttpUrl(server, '--server');
if (serverUrl.protocol === 'http:' && !isLoopbackHostname(serverUrl.hostname)) {
  console.warn(
    `[${mode}] warning: --server uses plaintext http to ${serverUrl.host}; prefer https or a trusted LAN`,
  );
}
// The local layer uses the on-disk photo/logo manifest by default; both flags
// still collapse cleanly when a player or team has no asset.
const route =
  flagValue('route') ??
  (mode === 'control' ? '/control' : '/hud?photos=manual&logos=1');
const url = ensureHttpUrl(
  flagValue('url') ?? process.env.HUD_URL ?? new URL(route, serverUrl).toString(),
  '--url',
).toString();
const allowedOrigins = new Set<string>([serverUrl.origin, new URL(url).origin]);
const displayIndex = Number(flagValue('display') ?? 0);
let clickThrough = !hasFlag('no-click-through');

function isAllowedNavigation(target: string): boolean {
  try {
    const next = new URL(target);
    return (
      (next.protocol === 'http:' || next.protocol === 'https:') &&
      allowedOrigins.has(next.origin)
    );
  } catch {
    return false;
  }
}

/** Lock down popups, navigation and permission prompts in both windows. */
function hardenContents(contents: Electron.WebContents): void {
  contents.setWindowOpenHandler(({ url: target }) => {
    try {
      const next = new URL(target);
      if (next.protocol === 'http:' || next.protocol === 'https:') {
        void shell.openExternal(next.toString()).catch((error) => {
          console.warn(
            `[${mode}] could not open external URL:`,
            error instanceof Error ? error.message : error,
          );
        });
      }
    } catch {
      // Malformed or non-http(s) URLs are simply denied.
    }
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, target) => {
    if (!isAllowedNavigation(target)) event.preventDefault();
  });
  contents.on('will-redirect', (event, target) => {
    if (!isAllowedNavigation(target)) event.preventDefault();
  });

  contents.session.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  contents.session.setPermissionCheckHandler(() => false);
}

function targetDisplay() {
  const displays = screen.getAllDisplays();
  const index = Number.isFinite(displayIndex)
    ? Math.min(Math.max(displayIndex, 0), displays.length - 1)
    : 0;
  return displays[index] ?? screen.getPrimaryDisplay();
}

function load(win: BrowserWindow): void {
  let retryTimer: NodeJS.Timeout | null = null;
  const startLoad = () => {
    if (win.isDestroyed()) return;
    void win.loadURL(url).catch(() => {
      // did-fail-load owns logging/retry; consume the rejected promise so an
      // offline server cannot become an unhandled rejection.
    });
  };
  win.webContents.on('did-finish-load', () => {
    if (!retryTimer) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  });
  win.webContents.on('did-fail-load', (_event, code, description) => {
    if (code === -3) return; // ERR_ABORTED: a newer load already took over
    if (retryTimer) return;
    console.error(`[${mode}] load failed (${code} ${description}); retrying in 3s`);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      startLoad();
    }, 3000);
  });
  startLoad();
}

function createLayer(): BrowserWindow {
  // The layer stays on the taskbar so it can be closed/minimized like a normal
  // window. On Windows, `focusable: false` implicitly hides the taskbar button,
  // so the layer must remain focusable (it is still click-through for the mouse).
  const iconPath = path.join(app.getAppPath(), '..', '..', 'packaging', 'icon', 'chudhud.ico');
  const win = new BrowserWindow({
    ...targetDisplay().bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    title: 'ChudHUD layer',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setMenuBarVisibility(false);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(clickThrough, { forward: true });
  win.on('page-title-updated', (event) => event.preventDefault());
  hardenContents(win.webContents);

  win.once('ready-to-show', () => {
    win.showInactive();
    // Windows clamps the initial rect to the work area; re-apply the full
    // display bounds once the window is visible so it covers the taskbar too.
    win.setBounds(targetDisplay().bounds);
    win.setAlwaysOnTop(true, 'screen-saver');
    console.log(`[layer] ${url} on display ${displayIndex}`);
    console.log('[layer] Ctrl+Alt+Shift+M toggles mouse, Ctrl+Alt+Shift+Q quits');
  });

  load(win);

  const applyBounds = () => win.setBounds(targetDisplay().bounds);
  screen.on('display-metrics-changed', applyBounds);
  screen.on('display-added', applyBounds);
  screen.on('display-removed', applyBounds);

  return win;
}

function createControl(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0b0f14',
    autoHideMenuBar: true,
    title: 'ChudHUD control',
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.on('page-title-updated', (event) => event.preventDefault());
  hardenContents(win.webContents);
  load(win);
  return win;
}

function toggleClickThrough(win: BrowserWindow): void {
  clickThrough = !clickThrough;
  win.setIgnoreMouseEvents(clickThrough, { forward: true });
  console.log(`[layer] click-through ${clickThrough ? 'on' : 'off'}`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);

    const win = mode === 'control' ? createControl() : createLayer();

    app.on('second-instance', () => {
      if (mode === 'control') win.show();
      else {
        win.showInactive();
        win.moveTop();
      }
    });

    globalShortcut.register('Control+Alt+Shift+Q', () => app.quit());
    if (mode === 'layer') {
      if (!globalShortcut.register('Control+Alt+Shift+M', () => toggleClickThrough(win))) {
        console.warn('[layer] could not register Ctrl+Alt+Shift+M');
      }
    }

    app.on('will-quit', () => globalShortcut.unregisterAll());
  });

  app.on('window-all-closed', () => app.quit());
}
