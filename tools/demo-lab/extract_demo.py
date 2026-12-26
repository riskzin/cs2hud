#!/usr/bin/env python3
"""
ChudHUD demo-lab extractor: CS2 .dem -> compact match JSON for offline HUD replay.

Requires Python 3.10+ and `demoparser2` (pip install --user demoparser2).
The output JSON (optionally gzip-compressed) is consumed by tools/demo-lab/replay.mjs,
which replays real demo state as GSI-shaped packets to POST /gsi.

Usage:
  python tools/demo-lab/extract_demo.py match.dem --out match.json --team-a "Eternal Fire" --team-b "FlyQuest"
  python tools/demo-lab/extract_demo.py match.dem --out round16.json.gz --from-round 16 --to-round 16

Data comes from the demo's networked game state (via demoparser2). Flame points
for infernos are SYNTHESIZED (GSI sends real flame positions at runtime, demos do
not expose them): a deterministic 14-point disc of radius ~150 world units around
the real burst position. Everything else (positions, yaw/pitch, inventory,
economy, round results, plant/defuse/explode ticks, smoke/HE/flash detonations
and grenade trajectories) is from the demo.

See tools/demo-lab/README.md for the JSON schema and replay usage.
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import sys
import time
from collections import defaultdict

import numpy as np
import pandas as pd
from demoparser2 import DemoParser

FORMAT = "chudhud-demo-replay"
VERSION = 1
TICK_RATE = 64.0
SAMPLE_HZ = 10.0
RADAR_SIZE = 1024.0
BOMB_FUSE_FALLBACK_TICKS = int(41.0 * TICK_RATE)
OVER_TAIL_TICKS = int(7.0 * TICK_RATE)

MAP_DISPLAY = {
    "de_ancient": "Ancient",
    "de_anubis": "Anubis",
    "de_cache": "Cache",
    "de_dust2": "Dust II",
    "de_inferno": "Inferno",
    "de_mirage": "Mirage",
    "de_nuke": "Nuke",
    "de_overpass": "Overpass",
    "de_train": "Train",
    "de_vertigo": "Vertigo",
}

# Demo inventory display names -> GSI internal weapon ids + GSI weapon "type".
WEAPONS = {
    "AK-47": ("weapon_ak47", "Rifle"),
    "M4A4": ("weapon_m4a1", "Rifle"),
    "M4A1-S": ("weapon_m4a1_silencer", "Rifle"),
    "AUG": ("weapon_aug", "Rifle"),
    "SG 553": ("weapon_sg556", "Rifle"),
    "FAMAS": ("weapon_famas", "Rifle"),
    "Galil AR": ("weapon_galilar", "Rifle"),
    "AWP": ("weapon_awp", "Sniper Rifle"),
    "SSG 08": ("weapon_ssg08", "Sniper Rifle"),
    "G3SG1": ("weapon_g3sg1", "Sniper Rifle"),
    "SCAR-20": ("weapon_scar20", "Sniper Rifle"),
    "MP9": ("weapon_mp9", "Submachine Gun"),
    "MAC-10": ("weapon_mac10", "Submachine Gun"),
    "MP7": ("weapon_mp7", "Submachine Gun"),
    "MP5-SD": ("weapon_mp5sd", "Submachine Gun"),
    "UMP-45": ("weapon_ump45", "Submachine Gun"),
    "P90": ("weapon_p90", "Submachine Gun"),
    "PP-Bizon": ("weapon_bizon", "Submachine Gun"),
    "M249": ("weapon_m249", "Machine Gun"),
    "Negev": ("weapon_negev", "Machine Gun"),
    "Nova": ("weapon_nova", "Shotgun"),
    "XM1014": ("weapon_xm1014", "Shotgun"),
    "MAG-7": ("weapon_mag7", "Shotgun"),
    "Sawed-Off": ("weapon_sawedoff", "Shotgun"),
    "Glock-18": ("weapon_glock", "Pistol"),
    "USP-S": ("weapon_usp_silencer", "Pistol"),
    "P2000": ("weapon_hkp2000", "Pistol"),
    "Dual Berettas": ("weapon_elite", "Pistol"),
    "P250": ("weapon_p250", "Pistol"),
    "Tec-9": ("weapon_tec9", "Pistol"),
    "Five-SeveN": ("weapon_fiveseven", "Pistol"),
    "CZ75-Auto": ("weapon_cz75a", "Pistol"),
    "Desert Eagle": ("weapon_deagle", "Pistol"),
    "R8 Revolver": ("weapon_revolver", "Pistol"),
    "Zeus x27": ("weapon_taser", "Pistol"),
    "Flashbang": ("weapon_flashbang", "Grenade"),
    "Smoke Grenade": ("weapon_smokegrenade", "Grenade"),
    "High Explosive Grenade": ("weapon_hegrenade", "Grenade"),
    "Molotov": ("weapon_molotov", "Grenade"),
    "Incendiary Grenade": ("weapon_incgrenade", "Grenade"),
    "Decoy Grenade": ("weapon_decoy", "Grenade"),
    "C4 Explosive": ("weapon_c4", "C4"),
}
KNIFE_IDS = ("weapon_knife", "Knife")

# CS2 round_end event reason -> GSI map.round_wins reason string.
ROUND_REASON_TO_GSI = {
    "t_killed": "ct_win_elimination",
    "ct_killed": "t_win_elimination",
    "bomb_exploded": "t_win_bomb",
    "bomb_defused": "ct_win_defuse",
    "time_ran_out": "ct_win_time",
}
ROUND_REASON_TO_METHOD = {
    "t_killed": "elimination",
    "ct_killed": "elimination",
    "bomb_exploded": "bomb",
    "bomb_defused": "defuse",
    "time_ran_out": "time",
}


def sid_str(value) -> str | None:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    try:
        return str(int(value))
    except (TypeError, ValueError):
        return None


def weapon_of(name: str) -> tuple[str, str]:
    if name in WEAPONS:
        return WEAPONS[name]
    if any(
        token in name
        for token in (
            "Knife",
            "Bayonet",
            "Karambit",
            "Daggers",
            "Talon",
            "Skeleton",
            "Nomad",
            "Paracord",
            "Survival",
            "Ursus",
            "Stiletto",
            "Navaja",
            "Gut",
            "Flip",
            "Bowie",
            "Huntsman",
            "Falchion",
        )
    ):
        return KNIFE_IDS
    print(f"[extract] warning: unknown inventory item {name!r}", file=sys.stderr)
    return (f"weapon_{name.lower().replace(' ', '_')}", "Other")


def load_event(p: DemoParser, name: str, with_player: bool = True) -> pd.DataFrame:
    kwargs = {}
    if with_player:
        kwargs["player"] = ["X", "Y", "Z", "team_name"]
    kwargs["other"] = ["total_rounds_played"]
    try:
        df = p.parse_event(name, **kwargs)
    except Exception as error:  # pragma: no cover - depends on demo contents
        print(f"[extract] warning: could not parse event {name}: {error}", file=sys.stderr)
        return pd.DataFrame()
    if not hasattr(df, "columns"):
        return pd.DataFrame()
    return df


def build_rounds(rs, rfe, re_):
    rounds = []
    for _, row in re_.sort_values("tick").iterrows():
        rn = int(row["round"])
        end_tick = int(row["tick"])
        fe = rfe[rfe["total_rounds_played"] == rn - 1]
        freeze_end = int(fe["tick"].min()) if len(fe) else None
        st = rs[(rs["round"] == rn) & (rs["tick"] < end_tick)]
        if freeze_end is not None and len(st):
            st = st[st["tick"] <= freeze_end]
        start_tick = int(st["tick"].max()) if len(st) else None
        raw_reason = str(row["reason"])
        rounds.append(
            {
                "round": rn,
                "winnerSide": str(row["winner"]),
                "rawReason": raw_reason,
                "reason": ROUND_REASON_TO_GSI.get(raw_reason, raw_reason),
                "method": ROUND_REASON_TO_METHOD.get(raw_reason, "unknown"),
                "endTick": end_tick,
                "startTick": start_tick,
                "freezeEndTick": freeze_end,
                "plant": None,
                "defuseTick": None,
                "explodeTick": None,
            }
        )
    return rounds


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("demo", help="path to a CS2 .dem file")
    ap.add_argument("--out", required=True, help="output JSON path (.json or .json.gz)")
    ap.add_argument("--team-a", default="", help="team that starts CT (left/team A); default 'Team A'")
    ap.add_argument("--team-b", default="", help="team that starts T (right/team B); default 'Team B'")
    ap.add_argument("--from-round", type=int, default=None, help="first round to include (1-based)")
    ap.add_argument("--to-round", type=int, default=None, help="last round to include (1-based)")
    ap.add_argument("--no-trajectories", action="store_true", help="skip parse_grenades (no in-flight paths)")
    ap.add_argument("--sample-hz", type=float, default=SAMPLE_HZ, help="frame sample rate (default 10)")
    args = ap.parse_args()

    t_start = time.time()
    p = DemoParser(args.demo)
    header = p.parse_header()
    map_name = str(header.get("map_name", "de_unknown"))
    info = p.parse_player_info()
    info = info.sort_values("name").reset_index(drop=True)

    # ---------------- events ----------------
    rs = load_event(p, "round_start", with_player=False)
    rfe = load_event(p, "round_freeze_end", with_player=False)
    re_ = load_event(p, "round_end", with_player=False)
    bp = load_event(p, "bomb_planted")
    bd = load_event(p, "bomb_defused")
    be = load_event(p, "bomb_exploded")
    bdr = load_event(p, "bomb_dropped")
    bpu = load_event(p, "bomb_pickup")
    deaths = load_event(p, "player_death")
    hurts = load_event(p, "player_hurt")
    smk_on = load_event(p, "smokegrenade_detonate")
    smk_off = load_event(p, "smokegrenade_expired")
    inf_on = load_event(p, "inferno_startburn")
    inf_off = load_event(p, "inferno_expire")
    he_on = load_event(p, "hegrenade_detonate")
    fl_on = load_event(p, "flashbang_detonate")
    thrown = load_event(p, "grenade_thrown")
    print(f"[extract] {os.path.basename(args.demo)}: {map_name}, events in {time.time()-t_start:.1f}s")

    rounds = build_rounds(rs, rfe, re_)
    if not rounds:
        print("[extract] no rounds found", file=sys.stderr)
        return 1
    first_round = args.from_round or 1
    last_round = args.to_round or rounds[-1]["round"]
    sel_rounds = [r for r in rounds if first_round <= r["round"] <= last_round]
    if not sel_rounds:
        print("[extract] selected round range is empty", file=sys.stderr)
        return 1
    window_start = sel_rounds[0]["startTick"]
    window_end = sel_rounds[-1]["endTick"] + OVER_TAIL_TICKS
    if sel_rounds[-1]["round"] < rounds[-1]["round"]:
        # include the same 7s over gap the demo uses before the next round starts
        nxt = next(r for r in rounds if r["round"] == sel_rounds[-1]["round"] + 1)
        if nxt["startTick"]:
            window_end = nxt["startTick"] - 1

    # ---------------- sides at round start ----------------
    side_ticks = sorted(set((r["freezeEndTick"] or r["startTick"]) - 16 for r in rounds if (r["freezeEndTick"] or r["startTick"])))
    sides_df = p.parse_ticks(["team_name"], ticks=side_ticks)
    sides_df["sid"] = sides_df["steamid"].apply(sid_str)

    def side_map_at_round(rn: int) -> dict[str, str]:
        r = next(r for r in rounds if r["round"] == rn)
        t = (r["freezeEndTick"] or r["startTick"]) - 16
        sub = sides_df[sides_df["tick"] == t]
        return {row["sid"]: ("T" if row["team_name"] != "CT" else "CT") for _, row in sub.iterrows()}

    # Team A/B follow the FULL match's starting sides (round 1), not the first
    # selected round, so a single-round extract keeps sticky team identity.
    first_sides = side_map_at_round(rounds[0]["round"])
    player_rows = []
    for _, row in info.iterrows():
        sid = sid_str(row["steamid"])
        if sid is None:
            continue
        side = first_sides.get(sid, "CT")
        player_rows.append({"steamId": sid, "name": str(row["name"]), "startSide": side})
    # team A = team that starts CT (normalize assigns first-seen CT -> a), sorted by name
    player_rows.sort(key=lambda r: (0 if r["startSide"] == "CT" else 1, r["name"].lower()))
    for index, row in enumerate(player_rows):
        row["pid"] = index
        row["team"] = "a" if row["startSide"] == "CT" else "b"
    pid_by_sid = {r["steamId"]: r["pid"] for r in player_rows}
    name_by_sid = {r["steamId"]: r["name"] for r in player_rows}
    sid_by_pid = {r["pid"]: r["steamId"] for r in player_rows}

    # ---------------- sample ticks & frames ----------------
    frame_ticks: list[int] = []
    step = TICK_RATE / args.sample_hz
    for i, r in enumerate(sel_rounds):
        r_start = r["startTick"]
        if i + 1 < len(sel_rounds):
            r_end = sel_rounds[i + 1]["startTick"] - 1
        else:
            r_end = window_end
        k = 0
        while True:
            t = r_start + int(round(k * step))
            if t > r_end:
                break
            frame_ticks.append(t)
            k += 1
    frame_ticks = sorted(set(t for t in frame_ticks if window_start <= t <= window_end))

    t0 = time.time()
    fields = [
        "X", "Y", "Z", "yaw", "pitch", "health", "armor", "has_helmet",
        "has_defuser", "balance", "current_equip_value", "team_name", "inventory",
    ]
    ticks_df = p.parse_ticks(fields, ticks=frame_ticks)
    ticks_df["sid"] = ticks_df["steamid"].apply(sid_str)
    print(f"[extract] sampled {len(frame_ticks)} frames ({len(ticks_df)} player rows) in {time.time()-t0:.1f}s")

    # index rows by tick for fast frame assembly
    ticks_df = ticks_df.sort_values(["tick", "sid"])
    by_tick = {int(t): sub for t, sub in ticks_df.groupby("tick", sort=False)}
    n_players = len(player_rows)
    frames = []
    econ: list[list[int]] = []
    inventory: list[list] = []
    last_econ: dict[int, tuple[int, int]] = {}
    last_inv: dict[int, tuple[str, ...]] = {}
    has_bomb: dict[int, bool] = defaultdict(bool)

    for tick in frame_ticks:
        sub = by_tick.get(tick)
        row_by_pid = {}
        if sub is not None:
            for _, row in sub.iterrows():
                pid = pid_by_sid.get(row["sid"])
                if pid is not None:
                    row_by_pid[pid] = row
        frame_players = []
        for pid in range(n_players):
            row = row_by_pid.get(pid)
            if row is None:
                # should not happen; reuse previous frame's player state with 0 HP
                prev = frames[-1][1][pid] if frames else [0, 0, 0, 0, 0, 0, 0, 0]
                frame_players.append(list(prev))
                continue
            x = int(round(float(row["X"]))) if pd.notna(row["X"]) else 0
            y = int(round(float(row["Y"]))) if pd.notna(row["Y"]) else 0
            z = int(round(float(row["Z"]))) if pd.notna(row["Z"]) else 0
            yaw = int(round(float(row["yaw"]))) % 360 if pd.notna(row["yaw"]) else 0
            pitch = int(round(float(row["pitch"]))) if pd.notna(row["pitch"]) else 0
            hp = int(round(float(row["health"]))) if pd.notna(row["health"]) else 0
            armor = int(round(float(row["armor"]))) if pd.notna(row["armor"]) else 0
            flags = 0
            if bool(row.get("has_helmet")):
                flags |= 1
            if bool(row.get("has_defuser")):
                flags |= 2
            if str(row.get("team_name")) != "CT":
                flags |= 4
            inv_raw = row.get("inventory")
            names = tuple(sorted(str(v) for v in inv_raw)) if isinstance(inv_raw, (list, tuple, set, np.ndarray)) else ()
            mapped = tuple(sorted(weapon_of(n) for n in names))
            inv_ids = tuple(w[0] for w in mapped)
            if inv_ids != last_inv.get(pid):
                inventory.append([tick, pid, list(inv_ids)])
                last_inv[pid] = inv_ids
            bomb_now = "weapon_c4" in inv_ids
            has_bomb[pid] = bomb_now
            if bomb_now:
                flags |= 8
            money = int(round(float(row["balance"]))) if pd.notna(row["balance"]) else 0
            equip = int(round(float(row["current_equip_value"]))) if pd.notna(row["current_equip_value"]) else 0
            if last_econ.get(pid) != (money, equip):
                econ.append([tick, pid, money, equip])
                last_econ[pid] = (money, equip)
            frame_players.append([x, y, z, yaw, pitch, hp, armor, flags])
        frames.append([tick, frame_players])

    # remove duplicate inventory entries that only differ by knife id fallbacks etc. (already deduped)

    # ---------------- kills & damage ----------------
    def round_of_tick(t: int):
        for r in rounds:
            if r["startTick"] is not None and r["startTick"] <= t <= r["endTick"]:
                return r["round"]
        return None

    kills_out = []
    if len(deaths):
        for _, e in deaths.sort_values("tick", kind="stable").iterrows():
            tick = int(e["tick"])
            rn = round_of_tick(tick)
            if rn is None or not (first_round <= rn <= last_round):
                continue
            victim_sid = sid_str(e.get("user_steamid"))
            attacker_sid = sid_str(e.get("attacker_steamid"))
            assister_sid = sid_str(e.get("assister_steamid"))
            victim = pid_by_sid.get(victim_sid)
            if victim is None:
                continue
            attacker = pid_by_sid.get(attacker_sid) if attacker_sid else None
            assister = pid_by_sid.get(assister_sid) if assister_sid else None
            credited = 0
            if attacker is not None and attacker != victim:
                atk_team = e.get("attacker_team_name")
                vic_team = e.get("user_team_name")
                if atk_team is not None and vic_team is not None and atk_team != vic_team:
                    credited = 1
            if assister is not None and (assister == victim or assister == attacker):
                assister = None
            kills_out.append([
                tick,
                attacker,
                victim,
                assister,
                1 if bool(e.get("headshot")) else 0,
                credited,
                str(e.get("weapon", "")),
            ])

    damage_out = []
    overkill_total = 0
    if len(hurts):
        prev_hp: dict[tuple[int, int], int] = {}
        for _, e in hurts.sort_values("tick", kind="stable").iterrows():
            tick = int(e["tick"])
            rn = round_of_tick(tick)
            if rn is None or not (first_round <= rn <= last_round):
                continue
            attacker_sid = sid_str(e.get("attacker_steamid"))
            victim_sid = sid_str(e.get("user_steamid"))
            victim = pid_by_sid.get(victim_sid)
            attacker = pid_by_sid.get(attacker_sid) if attacker_sid else None
            if victim is None:
                continue
            raw = int(e.get("dmg_health") or 0)
            hp_before = prev_hp.get((rn, victim), 100)
            hp_after = int(e["health"]) if pd.notna(e.get("health")) else max(0, hp_before - raw)
            prev_hp[(rn, victim)] = hp_after
            actual = max(0, hp_before - hp_after)
            if attacker is None or attacker == victim:
                continue
            if str(e.get("attacker_team_name")) == str(e.get("user_team_name")):
                continue
            damage_out.append([tick, attacker, actual])
            overkill_total += max(0, raw - actual)

    # ---------------- bomb timeline ----------------
    bomb_events: list[tuple[int, int, int, list]] = []
    plant_by_round: dict[int, dict] = {}

    def bomb_user_pos(e, fallback_pid=None):
        pid = pid_by_sid.get(sid_str(e.get("user_steamid")), fallback_pid)
        x = float(e.get("user_X", 0) or 0)
        y = float(e.get("user_Y", 0) or 0)
        z = float(e.get("user_Z", 0) or 0)
        return pid, int(round(x)), int(round(y)), int(round(z))

    # plant records (attach to rounds)
    for _, e in bp.sort_values("tick").iterrows():
        rn = round_of_tick(int(e["tick"]))
        if rn is None:
            continue
        pid, x, y, z = bomb_user_pos(e)
        plant = {"tick": int(e["tick"]), "pid": pid if pid is not None else -1, "x": x, "y": y, "z": z}
        plant_by_round[rn] = plant
        r_obj = next((r for r in rounds if r["round"] == rn), None)
        if r_obj is not None:
            r_obj["plant"] = plant
    for _, e in bd.sort_values("tick").iterrows():
        rn = round_of_tick(int(e["tick"]))
        r_obj = next((r for r in rounds if r["round"] == rn), None) if rn else None
        if r_obj is not None:
            r_obj["defuseTick"] = int(e["tick"])
    for _, e in be.sort_values("tick").iterrows():
        rn = round_of_tick(int(e["tick"]))
        r_obj = next((r for r in rounds if r["round"] == rn), None) if rn else None
        if r_obj is not None:
            r_obj["explodeTick"] = int(e["tick"])

    sel_round_nums = {r["round"] for r in sel_rounds}
    for r in sel_rounds:
        tick = r["startTick"]
        # initial state: bomb dropped at the spot where it is first picked up in the round
        pickups = bpu[(bpu["total_rounds_played"] == r["round"] - 1)].sort_values("tick")
        if len(pickups):
            first = pickups.iloc[0]
            _, x, y, z = bomb_user_pos(first)
        else:
            first = None
            x = y = z = 0
        bomb_events.append((tick, 0, 0, [tick, 0, -1, x, y, z]))
        for kind, df, state in (
            ("pickup", bpu, 1),
            ("drop", bdr, 0),
            ("plant", bp, 2),
            ("defuse", bd, 3),
            ("explode", be, 4),
        ):
            if not len(df):
                continue
            for _, e in df.sort_values("tick").iterrows():
                t = int(e["tick"])
                if r["startTick"] <= t <= r["endTick"]:
                    pid, ex, ey, ez = bomb_user_pos(e)
                    if state == 0:
                        pid = -1
                    if state in (3, 4):
                        plant = plant_by_round.get(r["round"])
                        if plant:
                            ex, ey, ez = plant["x"], plant["y"], plant["z"]
                    order = {"pickup": 1, "drop": 2, "plant": 3, "defuse": 4, "explode": 5}[kind]
                    bomb_events.append((t, order, state, [t, state, pid if pid is not None else -1, ex, ey, ez]))
    bomb_events.sort(key=lambda item: (item[0], item[1]))
    bomb_timeline = [item[3] for item in bomb_events]

    # ---------------- grenades ----------------
    # parse trajectories once (optional)
    traj = None
    if not args.no_trajectories:
        t0 = time.time()
        try:
            g = p.parse_grenades()
            g = g[["grenade_type", "grenade_entity_id", "tick", "x", "y", "z", "steamid"]].dropna(
                subset=["tick", "x", "y", "z"]
            )
            g = g[(g["tick"] >= window_start - 900) & (g["tick"] <= window_end)]
            g = g.sort_values(["grenade_entity_id", "tick"], kind="stable")
            ent_arr = g["grenade_entity_id"].to_numpy(dtype=np.int64)
            tick_arr = g["tick"].to_numpy(dtype=np.int64)
            x_arr = g["x"].to_numpy(dtype=np.float64)
            y_arr = g["y"].to_numpy(dtype=np.float64)
            z_arr = g["z"].to_numpy(dtype=np.float64)
            type_arr = g["grenade_type"].astype(str).to_numpy()
            steam_arr = g["steamid"].apply(sid_str).to_numpy()
            # rows are sorted by entity then tick; find group boundaries
            uniq, starts = np.unique(ent_arr, return_index=True)
            ends = np.append(starts[1:], len(ent_arr))
            groups = {int(u): (int(s), int(e)) for u, s, e in zip(uniq, starts, ends)}
            traj = {
                "tick": tick_arr, "x": x_arr, "y": y_arr, "z": z_arr, "type": type_arr,
                "steam": steam_arr, "groups": groups,
            }
            print(f"[extract] parse_grenades {len(g)} rows in {time.time()-t0:.1f}s")
        except Exception as error:  # pragma: no cover
            print(f"[extract] warning: parse_grenades failed ({error}); trajectories skipped", file=sys.stderr)
            traj = None

    def sample_flight(entity_id: int, types: tuple[str, ...], t_min: int, t_max: int, owner_sid: str | None = None,
                      require_owner: bool = False) -> list[list[int]]:
        if traj is None:
            return []
        span = traj["groups"].get(int(entity_id))
        if span is None:
            return []
        start, end = span
        ticks = traj["tick"][start:end]
        lo = int(np.searchsorted(ticks, t_min, side="left"))
        hi = int(np.searchsorted(ticks, t_max, side="right"))
        if hi <= lo:
            return []
        type_ok = np.isin(traj["type"][start + lo:start + hi], types)
        if require_owner and owner_sid:
            owner_ok = traj["steam"][start + lo:start + hi] == owner_sid
            keep = type_ok & owner_ok
        else:
            keep = type_ok
        idx = np.nonzero(keep)[0] + start + lo
        if len(idx) == 0:
            return []
        # Keep only the last contiguous run of ticks ending at/before t_max
        # (entity ids are reused once a grenade is gone).
        ts_all = traj["tick"][idx]
        run_start = len(idx) - 1
        while run_start > 0 and ts_all[run_start] - ts_all[run_start - 1] <= 2:
            run_start -= 1
        idx = idx[run_start:]
        stride = max(1, int(round(TICK_RATE / args.sample_hz)))
        out = []
        last_t = None
        for j in range(0, len(idx), stride):
            k = idx[j]
            t = int(traj["tick"][k])
            if last_t is not None and t == last_t:
                continue
            out.append([t, int(round(float(traj["x"][k]))), int(round(float(traj["y"][k]))), int(round(float(traj["z"][k])))])
            last_t = t
        # always include the last available point before t_max
        k = idx[-1]
        if out and out[-1][0] != int(traj["tick"][k]):
            out.append([int(traj["tick"][k]), int(round(float(traj["x"][k]))), int(round(float(traj["y"][k]))), int(round(float(traj["z"][k])))])
        return out

    def first_tick_of(entity_id: int, types: tuple[str, ...], t_min: int, t_max: int) -> int | None:
        if traj is None:
            return None
        span = traj["groups"].get(int(entity_id))
        if span is None:
            return None
        start, end = span
        ticks = traj["tick"][start:end]
        lo = int(np.searchsorted(ticks, t_min, side="left"))
        hi = int(np.searchsorted(ticks, t_max, side="right"))
        if hi <= lo:
            return None
        types_slice = traj["type"][start + lo:start + hi]
        ok = np.nonzero(np.isin(types_slice, types))[0]
        if len(ok) == 0:
            return None
        return int(ticks[lo + ok[0]])

    def round_end_tick(rn: int) -> int:
        r = next(r for r in rounds if r["round"] == rn)
        return r["endTick"]

    # index expiries by (rounds_played, entity)
    off_inf: dict[tuple[int, int], list[int]] = defaultdict(list)
    for _, e in inf_off.sort_values("tick").iterrows():
        off_inf[(int(e["total_rounds_played"]), int(e["entityid"]))].append(int(e["tick"]))
    off_smk: dict[tuple[int, int], list[int]] = defaultdict(list)
    for _, e in smk_off.sort_values("tick").iterrows():
        off_smk[(int(e["total_rounds_played"]), int(e["entityid"]))].append(int(e["tick"]))

    def round_of_rpl(rpl: int) -> int:
        return rpl + 1

    def included(rpl: int) -> bool:
        return round_of_rpl(rpl) in sel_round_nums

    # thrown index for fallback flight start
    thrown_by_key: dict[tuple[int, str, str], list[tuple[int, float, float, float]]] = defaultdict(list)
    for _, e in thrown.iterrows():
        sid = sid_str(e.get("user_steamid"))
        if sid is None:
            continue
        weapon = str(e.get("weapon", "")).lower()
        cls = "smoke" if "smoke" in weapon else "flash" if "flash" in weapon else "he" if "hegrenade" in weapon else "molotov" if "molotov" in weapon else "incendiary" if "incgrenade" in weapon else weapon
        thrown_by_key[(int(e["total_rounds_played"]), sid, cls)].append(
            (int(e["tick"]), float(e.get("user_X", 0) or 0), float(e.get("user_Y", 0) or 0), float(e.get("user_Z", 0) or 0))
        )

    def fallback_flight(rpl: int, sid: str | None, cls: str, det_tick: int, dx: int, dy: int, dz: int) -> list[list[int]]:
        if sid is None:
            return []
        cands = [c for c in thrown_by_key.get((rpl, sid, cls), []) if c[0] <= det_tick and c[0] >= det_tick - 900]
        if not cands:
            return []
        t, x, y, z = max(cands, key=lambda c: c[0])
        if t == det_tick:
            return [[det_tick, dx, dy, dz]]
        return [[t, int(round(x)), int(round(y)), int(round(z))], [det_tick, dx, dy, dz]]

    smokes_out = []
    for _, e in smk_on.sort_values("tick").iterrows():
        rpl = int(e["total_rounds_played"])
        if not included(rpl):
            continue
        rn = round_of_rpl(rpl)
        t0 = int(e["tick"])
        ent = int(e["entityid"])
        sid = sid_str(e.get("user_steamid"))
        pid = pid_by_sid.get(sid, -1)
        x, y, z = int(round(float(e["x"]))), int(round(float(e["y"]))), int(round(float(e["z"])))
        ends = [t for t in off_smk.get((rpl, ent), []) if t >= t0]
        end_tick = min(ends[0], round_end_tick(rn)) if ends else round_end_tick(rn)
        flight = sample_flight(ent, ("CSmokeGrenadeProjectile", "CSmokeGrenade"), t0 - 900, t0 - 1, sid, require_owner=False)
        if not flight:
            flight = fallback_flight(rpl, sid, "smoke", t0, x, y, z)
        if flight and flight[0][0] >= t0:
            flight = []
        smokes_out.append({"id": f"s{rn}_{ent}", "pid": pid, "tick": t0, "endTick": end_tick,
                           "x": x, "y": y, "z": z, "flight": flight})

    # pair molotov/incendiary throws with inferno_startburn to get flight paths
    throw_molotov = []
    for _, e in thrown.iterrows():
        weapon = str(e.get("weapon", "")).lower()
        if "molotov" in weapon or "incgrenade" in weapon:
            throw_molotov.append(e)
    used_throws = set()

    infernos_out = []
    throwables_out = []
    for _, e in inf_on.sort_values("tick").iterrows():
        rpl = int(e["total_rounds_played"])
        if not included(rpl):
            continue
        rn = round_of_rpl(rpl)
        t0 = int(e["tick"])
        ent = int(e["entityid"])
        sid = sid_str(e.get("user_steamid"))
        pid = pid_by_sid.get(sid, -1)
        x, y, z = int(round(float(e["x"]))), int(round(float(e["y"]))), int(round(float(e["z"])))
        ends = [t for t in off_inf.get((rpl, ent), []) if t >= t0]
        end_tick = min(ends[0], round_end_tick(rn)) if ends else round_end_tick(rn)
        cls = "molotov"
        flight: list[list[int]] = []
        # find matching throw from same player earlier in the round
        cand = [(int(row["tick"]), idx, row) for idx, row in enumerate(throw_molotov)
                if idx not in used_throws and sid_str(row.get("user_steamid")) == sid and int(row["total_rounds_played"]) == rpl and int(row["tick"]) <= t0 and int(row["tick"]) >= t0 - 900]
        if cand:
            tt, idx, row = max(cand, key=lambda c: c[0])
            used_throws.add(idx)
            weapon = str(row.get("weapon", "")).lower()
            cls = "incendiary" if "incgrenade" in weapon else "molotov"
            # match rows by owner + time window (projectile entity id differs from inferno entity)
            if traj is not None:
                types = ("CMolotovProjectile", "CMolotovGrenade", "CIncendiaryGrenade", "CIncendiaryProjectile")
                # try entity id first, then owner+window across relevant rows
                flight = sample_flight(ent, types, tt, t0, sid, require_owner=False)
                if not flight:
                    # scan owner rows in window: they live under a different entity id
                    mask = (
                        (traj["tick"] >= tt) & (traj["tick"] <= t0)
                        & (traj["steam"] == sid)
                        & np.isin(traj["type"], np.array(types))
                    )
                    idxs = np.nonzero(mask)[0]
                    if len(idxs):
                        order = np.argsort(traj["tick"][idxs], kind="stable")
                        idxs = idxs[order]
                        ts_all = traj["tick"][idxs]
                        run_start = len(idxs) - 1
                        while run_start > 0 and ts_all[run_start] - ts_all[run_start - 1] <= 2:
                            run_start -= 1
                        idxs = idxs[run_start:]
                        stride = max(1, int(round(TICK_RATE / args.sample_hz)))
                        for j in range(0, len(idxs), stride):
                            k = idxs[j]
                            flight.append([int(traj["tick"][k]), int(round(float(traj["x"][k]))), int(round(float(traj["y"][k]))), int(round(float(traj["z"][k])))])
                        k = idxs[-1]
                        if flight and flight[-1][0] != int(traj["tick"][k]):
                            flight.append([int(traj["tick"][k]), int(round(float(traj["x"][k]))), int(round(float(traj["y"][k]))), int(round(float(traj["z"][k])))])
            if not flight:
                flight = fallback_flight(rpl, sid, cls, t0, x, y, z)
        # synthetic deterministic flame points inside a ~150-unit radius disc
        n_flames = 14
        phase = (ent * 0.61803398875 + rn * 0.37) % 1.0
        flames = []
        for i in range(n_flames):
            ang = i * 2.399963229728653 + phase * 6.283185307179586
            r = 148.0 * math.sqrt((i + 0.5) / n_flames)
            flames.append([int(round(r * math.cos(ang))), int(round(r * math.sin(ang))), 0])
        infernos_out.append({"id": f"i{rn}_{ent}", "pid": pid, "tick": t0, "endTick": end_tick,
                             "x": x, "y": y, "z": z, "kind": cls, "flames": flames, "flight": flight})

    # HE and flash (in-flight only; they vanish at detonation)
    for _, e in he_on.sort_values("tick").iterrows():
        rpl = int(e["total_rounds_played"])
        if not included(rpl):
            continue
        rn = round_of_rpl(rpl)
        t0 = int(e["tick"])
        ent = int(e["entityid"])
        sid = sid_str(e.get("user_steamid"))
        x, y, z = int(round(float(e["x"]))), int(round(float(e["y"]))), int(round(float(e["z"])))
        flight = sample_flight(ent, ("CHEGrenadeProjectile", "CHEGrenade"), t0 - 900, t0, sid)
        flight = [p for p in flight if p[0] < t0]
        if not flight:
            flight = fallback_flight(rpl, sid, "he", t0, x, y, z)
        throwables_out.append({"id": f"he{rn}_{ent}", "type": "he", "pid": pid_by_sid.get(sid, -1), "tick": t0,
                               "x": x, "y": y, "z": z, "flight": flight})
    for _, e in fl_on.sort_values("tick").iterrows():
        rpl = int(e["total_rounds_played"])
        if not included(rpl):
            continue
        rn = round_of_rpl(rpl)
        t0 = int(e["tick"])
        ent = int(e["entityid"])
        sid = sid_str(e.get("user_steamid"))
        x, y, z = int(round(float(e["x"]))), int(round(float(e["y"]))), int(round(float(e["z"])))
        flight = sample_flight(ent, ("CFlashbangProjectile", "CFlashbang"), t0 - 900, t0, sid)
        flight = [p for p in flight if p[0] < t0]
        if not flight:
            flight = fallback_flight(rpl, sid, "flash", t0, x, y, z)
        throwables_out.append({"id": f"fl{rn}_{ent}", "type": "flash", "pid": pid_by_sid.get(sid, -1), "tick": t0,
                               "x": x, "y": y, "z": z, "flight": flight})

    # ---------------- rounds output ----------------
    # Team scores and streaks follow TEAMS (a = CT starters) across halftime;
    # map.team_ct / map.team_t always describe the teams currently on those
    # sides, so their scores swap at halftime.
    team_a_sid = next((p["steamId"] for p in player_rows if p["team"] == "a"), None)
    score = {"a": 0, "b": 0}
    streak = {"a": 0, "b": 0}
    for r in rounds:
        smap = side_map_at_round(r["round"])
        side_a = smap.get(team_a_sid, "CT") if team_a_sid else "CT"
        ct_team = "a" if side_a == "CT" else "b"
        t_team = "b" if ct_team == "a" else "a"
        r["sideA"] = side_a
        r["winner"] = "a" if side_a == r["winnerSide"] else "b"
        r["scoreABefore"], r["scoreBBefore"] = score["a"], score["b"]
        r["streakABefore"], r["streakBBefore"] = streak["a"], streak["b"]
        r["scoreCTBefore"] = score[ct_team]
        r["scoreTBefore"] = score[t_team]
        r["streakCTBefore"] = streak[ct_team]
        r["streakTBefore"] = streak[t_team]
        winner = r["winner"]
        loser = "b" if winner == "a" else "a"
        score[winner] += 1
        streak[winner] = 0
        streak[loser] += 1
        r["scoreAAfter"], r["scoreBAfter"] = score["a"], score["b"]
        r["streakAAfter"], r["streakBAfter"] = streak["a"], streak["b"]
        r["scoreCTAfter"] = score[ct_team]
        r["scoreTAfter"] = score[t_team]
        r["streakCTAfter"] = streak[ct_team]
        r["streakTAfter"] = streak[t_team]

    rounds_out = []
    for r in sel_rounds:
        entry = {
            "round": r["round"],
            "startTick": r["startTick"],
            "freezeEndTick": r["freezeEndTick"],
            "endTick": r["endTick"],
            "sideA": r["sideA"],
            "winnerSide": r["winnerSide"],
            "winner": r["winner"],
            "method": r["method"],
            "reason": r["reason"],
            "rawReason": r["rawReason"],
            "scoreABefore": r["scoreABefore"],
            "scoreBBefore": r["scoreBBefore"],
            "scoreAAfter": r["scoreAAfter"],
            "scoreBAfter": r["scoreBAfter"],
            "streakABefore": r["streakABefore"],
            "streakBBefore": r["streakBBefore"],
            "streakAAfter": r["streakAAfter"],
            "streakBAfter": r["streakBAfter"],
            "scoreCTBefore": r["scoreCTBefore"],
            "scoreTBefore": r["scoreTBefore"],
            "scoreCTAfter": r["scoreCTAfter"],
            "scoreTAfter": r["scoreTAfter"],
            "streakCTBefore": r["streakCTBefore"],
            "streakTBefore": r["streakTBefore"],
            "streakCTAfter": r["streakCTAfter"],
            "streakTAfter": r["streakTAfter"],
            "planted": r["plant"] is not None,
            "plant": r["plant"],
            "defuseTick": r["defuseTick"],
            "explodeTick": r["explodeTick"],
        }
        rounds_out.append(entry)

    def short(name: str, fallback: str) -> str:
        cleaned = "".join(ch for ch in name if ch.isalnum())
        if not cleaned:
            return fallback
        return (name.strip().upper() if len(name.strip()) <= 4 else cleaned[:3].upper())

    team_a_name = args.team_a.strip() or "Team A"
    team_b_name = args.team_b.strip() or "Team B"
    last_full = rounds[-1]
    out = {
        "format": FORMAT,
        "version": VERSION,
        "meta": {
            "mapName": map_name,
            "mapDisplayName": MAP_DISPLAY.get(map_name, map_name),
            "tickRate": TICK_RATE,
            "sampleHz": args.sample_hz,
            "maxRounds": 24,
            "startTick": frame_ticks[0],
            "endTick": frame_ticks[-1],
            "firstRound": sel_rounds[0]["round"],
            "lastRound": sel_rounds[-1]["round"],
            "teamA": {"name": team_a_name, "shortName": short(team_a_name, "A")},
            "teamB": {"name": team_b_name, "shortName": short(team_b_name, "B")},
            "finalScore": {"a": last_full["scoreAAfter"], "b": last_full["scoreBAfter"]},
            "sourceDemo": os.path.basename(args.demo),
            "patchVersion": str(header.get("patch_version", "")),
            "notes": [
                "teamA is the team that starts CT; teamB starts T.",
                "inferno flame offsets are synthesized (14-point disc, r<=148 units); burst position/timing are real.",
            ],
        },
        "players": [
            {"steamId": r["steamId"], "name": r["name"], "startSide": r["startSide"], "team": r["team"]}
            for r in player_rows
        ],
        "rounds": rounds_out,
        "frames": frames,
        "econ": econ,
        "inventory": inventory,
        "kills": kills_out,
        "damage": damage_out,
        "bomb": bomb_timeline,
        "smokes": smokes_out,
        "infernos": infernos_out,
        "throwables": throwables_out,
    }

    payload = json.dumps(out, separators=(",", ":"))
    if args.out.lower().endswith(".gz"):
        with gzip.open(args.out, "wt", encoding="utf-8", compresslevel=6) as handle:
            handle.write(payload)
    else:
        with open(args.out, "w", encoding="utf-8") as handle:
            handle.write(payload)
    size = os.path.getsize(args.out)
    plants = sum(1 for r in rounds_out if r["planted"])
    print(
        f"[extract] wrote {args.out} ({size/1024:.0f} KiB, {len(frames)} frames, "
        f"{len(rounds_out)} rounds, {plants} plants, {len(smokes_out)} smokes, "
        f"{len(infernos_out)} infernos, {len(throwables_out)} throwables, "
        f"{len(kills_out)} kills, {len(damage_out)} damage ticks) in {time.time()-t_start:.1f}s"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
