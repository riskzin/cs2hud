# AGENTS.md — CS2 HUD

Project instructions for the coding agent on the CS2 PC. Read this before
changing code. `README.md` covers setup and the current feature set.

## Mission

Build a clean, information-first Counter-Strike 2 tournament HUD for OBS and
event production. The product is a local graphics package: GSI receiver +
match/control plane + multiple overlay routes.

Current state: **phases 0–7 complete** (GSI, radar/economy, match control, production
routes, OBS scene control, local assets, observer control). Do not rebuild the
foundation; extend it and keep the docs current.

## Repository

- Default branch: `main`
- Start each session with `git pull --ff-only` before making changes.

## Quick start (Windows)

The machine may block `npm.ps1` via PowerShell execution policy. Use `npm.cmd`
in PowerShell, or run from `cmd.exe`.

```powershell
cd C:\cs2-hud   # adjust to the actual clone path
npm.cmd install
npm.cmd run dev
```

- Vite overlay: <http://localhost:5173/hud?bg=1>
- Control room: <http://localhost:5173/control>
- Server/API: <http://127.0.0.1:31982/api/health>

Production:

```powershell
npm.cmd run build
npm.cmd start
```

Open <http://127.0.0.1:31982/hud>. The server serves the built SPA and the
WebSocket on one port.

Local layer without OBS (Electron, transparent and click-through):

```powershell
npm.cmd run layer           # overlay on the primary display
npm.cmd run layer:control   # operator window on /control
npm.cmd run layer -- --display=1
```

CS2 must be in Windowed or Fullscreen Windowed; exclusive fullscreen cannot be
overlaid. `Ctrl+Alt+Shift+M` toggles click-through, `Ctrl+Alt+Shift+Q` quits.
The layer loads `/hud?photos=manual&logos=1`, so local manifest photos/logos are
on by default; `--url` or `--route` overrides it.

Verification:

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

`npm.cmd test` runs the `node:test` harness in `apps/server/test/` through
`tsx`. It covers `normalize.ts` and `store.ts` with real-shaped payloads and
needs no running CS2, server, or network. Add a case here before changing
normalization behavior.

## Repository layout

```text
apps/server/                 Express + ws GSI receiver
  src/index.ts               HTTP routes, static SPA, WebSocket hub, lifecycle
  src/store.ts               single source of truth + mock driver
  src/normalize.ts           raw GSI -> HudState normalization
  src/maps.ts                radar calibration + bombsite inference
  src/adr.ts                 ADR accumulation across round transitions
  src/rounds.ts              inferred round history for timeouts
  src/match.ts               validated control-plane overrides + merge
  src/steam.ts               Steam avatar sync + cache (explicit refresh)
  src/assets.ts              local assets manifest (logos/photos/cams)
  src/obs.ts                 obs-websocket v5 scene control
  src/telnet.ts              CS2 netcon observer commands
  src/persistence.ts         JSON state repository (restart recovery)
  test/fixtures/             real-shaped GSI payloads
  test/*.test.ts             node:test harness for normalize + store
  assets/                    local media + manifest.json (gitignored except
                             README and manifest.example.json)
apps/overlay/                React 19 + Vite overlay
  src/pages/HudPage.tsx      /hud composition and stage scaling
  src/pages/ControlPage.tsx  /control: match/assets/OBS/observer panels
  src/components/            Scoreboard, TeamStrip, FocusedPlayer, Radar, etc.
  src/hooks/                 WebSocket state, stage scale, countdowns
  src/lib/                   formatting and identity query parsing
  src/styles/global.css      design tokens and all overlay styles
apps/layer/                  Electron host (transparent click-through layer +
                             control window); no overlay logic, only windows
packages/shared/             TypeScript types, Zod GSI schema, mock match
gamestate_integration_myhud.cfg
AGENTS.md
README.md
```

## Architecture rules

1. **Server is the single source of truth.** GSI, match state, roster/series
   data, and presentation settings merge server-side into `HudState`. Overlays
   render snapshots; they must not independently derive series scores or team
   identity.
2. **GSI goes to `POST /gsi`.** `packages/shared` validates the envelope with
   Zod; `apps/server/src/normalize.ts` maps the raw payload into `HudState`.
3. **WebSocket broadcasts full snapshots.** `ws://<host>/ws` sends
   `{ type: 'state', state, source, lastGsiAt }` on connect and on every state
   change. The overlay reconnects with backoff automatically.
4. **Team identity is sticky.** `normalize.ts` assigns each SteamID to team
   `a` or `b` once and preserves that assignment across halftime side swaps.
   Never rebuild left/right from current CT/T sides.
5. **Mock mode is for development only.** The server starts with mock data and
   stops the mock driver on the first valid GSI packet. After that, if GSI stops,
   keep the last state and show `STALE`; do not resume fake data.
6. **1920×1080 fixed stage.** `.stage` is absolutely centered and scaled with
   `translate(-50%, -50%) scale(...)`. Do not use grid centering for the stage:
   an oversized grid item aligns to the start edge and breaks the layout.
7. **Identity toggles are independent.** `photos` (`manual`/`steam`) and `cams`
   control the large focus-bar portrait/feed; `logos` (`0` hides), `flags`, and
   `realnames` are URL flags. Rows and the focus bar render an avatar only when a
   picture exists; there are no initials/"N/A" placeholders. Manual photos and
   cams come from the control plane; Steam avatars from the cache. Do not
   reserve empty space when a feed is off or missing.
8. **Local-only by default.** Bind `127.0.0.1`. `HOST=0.0.0.0` is only for a
   trusted LAN. Never expose the control plane or GSI endpoint to the internet.
9. **No GPL code.** `drweissbrot/cs-hud` is ISC, `M3MONs/CS2-HUD` and
   `lexogrine/cs2-react-hud` are MIT, and `JohnTimmermann/JTs-Hud` is GPL-3.0.
   Learn from JTs; do not copy its code.
10. **The local layer is a dumb host.** `apps/layer` only creates windows and
    loads routes from the server. All state and rendering stay in the overlay
    and server; never derive HUD data in the Electron shell.
11. **Control-plane overrides are optional and win over GSI.** `match.ts`
    applies operator identity/series values after normalization; an empty
    override set means "render whatever GSI says". Manage them through
    `GET/PUT/PATCH/DELETE /api/match`.
12. **Local assets are identity-only and reloadable.** `assets.ts` maps team
    keys (sticky id, name or short name) and SteamIDs to files under
    `apps/server/assets`, served at `/assets`. Precedence is control-plane
    overrides > manifest > Steam cache > GSI. Never bake manifest values into
    the persisted snapshot: apply them at render time so removing a manifest
    clears the artwork.
13. **Observer control is allowlisted.** `telnet.ts` emits only
    `spec_player`/`spec_nextplayer`/`spec_prevplayer`; no generic console
    endpoint. It needs CS2 launched with `-netconport` and must fail softly when
    the game is closed.

## Data and GSI facts

- Copy `gamestate_integration_myhud.cfg` to:
  `<Steam>\steamapps\common\Counter-Strike Global Offensive\game\csgo\cfg\`
- Restart CS2, then play a demo or spectate. Full `allplayers` data requires
  spectator/demo mode; a normal live match only exposes the local player.
- Server logs `[gsi] <map> phase=<phase> players=<n>` on packets.
- `CAPTURE_GSI=1` writes the latest raw payload to
  `apps/server/data/last-gsi.json` (gitignored) for fixtures.
- GSI does **not** expose: killfeed events, utility events, defuse progress, a
  reliable planted site, or ADR. Derive or manage those explicitly; do not fake
  them silently.
- Series state is only partial: `map.num_matches_to_win_series` and
  `map.team_ct.matches_won_this_series` / `team_t...` arrive in live packets.
  There is no veto or map list, so the full BO3/BO5 series still has to be
  managed in the control plane.
- Weapon `name` values are internal ids (`weapon_m4a1_silencer`), not display
  names. `normalize.ts` maps them; grenade counts depend on that mapping.
- `forward` is a **unit vector** (`"-0.80, -0.53, -0.28"`), not a yaw angle.
  Convert it with `atan2(y, x)` before using it as a heading.
- GSI `grenades` (enable with `"allgrenades" "1"`) lists world entities:
  `smoke`, `inferno` (with `flames` positions), `firebomb` (molotov/incendiary),
  and in-flight `flashbang` / `frag` / `decoy`. `velocity` marks whether a
  projectile is still moving. Dropped defuse kits and dropped weapons are **not**
  exposed by GSI.
- `map.num_rounds` is often absent in demo packets; `maxRounds` falls back to 24.
- `phase_countdowns.phase_ends_in` is string seconds. The overlay interpolates
  locally between packets.
- `bomb.countdown` is seconds to explosion. Bomb site is not in GSI.

## Current behavior

- Scoreboard: team name blocks with series wins, map/format on the radar,
  round, timer, phase; alive counts and equipment value sit in the team blocks.
- Team strips: 5 player rows (or fewer if GSI is partial), a portrait slot only
  when a player photo exists (collapses otherwise), dead skull (overlay on the
  photo, inline beside the name without one), observer slot number, HP number
  and health bar, armor/helmet, money, KDA, weapon silhouette, grenades, defuse
  kit, focused row; a team utility summary row and loss bonus sit in the strip
  header.
- Focused player: webcam (when enabled) or photo, HP/armor and health bar,
  name/team, weapon silhouette + ammo, KDA/ADR.
- Round history panel during timeouts: last 12 rounds with winner color and
  bomb/defuse/elimination marker; winners inferred from score changes.
- Radar: real map art (SimpleRadar for cache/dust2/mirage/nuke, CS2 overview
  art for the rest) with normalized player positions, white-ringed markers,
  bomb pulse, dead markers, focused ring, and Nuke/Train/Vertigo lower floors.
- Bomb timer: planted countdown/progress, dropped state.
- Alive counts live inside the scoreboard team blocks; there is no separate
  alive panel, so the top-right killfeed stays clear.
- Radar header shows series format, map, and map number; there is no LIVE/STALE
  badge on the overlay (the control window shows connection status).
- `/control`: match/roster/series overrides, production overlay links, OBS
  scene switching (keys `1`–`9`), observer focus/step, local-assets reload,
  refresh-all (`Shift+R`) and live state.

## Known gaps / next tasks

### Phase 2 — live GSI hardening
- Run a real demo and compare every panel against the game.
- Confirm halftime side swaps keep teams left/right.
- Handle partial data, coaches, observer slots, pauses/timeouts, overtime, and
  map changes.
- Add a small fixture/test harness for normalization rather than only manual
  POSTs.

### Phase 3 — radar, bomb, economy, ADR
- **Done:** per-map radar calibration from overview `pos_x` / `pos_y` / `scale`
  for the active-duty pool plus Cache in `apps/server/src/maps.ts`;
  `normalize.ts` emits `radar.x/y/angle` and infers the planted site.
- **Done:** radar art from SimpleRadar (`de_cache`, `de_dust2`, `de_mirage`,
  `de_nuke`) and CS2 overview images for the rest; Nuke/Train/Vertigo lower
  floors switch by focused-player height.
- **Done:** weapon silhouettes for the loadout and grenade icons from
  `/weapons/*.svg`, rendered as CSS masks.
- **Remaining:** confirm asset licensing for public events; ADR accumulates.

### Phase 4 — match control and identity
- **Done:** JSON persistence (`persistence.ts`) restores the last snapshot,
  sticky assignment, ADR, and match overrides on boot.
- **Done:** match/team/series/veto overrides with validation
  (`apps/server/src/match.ts`) and `GET/PUT/PATCH/DELETE /api/match`.
- **Done:** `/control` UI: format/map/side, team identity and series wins,
  veto steps, and per-player real name/country/photo/cam/role, saved through the
  API. Verified save → overlay update and clear → GSI fallback.
- **Remaining:** design polish on the control page.
- **Done:** local assets manifest (`assets.ts`) with `/assets` file serving and
  reload from the control room; control-plane values still win.
- `/control`: create match, select teams, BO3/BO5, map veto, current map, sides,
  confirm map result, roles/coaches.
- Load local player photos/team logos from an assets manifest; Steam API only as
  an optional pre-event enrichment, never at showtime.
- Restart recovery: restore match state and last GSI snapshot.

### Phase 5 — production overlays
- **Done:** `/scoreboard`, `/intermission`, `/starting-soon`, `/lower-third` and
  a large `/radar` route; all accept `?bg=1` for previews.
- **Done:** `POST /api/refresh` broadcasts a reload to every connected overlay;
  the control room exposes it as a button and `Shift+R`.
- **Remaining:** telnet observer binds (`-netconport 2020`).

### Phase 6 — OBS scene control
- **Done:** `apps/server/src/obs.ts` is a small obs-websocket v5 client
  (identify/auth, scene list, switch program scene, follow scene events,
  background reconnect).
- **Done:** `GET /api/production` reports connection/scenes; `POST
  /api/production/scene` switches. The control room lists the real OBS scene
  collection, highlights the live one and binds keys `1`–`9`.
- **Config:** `OBS_WS_URL` (default `ws://127.0.0.1:4455`, `off` disables),
  `OBS_WS_PASSWORD`. Verified end-to-end against a fake obs-websocket server
  with auth, scene list and two scene switches; offline OBS degrades to a hint
  in the control room.

### Phase 7 — local assets + observer control
- **Done:** `apps/server/assets/manifest.json` maps team keys (`a`/`b`, name or
  short name) to logos and SteamIDs to photos/cams; files are served from
  `/assets`, and the manifest reloads without a restart (`POST
  /api/assets/reload` or the control-room button). UTF-8 BOM is tolerated.
  Verified on the live HUD and across GSI packets; a store test locks the
  render pipeline so packets cannot drop assets.
- **Done:** `telnet.ts` exposes observer focus/step over CS2 netcon. The control
  room has Previous/Next and a per-player list. Only allowlisted commands are
  sent; connection errors surface as a control-room note.
- **Config:** `ASSETS_DIR`, `ASSETS_MANIFEST`, `CS2_CONSOLE=off`,
  `CS2_CONSOLE_HOST`/`CS2_CONSOLE_PORT` (default `127.0.0.1:2020`).
- **Needs a CS2 restart:** launch with `-netconport 2020` before the observer
  buttons reach the game.

## Manual verification recipes

### Mock mode

```powershell
npm.cmd run dev
```

The HUD starts on a fictional AURORA vs VANTA match, round 13, planted bomb.
It animates clock, phases, score, bomb countdown, and radar drift.

### GSI parser fixture

Start a clean server on a second port with mock disabled:

```powershell
$env:PORT = "31983"; $env:MOCK = "0"; npm.cmd start
```

POST the fixture:

```powershell
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:31983/gsi" `
  -ContentType "application/json" `
  -InFile "apps/server/test/fixtures/gsi-mirage.json"
```

Then inspect:

```powershell
Invoke-RestMethod "http://127.0.0.1:31983/api/state" | ConvertTo-Json -Depth 6
```

Expected: `source: gsi`, `map: Mirage`, `round: 17`, `AURORA 9` vs
`VANTA 7`, bomb `planted`, countdown `28.5`.

### WebSocket probe

```powershell
node --input-type=module -e "import WebSocket from 'ws'; const ws=new WebSocket('ws://127.0.0.1:31982/ws'); ws.on('message',d=>{const m=JSON.parse(String(d)); console.log(m.type,m.source,m.state?.match?.mapDisplayName); process.exit(0)})"
```

## Visual/design rules

- Default theme: dark broadcast, information-first, after ESL old. Near-black
  navy panels (#060d16) with a darker blue accent; team color is used only for
  accents — header underline, row edge, money, score underline, HP bar, small
  chips — never as a full surface. Hard edges, no gradients. Team color follows
  the current side (CT blue `#2f7fb2`, T yellow `#c99216`) so it swaps at
  halftime; a control-plane color override replaces it.
- Typography: `Bahnschrift`/condensed display for names and numbers, Segoe UI
  for labels; tabular numerals.
- Keep the center of the screen clear. Scoreboard (with alive counts and
  economy) top center, radar top-left, team strips left/right, focused player
  bottom center, bomb timer under the scoreboard; leave the top-right for the
  game's killfeed.
- Test at 1080p and 720p. If it is unreadable at 720p, reduce information
  density or increase type size.
- OBS browser source: `1920×1080`, transparent background (omit `bg=1`), custom
  CSS empty. The stage scales itself to the source resolution.
- Motion: 120–200 ms fades/slides, radar interpolation, bomb pulse. Respect
  `prefers-reduced-motion`.

## Ports, config, assets

- Server: `31982`; Vite dev: `5173`; WebSocket: `/ws`; GSI: `/gsi`.
- `MOCK=0` disables mock; `HOST=0.0.0.0` binds LAN; `CAPTURE_GSI=1` captures.
- `OBS_WS_URL` points at obs-websocket (default `ws://127.0.0.1:4455`; `off`
  disables scene control); `OBS_WS_PASSWORD` supplies the OBS password.
- `ASSETS_DIR` / `ASSETS_MANIFEST` override the local assets directory and
  manifest (default `apps/server/assets` and its `manifest.json`).
- `CS2_CONSOLE=off` disables observer control; `CS2_CONSOLE_HOST` /
  `CS2_CONSOLE_PORT` set the netcon target (default `127.0.0.1:2020`).
- `STATE_FILE` overrides the recovery file (default `apps/server/data/state.json`,
  gitignored). It holds the last snapshot, assignment, and ADR.
- `STEAM_API_KEY` enables `POST /api/photos/steam`; avatars cache to
  `apps/server/data/steam-avatars.json`. Never call Steam per packet.
- Built client goes to `apps/server/public` (gitignored; never commit it).
- `data/` is gitignored.
- Do not commit tokens, `.env`, player photos, team logos, or map images without
  checking licensing.

## Working style

- Keep changes consistent with the existing structure and CSS class naming.
- Run `npm.cmd run typecheck` and `npm.cmd run build` before handing back.
- Prefer small, focused commits. Do not rewrite unrelated files.
- If a GSI field is uncertain, log the raw packet with `CAPTURE_GSI=1` and test
  against a real demo before guessing.
- When adding match/roster state, design for restart recovery from the start.
