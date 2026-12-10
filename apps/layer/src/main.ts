import path from 'node:path';
import { app, BrowserWindow, globalShortcut, Menu, screen } from 'electron';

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
  app.setName('cs2-hud-control');
  app.setPath('userData', path.join(app.getPath('appData'), 'cs2-hud-control'));
} else {
  app.setName('cs2-hud-layer');
  app.setPath('userData', path.join(app.getPath('appData'), 'cs2-hud-layer'));
}

const server = flagValue('server') ?? process.env.HUD_SERVER ?? DEFAULT_SERVER;
// The local layer uses the on-disk photo/logo manifest by default; both flags
// still collapse cleanly when a player or team has no asset.
const route =
  flagValue('route') ??
  (mode === 'control' ? '/control' : '/hud?photos=manual&logos=1');
const url = flagValue('url') ?? process.env.HUD_URL ?? new URL(route, server).toString();
const displayIndex = Number(flagValue('display') ?? 0);
let clickThrough = !hasFlag('no-click-through');

function targetDisplay() {
  const displays = screen.getAllDisplays();
  const index = Number.isFinite(displayIndex)
    ? Math.min(Math.max(displayIndex, 0), displays.length - 1)
    : 0;
  return displays[index] ?? screen.getPrimaryDisplay();
}

function load(win: BrowserWindow): void {
  win.webContents.on('did-fail-load', (_event, code, description) => {
    if (code === -3) return; // ERR_ABORTED: a newer load already took over
    console.error(`[${mode}] load failed (${code} ${description}); retrying in 3s`);
    setTimeout(() => void win.loadURL(url), 3000);
  });
  void win.loadURL(url);
}

function createLayer(): BrowserWindow {
  const win = new BrowserWindow({
    ...targetDisplay().bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    title: 'CS2 HUD layer',
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(clickThrough, { forward: true });
  win.on('page-title-updated', (event) => event.preventDefault());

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
    title: 'CS2 HUD control',
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.on('page-title-updated', (event) => event.preventDefault());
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
