# ChudHUD Operator Guide — CS2 HUD for Tournament Production

This manual is for the person running **ChudHUD** (formerly `cs2-hud`) on match
day: a tournament operator, observer or community caster. It covers install, CS2
Game State Integration (GSI), OBS, the desktop layer, the control room, recovery
and troubleshooting, and describes the current code only. Paths are relative to
the repository root; PowerShell examples use `npm.cmd` (if `npm.ps1` is blocked).

## 1. What ChudHUD is

ChudHUD is a local graphics package for Counter-Strike 2 broadcast production:

- **GSI receiver** (`127.0.0.1:31982`): validates/normalizes CS2 GSI packets and
  broadcasts full snapshots over WebSocket (`/ws`).
- **1920×1080 overlay** (`/hud`) in a compact, Apple-like minimal glass look
  (SF-style system typography, frosted translucent panels, hairline borders,
  soft shadows, iOS-style accents) over the ChudHUD broadcast structure, with
  BLAST-inspired additions: event line + scoreboard, win-probability bar,
  optional sponsor chip inside the focus pill, portrait-capable bottom strip
  cards, 300px radar with footer legend, bomb/defuse timer, round history.
  Production routes: `/scoreboard`, `/intermission`, `/starting-soon`,
  `/lower-third`, `/radar`.
- **Control room** (`/control`): match/series/identity overrides, local assets
  manifest, OBS scene switching, observer focus via CS2 netcon, refresh-all.
- **Automation (API/trigger only)**: GSI config install, opt-in auto OBS scene
  mapping, keyed HTTP triggers for Stream Deck / Bitfocus Companion, heuristic
  auto-observer (suggest or auto, default off), OBS scene-item/input control.
- **Local Electron layer** (`apps/layer`): transparent, click-through overlay
  directly over the game, no OBS required.

| Requirement | Notes |
| --- | --- |
| Windows | Primary target; PowerShell or `cmd.exe`. |
| Node.js 20+ | `package.json` `engines`; Node 24 is current. |
| CS2 | Needed for live GSI data and observer control; not needed for mock/design mode. |
| OBS Studio (optional) | Scene control needs obs-websocket v5 (OBS 28+) enabled. |
| Desktop layer (optional) | CS2 must run **Windowed** or **Fullscreen Windowed**; exclusive fullscreen blocks overlays. |

## 2. Install and run

```powershell
cd C:\path\to\chudhud
npm.cmd install
```

**Development:** `npm.cmd run dev` runs the server in watch mode on
`http://127.0.0.1:31982` and Vite on `http://localhost:5173` (strict port):
`/hud?bg=1` (preview), `/hud` (transparent), `/control`. Vite proxies `/api`,
`/assets` and `/ws` to `127.0.0.1:31982` (fixed, even if you change `PORT`) and
keeps the browser's Host header so the server's Origin/Host check sees the
same authority. Manifest-relative assets therefore work in the 5173 dev
overlay too.

**Production (recommended for shows):**

```powershell
npm.cmd run build
npm.cmd start
```

`build` builds the overlay into `apps/server/public` and typechecks the server;
`start` serves the built overlay, `/api`, `/ws`, `/assets` and `/gsi` from one
port (`http://127.0.0.1:31982/hud` and `/control`). Without a build, non-API
routes return `Overlay build not found. Run npm run build first...`.
`npm.cmd run typecheck` and `npm.cmd test` verify the workspace.

### Environment variables

Set them in PowerShell before `npm.cmd start`, e.g. `$env:MOCK = "0"; npm.cmd start`.

| Variable | Default | Effect |
| --- | --- | --- |
| `PORT` | `31982` | HTTP/WS port. If changed, reinstall/update the GSI cfg and all OBS URLs. |
| `HOST` | `127.0.0.1` | Bind address; `0.0.0.0` = LAN mode (see Security). |
| `MOCK` | on | Mock match runs until the first valid GSI packet; `MOCK=0` starts without mock. |
| `DATA_DIR` | `apps/server/data` | Base folder for `state.json`, `steam-avatars.json`, `triggers.json`, `auto-scene.json`, `auto-observer.json` and `last-gsi.json` (individual `*_FILE` vars still win). |
| `STATE_FILE` | `<DATA_DIR>/state.json` | Recovery file. |
| `ASSETS_DIR` / `ASSETS_MANIFEST` | `apps/server/assets` / `<ASSETS_DIR>/manifest.json` | Local assets folder (served at `/assets`) and its manifest file. |
| `CAPTURE_GSI` | off | `1` writes the latest raw GSI packet to `<DATA_DIR>/last-gsi.json` (max once per 2 s). |
| `GSI_TOKEN` | unset | When set, `POST /gsi` must carry the matching `auth.token` (401 otherwise). |
| `GSI_URI` | `http://127.0.0.1:<PORT>/gsi` | URI written into the generated/installed GSI config. |
| `GSI_TEMPLATE` | repo `gamestate_integration_chudhud.cfg` | Alternate template file path used by `/api/gsi/config` and `/api/gsi/install` (packaged builds). |
| `CONTROL_TOKEN` | unset | When set, non-loopback mutating requests must carry it (see Security). |
| `ALLOWED_HOSTS` | unset | Comma-separated extra allowed `Host` hostnames or URLs (Host header check only; see Security). |
| `ALLOWED_ORIGINS` | unset | Comma-separated extra allowed origins: bare hostnames allow any port (http/https); full URLs match scheme, hostname and port exactly. |
| `TRIGGERS_FILE` | `<DATA_DIR>/triggers.json` | Custom trigger definitions (re-read on every call). |
| `AUTO_SCENE_FILE` | `<DATA_DIR>/auto-scene.json` | Persisted auto-scene mapping (loaded at boot). |
| `AUTO_OBSERVER_FILE` | `<DATA_DIR>/auto-observer.json` | Persisted auto-observer settings (loaded at boot). |
| `STEAM_API_KEY` | unset | Needed for `POST /api/photos/steam` avatar sync. |
| `OBS_WS_URL` | `ws://127.0.0.1:4455` | obs-websocket v5 URL; `off` (or empty) disables scene control. |
| `OBS_WS_PASSWORD` | unset | OBS WebSocket password when authentication is enabled. |
| `CS2_CONSOLE` | on | `off` disables observer control. |
| `CS2_CONSOLE_HOST` / `CS2_CONSOLE_PORT` | `127.0.0.1` / `2020` | CS2 netcon target (port must match `-netconport`). |
| `HUD_SERVER` / `HUD_URL` | unset | Layer defaults for `--server` / `--url` (section 6). |

Startup logs the URLs, mock state, `GSI auth:` (token required or off),
`Control token:` (required for non-loopback writes or off), OBS target, observer
target and manifest summary. The auto-scene and auto-observer files log
`[auto-scene] loaded …` / `[auto-observer] loaded … (enabled=…, mode=…)` (or why
they were ignored).

## 3. First GSI setup

**Manual:** copy `gamestate_integration_chudhud.cfg` from the repo root into
`<Steam>\steamapps\common\Counter-Strike Global Offensive\game\csgo\cfg\`,
delete any old `gamestate_integration_myhud.cfg` (so GSI is not sent twice), and
restart CS2 (configs are read at launch). The repo cfg posts to
`http://127.0.0.1:31982/gsi`; if you changed `PORT`, edit its `uri` line or use
the generated config below.

**Automatic (API / trigger):** the server renders and installs a config for its
active `PORT`/`GSI_URI` and optional `GSI_TOKEN`:

- `GET /api/gsi/config` → `{ filename, uri, tokenRequired, cfg }`; the generated
  text includes `"auth" { "token" "…" }` when `GSI_TOKEN` is set. While
  `GSI_TOKEN` is set, non-loopback requests must also present `CONTROL_TOKEN`
  (`x-control-token` or `?token=`) or they receive 401 (token configured but
  missing/wrong) or 403 (no `CONTROL_TOKEN` configured).
- `GET /api/gsi/install` → scans Steam (registry `SteamPath`,
  `libraryfolders.vdf`, default Steam folders) and returns
  `candidates: [{ cfgDir, library, exists, installed }]` (`installed` = our cfg
  file is already present there).
- `POST /api/gsi/install` (optional `{ "cfgDir": "…\\game\\csgo\\cfg" }`) writes
  the generated file into every existing cfg folder found (detected installs
  plus `cfgDir`, if given) → `{ installed: [{ path, changed, bytes,
  backupPath? }], candidates }`. An existing different cfg is backed up to
  `<cfg>.bak` first (`backupPath`); an unknown folder or no CS2 found returns
  HTTP 400. Restart CS2 afterwards.

> With `GSI_TOKEN` set, a hand-copied repo cfg has no token and its packets get
> `401 Invalid GSI token`; install the generated config (or paste its `auth`
> block) instead.

**Verify:** play a **demo** or **spectate** for full all-player data (a normal
live match only exposes the local player). The server logs
`[chudhud] source changed to gsi` and `[gsi] de_mirage phase=live players=10`
(on map/phase/player-count changes, not every packet); `GET /api/health` returns
`ok: true`, `source: "gsi"` and a recent `lastGsiAt` (ms, not `0`). Smoke test:
start a clean server with `MOCK=0` on another port and POST
`apps/server/test/fixtures/gsi-mirage.json` to `/gsi` with
`Content-Type: application/json` (other content types get HTTP 415
`Expected application/json`); `/api/state` should show `map: Mirage`,
**`round: 18`** (1-based display round), `AURORA 9` vs `VANTA 7`, bomb
`planted`, countdown `28.5`, and a `winProbability` value. The cfg enables map,
`map_round_wins`, round, player, allplayers (id, match stats, state, weapons,
position), phase countdowns, bomb and allgrenades.

## 4. OBS setup

Add one **Browser Source** per route: URL `http://127.0.0.1:31982/hud` (or
another route below), width `1920`, height `1080` (the stage scales itself to
the source size), **Custom CSS empty**, and **no `?bg=1`** on live sources
(`bg=1` adds a dark preview background; omit it for transparency).

| Route | Use |
| --- | --- |
| `/hud` | Main HUD: event line, scoreboard + win-probability bar, radar, team strips, focus pill + sponsor chip, bomb/defuse timer, round history. |
| `/scoreboard` | Full map scoreboard card: format, map, round, score, series dots, veto. |
| `/intermission` | Series score between maps, with veto. |
| `/starting-soon` | Pre-match team card (`MAP TBD` if no map is known yet). |
| `/lower-third` | Compact bottom-left match bar with score. |
| `/radar` | Large standalone radar (the 300px radar zoomed 2.4×; 1.9× below 800px height to fit 720p). |
| `/control` | Operator control room (not for program). |

Production routes render nothing until a state exists (mock, GSI or restored
snapshot), do not read identity URL flags or `event`/`stage`/`sponsor`, and
`/scoreboard`, `/intermission`, `/starting-soon` always show a logo slot
(falling back to the short name). Unknown paths redirect to `/hud`.

### Identity URL flags (main `/hud` route)

Player photos, team logos and the other optional overlay pieces (utility pips/
kit badges, series dots, sponsor chip, win-probability bar, waiting card) are
independent and collapse completely when missing — no initials, placeholder
boxes, empty wrappers or reserved space:

| Parameter | Values | Effect |
| --- | --- | --- |
| `photos` | omitted/off, `manual`, `1`/`true` (aliases of manual), `steam` | Gates the **focus-pill** portrait. `manual` and `steam` are both enable flags for the resolved player photo; the server picks one image per player with precedence control-plane override > local manifest > Steam avatar cache. There is no separate source filter. |
| `cams` | `1` | Shows the focused player's `cam` URL (image or MJPEG) in the focus pill; wins over the photo when both are enabled and present. |
| `logos` | `0` hides; default shows | Team logos in the scoreboard team blocks and strip headers when a team has one; with `logos=0` (or no logo) no logo tile is shown. |
| `flags` | `1` | Shows the 2-letter country code in team-strip rows and the focus pill (from roster overrides). |
| `realnames` | `1` | Shows the real name in team-strip rows and the focus pill (from roster overrides). |
| `bg` | `1` | Preview background (and the only mode that shows the waiting card before data arrives); never on a live source. |

Team-strip rows render a portrait whenever a player has a photo (control plane,
local manifest or cached Steam avatar) regardless of the `photos` flag; without
a photo the portrait tile is omitted. The focus pill is the only other media
spot and needs `photos=manual|steam` (photo) or `cams=1` (cam, which wins); it
has no fixed minimum width and shrinks to its contents when media and/or the
sponsor chip are absent. Combine flags with `&`, e.g.
`/hud?photos=manual&cams=1&logos=1&realnames=1&flags=1`.

With no game state, `/hud` without `?bg=1` (the OBS/live form) renders nothing
and stays fully transparent; only `?bg=1` previews show the waiting card.

**Refresh overlays:** `Shift+R` in the control room (while not typing in a
field) or `POST /api/refresh` reloads every connected overlay (OBS browser
sources). The **control room page reloads too** – save edits first.

## 5. What the HUD shows (compact glass v3 layout)

The 1920×1080 stage uses an Apple-like minimal glass look over the ChudHUD
broadcast structure: frosted dark translucent panels (`backdrop-filter:
blur(20px) saturate(140%)`, hairline borders, soft diffuse shadows, continuous
radii), SF-style system typography (`SF Pro Display`/`SF Pro Text` →
`-apple-system` → `Segoe UI Variable`/Segoe UI → Inter; semibold names and
numbers, quiet 10–11px secondary labels, tabular numerals, no condensed display
fonts), and colour reserved for meaning: team accents (CT `#4da3ff`, T
`#ffb340`, swapping at halftime unless overridden), health (green `#30d158`,
amber `#ff9f0a` at ≤ 50, red `#ff453a` at ≤ 25) and green money/live
`#30d158`. Layout at 1920×1080: event line top-centre 14; 780×76 scoreboard
(`radius 18`) top-centre 14 with the win-probability bar below; 300px radar
card top-left 14 (`radius 18`); 300px team-strip cards left/right 14 anchored
to the bottom corners (bottom 16, `radius 16`); 58px focus pill bottom 16
centre (`radius 29`); bomb timer / round history 12px-radius cards centred at
top 164. Keep the centre clear.

- **Glass density / readability**: panels are ~85% opaque (`rgba(17, 18, 23,
  0.85)`) because a transparent OBS browser source cannot blur the CS2 capture
  behind it — that keeps text readable over bright gameplay (sky, sand,
  white walls). Secondary text is 68% white, tertiary 56%. The event line and
  the win-probability caption each sit on a dark translucent capsule/pill so
  they stay legible over gameplay.
- **Event line (above the scoreboard)**: 11.5px semibold secondary text in a
  dark translucent capsule:
  `match.event` and `match.stage` joined with ` · ` when present; neutral
  fallback `<format> · MAP <n>` (e.g. `BO3 · MAP 2`, never the tool's name).
- **Scoreboard (780×76 frosted card)**: five-column grid
  `1fr 60px 144px 60px 1fr` — team block | score | clock | score | team block.
  Each team block: 30px logo tile (only when `logos` is on and a logo exists),
  21px semibold team name, and a sub-line with the side label (`CT`/`T`),
  `N ALIVE`, series dots for BO3/BO5 and equipment value (`$12.5k`). Loss bonus
  (LB) is no longer shown on the HUD. Centre: 38px semibold scores, 26px clock
  (red when ≤ 10 s in a live round), `ROUND x/y` and the phase label (`FREEZE
  TIME`, `LIVE`, `ROUND OVER`, `MAP OVER`, `PAUSED`, `WARMUP`, `WAITING`). The
  right block is mirrored.
- **Win-probability bar (under the scoreboard)**: server-computed round win
  probability (`winProbability`, 0..1 for the CT side) mapped onto the left and
  right teams: a 5px split bar (backed by a dark track with a hairline outline)
  in the two team colours with a `<left>% WIN PROBABILITY <right>%` caption in
  a small dark pill (caption 10.5px, percentages 11.5px). It is an explicit
  model estimate, not GSI data, and is hidden whenever no estimate is available.
- **Team strips (300px frosted cards, bottom corners)**: 40px header with a
  team-colour dot, optional 20px logo (`logos` flag), team name, side label,
  inline team utility pips (rendered only when the team actually has utility)
  and green total team money (no separate utility band). Up to five 50px player
  rows: inline observer slot number, optional 34px rounded portrait tile
  whenever the player has a photo (no placeholder when missing; rows show
  photos regardless of `photos=...`), name, real name (`realnames=1`), country
  (`flags=1`), green money; second line with HP number (white; at ≤ 25 the
  white numeral sits on a translucent red chip; skull when dead), armor/helmet,
  K/D/A, primary weapon silhouette, monochrome utility pips and defuse kit (the
  badge wrapper renders only when the player has grenades or a defuse kit); a
  3px health-colour line runs along the row bottom sized to HP. The focused
  row gets a 10% white tint plus a 3px team-colour accent bar on its inner edge
  (mirrored on the right strip); dead rows dim to ~78% with skull markers
  (over the portrait and beside the name). The right strip
  is mirrored (header order reversed, portrait on the outer right, rows
  right-aligned). Hidden roles (coach/observer) remove the row; partial GSI
  data yields fewer rows.
- **Focus pill (bottom-centre, 58px, radius 29, frosted glass)**: 40px avatar
  only when `photos=manual|steam` (or aliases) and a photo exists, or a 64×40
  cam when `cams=1` and a cam URL exists (cam wins over photo); HP number
  (white; at ≤ 25 the white numeral sits on a translucent red chip) and
  armor value; name; team short name and side; real name
  (`realnames=1`) and country (`flags=1`); active-weapon silhouette, name and
  ammo (clip / reserve; GSI `active`/`reloading` firearm, first loadout weapon
  as fallback); K/D/A + ADR (numerals 14px, labels 10px; ADR shows `—` until a
  positive accumulated value exists); a 3px health line along the bottom. The pill
  has no fixed minimum width: it shrinks to its content when media and/or the
  sponsor chip are absent. When the focused player changes, the pill swaps with
  a 160ms fade/slide keyed by Steam ID.
- **Sponsor chip**: when `match.sponsor` is set, an inline chip appears at the
  right end of the focus pill (inside the pill — there is no separate strip
  below and the pill does not lift). The value is plain text, or an image when
  it starts with `http(s)://`, `data:` or `/` (e.g. `/assets/sponsors/dhl.png`);
  bare relative paths show as text. There is no default or mock sponsor.
- **Radar (300px frosted card, top-left 14, radius 18)**: header overlay with
  the series pill and map name + `MAP n` (subtle scrims), real map art
  (SimpleRadar for Cache/Dust II/Mirage/Nuke, CS2 overview art for the rest) or
  a schematic for unknown maps, white-ringed numbered markers = observer slot
  + 1 (matching the strip slot numbers), focused ring, heading arrows, bomb
  pulse, frozen death X markers, utility (layered smoke puffs, flickering
  molotov glow + embers, in-flight grenade chips) and lower-floor art on
  Nuke/Train/Vertigo from the focused player's height. Markers, the bomb,
  headings and in-flight grenade chips are driven every animation frame by the
  overlay motion tracker (`radar-motion.ts`: velocity prediction + critically
  damped correction; snaps on teleport / round / map change) so they stay
  smooth at display refresh rate even at the ~5 Hz live GSI cadence. Reduced
  motion disables CSS transitions/pulses, not the radar position tracking.
  Footer legend: left short name + side, right short name + side, `A / B`.
- **Bomb timer / round history (top 164, centred, 12px-radius cards; below the
  event capsule + win-probability caption)**: the
  bomb timer shows `BOMB PLANTED · SITE A|B` with countdown and progress bar,
  `DEFUSING · SITE …` in blue while GSI reports `bomb.state = "defusing"`, or
  `BOMB DROPPED` for a dropped bomb; it is hidden while paused. Round history
  appears only during paused/timeout phases: last 12 rounds coloured by winner,
  each with a bomb / defuse / time / elimination icon (unknown endings use the
  elimination icon). Methods come from GSI `map.round_wins` when present (needs
  `map_round_wins "1"` in the cfg), else from `round.bomb` / previous bomb
  state; winners come from score changes. The site suffix is inferred from the
  bomb position and only appears on calibrated maps; round numbers are the
  displayed 1-based rounds.
- **Rounds, overtime and warmup**: displayed rounds are 1-based (`map.round + 1`
  while live/freezetime, `map.round` once over/gameover), so the Mirage fixture
  shows `ROUND 18/24`. Overtime is MR3 (six-round blocks, first to four); the
  scoreboard keeps counting past regulation (`ROUND 25/24`, …) with no separate
  OT badge. `phase` can be `warmup`, `freezetime`, `live`, `over`, `gameover`,
  `paused` or `unknown` (shown as the scoreboard phase label).
- **Nothing shown before data / no tool branding**: with no state, `/hud`
  without `?bg=1` (the OBS/live form) renders nothing and stays fully
  transparent; only `?bg=1` previews show a neutral waiting card (`Waiting for
  game data` / `Connecting to HUD server` with connection status) without tool
  branding. The event-line fallback is neutral, there is no mock sponsor, and
  the ChudHUD name appears only in the browser tab title, the control room
  header and the server logs/window titles. There is no separate LIVE/STALE
  badge on the overlay.
- **Optional elements collapse completely**: team logos, utility wrappers/
  badges/kit, series dots, the sponsor chip, focus media, the win-probability
  bar and the waiting card are omitted when absent — they never reserve empty
  space or leave empty gaps.

## 6. Local layer mode (no OBS)

`apps/layer` is an Electron host that draws the HUD on a display: frameless,
transparent, always-on-top, click-through by default. It appears on the Windows
taskbar as **ChudHUD layer** with the app icon (click to minimize/restore,
right-click → Close) and can be minimized like a normal window. The window
stays focusable (Windows hides non-focusable windows from the taskbar); the
mouse remains click-through.

```powershell
npm.cmd run layer            # transparent overlay over the game
npm.cmd run layer:control    # resizable operator window on /control
```

- Run the server first (`npm.cmd run dev` or `npm.cmd start`). Defaults: server
  `http://127.0.0.1:31982`; layer route `/hud?photos=manual&logos=1` (focus-pill
  portraits and logos on; strip row portraits always show when a player has a
  photo; no cams, flags or real names); control route `/control`. The layer
  covers one display, ignores the mouse (the game stays playable) and retries
  the page load every 3 s on failure.
- Hotkeys: `Ctrl+Alt+Shift+M` toggles click-through (layer only; to inspect or
  interact with an area) – the console warns `[layer] could not register
  Ctrl+Alt+Shift+M` if it fails; `Ctrl+Alt+Shift+Q` quits.
- CS2 must be Windowed or Fullscreen Windowed; exclusive fullscreen bypasses the
  desktop compositor and the layer will not draw over the game. The control
  window and layer use separate Electron profiles and run side by side;
  re-launching an existing mode focuses it (single-instance lock).
- `--server` and `--url` must be valid `http(s)://` URLs; plain `http` to a
  non-loopback host logs a trusted-LAN warning. Both windows deny popups (links
  open in the system browser), restrict navigation/redirects to the server/URL
  origins, deny permission prompts and run sandboxed.

| Option | Env | Effect |
| --- | --- | --- |
| `--display=N` | — | Display index for the layer (`0` = primary, out-of-range clamps, default `0`). |
| `--route=/path` | — | Route loaded relative to the server. |
| `--url=http://...` | `HUD_URL` | Full URL; overrides `--route` and server. |
| `--server=http://host:port` | `HUD_SERVER` | Server base URL (e.g. another machine on a trusted LAN). |
| `--no-click-through` | — | Start with mouse interaction enabled instead of click-through. |

**Passing options on Windows/npm:** the root scripts wrap another `npm run`, so
`npm.cmd run layer -- --display=1` silently drops the flag on npm 11. Use one
of these forms instead (the extra `--` forwards args through the wrapper):

```powershell
npm.cmd run layer -- -- --display=1 --route=/radar
npm.cmd --workspace @chudhud/layer run start -- --display=1 --route=/control
$env:HUD_URL = "http://127.0.0.1:31982/hud?photos=manual&logos=1&cams=1"; npm.cmd run layer
```

## 7. Control room walkthrough (`/control`)

The header pill `Connected`/`Offline` reflects the page's **WebSocket to the HUD
server**, not GSI freshness (use *Live state* and `/api/health` for that).
Action bar: **Save overrides** (`PUT /api/match`, applies immediately and is
persisted), **Clear** (`DELETE /api/match`, overlay renders GSI/mock again),
**Refresh overlays (Shift+R)**, **Preview HUD** (`/hud?bg=1`) and **Preview with
identity** (`/hud?photos=manual&cams=1&logos=1&bg=1`). Notes appear beside the
buttons.

**Match:** Format (`BO1`/`BO3`/`BO5`), Map number (1–9), Left side (`Team A`/
`Team B`), **Event line** (max 80; event line above the scoreboard), **Stage**
(max 80; joined to the event line with ` · `), **Sponsor** (max 200; sponsor
chip at the right end of the focus pill – text or an image URL such as
`/assets/sponsors/dhl.png`; empty by default, no mock sponsor).
Left/right is fixed by *Left side* and never follows CT/T sides. **Team A /
Team B:** Name (max 40), Short name (max 5), Color (`#rrggbb`; blank = automatic
team-stable colour — team A blue `#4da3ff` / team B amber `#ffb340`, kept across
halftime), Logo URL (e.g.
`/assets/logos/a.png`), Series wins (0–9). Placeholders show the GSI value; a
blank field is not overridden, and clearing a field and saving removes that
override. **Veto:** *Add veto step* → map (e.g. `de_mirage`), action
(`Pick`/`Ban`/`Decider`), team (`—`/`A`/`B`), *Remove*. Blank-map rows are
dropped on save; up to 9 steps. Veto renders on `/scoreboard` and
`/intermission`.

**Save semantics:** the form edits a local draft until Save. Save **always**
writes Format, Map number and Left side from the form (defaults `BO1` / `1` /
`Team A` when nothing was saved before); Event line, Stage and Sponsor are sent
only when non-blank. A stored Map number override always wins, so automatic
map-number advance on map change only works while `mapNumber` is not overridden;
with the control room form, update **Map number** and **Series wins** yourself
at each map.

### Roster overrides

The *Roster* panel lists players in the current state (GSI, or the mock match):
team, nickname, SteamID plus **Real name** (max 64), **Country** (2 letters,
uppercased on save), **Photo URL**, **Cam URL** (image or MJPEG; full URL or
`/assets/...`) and **Role** (`Player` default/not sent, `Coach`, `Observer`).

`coach` and `observer` players are hidden from HUD strips, radar, team totals
(money, equipment value, alive count) and the observer list. After saving such
a role the row also disappears from the control room roster; change it back via
the API or *Clear*. Player photos show in team-strip rows and the focus pill
whenever a photo exists; focus-pill cams need `cams=1` in the overlay URL and
win over the photo, and the focus-pill photo itself needs `photos=manual` or
`photos=steam`. Before any GSI packet there are no real-player rows, so prepare
players via the manifest or match API:

```powershell
$body = @{
  format = "BO3"; mapNumber = 2; leftTeamId = "a"
  event = "IEM Cologne 2023 | Day 10"; stage = "Grand Final"; sponsor = "DHL"
  teams = @{ a = @{ name = "Team Liquid"; shortName = "TL"; color = "#4cc9f0" } }
  players = @{ "76561198000000001" = @{ realName = "Noah Varga"; country = "SE" } }
} | ConvertTo-Json -Depth 6
Invoke-RestMethod -Method Put -Uri "http://127.0.0.1:31982/api/match" -ContentType "application/json" -Body $body
```

Validation errors return HTTP 400 with field paths (e.g. `teams.a.color: expected
#rrggbb`, country must be 2 characters, unsafe asset URLs rejected, unknown
keys rejected). `PUT` replaces all overrides; `PATCH` deep-merges (teams and
player entries merge per key, `veto` replaces); `DELETE /api/match` clears.

### Local assets manifest and Steam avatars

Put logos/photos/cam stills in `apps/server/assets` (or `ASSETS_DIR`), copy
`manifest.example.json` to `manifest.json` and edit:

```json
{
  "teams": { "a": { "logo": "logos/team-a.png" }, "FUT ESPORTS": { "logo": "logos/fut.png" } },
  "players": { "76561198000000001": { "photo": "players/example.png", "cam": "cams/example.jpg" } }
}
```

- **Team keys** match the sticky id (`a`/`b`), team name or short name,
  case-insensitively, against the underlying GSI/mock team – **not** a
  control-plane name override (use `a`/`b` when in doubt). **Player keys** are
  SteamID64. **Values** are relative paths inside the assets folder (become
  `/assets/...`), safe root-relative paths (`/assets/...`), `http(s)://` URLs or
  `data:image/(png|jpeg|gif|webp|avif);base64,...` URIs. Other schemes
  (`blob:`, `file:`, `javascript:`, …), protocol-relative `//host`, backslashes
  and `..` traversal (including percent-encoded) are rejected.
- The schema is strict: only `teams` (`logo`) and `players` (`photo`, `cam`);
  unknown keys, empty values, over-long values (> 2048 chars), more than 64
  team keys or 256 player keys reject the whole manifest. UTF-8 BOM is
  tolerated; a missing file means "no assets". The same URL safety check applies
  to `logo`/`photo`/`cam` match overrides (max 512 chars).
- **Reload manifest** in the control room or `POST /api/assets/reload` applies
  changes without restart; a failed reload returns 400 and keeps the previous
  manifest active. Removing an entry clears that artwork. **Precedence:**
  control-plane overrides > manifest > Steam avatar cache > GSI; manifest values
  are never written into `state.json` (they apply at render time).
- **Steam avatars (optional, pre-event):** set `STEAM_API_KEY`, make sure the
  players are in the state, then run
  `Invoke-RestMethod -Method Post http://127.0.0.1:31982/api/photos/steam`
  (`GET` reports `hasApiKey` and `cached`). There is no control-room button;
  without a key or players it returns `skipped` (`no-api-key` / `no-players`).
  Avatars are cached in `apps/server/data/steam-avatars.json` (loaded on boot)
  and Steam is never called per packet.

### OBS scenes, observer and live state

Enable OBS → Tools → WebSocket Server Settings → *Enable WebSocket server*
(default port 4455). Set `OBS_WS_PASSWORD` if auth is on; `OBS_WS_URL=off`
disables scene control. The panel polls every 4 s and shows `connected`/
`offline`, the real scene list and the program scene. Click a scene or press
`1`–`9` to switch program: scenes are listed in OBS Scenes-dock order (top to
bottom) and the number matches the label on each scene button. Keys are ignored
while typing in an input/select or with Ctrl/Alt/Meta held. The server
reconnects with backoff; an offline OBS never affects the HUD (the offline hint
includes the specific reason, e.g. missing WebSocket server, OBS Safe Mode,
rejected password or RPC version mismatch).

**Individual observer:** launch CS2 (or the demo client) with `-netconport 2020`
(Steam → CS2 → Properties → Launch Options), or set `CS2_CONSOLE_PORT` to match;
`CS2_CONSOLE=off` disables observer control (buttons then return HTTP 503).
**Previous**/**Next** send `spec_prevplayer`/`spec_nextplayer`; clicking a roster
button sends `spec_player "<in-game name>"`. Only those three allowlisted
commands exist. Connection failures (`Could not reach CS2 netcon`, e.g.
`ECONNREFUSED`) appear as a control-room error and change nothing else.
`GET /api/observer` shows the configured host, port and `-netconport` hint.

**Live state** shows the current snapshot: Source (`mock`/`gsi`), Map, Score,
Round (display round), Clock, Phase (incl. `warmup`); it updates only when
snapshots arrive over WebSocket.

## 8. Automation APIs (auto-scene, triggers, OBS items, auto-observer)

These have no control-room buttons; drive them with PowerShell, macros, a
Stream Deck or Bitfocus Companion. On a remote machine with `CONTROL_TOKEN`
set, mutating calls need the token (see Security).

### Automatic OBS scene switching (opt-in, off by default)

`GET/PUT/DELETE /api/production/auto-scene` manages a strict, persisted mapping
stored in `data/auto-scene.json` (`AUTO_SCENE_FILE`); PUT validates and writes
it, DELETE writes `{}`. An empty config or missing file does nothing. `GET`
also returns `lastAutoScene` (`{ at, event, target, scene, preset }` or null) and
`warning`; `/api/production` includes the same under `autoScene`.

```powershell
$cfg = @{
  enabled = $true; minIntervalMs = 1000
  scenes = @{ live = "HUD Live"; roundOver = "preset:map-break"; mapChanged = "{map}"; bombPlanted = "HUD Bomb" }
} | ConvertTo-Json -Depth 4
Invoke-RestMethod -Method Put -Uri http://127.0.0.1:31982/api/production/auto-scene -ContentType "application/json" -Body $cfg
```

- Events: `mapChanged`, `matchOver`, `roundOver`, `bombPlanted`, `bombDefused`,
  `timeout`, `warmup`, `freezetime`, `live` (other keys → HTTP 400). Only
  transitions between consecutive snapshots trigger; priority when one packet
  fits several: `mapChanged` > `matchOver` > `roundOver` > `bombPlanted` >
  `bombDefused` > `timeout` > `warmup` > `freezetime` > `live`. The first
  snapshot after boot never triggers a switch, and **mock/dev states never
  drive OBS** (transitions from or to `source: mock` are ignored).
- Targets: a literal OBS scene name; `{map}` → the map scene for
  `match.mapNumber` (`03 Map 1`, `04 Map 2`, `05 Map 3`); or `preset:<id>` with
  `pre-show` (`01 Pre-show`), `veto` (`02 Draft + Veto`), `map` (`{map}`),
  `timeout` (`06 Timeout`), `map-break` (`07 Map Break`), `post-match`
  (`08 Post-match`), `radar` (`09 Radar`), `desk` (`10 Desk + Lower Third`).
  Presets and `{map}` target the reference scene names; use literal names for
  your own collection.
- `enabled: false` disables switching even with scenes mapped; `minIntervalMs`
  (0–60000, default `1000`) debounces switches. A scene only switches when OBS
  is connected, the scene exists in OBS (otherwise `warning` names it and no
  switch happens) and the target resolves (an unknown `preset:<id>` sets
  `warning`). Success logs `[auto-scene] <event> -> <scene>`; failures log a
  warning and never affect the HUD.

### OBS scene items, inputs and error codes

- `GET /api/production/scene-items?scene=<name>` lists a scene's items
  (`sceneItemId`, `sceneItemIndex`, `sourceName`, `sourceUuid`, `inputKind`,
  `enabled`, `locked`). `POST /api/production/item` with
  `{ "sceneName": "…", "sourceName": "…", "enabled": true|false }` shows/hides
  a source in a scene. `POST /api/production/input/refresh` with
  `{ "inputName": "…" }` refreshes an input (e.g. a Browser Source or media
  source).
- `GET /api/production` returns the OBS status: `configured`, `connected`,
  `url`, `scenes`, `currentScene`, `previewScene`, `studioMode`, `sceneItems`,
  `inputs`, `obsStudioVersion`, `obsWebSocketVersion`, `negotiatedRpcVersion`,
  `error`, `errorCode`.
- With `OBS_WS_URL=off` these endpoints return 503 (OBS disabled). OBS request
  failures map to 404 (scene/item/input not found), 409 (OBS rejected the
  request), 503 (`retry: true`, e.g. not ready/authentication) or 502; a
  non-OBS failure (e.g. not connected) returns 503 with the OBS status.

### Keyed HTTP triggers (Stream Deck / Companion)

`GET /api/triggers` lists built-ins (`refresh`, `observer-next`, `observer-prev`,
`assets-reload`) plus your optional `TRIGGERS_FILE`; `POST /api/trigger/<id>`
runs one. Edit `data/triggers.json` (re-read on every request, no restart):

```json
{
  "triggers": {
    "scene-live": { "label": "OBS: Live", "action": "scene", "scene": "HUD Live" },
    "cam-off": { "label": "Hide cam", "action": "item", "sceneName": "HUD Live", "sourceName": "Cam 1" },
    "refresh-cam": { "label": "Refresh cam", "action": "input-refresh", "inputName": "Cam 1" },
    "focus-n0va": { "label": "Focus n0va", "action": "observer-focus", "steamId": "76561198000000001" },
    "install-gsi": { "action": "gsi-install" }
  }
}
```

- IDs match `[A-Za-z0-9._-]{1,64}`; custom entries override built-ins by id.
  Allowed fields are strict: `label` (max 80), `action`, `scene`, `sceneName`,
  `sourceName`, `enabled` (boolean), `inputName` (each max 200), `direction`,
  `steamId` (max 64). A missing file means built-ins only; a malformed file
  makes `GET /api/triggers` and trigger calls fail with HTTP 500 and the reason.
- Actions: `refresh` → `{ refreshed }`; `assets-reload` → `{ summary }`; `scene`
  (needs `scene`) → `{ scene, obs }`; `item` (needs `sceneName` + `sourceName`;
  optional `enabled`; omitted = toggle current visibility) → `{ item, state: {
  on }, obs }`; `input-refresh` (needs `inputName`) → `{ inputName, refreshed }`;
  `observer-step` (needs `direction: "next" | "prev"`) → `{ command, output }`;
  `observer-focus` (needs `steamId`, player in roster) → `{ command, player,
  output }`; `gsi-install` → `{ installed }` (same detection/install as
  `/api/gsi/install`).
- Status codes: 404 unknown trigger, player not in roster or scene item not
  found; 503 when OBS or observer control is disabled by env
  (`OBS_WS_URL=off`, `CS2_CONSOLE=off`); 500 for runtime failures (netcon
  unreachable, no CS2 install found, malformed triggers file); OBS request
  errors use the OBS mapping above (404/409/503/502). Example:
  `Invoke-RestMethod -Method Post http://127.0.0.1:31982/api/trigger/refresh`.

### Heuristic auto-observer (default off)

The server can rank alive players from live round signals (round kills, damage,
headshots, bomb carrier, proximity to the planted bomb, defuse kit, clutch,
tie-breakers) and either only suggest a player or send the same allowlisted
`spec_player "<name>"` command the observer buttons use.

- `GET /api/observer/auto` → `{ file, status }` with `enabled`, `mode`,
  `config`, `suggestion` (or null), `candidates` (top 5 with scores/reasons),
  `currentFocus`, `candidateSince`, `lastSwitchAt`, `lastSwitchSteamId`,
  `lastError`, `manualHoldUntil`, `switches`, `inFlight`.
- `PUT /api/observer/auto` accepts any subset of the strict config and merges
  it into the current settings, then writes `data/auto-observer.json`
  (`AUTO_OBSERVER_FILE`). Defaults: `enabled: false`, `mode: "suggest"`,
  `minDwellMs: 6000` (0–120000), `margin: 0.35` (0–10 hysteresis),
  `cooldownMs: 4000` (0–120000), `manualHoldMs: 15000` (0–600000). Invalid
  config → 400; file write failure → 500 (settings still apply in memory).
- `suggest` mode only computes the suggestion. `auto` mode (with `enabled:
  true`) may send `spec_player` when the suggested player leads, after
  `minDwellMs` and by at least `margin`, subject to `cooldownMs`, an operator
  focus change being honoured for `manualHoldMs`, and a dead-player guard. It
  fails soft (records `lastError`) when netcon is unavailable.
- `POST /api/observer/auto/accept` applies the current suggestion once,
  bypassing dwell/cooldown/manual hold: 200 `{ ok, player, snapshot }`, 409 no
  alive candidate, 503 observer control disabled, 502 netcon send failed.
- Settings are loaded at boot from `data/auto-observer.json` and logged as
  `[auto-observer] loaded … (enabled=…, mode=…)`.

## 9. Persistence and recovery

State lives in `apps/server/data/state.json` (data folder override `DATA_DIR`,
file override `STATE_FILE`; version 3, written via temp file + rename about 2 s
after changes and on graceful shutdown). `data/` and local assets are gitignored.

| Item | Survives restart? | Notes |
| --- | --- | --- |
| Match overrides (format, map number, left side, event, stage, sponsor, teams, series wins, colors, logos, veto, player real name/country/photo/cam/role) | Yes | Saved even before the first GSI packet (pre-show setup); stored separately from the snapshot. |
| Last GSI snapshot | Yes | Stored **without** overrides/manifest assets, so clearing overrides still falls back to GSI. |
| Sticky assignment (SteamID → A/B) and ADR counters | Yes, with a GSI snapshot | Keeps teams on their side across halftime; ADR accumulates server-side. |
| Mock data / Steam avatar cache / local assets manifest | Mock: never; others: yes/on disk | Mock is recreated at boot; avatars live in `apps/server/data/steam-avatars.json`; the manifest is re-read at boot and on reload. |
| Auto-scene / auto-observer config / custom triggers | Yes / on disk | `data/auto-scene.json` and `data/auto-observer.json` (`AUTO_SCENE_FILE`, `AUTO_OBSERVER_FILE`) load at boot; `data/triggers.json` (`TRIGGERS_FILE`) is read on every call. |

- **`MOCK` on (default):** a saved GSI snapshot is restored (`source: gsi`) and
  mock does not run; otherwise the AURORA vs VANTA mock runs with saved
  overrides. **`MOCK=0`:** restores a saved snapshot + overrides if present;
  otherwise the state is empty and `/hud` renders nothing in OBS mode (only
  `?bg=1` previews show the *Waiting for game data* card; production routes
  render nothing). Saved overrides load either way.
- A missing, corrupt or different-version state file is ignored (clean boot).
  Stop the server and delete `state.json` for a fresh start (also discards
  overrides, assignment and ADR).

**Stale data:** after the first valid GSI packet, mock never resumes. If CS2
stops sending, the server keeps the last snapshot and overlays keep rendering
it; `/api/health` shows a `lastGsiAt` that stops advancing. There is **no
on-screen STALE badge** on the overlay – use `/api/health` or *Live state*.

## 10. Event-day runbook

**Pre-show prep**

1. `npm.cmd run build`; for a live show start with `MOCK=0` so the fake mock
   match can never reach the stream if GSI is late:
   `$env:MOCK = "0"; npm.cmd start`. (Mock mode is for designing with overrides;
   Clear before the show. Auto-scene ignores mock data either way.)
2. Install/update the GSI config: `GET /api/gsi/install` to see candidates,
   `POST /api/gsi/install` to write it (includes active port and `GSI_TOKEN` if
   set), then restart CS2. Launch CS2 Windowed/Fullscreen Windowed with
   `-netconport 2020`.
3. Prepare local assets (`manifest.json`, files) and press **Reload manifest**,
   or enter roster overrides via API/manifest; sync Steam avatars once if used.
   Player photos then show in strip rows whenever present and in the focus pill
   when `photos=manual|steam` is in the overlay URL (add `cams=1` for webcam
   feeds). Optionally set `CAPTURE_GSI=1` while testing.
4. Set Format, Map number, Left side, Event line, Stage, Sponsor, team
   names/short names/colors/logos, Series wins (0–0) and the veto. Press **Save
   overrides**.
5. In OBS: enable the WebSocket server, add browser sources (1920×1080, no
   `bg=1`, empty Custom CSS) and order scenes for keys `1`–`9`; confirm the
   control room lists scenes and shows `connected`. Optionally configure the
   auto-scene mapping (section 8).
6. Play a demo or watch a live packet; confirm `/api/health` (`source: gsi`,
   fresh `lastGsiAt`), overlay (the win-probability bar appears once an estimate
   exists), radar, observer buttons and OBS switching; press `Shift+R` once to
   verify overlays reload. Optionally test a trigger from `GET /api/triggers`.

**During the match**

- **Veto:** fill in the Veto editor when known; it shows on `/scoreboard` and
  `/intermission`.
- **Map transitions:** the HUD follows the GSI map name; round history resets on
  map change and ADR restarts per map. Without a stored `mapNumber` override,
  BO3/BO5 advance the map number by one on a map change (BO1 stays 1); with the
  control room form, update **Map number** and **Series wins** after each map.
  With auto-scene enabled, a map change switches to the `mapChanged` target.
- **Timeouts/pauses:** the bomb timer hides and Round History shows the last (up
  to 12) rounds with winner colour and a bomb/defuse/time/elimination icon.
- **Overtime:** the scoreboard keeps counting `ROUND x/y` past regulation (MR3,
  six-round blocks); round history resolves `round_wins` for global and
  per-overtime numbering. No separate OT badge is shown.
- **Halftime:** players stay on their sticky team A/B, left/right stays as
  chosen in *Left side*, and team colours are team-stable (team A keeps blue
  `#4da3ff`, team B keeps amber `#ffb340` — they do **not** swap with CT/T at
  halftime). Set `teams.a.color` / `teams.b.color` overrides in `/control` or
  `/api/match` to use event/team brand colours.
- **Tech pause / lost packets:** the last snapshot stays on screen. Restarting
  the server restores snapshot, assignment, ADR, overrides and the auto-scene /
  auto-observer configs – restart with `MOCK=0` so mock cannot appear if the
  save file is missing.
- **Series end:** update **Series wins** and switch OBS to the intermission or
  scoreboard scene with `1`–`9`. **Next series:** update or Clear overrides and
  enter new teams/veto. For a fully clean slate, stop the server, delete
  `STATE_FILE` and restart; a still-loaded snapshot stays visible until new GSI
  packets arrive.
- **Failover:** the HUD never depends on OBS or CS2 netcon; overlays reconnect
  to `/ws` with backoff (0.5 s → 5 s), OBS sources normally recover on their
  own, or use *Refresh overlays*. Keep a copy of `state.json`,
  `auto-scene.json`, `auto-observer.json` and your assets folder between shows.

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `/hud?bg=1` preview shows "Waiting for game data" (live `/hud` is simply transparent) | No GSI packet (`MOCK=0`), or cfg missing/wrong port | Confirm cfg in CS2 `cfg` folder (or `POST /api/gsi/install`), restart CS2, play a demo/spectate, check `uri`/`GSI_URI`, `/api/health` `lastGsiAt`, server log for `[gsi]`. |
| `/hud?bg=1` preview shows "Connecting to HUD server" (live `/hud` stays blank) | Overlay cannot open `/ws` (server down, wrong URL/port, or rejected by the Host/Origin guard) | Start the server, open `http://127.0.0.1:31982/hud?bg=1` (or Vite `localhost:5173` with server on 31982), refresh; for LAN use an IP-literal URL or `ALLOWED_HOSTS`. |
| HUD frozen on old data, or control room "Connected" but no data | CS2/demo stopped sending (mock never resumes); the pill only reflects WS to the HUD server | Check `/api/health` `lastGsiAt` and *Live state* Source/Map; resume GSI. No on-screen STALE badge exists. |
| `POST /gsi` returns `401 Invalid GSI token` | `GSI_TOKEN` is set but CS2 sends no/other token | Install the generated config (`POST /api/gsi/install` or `/api/gsi/config`) so the cfg has the matching `auth` token, restart CS2 – or unset `GSI_TOKEN`. |
| `POST /gsi` returns `415 Expected application/json` | Manual test without a JSON content type | Send `Content-Type: application/json` (CS2 GSI itself does). |
| Only the local player appears | Normal live match, not demo/spectator | GSI exposes only the local player outside spectator/demo; use a demo or spectator with `allplayers`. |
| AURORA vs VANTA on program | Mock active and no GSI/snapshot saved | Start with `MOCK=0`; make sure GSI packets arrive. |
| Round number looks one higher than GSI `map.round` | Display rounds are 1-based (`map.round + 1` while live/freezetime; `map.round` directly on `over`/`gameover`) | Expected: the Mirage fixture shows `ROUND 18/24`. |
| Event line shows only `BO3 · MAP 2` | Event line and Stage overrides are blank | Fill **Event line** / **Stage** (max 80 each) and Save; both show as `Event · Stage` (the fallback is neutral and never shows the tool name). |
| Sponsor chip missing | Sponsor blank, or no focused player (no players in state) | Set **Sponsor** (max 200). Use text, `http(s)://…`, `data:…` or `/assets/...` (bare relative paths show as text). |
| Win-probability bar missing | No win-probability estimate yet (state absent or `winProbability` omitted) | By design; check `/api/state` for `winProbability` once GSI/mock state is present. |
| Strip row portraits missing | No photo for that player in control plane, manifest or Steam cache | Add a photo to the manifest/override (rows show photos regardless of `photos=...`); reload manifest; check precedence control plane > manifest > Steam cache. |
| Focus-pill photo/cam missing, or logos missing | `photos`/`cams` flag off (rows still show photos); asset missing; precedence; manifest keyed by override name; `logos=0` | Add `photos=manual`/`photos=steam` and/or `cams=1` (logos show unless `logos=0`). Key manifest by `a`/`b`, GSI name/short name or SteamID; press `Shift+R` or **Reload manifest**. |
| Manifest reload returns 400, or override URL rejected | Invalid JSON, unknown key, `..`/backslash/protocol-relative URL, unsupported scheme (`blob:`, `file:`, `javascript:`), too many entries | Fix the file/value (allowed: relative path, `/...`, `http(s)://`, `data:image/...;base64,...`); the previous manifest stays active. |
| Radar has no markers / "RADAR CALIBRATION PENDING" / wrong art / wrong planted site | Map not in the calibrated set (Ancient, Anubis, Cache, Dust II, Inferno, Mirage, Nuke, Overpass, Train, Vertigo); site inferred from bomb position | Supported maps only; unknown maps fall back to a schematic with no calibration. Site is not overridable. |
| `POST /api/gsi/install` returns 400 | No existing CS2 cfg folder detected (no candidate with `exists: true`) or `cfgDir` does not exist | Check `GET /api/gsi/install` candidates; pass `{ "cfgDir": "<…>\\game\\csgo\\cfg" }`, or copy the output of `GET /api/gsi/config` manually. Restart CS2. |
| Auto-scene does nothing | No config, `enabled: false`, event unmapped, OBS offline, mock source, scene not in OBS, unknown `preset:<id>`, or first snapshot / within `minIntervalMs` | `GET /api/production/auto-scene` → check `config`, `lastAutoScene`, `warning`; PUT `{ enabled: true, scenes: { … } }`; check OBS `connected` and log `[auto-scene]`. |
| Auto-observer never switches | Disabled by default; `mode: "suggest"` only suggests; dwell/margin/cooldown/manual hold not met; CS2 netcon unreachable | `GET /api/observer/auto` → `status` (`mode`, `suggestion`, `lastError`, `manualHoldUntil`); PUT `{ "enabled": true, "mode": "auto" }`; use `POST /api/observer/auto/accept` for one-shot; check netcon. |
| Trigger returns 404 / 500 / 503 | Unknown id, player not in roster or scene item missing (404); runtime failure such as netcon unreachable, no CS2 install or malformed triggers file (500); OBS/observer disabled by env (503); OBS request errors map to 404/409/503/502 | Check `GET /api/triggers` and the response error; fix env (`OBS_WS_URL`, `CS2_CONSOLE`), CS2 netcon, OBS scene/item names or the triggers file. |
| Server exits with `EADDRINUSE` 31982 | Port already in use | Stop the other instance, or set `PORT` (then reinstall/update the GSI cfg via `/api/gsi/install` and update OBS URLs; the Vite dev proxy stays on 31982). |
| "Save failed" with field path | Validation (color not `#rrggbb`, country not 2 letters, short name > 5, event/stage > 80, sponsor > 200, unsafe asset URL, > 64 player overrides, etc.) | Correct the field and save again. |
| OBS panel offline, or keys `1`–`9` do nothing | OBS closed, WebSocket server disabled, wrong URL/password, OBS Safe Mode, or typing in a field | Enable Tools → WebSocket Server Settings; set `OBS_WS_URL`/`OBS_WS_PASSWORD`; restart the server (reconnects with backoff); click outside inputs; read the hint/`obs.error` for the specific cause. |
| Observer buttons fail (503), or focus command does nothing | CS2 not launched with `-netconport 2020`, wrong port, `CS2_CONSOLE=off`, or no spectator context | Add `-netconport 2020` and restart CS2; check `CS2_CONSOLE_PORT` and `GET /api/observer`; use focus while spectating (name must match the in-game name) or Previous/Next. |
| Layer not visible over CS2, or mouse interacts with it | Exclusive fullscreen, wrong `--display`, server not reachable, or click-through toggled | Use Windowed/Fullscreen Windowed; check `--display=N`; check the layer console for load retries; press `Ctrl+Alt+Shift+M` to toggle click-through. |
| Layer ignores `--display` / `--route`, or exits on start | npm swallowed the flag, or `--server`/`--url` is not a valid `http(s)` URL | Use `npm.cmd run layer -- -- --display=1` or `npm.cmd --workspace @chudhud/layer run start -- --display=1` (or `HUD_URL`/`HUD_SERVER`); pass a full `http://` or `https://` URL. |
| 403 `Host not allowed` / `Host header required` | Request Host is not loopback, the bind host, `ALLOWED_HOSTS`, or (LAN mode) an IP literal | Use `127.0.0.1`/`localhost`, or add the hostname to `ALLOWED_HOSTS`; in LAN mode prefer IP-literal URLs. |
| 403 `Origin not allowed` / `Cross-site requests are not allowed` / `Embedding is not allowed` | Cross-origin browser request (including a same-hostname page on another port), cross-site fetch or iframe/embed of HUD pages | Open overlays/control directly (OBS Browser Source is fine); allow trusted origins via `ALLOWED_ORIGINS` (full URL to pin a port, bare hostname to allow any port); do not embed HUD pages. |
| 401 `Control token required` from another machine | `CONTROL_TOKEN` is set; a non-GET request from a non-loopback address lacks the token | Send `x-control-token: <token>` or `?token=<token>` (loopback requests are trusted; the remote control-room page does not attach the token — operate `/control` on the host or use API/triggers with the token). |
| 403/401 from `GET /api/gsi/config` | `GSI_TOKEN` is set and the request is non-loopback; `CONTROL_TOKEN` is missing/wrong or not configured | Read the config on the host via loopback, or send `x-control-token`/`?token=` when `CONTROL_TOKEN` is set. |

## 12. Security notes

- **Request guard (HTTP and WebSocket upgrades):** every request needs a Host
  header matching loopback (`localhost`, `127.0.0.1`, `::1`), the bind host,
  `ALLOWED_HOSTS`, or — only when bound to a non-loopback address — an IP
  literal (`Host not allowed` otherwise), which blocks DNS-rebinding hostnames
  in every mode. A present `Origin` must match the request host **and port**
  (same-origin), or be allowed by `ALLOWED_ORIGINS` (`Origin not allowed`).
  `ALLOWED_ORIGINS` entries that are bare hostnames allow any port; full URLs
  match scheme, hostname and port exactly. `ALLOWED_HOSTS` only extends the
  allowed `Host` header names, not origins. Cross-site requests
  (`Sec-Fetch-Site: cross-site`) and framing/embedding destinations (`iframe`,
  `embed`, `frame`, `object`, `fencedframe`) are rejected with 403, so HUD
  pages cannot be embedded in other sites. Use `ALLOWED_HOSTS` /
  `ALLOWED_ORIGINS` when you deliberately serve a hostname other than loopback,
  the bind host or an IP literal.
- **`GSI_TOKEN`** makes `POST /gsi` require the matching `auth.token`
  (constant-time compare; mismatch/missing → `401 Invalid GSI token`; non-JSON
  content type → 415). Without it any accepted packet is processed.
- **`CONTROL_TOKEN`** protects LAN mode: when set, `POST`/`PUT`/`PATCH`/`DELETE`
  from non-loopback addresses must present `x-control-token` or `?token=`
  (otherwise `401 Control token required`). `/gsi` is exempt (use `GSI_TOKEN`
  there); `GET`/`HEAD`/`OPTIONS`, WebSocket `/ws` and overlay rendering stay
  open so remote OBS browser sources keep working. The one exception is
  `GET /api/gsi/config` while `GSI_TOKEN` is set: non-loopback reads require
  `CONTROL_TOKEN` (401 when configured but missing/wrong, 403 when no
  `CONTROL_TOKEN` is configured) so the generated config cannot leak the token.
  The control-room page does not attach the token, so make changes on the host
  machine or via API/triggers with the token.
- **Headers & WebSocket:** responses carry a strict Content-Security-Policy,
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, COOP `same-origin` and a Permissions-Policy
  disabling camera/microphone/geolocation; `/assets` responses add a sandbox
  CSP (`default-src 'none'; sandbox`). `/ws` is read-only, capped at 64 clients
  and 16 KiB frames, pinged every 30 s, and rejects upgrades for other paths.
  JSON errors never include stack traces.
- **Asset URLs:** manifest values and `logo`/`photo`/`cam` overrides must be
  `http(s)://`, `data:image/...;base64,...`, safe root-relative `/...` paths or
  relative paths inside the assets directory; unsafe schemes, protocol-relative
  URLs, backslashes and traversal are rejected.
- **LAN mode warning:** with `HOST=0.0.0.0` and no `CONTROL_TOKEN`, the HTTP
  API, control plane, `/gsi`, `/assets` and WebSocket are exposed to the LAN
  with **no authentication** (and `/api/gsi/config` is denied when
  `GSI_TOKEN` is set and no `CONTROL_TOKEN` exists). Even with
  `CONTROL_TOKEN`, read-only routes and overlays stay open except for the GSI
  config restriction above. Use LAN mode only on a trusted network, never
  port-forward it, and never expose ChudHUD to the internet. Never commit local
  assets, `manifest.json`, `data/`, `.env`, `STEAM_API_KEY`, tokens
  (`GSI_TOKEN`, `CONTROL_TOKEN`) or `OBS_WS_PASSWORD`.

## 13. FAQ, limits and licensing

- **What GSI does not provide:** killfeed events, defuse progress (only the
  binary `defusing` state), dropped defuse kits/weapons, ADR, veto/map list, and
  a direct planted site.
- **What ChudHUD derives instead:** ADR is accumulated server-side by keeping
  the highest `round_totaldmg` seen per player during each round and folding it
  in when the round advances (resets on map change, round rewind or round jump
  > 1); the planted site is the nearest bombsite to the bomb position
  (calibrated maps only); round methods come from GSI `map.round_wins` reasons
  (`*_defuse`, `*_bomb`, `*_elimination`, `*_time`) when the reason's side
  agrees with the team that scored, else from `round.bomb`/previous bomb state,
  else unknown (shown with the elimination icon); winners come from score
  changes. Money, equipment value, loss bonus, alive counts and timeouts left
  come from GSI fields (loss bonus stays in `/api/state` as
  `teams.*.lossBonus` but is not drawn on this HUD). `PlayerState.adr` is
  optional: it is omitted until at least one round is folded (the final round
  is folded at gameover) and the HUD shows `—` when absent or zero.
  `Weapon.active` / `magSize` come from GSI `state` / `ammo_clip_max`
  (firearms only; `reloading` counts as active; grenades are never flagged).
- **Win-probability bar / `winProbability`:** the server computes a
  logistic-model estimate of the CT side winning the current round (0..1) from
  live GSI state (alive counts, HP, clock, bomb state, equipment, pistol round,
  map side rate), adapted from `mortenlein/eon` (ISC, see
  `THIRD_PARTY_NOTICES.md`). It is a model estimate for the HUD, not GSI data;
  the bar shows `<left>% WIN PROBABILITY <right>%` and is hidden when no
  estimate is present. For custom tooling `/api/state` also carries `clan`,
  `burning`, `smoked`, `roundHeadshots`, `mvps`, `score`, `hasBomb`,
  `timeoutsRemaining`, `mapPhase`, `timeoutSide`, `bomb.planting`/`defusing`
  and `round.reason`; the bundled HUD does not render those extras.
- **Series data:** format/series wins come from GSI when present
  (`num_matches_to_win_series`, `matches_won_this_series`); veto, event, stage
  and sponsor are control-plane only. `map.num_rounds` is often missing in demo
  packets; the HUD falls back to 24.
- **Radar:** calibrated maps only (listed above); Nuke, Train and Vertigo switch
  to lower-floor art from the focused player's height. Unknown maps show a
  schematic.
- **Not yet available:** a packaged installer (run from the repo with Node);
  control-room buttons for GSI install, auto-scene, triggers and auto-observer
  (API/trigger only); full 10-player data from non-demo live games; a killfeed.
- **Licensing:** source code is MIT (see `LICENSE`). Bundled third-party and
  game art is not relicensed by MIT: Simple Radar images (`de_cache.webp`,
  `de_dust2.webp`, `de_mirage.webp`, `de_nuke.webp`, `de_nuke_lower.webp`) are
  © TLDR Media, all rights reserved and included for local/private use only;
  Counter-Strike 2 overview/radar images (`de_ancient.png`, `de_anubis.png`,
  `de_inferno.png`, `de_overpass.png`, `de_train.png`, `de_train_lower.png`,
  `de_vertigo.png`, `de_vertigo_lower.png`) and the weapon/grenade silhouettes
  depict Valve's game assets. Verify permission/licensing before distributing a
  build or using the art at a public event. See `THIRD_PARTY_NOTICES.md` for
  exact origins and the `mortenlein/eon` (win-probability model) and
  `drweissbrot/cs-hud` (icon glyphs) ISC notices. Player photos, team logos and
  cam feeds are not bundled; documentation screenshots may show demo imagery.

## 14. API quick reference (scripting)

On `http://127.0.0.1:<PORT>`: `GET /api/health`, `GET /api/state`,
`POST /api/refresh`, `GET`/`PUT`/`PATCH`/`DELETE /api/match`, `GET /api/assets`,
`POST /api/assets/reload`, `GET`/`POST /api/photos/steam`, `GET /api/production`
(includes `autoScene`), `POST /api/production/scene`,
`GET /api/production/scene-items`, `POST /api/production/item`,
`POST /api/production/input/refresh`, `GET`/`PUT`/`DELETE
/api/production/auto-scene`, `GET /api/observer`, `POST /api/observer/focus`,
`POST /api/observer/step`, `GET`/`PUT /api/observer/auto`,
`POST /api/observer/auto/accept`, `GET /api/gsi/config`, `GET`/`POST
/api/gsi/install`, `GET /api/triggers`, `POST /api/trigger/<id>`. Transport:
`POST /gsi` (`Content-Type: application/json`, `auth.token` when `GSI_TOKEN` is
set) and `WS /ws`. Request/response shapes are described in the sections above.
