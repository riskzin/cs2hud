# ChudHUD — CS2 HUD

**ChudHUD** is a clean, information-first **CS2 HUD** for OBS and tournament
production: a Counter-Strike 2 spectator HUD that ships as a local graphics
package with a GSI receiver, a control plane, and overlay routes for broadcast.

> Looking for the CS2 HUD repo? ChudHUD is the same project (formerly `cs2-hud`).
> Search terms: ChudHUD, CS2 HUD, Counter-Strike 2 HUD, CS2 spectator HUD, CS2 GSI overlay.

- GSI receiver with validation, normalization, WebSocket broadcast and restart
  recovery
- A 1920×1080 React overlay: a compact, Apple-like minimal glass HUD (SF-style
  typography, frosted translucent panels, hairline separators, bottom-anchored
  team strips, pill focus bar, 300px radar with utility, bomb/defuse timer and
  round history) with BLAST-2021-inspired touches — a live win-probability bar
  under the scoreboard, an event/stage line above it and a sponsor chip in the
  focus pill
- Control room: match/roster/series overrides (including event line, stage and
  sponsor), local assets manifest, OBS scene control, observer focus and
  refresh-all
- Independent opt-in toggles for **player photos**, **team logos** and **webcams**
  (each collapses when absent)
- Production routes: scoreboard, intermission, starting soon, lower third, radar

## Screenshots

> Current look (compact glass v3). More states live in `tests/visual/baselines/`.

![HUD over CS2 on Cache, with local player photos and team logos](docs/hud-cache.jpg)

*Cache, live CS2 demo with the local assets manifest (photos + logos).*

![HUD on Nuke, without player photos](docs/hud-nuke.jpg)

*Nuke, plain GSI (preview background): missing photos/webcams collapse instead
of leaving holes. Team names and player photos are shown for demonstration and
are not bundled.*

## Quick start

```bash
npm install
npm run dev
```

Open:

- Overlay preview: <http://localhost:5173/hud?bg=1>
- Transparent overlay: <http://localhost:5173/hud>
- Control room: <http://localhost:5173/control>

The server runs on `http://127.0.0.1:31982`; Vite proxies `/api` and `/ws` to it.

The HUD starts on **mock data** and automatically switches to live GSI on the
first valid packet. Control-room overrides and local assets apply to mock data
too, so you can design without CS2 running. Set `MOCK=0` to start with no mock
data:

```powershell
$env:MOCK = "0"; npm run dev
```

## Production build

```bash
npm run build
npm start
```

Then open <http://127.0.0.1:31982/hud>. The server serves the built overlay and
the WebSocket on one port.

For OBS, add a **Browser Source**:

- URL: `http://127.0.0.1:31982/hud`
- Width: `1920`
- Height: `1080`
- Custom CSS: empty

The HUD scales itself to any browser-source resolution while keeping the
1920×1080 design stage.

## Local layer (no OBS)

`apps/layer` is a small Electron host that puts the HUD straight on your desktop:
a frameless, transparent, click-through, always-on-top window covering one
display.

```bash
npm run layer            # overlay over the game
npm run layer:control    # operator/control window
```

- **CS2 must run in Windowed or Fullscreen Windowed.** Exclusive fullscreen
  bypasses the desktop compositor, so no external window can draw over it.
- The layer loads `/hud?photos=manual&logos=1`, so manifest photos and logos show
  by default and collapse when a player/team has no asset.
- The layer ignores the mouse, so the game stays fully playable underneath.
- The layer shows on the Windows taskbar as **ChudHUD layer** with the app icon
  (click to minimize/restore, right-click → Close).
- Hotkeys: `Ctrl+Alt+Shift+M` toggles click-through (to inspect an area),
  `Ctrl+Alt+Shift+Q` quits the layer.
- Multiple monitors: `npm run layer -- -- --display=1` (0 is primary). npm 11
  needs the extra `--` to forward flags through the root script; the direct
  form `npm --workspace @chudhud/layer run start -- --display=1` also works.
- Other routes: pass `--route=/control` or a full `--url=...` the same way.
- Point it at another machine: pass `--server=http://192.168.1.50:31982` the
  same way.

The control window is resizable and independent, so it can stay open next to the
game while the layer covers the display.

## Production overlays

| Route | Use |
| --- | --- |
| `/scoreboard` | Full map scoreboard with series dots and veto |
| `/intermission` | Series score between maps |
| `/starting-soon` | Pre-match team card |
| `/lower-third` | Compact bottom-left match bar |
| `/radar` | Large standalone radar |

Add `?bg=1` for a preview background; omit it for transparency. The control room
lists all of them and can force a refresh of every connected overlay
(`POST /api/refresh`, or `Shift+R` on `/control`).

### OBS control

The server speaks obs-websocket v5 to OBS (Tools → WebSocket Server Settings).
`GET /api/production` returns the connection state and scene list; `POST
/api/production/scene` with `{ "scene": "Scoreboard" }` switches the program
scene. The control room renders the real scene list, highlights the live scene,
and maps keys `1`–`9` to the first nine scenes.

```powershell
$env:OBS_WS_URL = "ws://127.0.0.1:4455"   # default; "off" disables
$env:OBS_WS_PASSWORD = "…"                # only if OBS requires auth
npm.cmd start
```

When OBS is closed the control room shows an offline hint; the HUD itself is
unaffected.

### Local assets

Put logos, photos and webcam stills in `apps/server/assets`, list them in
`manifest.json` (see `assets/manifest.example.json` and `assets/README.md`), and
they are served at `/assets`. Team keys match the sticky id (`a`/`b`), name or
short name; player keys are SteamID64. Values are relative paths or absolute
URLs. **Reload manifest** in the control room (or `POST /api/assets/reload`)
picks up changes without restarting. Precedence: control-plane overrides >
manifest > Steam cache > GSI.

### Observer control

Launch CS2 (or the demo client) with `-netconport 2020`:

```powershell
# Steam → CS2 → Properties → Launch Options
-netconport 2020
```

The control room then offers **Previous**/**Next** and a per-player focus list;
the server sends `spec_player`, `spec_nextplayer` or `spec_prevplayer` over
netcon. Only those commands are exposed. Set `CS2_CONSOLE=off` to disable, or
point `CS2_CONSOLE_HOST`/`CS2_CONSOLE_PORT` at another machine.

## Match control API

The `/control` page drives this API, but everything is also scriptable.
Overrides sit on top of GSI and survive a restart. Empty overrides mean "render
whatever GSI says".

```bash
curl http://127.0.0.1:31982/api/match
curl -X PUT http://127.0.0.1:31982/api/match -H "Content-Type: application/json" -d '{
  "format": "BO3",
  "mapNumber": 2,
  "leftTeamId": "a",
  "event": "IEM Cologne 2023 | Day 10",
  "stage": "Grand Final",
  "sponsor": "DHL",
  "teams": { "a": { "name": "Team Liquid", "shortName": "TL", "color": "#4cc9f0" } },
  "players": { "76561198000000001": { "realName": "Noah Varga", "country": "SE", "cam": "http://127.0.0.1:8080/cam/n0va" } },
  "veto": [{ "map": "de_ancient", "action": "ban", "team": "b" }]
}'
curl -X PATCH http://127.0.0.1:31982/api/match -H "Content-Type: application/json" -d '{"teams":{"a":{"seriesScore":1}}}'
curl -X DELETE http://127.0.0.1:31982/api/match
```

PUT replaces, PATCH deep-merges (teams and roster entries merge per key),
DELETE clears. Unknown keys are rejected with HTTP 400. Players marked
`coach` or `observer` are hidden from the strips and team totals. `event` and
`stage` fill the event line above the scoreboard; `sponsor` is shown as a chip
at the right end of the focus pill (plain text or an image URL such as
`/assets/sponsors/dhl.png`). The win-probability bar under the scoreboard
(`WIN PROBABILITY` caption) comes from the server-side round win-probability
estimate (`winProbability`; see `THIRD_PARTY_NOTICES.md`). ADR is accumulated
server-side and shown as `—` until a positive value exists. Team colours set
via `teams.a/b.color` re-theme the accents; by default team A keeps its blue
and team B its amber across halftime (colours are team-stable).
Overrides are written to disk even before the first GSI packet arrives, so a
pre-show setup survives a restart; on boot the saved snapshot and overrides are
restored even when `MOCK` is on.

## CS2 Game State Integration

1. Copy `gamestate_integration_chudhud.cfg` into:

   ```text
   <Steam>\steamapps\common\Counter-Strike Global Offensive\game\csgo\cfg\
   ```

2. Restart CS2.
3. Play a demo or spectate a match with full all-player data.
4. The server logs `[gsi] <map> phase=... players=10` when packets arrive.

Or let the server install the config for you: `GET /api/gsi/config` returns the
generated config for the active port, and `GET /api/gsi/install` detects the CS2
cfg folder (Steam library folders) and writes it. Set `GSI_TOKEN` to require a
matching `auth.token` in GSI packets (mismatches get HTTP 401).

The HUD needs spectator/demo data for the full 10-player view. A normal live
game only exposes the local player.

> Renamed from the old `gamestate_integration_myhud.cfg`: if you copied that file
> into CS2 before, remove it and use the new config so GSI is not sent twice.

## Identity toggles

Player photos and team logos are independent and collapse completely when
missing (no initials or placeholder boxes are reserved):

| URL parameter | Effect |
| --- | --- |
| `photos=manual` | Focus-bar portrait from control-plane/manifest photos (`photos=1` is an alias) |
| `photos=steam` | Focus-bar portrait using synced Steam avatars |
| `cams=1` | Focus-bar webcam/feed URL from `/api/match` (`players[id].cam`); wins over photo |
| `logos=0` | Hide team logos in the scoreboard team blocks and strip headers |
| `flags=1` | Show country codes in team strips and the focus bar |
| `realnames=1` | Show real names in team strips and the focus bar |
| `bg=1` | Add a preview background; omit for OBS transparency |

Team-strip row portraits render whenever a player has a photo (control-plane,
local manifest, or cached Steam avatar); the focus bar's portrait is controlled
by `photos` and `cams`. The server resolves one photo per player with precedence
control-plane override > manifest > Steam cache, so manual photos win over
Steam ones. `cam` accepts any image or MJPEG URL, so an OBS virtual-cam
snapshot or a still can be used.

Steam sync is explicit, not automatic: set `STEAM_API_KEY`, then call
`POST /api/photos/steam` before the show. Avatars are cached in
`apps/server/data/steam-avatars.json`, so no Steam request happens during play.
`GET /api/photos/steam` reports whether a key is configured and how many avatars
are cached.

Examples:

```text
http://localhost:5173/hud?bg=1
http://localhost:5173/hud?photos=steam&logos=1&bg=1
```

## Project layout

```text
apps/
  server/      GSI receiver, normalizer, mock driver, WebSocket hub
  overlay/     React + Vite overlay and control room
  layer/       Electron host: transparent click-through layer + control window
packages/
  shared/      Types, GSI schema, mock match data
```

## Current limitations

- Radar uses real map art now. SimpleRadar images (readtldr.gg/simpleradar) and
  CS2 overview art are bundled for local/private use; verify licensing before
  distributing or using them at a public event.
- Radar shows settled smokes as layered cloud puffs inside a ringed area,
  molotov/incendiary as a flickering glow ellipse with ember points, and every
  in-flight grenade with its own icon (smoke, flash, HE, decoy, molotov) from
  GSI `allgrenades`. Dropped defuse kits and weapons are not exposed by GSI.
- GSI does not expose ADR, killfeed events, or defuse progress. ADR is
  accumulated server-side (the deciding round is folded at gameover, and ADR is
  shown as `—` until a positive value exists), the planted site is inferred
  from the bomb position, and the focus pill/rows use the firearm GSI reports
  as held (`active`/`reloading`) with the first loadout weapon as fallback.
- Radar marker, bomb, heading and in-flight grenade motion is smoothed on the
  overlay at display refresh rate (`apps/overlay/src/lib/radar-motion.ts`:
  velocity prediction + critically damped error correction, snapping on
  teleports/round changes); the server reports the newest position with no
  trailing average. Round-history methods fall back to the current packet's
  bomb state when `map.round_wins` is absent. Smooth tracking stays on even
  when Windows animation effects (prefers-reduced-motion) are disabled.
- Series score, rosters, veto, and match control are editable through
  `/api/match` and the `/control` room.
- The mock driver animates the clock, round phases, bomb countdown, and radar
  drift so you can design without the game running.

## Project status

Phases 0–7 are implemented: GSI hardening, radar/economy/ADR, match control and
persistence, production routes, OBS scene control, local assets, and observer
control. Added since: win-probability estimate, GSI token + config install API
(`/api/gsi/config`, `/api/gsi/install`), keyed triggers, auto OBS scene
switching, auto-observer, and the compact glass HUD with a display-rate radar
motion tracker, team-stable colours and the data-honesty fixes (ADR
validity/final round, round-history bomb fallback, active weapon + magazine
size). Remaining work is live-CS2 hardening and packaging rather than new
surfaces:

- Validate the remaining live-CS2 checklist items and add captured real
  payloads to `apps/server/test/fixtures/`.
- Wire the newer server APIs (GSI install, triggers, auto-scene, auto-observer,
  OBS items, Steam photos) into `/control`.
- Clear art and photo licensing before redistributing a build.
- Packaged installer is not built yet; prototypes live in `packaging/` and
  `scripts/install-gsi.ps1`.

More docs: `docs/operator-guide.md` (show-day handbook),
`docs/obs/chudhud-scenes.json` (importable OBS scene template),
`tools/demo-lab/README.md` (replay real demo motion without CS2),
`tests/visual/run.mjs` (visual QA harness; `npm.cmd run visual`).

## Security notes

The server binds `127.0.0.1` by default. While bound to loopback it rejects
requests whose `Host` or `Origin` header is not loopback (`localhost`,
`127.0.0.1`, `::1`), which blocks DNS-rebinding pages from reaching the control
plane. Setting `HOST=0.0.0.0` exposes the API on the LAN: set `CONTROL_TOKEN`
for non-loopback control-plane writes and `GSI_TOKEN` for `POST /gsi`, and
only do it on a trusted network. Keep both off the public internet.

## License

The source code is released under the **MIT License** (see `LICENSE`). That
license covers the code in this repository only.

Bundled game art — map overviews/radar images and weapon/grenade silhouettes —
remains the property of its owners (Valve and SimpleRadar). It is included for
local, non-commercial broadcast use and is **not** relicensed by MIT. Player
photos, team logos and webcam feeds are not part of the repository; the local
assets manifest is gitignored.

Third-party copyright notices are listed in `THIRD_PARTY_NOTICES.md`.
