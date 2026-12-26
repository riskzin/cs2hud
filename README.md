# ChudHUD — CS2 HUD

ChudHUD is a local Counter-Strike 2 spectator HUD for OBS and tournament
broadcasts. A small server receives CS2 Game State Integration (GSI) data,
normalizes it, and serves overlay pages plus an operator control room. It can
also run as a transparent Electron layer over the game without OBS.

## Features

- **GSI receiver** — validates the GSI envelope, normalizes raw packets into a
  single `HudState`, broadcasts full snapshots over WebSocket, and restores the
  last snapshot and operator overrides after a restart.
- **Main overlay (`/hud`)** — 1920×1080 stage with an event line, scoreboard and
  win-probability bar, team strips, focused-player pill, radar with utility/
  bomb/death markers, bomb/defuse timer, and round history.
- **Production routes** — `/scoreboard`, `/intermission`, `/starting-soon`,
  `/lower-third`, and a large standalone `/radar`. All accept `?bg=1` for a
  preview background.
- **Control room (`/control`)** — match, event, stage, sponsor, team, roster,
  series and veto overrides; local assets manifest reload; OBS scene switching;
  CS2 observer focus and stepping; and a broadcast overlay refresh button.
- **Local assets** — team logos, player photos and webcam feeds from a local
  manifest or control-plane entries. Missing optional media collapses instead
  of leaving placeholders.
- **OBS scene control (optional)** — obs-websocket v5 connection with scene
  listing, program scene switching, scene item visibility and browser-source
  refresh.
- **Observer control (optional)** — allowlisted CS2 netcon commands for
  `spec_player`, `spec_nextplayer` and `spec_prevplayer`.
- **Automation APIs** — keyed HTTP triggers for Stream Deck/Companion, opt-in
  auto scene switching, heuristic auto-observer (suggest or auto, off by
  default), GSI config generation/installation, and cached Steam avatar sync.
- **Electron layer (optional)** — frameless, transparent, click-through,
  always-on-top HUD window with an independent control window.

## Screenshots

![ChudHUD over Counter-Strike 2 on Cache with local player photos and team logos](docs/hud-cache.jpg)

*Live CS2 demo on Cache with local manifest photos and logos (demo assets are
not bundled).*

![ChudHUD on Nuke without player photos](docs/hud-nuke.jpg)

*Nuke fixture in preview mode without photos or logos.*

More overlay states and production routes are in `tests/visual/baselines/`.

## Requirements

| Requirement | Notes |
| --- | --- |
| Node.js 20+ and npm | Node 22 and 24 are tested. On Windows PowerShell, use `npm.cmd` if `npm.ps1` is blocked by execution policy. |
| Counter-Strike 2 | Optional for mock/preview work. Required for live GSI data and observer control. Full 10-player data needs spectator/demo mode. |
| OBS Studio 28+ | Optional. Scene control requires obs-websocket v5 enabled in OBS. |
| Windows desktop layer | Optional. Uses Electron; CS2 must run in Windowed or Fullscreen Windowed mode. |
| Python 3.10+ | Optional, only for the `tools/demo-lab` replay tools. |

## Installation and quick start

```bash
npm install
npm run dev
```

On Windows PowerShell:

```powershell
npm.cmd install
npm.cmd run dev
```

Open:

- Overlay preview: <http://localhost:5173/hud?bg=1>
- Transparent overlay: <http://localhost:5173/hud>
- Control room: <http://localhost:5173/control>
- Server health: <http://127.0.0.1:31982/api/health>

The server starts on mock data (AURORA vs VANTA) and switches to live GSI on
the first valid game packet. The Vite dev server proxies `/api`, `/assets` and
`/ws` to `http://127.0.0.1:31982`, so control-room overrides and local assets
also work while designing without CS2.

To start with no mock data:

```powershell
$env:MOCK = "0"; npm.cmd run dev
```

## Production build

```bash
npm run build
npm start
```

Then open <http://127.0.0.1:31982/hud> and <http://127.0.0.1:31982/control>.
The server serves the built overlay, API, WebSocket, `/assets` and `/gsi` from
one port.

For OBS, add a **Browser Source** per route:

- URL: `http://127.0.0.1:31982/hud` (or another route below)
- Width: `1920`
- Height: `1080`
- Custom CSS: empty

Omit `?bg=1` on live sources so the background stays transparent. The overlay
scales itself to the browser source size while keeping the 1920×1080 design
stage.

## Configuration

Set environment variables before starting the server, for example in
PowerShell: `$env:MOCK = "0"; npm.cmd start`. The full operator reference is in
[`docs/operator-guide.md`](docs/operator-guide.md).

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `31982` | HTTP/WebSocket port. If changed, update the GSI config and OBS URLs. |
| `HOST` | `127.0.0.1` | Bind address. `0.0.0.0` enables LAN mode; keep it on a trusted network. |
| `MOCK` | on | Runs mock data until the first valid GSI packet. `MOCK=0` starts empty. |
| `DATA_DIR` | `apps/server/data` | Base folder for state, caches and optional config files. |
| `STATE_FILE` | `<DATA_DIR>/state.json` | Restart recovery file. |
| `ASSETS_DIR` / `ASSETS_MANIFEST` | `apps/server/assets` / `<ASSETS_DIR>/manifest.json` | Local media folder (served at `/assets`) and manifest file. |
| `CAPTURE_GSI` | off | `1` writes the latest raw packet to `<DATA_DIR>/last-gsi.json` (at most once every 2 s). |
| `GSI_TOKEN` | unset | Requires a matching `auth.token` on `POST /gsi`. |
| `GSI_URI` | `http://127.0.0.1:<PORT>/gsi` | URI written into generated/installed GSI configs. |
| `GSI_TEMPLATE` | repo `gamestate_integration_chudhud.cfg` | Alternate GSI config template path. |
| `CONTROL_TOKEN` | unset | Required for non-loopback mutating requests in LAN mode. |
| `ALLOWED_HOSTS` | unset | Comma-separated extra allowed `Host` hostnames or URLs. |
| `ALLOWED_ORIGINS` | unset | Comma-separated extra allowed origins. Bare hostnames allow any port; full URLs match scheme, hostname and port exactly. |
| `STEAM_API_KEY` | unset | Enables `POST /api/photos/steam` avatar sync. |
| `OBS_WS_URL` | `ws://127.0.0.1:4455` | obs-websocket v5 URL; `off` disables OBS control. |
| `OBS_WS_PASSWORD` | unset | OBS WebSocket password when authentication is enabled. |
| `CS2_CONSOLE` | on | `off` disables CS2 netcon observer control. |
| `CS2_CONSOLE_HOST` / `CS2_CONSOLE_PORT` | `127.0.0.1` / `2020` | CS2 netcon target (must match `-netconport`). |
| `TRIGGERS_FILE` | `<DATA_DIR>/triggers.json` | Optional custom HTTP trigger definitions (re-read per call). |
| `AUTO_SCENE_FILE` | `<DATA_DIR>/auto-scene.json` | Persisted automatic OBS scene mapping. |
| `AUTO_OBSERVER_FILE` | `<DATA_DIR>/auto-observer.json` | Persisted automatic observer settings. |
| `HUD_SERVER` / `HUD_URL` | unset | Layer defaults for `--server` / `--url`. |

The server binds to loopback by default and rejects requests whose `Host` or
`Origin` does not match the local server (an Origin must match the request host
and port, or be listed in `ALLOWED_ORIGINS`). For LAN mode (`HOST=0.0.0.0`),
set `CONTROL_TOKEN` for non-loopback writes and `GSI_TOKEN` for `/gsi`. While
`GSI_TOKEN` is set, `GET /api/gsi/config` is also restricted to loopback unless
the request presents the matching `CONTROL_TOKEN`. Do not expose the server to
the internet.

## CS2 Game State Integration

1. Copy `gamestate_integration_chudhud.cfg` into:

   ```text
   <Steam>\steamapps\common\Counter-Strike Global Offensive\game\csgo\cfg\
   ```

2. Restart CS2.
3. Play a demo or spectate a match with full all-player data.
4. The server logs `[gsi] <map> phase=... players=10` when packets arrive.

The server can generate and install the config with the active port and
optional `GSI_TOKEN`:

- `GET /api/gsi/config` returns `{ filename, uri, tokenRequired, cfg }`.
- `GET /api/gsi/install` lists detected CS2 cfg directories.
- `POST /api/gsi/install` (optionally with `{ "cfgDir": "..." }`) writes the
  generated config, backing up a different existing file next to it.

If you copied an older `gamestate_integration_myhud.cfg` before, remove it so
GSI is not sent twice. With `GSI_TOKEN` set, a hand-copied repo config has no
token and its packets get `401`; install the generated config instead.

## Production overlays

| Route | Use |
| --- | --- |
| `/hud` | Main broadcast HUD |
| `/scoreboard` | Full map scoreboard with series dots and veto |
| `/intermission` | Series score between maps |
| `/starting-soon` | Pre-match team card |
| `/lower-third` | Compact bottom-left match bar |
| `/radar` | Large standalone radar |

`POST /api/refresh` (or `Shift+R` in the control room) reloads every connected
overlay. Production routes render nothing until game state exists.

## Control room and scripting

The `/control` page edits match overrides (`PUT/PATCH/DELETE /api/match`) that
sit on top of GSI and survive restarts; an empty override set renders GSI
directly. It also edits roster details, team names/colours/logos, event/stage/
sponsor text, series wins and veto steps. Unknown fields and unsafe asset URLs
are rejected with HTTP 400.

The same operations and additional automation are available over HTTP:

- `GET /api/health`, `GET /api/state`, `POST /api/refresh`
- `GET`/`PUT`/`PATCH`/`DELETE /api/match`
- `GET /api/assets`, `POST /api/assets/reload`
- `GET`/`POST /api/photos/steam`
- `GET /api/production`, `POST /api/production/scene`,
  `GET /api/production/scene-items`, `POST /api/production/item`,
  `POST /api/production/input/refresh`
- `GET`/`PUT`/`DELETE /api/production/auto-scene`
- `GET /api/observer`, `POST /api/observer/focus`,
  `POST /api/observer/step`
- `GET`/`PUT /api/observer/auto`, `POST /api/observer/auto/accept`
- `GET /api/gsi/config`, `GET`/`POST /api/gsi/install`
- `GET /api/triggers`, `POST /api/trigger/<id>`

See [`docs/operator-guide.md`](docs/operator-guide.md) for request shapes,
examples, automation files and troubleshooting.

### Local assets and photos

Put files under `apps/server/assets` and list them in `manifest.json` (copy
`apps/server/assets/manifest.example.json`; see
`apps/server/assets/README.md`). Team keys match the sticky team id (`a`/`b`),
team name or short name; player keys are SteamID64. Values may be paths
relative to the assets folder, safe `/...` paths, `http(s)://` URLs or
`data:image/...;base64,...` URIs. Reload without restarting using **Reload
manifest** in the control room or `POST /api/assets/reload`.

The server resolves one photo per player with this precedence:

`control-plane override > local manifest > cached Steam avatar`

This applies to both team-strip row portraits and the focus pill. Team-strip
rows show a portrait whenever a player has a photo. The focus pill shows the
resolved photo only when `photos=manual` or `photos=steam` is in the URL (both
values act as the same enable flag; `photos=1` and `photos=true` are aliases
for `manual`). `cams=1` shows `players[id].cam` instead when present. Team
logos show by default and hide with `logos=0`; `flags=1` and `realnames=1` add
country codes and real names. With no game state, `/hud` renders nothing unless
`?bg=1` is present for the preview waiting card.

Steam avatar sync is explicit: set `STEAM_API_KEY`, then call
`POST /api/photos/steam` before the show. Avatars are cached in
`<DATA_DIR>/steam-avatars.json`; Steam is never contacted per packet.

### OBS control

Enable OBS → Tools → WebSocket Server Settings. `GET /api/production` reports
the connection state, scenes in dock order, items and inputs;
`POST /api/production/scene` switches the program scene. The control room
lists the real scene collection and maps keys `1`–`9` to the first nine scenes.
When OBS is offline the control room shows a hint and the HUD is unaffected;
the client reconnects with backoff.

### Observer control

Launch CS2 (or a demo client) with `-netconport 2020` (or set
`CS2_CONSOLE_PORT`). The control room can then focus a player or step
previous/next using only `spec_player`, `spec_nextplayer` and
`spec_prevplayer`. Connection failures appear as errors without affecting the
HUD.

## Local layer (no OBS)

`apps/layer` is a small Electron host that draws the HUD directly on a display:
frameless, transparent, click-through and always-on-top.

```bash
npm run layer            # overlay over the game
npm run layer:control    # operator/control window
```

- CS2 must run in **Windowed** or **Fullscreen Windowed** mode.
- The layer loads `/hud?photos=manual&logos=1` and appears on the Windows
  taskbar as **ChudHUD layer**.
- Hotkeys: `Ctrl+Alt+Shift+M` toggles click-through; `Ctrl+Alt+Shift+Q` quits.
- Multiple displays: `npm run layer -- -- --display=1` (0 is primary; npm 11
  needs the extra `--`). The direct form
  `npm --workspace @chudhud/layer run start -- --display=1` also works.
- Options: `--display=N`, `--route=/path`, `--url=http(s)://...`,
  `--server=http://host:port`, `--no-click-through`.

Run the server first (`npm run dev` or `npm start`). `--server` and `--url`
must be valid `http(s)://` URLs. The layer and control window use separate
profiles and can run side by side.

## Verification

```bash
npm run typecheck   # all workspaces
npm test            # server unit/integration tests (node:test via tsx)
npm run build       # build overlay + typecheck server
npm run check       # typecheck + test + build
npm run visual      # browser visual/behavioral checks (after build)
```

`npm run visual` uses the locally installed Microsoft Edge or Chrome through
Playwright and compares screenshots against `tests/visual/baselines/`. Small
rendering differences can occur across browser and font versions; inspect
before updating baselines (`npm run visual:update`).

## Project layout

```text
apps/
  server/      Express + ws GSI receiver, normalizer, persistence, OBS/netcon/Steam clients
  overlay/     React + Vite overlay, production routes and control room
  layer/       Electron host for the transparent layer and control window
packages/
  shared/      Types, Zod GSI schema, win-probability model, mock match data
docs/          Operator guide, OBS scene template, screenshots
tests/visual/  Visual QA harness and baseline screenshots
tools/demo-lab Replay real CS2 demo motion without CS2 (Python + Node scripts)
packaging/     Icon assets and packaging/launcher prototypes (no installer yet)
scripts/       GSI config installer script for PowerShell
```

## Known limitations

- GSI does not expose killfeed events, defuse progress, dropped defuse kits or
  weapons, ADR, a veto/map list, or a reliable planted bomb site. ADR is
  accumulated server-side and the bomb site is inferred from bomb position on
  calibrated maps. Round-history methods use `map.round_wins` when present and
  otherwise fall back to bomb state/unknown.
- A normal live match only exposes the local player through GSI; use a demo or
  spectator client for full 10-player data.
- Series score, rosters, veto, event/stage and sponsor are edited through
  `/control` or `/api/match`; they are not fully supplied by GSI.
- Radar calibration and art cover Ancient, Anubis, Cache, Dust II, Inferno,
  Mirage, Nuke, Overpass, Train and Vertigo; other maps show a schematic
  without player markers.
- Overtime rounds keep counting past regulation (for example `ROUND 25/24`);
  there is no separate overtime badge. There is no on-screen STALE badge either;
  use `/api/health` or the control room's live state when GSI stops.
- The control room does not expose every scripting feature (GSI config
  install, triggers, auto-scene, auto-observer, OBS items and Steam sync are
  API-only).
- No packaged installer is built yet. `packaging/build-resources.mjs` and
  `packaging/launch-chudhud.*` are prototypes; `scripts/install-gsi.ps1` is a
  standalone GSI installer.

## License and third-party assets

The source code in this repository is released under the **MIT License** (see
`LICENSE`). That license does not cover bundled third-party or game art:

- **Simple Radar images** (`de_cache.webp`, `de_dust2.webp`, `de_mirage.webp`,
  `de_nuke.webp`, `de_nuke_lower.webp` under `apps/overlay/public/radars/`) are
  from readtldr.gg/simpleradar and are © TLDR Media, all rights reserved. They
  are included for local/private use and are not relicensed by MIT; verify
  permission before redistributing a build or using them at a public event.
- **Counter-Strike 2 overview/radar art** (`de_ancient.png`, `de_anubis.png`,
  `de_inferno.png`, `de_overpass.png`, `de_train.png`, `de_train_lower.png`,
  `de_vertigo.png`, `de_vertigo_lower.png`) and the weapon/grenade silhouettes
  in `apps/overlay/public/weapons/` depict Valve's game assets and remain the
  property of Valve. They are not relicensed by MIT.
- **Icon glyphs** in `apps/overlay/public/icons/` are from
  `drweissbrot/cs-hud` under the ISC License.
- **Win-probability model** in `packages/shared/src/winprob.ts` is adapted from
  `mortenlein/eon` under the ISC License.

Player photos, team logos and webcam feeds are not bundled; the local assets
manifest is gitignored, and screenshots may show demo imagery that is not part
of the repository. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for
the full notices and license texts.
