# ChudHUD demo-lab — replay real CS2 demos without CS2

Two small tools that turn a real CS2 `.dem` file into a compact replay file and
stream it into the ChudHUD server as GSI-shaped packets. Use it to run the HUD
against real match motion (movement, economy, plants, utility, round ends)
on a machine without Counter-Strike installed.

- `extract_demo.py` — Python 3.10+ (`pip install --user demoparser2 pandas numpy`):
  parses a `.dem` and writes compact match JSON (or `.json.gz`).
- `replay.mjs` — Node 20+ (no npm packages, uses `node:http` keep-alive):
  POSTs GSI-shaped payloads to `POST /gsi` at ~10 Hz of demo time.

Nothing here is loaded by the production server; it is a local test harness.

## Quick start

```powershell
# 1. Extract a full match (gzip keeps a ~45 min match around 1.2 MB)
python tools/demo-lab/extract_demo.py "C:\path\to\match.dem" `
  --out "$env:TEMP\dust2_full.json.gz" --team-a "Eternal Fire" --team-b "FlyQuest"

# 2. Start a clean ChudHUD server on a spare port (mock off, isolated state)
$env:PORT = "31991"; $env:MOCK = "0"; $env:OBS_WS_URL = "off"; $env:CS2_CONSOLE = "off"
$env:STATE_FILE = "$env:TEMP\chudhud-demo-state.json"
npm.cmd --workspace @chudhud/server run start

# 3. Replay (new terminal) — real time at 1x, or faster with --speed
node tools/demo-lab/replay.mjs --file "$env:TEMP\dust2_full.json.gz" --port 31991 --speed 10
# watch http://127.0.0.1:31991/hud?bg=1 or GET /api/state
```

Small one-round extracts (~50–60 KB gzipped) are handy for smoke tests:

```powershell
python tools/demo-lab/extract_demo.py "C:\path\to\match.dem" `
  --out "$env:TEMP\dust2_round6.json.gz" --from-round 6 --to-round 6
node tools/demo-lab/replay.mjs --file "$env:TEMP\dust2_round6.json.gz" --port 31991 --speed 4
```

## extract_demo.py

```
python tools/demo-lab/extract_demo.py <demo.dem> --out <match.json[.gz]>
    [--team-a NAME] [--team-b NAME]      # team A = team that starts CT; team B starts T
    [--from-round N] [--to-round M]      # keep only a contiguous round range (tiny samples)
    [--sample-hz 10]                     # replay frame rate
    [--no-trajectories]                  # skip parse_grenades (no in-flight paths)
```

Extraction takes ~25 s for one round and 80–110 s for a full demo (events and
grenade trajectories are re-read per invocation). Output: ~1.2 MB gzipped,
~8–9 MB plain for a 20–21 round match (26–28k frames).

What it extracts from the demo (via `demoparser2`):

| Data | Source | Notes |
| --- | --- | --- |
| Player frames at 10 Hz | `parse_ticks` (X/Y/Z, yaw, pitch, health, armor, helmet, defuser, balance, current_equip_value, team_name, inventory) | integers; weapon inventory mapped to GSI `weapon_*` ids; positions rounded to 1 unit |
| Economy changes | same tick sample, emitted only on change | money = `m_iAccount`, equip = `m_unCurrentEquipValue` |
| Kills / damage | `player_death`, `player_hurt` | damage is **health-capped** enemy damage (matches the game's per-round damage exactly); warmup ticks excluded |
| Bomb timeline | `bomb_pickup/dropped/planted/defused/exploded` | codes 0 dropped, 1 carried, 2 planted, 3 defused, 4 exploded; one stray `bomb_planted` in an over phase is ignored because it lies outside round windows |
| Smokes | `smokegrenade_detonate/expired` | real burst positions, lifetime (22.06 s in patch 14200), capped at round end; real projectile flight samples |
| Infernos | `inferno_startburn/expire` | real burst positions/durations (molotov 7.02 s, incendiary 5.50 s); **flame points are synthesized** (14-point disc, r ≤ 148 units) because demos do not expose GSI flame entities |
| HE / flash / firebomb in flight | `hegrenade_detonate`, `flashbang_detonate`, `grenade_thrown` | detonation position/tick + real projectile path sampled at 10 Hz |
| Rounds | `round_start`, `round_freeze_end`, `round_end` | winner team/side, method, GSI `round_wins` reason string, team scores across halftime, literal loss streaks, plant/defuse/explode ticks |

### Compact match JSON (format `chudhud-demo-replay`, version 1)

```text
meta      mapName, mapDisplayName, tickRate (64), sampleHz, maxRounds (24),
          startTick/endTick, firstRound/lastRound, teamA/teamB {name, shortName},
          finalScore {a, b} (team-indexed!), sourceDemo, patchVersion, notes
players   [{steamId, name, startSide: "CT"|"T", team: "a"|"b"}]  (index = pid; team a = CT starters)
rounds    [{round, startTick, freezeEndTick, endTick, sideA, winnerSide, winner ("a"|"b"),
            method ("elimination"|"bomb"|"defuse"|"time"), reason (GSI round_wins string),
            rawReason (demo round_end.reason), scoreABefore/After, scoreBBefore/After,
            streakABefore/After, streakBBefore/After, scoreCT/TBefore/After, streakCT/TBefore/After,
            planted, plant {tick,pid,x,y,z}|null, defuseTick, explodeTick}]
frames    [[tick, [[x,y,z,yaw,pitch,hp,armor,flags] x N]], ...]   flags: 1 helmet, 2 defuser, 4 T side, 8 C4
econ      [[tick, pid, money, equip], ...]                         changes only
inventory [[tick, pid, ["weapon_ak47", ...]], ...]                 changes only
kills     [[tick, attackerPid|null, victimPid, assisterPid|null, headshot(0/1), credited(0/1), weapon], ...]
damage    [[tick, attackerPid, dmg], ...]                          health-capped enemy damage
bomb      [[tick, stateCode, pid, x, y, z], ...]                   sorted; last entry with tick <= t wins
smokes    [{id, pid, tick, endTick, x, y, z, flight: [[tick,x,y,z], ...]}]
infernos  [{id, pid, tick, endTick, x, y, z, kind, flames: [[dx,dy,dz], ...], flight: [...]}]
throwables[{id, type: "he"|"flash", pid, tick (detonation), x, y, z, flight: [...]}]
```

Team scores follow **teams** across halftime (`scoreA/scoreB`, `a` = team that
started CT); `scoreCT*/scoreT*` follow whoever is on that side in that round.
At half time `sideA` flips and `map.team_ct`/`map.team_t` swap names and scores.

Caveats:

- **Ammo counts are not extracted** (demos expose inventory names, not clip/reserve).
  Replay omits `ammo_clip`/`ammo_reserve`; the focus-bar ammo readout shows 0 / 0.
- **Inferno flame positions are synthetic**; burst position/timing/duration are real.
- `--from-round N` with N > 12 produces a second-half sample. ChudHUD's normalizer
  assigns whichever team is CT in the **first packet** to team A, so a standalone
  second-half sample swaps a/b names relative to a full-match replay. Keep
  one-round samples in the first half (rounds ≤ 12) to avoid that.
- Pauses/timeouts appear in demos as unusually long freeze periods (20 s standard;
  50–68 s when a timeout is called during freeze). Replay streams them as extended
  `freezetime`; it does not synthesize `timeout_ct`/`timeout_t` phases.

## replay.mjs

```
node tools/demo-lab/replay.mjs --file <match.json[.gz]> [options]

--port N             server port on 127.0.0.1 (default 31982)
--url URL            base server URL (overrides --port)
--speed N            replay speed multiplier (default 1 = real time, 10 Hz packets)
--loop               restart from frame 0 when the end is reached
--max-rounds N       replay only the first N rounds present in the file
--focus MODE         rotate (default, next alive player every 8 s) | none | STEAMID | NAME
--omit-round-wins    omit map.round_wins     (tests rounds.ts fallback)
--omit-round-bomb    omit round.bomb         (tests rounds.ts fallback)
--gsi-token TOKEN    add auth.token (when the server runs with GSI_TOKEN)
--http-timeout MS    per-POST timeout (default 5000)
--dry-run            print three sample payloads without sending
```

The GSI payload mirrors live CS2 shape:

- `map.round` is the number of **completed rounds** (demo `m_totalRoundsPlayed`
  semantics): live round 1 sends `round: 0`; the round-end packet increments
  `map.round` and the team score on the same tick, and the normalizer turns
  that into the 1-based displayed round. `map.round_wins` accumulates
  `ct_win_elimination` / `t_win_elimination` / `t_win_bomb` / `ct_win_defuse` /
  `ct_win_time` for completed rounds.
- `round` carries `phase` (`freezetime`/`live`/`over`/`gameover`), `bomb`
  (`planted`/`exploded`/`defused` when applicable) and `win_team` during over.
- `phase_countdowns.phase_ends_in` counts freeze time, round clock (115 s −
  elapsed), over gap (7 s) or gameover.
- `bomb`: `carried` with `player`, `dropped` with `position`, `planted` with
  `position` + `countdown` (capped at 40 s; explosion lands 41.0 s after the
  demo's `bomb_planted` event), `defused`/`exploded` after the round ends.
- `allplayers[steamid]`: `name`, `observer_slot` (0–9), `team` CT/T, `state`
  (health, armor, helmet, money, round_kills, round_totaldmg, equip_value,
  defusekit), `weapons` (`weapon_*` ids), `match_stats` (K/A/D), `position`,
  `forward` (unit vector from yaw/pitch). `player` is a rotating focus copy.
- `grenades`: settled smokes (`velocity: 0 0 0`, real 22.06 s lifetime),
  active infernos (`type: inferno`, `flames` from synthetic offsets), in-flight
  smoke/flash/frag/firebomb with real trajectory interpolation and non-zero
  velocity (so `normalize.ts` marks `inFlight`).

Pacing uses absolute target times (simulated demo time / speed) with a
keep-alive `node:http` agent, which sustains ~250 packets/s locally (~25× real
time). It exits non-zero if the server is unreachable. `--dry-run` needs no
server.

### Verifying a replay

```powershell
Invoke-RestMethod http://127.0.0.1:31991/api/health
Invoke-RestMethod http://127.0.0.1:31991/api/state | ConvertTo-Json -Depth 6
```

At `--max-rounds 4 --speed 25` on a Dust2 extract you should see
`roundHistory` `r1..r4` with `elimination, elimination, bomb, elimination`
(methods come from `map.round_wins`). Stop the server afterwards and delete the
temp `STATE_FILE`.

## Ground truth and licensing

`extract_demo.py` / `replay.mjs` are part of this repository (MIT). Demo
files are not included; extract your own from `.dem` files you have locally.
