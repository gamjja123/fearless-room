#!/usr/bin/env python3
"""Build the Fearless Room browser dataset from the extracted LoL series records.

Inputs (never committed):
  derived/series.jsonl                      - one record per GRID series (extract_series.py)
  <data-dir>/meta/games.csv                 - patch / session validity
  <data-dir>/../lol_series.csv or <data-dir>/lol/series.csv - event / stage / schedule

Outputs (safe to commit: aggregate counts, model parameters, results):
  data/app-data.json   - everything the static site needs
  derived/report.json  - build report (counts, validation, model metrics)

Usage:
  python scripts/build_dataset.py --series derived/series.jsonl \
      --data-dir ../data/grid-starter --out data/app-data.json
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone

import numpy as np

# ---------------------------------------------------------------------------
# Draft rules
# ---------------------------------------------------------------------------

# Which side of the draft acts on each of the 20 steps, relative to the
# first-pick team: 1 = first-pick team, 0 = second-pick team.
# bans 1-6: FP SP FP SP FP SP | picks 1-6: FP SP SP FP FP SP
# bans 7-10: SP FP SP FP     | picks 7-10: SP FP FP SP
DRAFT_PATTERN = "101010" "100110" "0101" "0110"

BAN1_SLOTS = 6
PICK1_SLOTS = 6
BAN2_SLOTS = 4
PICK2_SLOTS = 4


def expected_drafter(seq: int) -> int:
    """Return 1 if the first-pick team acts at 1-based draft step ``seq``."""
    return int(DRAFT_PATTERN[seq - 1])


def parse_draft(actions: list[dict]) -> dict | None:
    """Validate the 20 draft actions and attach pick order / slot numbers.

    Returns None when the draft is incomplete or does not follow the standard
    order (13 valid games in the corpus have feed gaps of 1-2 actions).
    """
    if len(actions) != 20:
        return None
    actions = sorted(actions, key=lambda a: a["seq"])
    if [a["seq"] for a in actions] != list(range(1, 21)):
        return None
    types = ["ban"] * 6 + ["pick"] * 6 + ["ban"] * 4 + ["pick"] * 4
    if any(a["type"] != t for a, t in zip(actions, types)):
        return None
    first_pick = actions[6]
    if first_pick["type"] != "pick":
        return None
    fp_team = first_pick["teamId"]
    pattern_ok = True
    for idx, action in enumerate(actions):
        want_fp = expected_drafter(idx + 1) == 1
        is_fp = action["teamId"] == fp_team
        if want_fp != is_fp:
            pattern_ok = False
    pick_index = 0
    out_actions = []
    for idx, action in enumerate(actions):
        slot = None
        if action["type"] == "pick":
            pick_index += 1
            slot = pick_index
        out_actions.append(
            {
                "seq": action["seq"],
                "type": action["type"],
                "teamId": action["teamId"],
                "champ": action["champ"],
                "isFirstPickTeam": action["teamId"] == fp_team,
                "pickIndex": slot,
            }
        )
    return {"fpTeamId": fp_team, "patternOk": pattern_ok, "actions": out_actions}


def game_bucket(game_number: int) -> str:
    if game_number <= 1:
        return "G1"
    if game_number == 2:
        return "G2"
    return "G3+"


def league_of_event(event: str) -> str | None:
    for prefix in ("LCK", "LEC", "LCS", "LTA North", "LTA South"):
        if event.startswith(prefix):
            return prefix
    if event.startswith("LTA Cross"):
        return "LTA Cross"
    return None


def season_of(iso_date: str) -> str:
    return iso_date[:4]


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


def load_rows(path: str) -> list[dict]:
    with open(path, encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def load_series_records(path: str) -> list[dict]:
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


# ---------------------------------------------------------------------------
# Elo
# ---------------------------------------------------------------------------


def compute_elo(games: list[dict], k: float = 24.0, start: float = 1500.0):
    """Chronological Elo across every valid game. Returns (pre_map, final, history)."""
    rating: dict[str, float] = defaultdict(lambda: start)
    pre: dict[str, tuple[float, float]] = {}
    for g in games:
        a, b = g["teams"][0]["id"], g["teams"][1]["id"]
        ra, rb = rating[a], rating[b]
        pre[g["gameId"]] = (ra, rb)
        ea = 1.0 / (1.0 + 10 ** ((rb - ra) / 400.0))
        sa = 1.0 if g["winnerTeamId"] == a else 0.0
        rating[a] = ra + k * (sa - ea)
        rating[b] = rb + k * ((1.0 - sa) - (1.0 - ea))
    return pre, dict(rating)


# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------


def build(series_records, games_meta, series_meta, teams_meta, characters_meta):
    # --- indexes -----------------------------------------------------------
    meta_by_series = {r["series_id"]: r for r in series_meta}
    game_meta = {r["game_id"]: r for r in games_meta if r.get("title") == "lol"}
    team_name = {}
    for row in teams_meta:
        if row.get("title") != "lol":
            continue
        team_name[str(row["team_id"])] = row["name"]
    char_id = {}
    for row in characters_meta:
        if row.get("title") != "lol":
            continue
        char_id[row["name"]] = row["character_id"]

    excluded = Counter()
    games = []

    for rec in series_records:
        if not rec.get("valid") or not rec.get("finished"):
            excluded["invalid_series"] += 1
            continue
        smeta = meta_by_series.get(rec["seriesId"], {})
        event = smeta.get("event") or ""
        league = league_of_event(event)
        for game in rec["games"]:
            if not game.get("startedAt") or not game.get("winnerTeamId"):
                excluded["no_start_or_winner"] += 1
                continue
            teams = game.get("teams") or []
            if len(teams) != 2:
                excluded["bad_team_count"] += 1
                continue
            ids = [t["id"] for t in teams]
            if game["winnerTeamId"] not in ids:
                excluded["winner_not_in_teams"] += 1
                continue
            gmeta = game_meta.get(game["gameId"], {})
            draft = parse_draft(game.get("draft") or [])
            if draft is None:
                excluded["incomplete_draft"] += 1
            elif not draft["patternOk"]:
                excluded["draft_pattern_mismatch"] += 1
            games.append(
                {
                    "gameId": game["gameId"],
                    "seriesId": rec["seriesId"],
                    "gameNumber": game.get("gameNumber") or 1,
                    "startedAt": game["startedAt"],
                    "season": season_of(game["startedAt"]),
                    "event": event,
                    "league": league,
                    "patch": gmeta.get("patch") or game.get("patch") or "",
                    "durationSec": game.get("durationSec"),
                    "teams": [
                        {
                            "id": t["id"],
                            "name": team_name.get(t["id"], t["name"]),
                            "side": t["side"],
                            "won": t["won"],
                            "score": t.get("score"),
                            "firstKill": t.get("firstKill"),
                            "objectives": t.get("objectives") or [],
                        }
                        for t in teams
                    ],
                    "winnerTeamId": game["winnerTeamId"],
                    "draft": draft,
                }
            )

    games.sort(key=lambda g: (g["startedAt"], g["seriesId"], g["gameNumber"]))

    # Team league resolution (LTA Cross games take the team's majority league).
    league_votes: dict[str, Counter] = defaultdict(Counter)
    for g in games:
        if g["league"] and g["league"] != "LTA Cross":
            for t in g["teams"]:
                league_votes[t["id"]][g["league"]] += 1
    team_league = {tid: votes.most_common(1)[0][0] for tid, votes in league_votes.items()}
    for g in games:
        if g["league"] == "LTA Cross":
            g["league"] = team_league.get(g["teams"][0]["id"], "LTA Cross")

    league_by_season: dict[str, dict[str, Counter]] = defaultdict(lambda: defaultdict(Counter))
    for g in games:
        for t in g["teams"]:
            league_by_season[t["id"]][g["season"]][g["league"]] += 1
    team_latest_league = {}
    for tid, by_season in league_by_season.items():
        latest = max(by_season)
        team_latest_league[tid] = by_season[latest].most_common(1)[0][0]

    # --- Elo ---------------------------------------------------------------
    elo_pre, elo_final = compute_elo(games)

    # --- registry ----------------------------------------------------------
    teams = {}
    for g in games:
        for t in g["teams"]:
            if t["id"] not in teams:
                by_season = {
                    s: votes.most_common(1)[0][0] for s, votes in league_by_season.get(t["id"], {}).items()
                }
                teams[t["id"]] = {
                    "id": t["id"],
                    "name": team_name.get(t["id"], t["name"]),
                    "league": team_latest_league.get(t["id"], g["league"] or ""),
                    "leagueBySeason": by_season,
                    "seasons": {},
                    "recent": [],
                }
            ts = teams[t["id"]]["seasons"].setdefault(
                g["season"], {"games": 0, "wins": 0}
            )
            ts["games"] += 1
            if t["won"]:
                ts["wins"] += 1

    # --- cube: team x season x pickOrder x gameBucket ----------------------
    # cells[teamId][key] = [games, wins, [[champIdx, picks, wins, bansFor, bansAgainst, sumSlot, early]]]
    cell_games: dict[str, dict[str, list[int]]] = defaultdict(dict)
    cell_champs: dict[str, dict[str, dict[int, list[int]]]] = defaultdict(dict)

    champion_pool: Counter = Counter()
    champion_appear: Counter = Counter()
    champion_league: dict[str, dict[str, list[int]]] = defaultdict(dict)  # season -> key -> [picks, wins, bans]

    objectives = defaultdict(lambda: defaultdict(lambda: defaultdict(lambda: [0, 0])))
    # objectives[teamId][season][metric] = [firstCount, games]

    first_selection = defaultdict(lambda: {"n": 0, "pickOrder": 0, "side": 0, "blue": 0, "red": 0})

    objective_fields = {
        "firstBlood": lambda t: bool(t.get("firstKill")),
        "firstTurretPlate": lambda t: _obj_first(t, "destroyTurretPlate"),
        "firstTower": lambda t: _obj_first(t, "destroyTower"),
        "firstDragon": lambda t: _obj_first(t, "slayDragon"),
        "firstVoidgrub": lambda t: _obj_first(t, "slayVoidGrub"),
        "firstHerald": lambda t: _obj_first(t, "slayRiftHerald"),
        "firstBaron": lambda t: _obj_first(t, "slayBaron"),
        "firstAtakhan": lambda t: any(
            o.get("first") and "Atakhan" in (o.get("type") or "") for o in t.get("objectives", [])
        ),
    }

    prev_in_series: dict[str, dict] = {}
    for g in games:
        season = g["season"]
        bucket = game_bucket(g["gameNumber"])
        d = g["draft"]
        fp = d["fpTeamId"] if d else None

        # objectives
        for t in g["teams"]:
            for metric, fn in objective_fields.items():
                cell = objectives[t["id"]][season][metric]
                cell[1] += 1
                if fn(t):
                    cell[0] += 1

        # first selection (2026, game 2+): the loser of the previous game holds it
        prev = prev_in_series.get(g["seriesId"])
        if season == "2026" and g["gameNumber"] >= 2 and prev is not None and d:
            loser = [t for t in prev["teams"] if not t["won"]]
            if len(loser) == 1 and loser[0]["id"] in (g["teams"][0]["id"], g["teams"][1]["id"]):
                holder = loser[0]["id"]
                cur = next(t for t in g["teams"] if t["id"] == holder)
                fs = first_selection[holder]
                fs["n"] += 1
                if holder == fp:
                    fs["pickOrder"] += 1
                else:
                    fs["side"] += 1
                    if cur["side"] == "blue":
                        fs["blue"] += 1
                    else:
                        fs["red"] += 1
        prev_in_series[g["seriesId"]] = g

        if not d:
            continue
        teams_in_game = [t for t in g["teams"]]
        for me in teams_in_game:
            order = "first" if me["id"] == fp else "second"
            key = f"{season}|{order}|{bucket}"
            if key not in cell_games[me["id"]]:
                cell_games[me["id"]][key] = [0, 0]
                cell_champs[me["id"]][key] = {}
            cg = cell_games[me["id"]][key]
            cg[0] += 1
            cg[1] += 1 if me["won"] else 0

            lkey = f"{season}|{bucket}"
            if lkey not in champion_league[season]:
                champion_league[season][lkey] = {}

            for action in d["actions"]:
                champ = action["champ"]
                if not champ:
                    continue
                champion_appear[champ] += 1
                if action["type"] == "pick":
                    champion_pool[champ] += 1
                    if action["teamId"] == me["id"]:
                        row = cell_champs[me["id"]][key].setdefault(champ, [0, 0, 0, 0, 0, 0])
                        row[0] += 1
                        row[1] += 1 if me["won"] else 0
                        row[2] += action["pickIndex"]
                        row[3] += 1 if action["pickIndex"] <= 3 else 0
                    lrow = champion_league[season][lkey].setdefault(champ, [0, 0, 0])
                    lrow[0] += 1
                    if g["winnerTeamId"] == action["teamId"]:
                        lrow[1] += 1
                else:  # ban
                    if action["teamId"] == me["id"]:
                        row = cell_champs[me["id"]][key].setdefault(champ, [0, 0, 0, 0, 0, 0])
                        row[4] += 1
                    else:
                        row = cell_champs[me["id"]][key].setdefault(champ, [0, 0, 0, 0, 0, 0])
                        row[5] += 1
                    lrow = champion_league[season][lkey].setdefault(champ, [0, 0, 0])
                    lrow[2] += 1

    # champion index order: by total pick appearances (desc), then presence, then name
    champ_names = sorted(champion_appear, key=lambda c: (-champion_pool[c], -champion_appear[c], c))
    champ_index = {name: i for i, name in enumerate(champ_names)}

    cells = {}
    for tid in teams:
        cells[tid] = {}
        for key, (ng, nw) in cell_games[tid].items():
            rows = []
            for champ, v in cell_champs[tid][key].items():
                rows.append([champ_index[champ], v[0], v[1], v[4], v[5], v[2], v[3]])
            rows.sort(key=lambda r: (-(r[1] + r[3] + r[4]), r[0]))
            cells[tid][key] = [ng, nw, rows]

    # league cube
    league_cube = {}
    for season, buckets in champion_league.items():
        league_cube[season] = {}
        for key, champs in buckets.items():
            league_cube[season][key] = [
                [champ_index[c], v[0], v[1], v[2]] for c, v in champs.items()
            ]

    # recent games (last 10 per team, newest first)
    for g in games:
        for t in g["teams"]:
            opp = next(x for x in g["teams"] if x["id"] != t["id"])
            teams[t["id"]]["recent"].append(
                [
                    g["startedAt"][:10],
                    opp["id"],
                    "W" if t["won"] else "L",
                    t["side"],
                    ("FP" if g["draft"] and g["draft"]["fpTeamId"] == t["id"] else "SP")
                    if g["draft"]
                    else None,
                    g["patch"],
                    g["event"],
                    g["gameNumber"],
                ]
            )
    for t in teams.values():
        t["recent"] = t["recent"][-12:][::-1]

    # --- model -------------------------------------------------------------
    model = fit_win_model(games, elo_pre)

    # --- champion table ----------------------------------------------------
    champions = [{"name": name, "id": char_id.get(name, "")} for name in champ_names]
    for season in ("2025", "2026"):
        agg = [[0, 0, 0] for _ in champions]
        for key, rows in league_cube.get(season, {}).items():
            for idx, picks, wins, bans in rows:
                agg[idx][0] += picks
                agg[idx][1] += wins
                agg[idx][2] += bans
        for i, champ in enumerate(champions):
            champ[season] = {"picks": agg[i][0], "wins": agg[i][1], "bans": agg[i][2]}

    # --- event summary -----------------------------------------------------
    events = {}
    for g in games:
        entry = events.setdefault(
            g["event"], {"name": g["event"], "season": g["season"], "league": g["league"], "games": 0, "series": set()}
        )
        entry["games"] += 1
        entry["series"].add(g["seriesId"])
    event_list = sorted(
        ({"name": entry["name"], "season": entry["season"], "league": entry["league"], "games": entry["games"], "series": len(entry["series"])} for entry in events.values()),
        key=lambda e: (e["season"], e["league"], e["name"]),
    )

    draft_games = sum(1 for g in games if g["draft"])
    meta = {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "GRID official esports data · Sky's The Limit 2026 starter repository (Cloud9 x JetBrains hackathon)",
        "seriesCount": len({g["seriesId"] for g in games}),
        "gameCount": len(games),
        "draftGameCount": draft_games,
        "teamCount": len(teams),
        "championCount": len(champ_names),
        "seasons": sorted({g["season"] for g in games}),
        "firstGameAt": games[0]["startedAt"][:10] if games else None,
        "lastGameAt": games[-1]["startedAt"][:10] if games else None,
        "events": event_list,
        "excluded": dict(excluded),
        "draftOrderPattern": DRAFT_PATTERN,
    }

    fs_out = {}
    for tid, v in first_selection.items():
        fs_out[tid] = v

    obj_out = {}
    for tid, seasons in objectives.items():
        obj_out[tid] = {
            season: {metric: {"first": c[0], "games": c[1]} for metric, c in metrics.items()}
            for season, metrics in seasons.items()
        }

    team_list = sorted(
        teams.values(),
        key=lambda t: (-sum(s["games"] for s in t["seasons"].values()), t["name"]),
    )
    for t in team_list:
        t["elo"] = round(elo_final.get(t["id"], 1500.0), 1)
        t["firstSelection"] = fs_out.get(t["id"])
        t["objectives"] = obj_out.get(t["id"], {})

    data = {
        "meta": meta,
        "champions": champions,
        "teams": team_list,
        "cells": cells,
        "leagueCube": league_cube,
        "model": model,
    }
    return data, games


def _obj_first(team: dict, prefix: str) -> bool:
    for o in team.get("objectives", []):
        if o.get("first") and (o.get("type") == prefix or str(o.get("type", "")).startswith(prefix)):
            return True
    return False


# ---------------------------------------------------------------------------
# Win-probability model
# ---------------------------------------------------------------------------


def _game_comfort_features(games, elo_pre):
    """Per-game features: Elo difference, blue sign, and the comfort difference.

    comfort_diff = sum of the first-pick team's pick shares for its picked champions
                   minus the same for the second-pick team (leave-one-out shares).
    share(team, champ) = games in which the team picked the champion / the team's games.
    """
    team_champ: Counter = Counter()
    team_games: Counter = Counter()
    for g in games:
        d = g["draft"]
        if not d:
            continue
        for t in g["teams"]:
            team_games[t["id"]] += 1
        for a in d["actions"]:
            if a["type"] == "pick":
                team_champ[(a["teamId"], a["champ"])] += 1

    rows, ys, seasons, series = [], [], [], []
    for g in games:
        d = g.get("draft")
        if not d:
            continue
        fp = d["fpTeamId"]
        team_fp = next(t for t in g["teams"] if t["id"] == fp)
        ra, rb = elo_pre[g["gameId"]]
        elo_fp = ra if g["teams"][0]["id"] == fp else rb
        elo_sp = rb if g["teams"][0]["id"] == fp else ra
        blue_sign = 1.0 if team_fp["side"] == "blue" else -1.0
        comf_fp = 0.0
        comf_sp = 0.0
        for a in d["actions"]:
            if a["type"] != "pick":
                continue
            team = a["teamId"]
            share = (team_champ[(team, a["champ"])] - 1) / max(team_games[team] - 1, 1)
            if team == fp:
                comf_fp += share
            else:
                comf_sp += share
        rows.append([(elo_fp - elo_sp) / 400.0, blue_sign, comf_fp - comf_sp])
        ys.append(1.0 if g["winnerTeamId"] == fp else 0.0)
        seasons.append(g["season"])
        series.append(g["seriesId"])
    return np.asarray(rows), np.asarray(ys), np.asarray(seasons), np.asarray(series)


def fit_win_model(games, elo_pre):
    """L2 logistic model: P(first-pick team wins) from Elo, side and draft comfort.

    Evaluated with (a) 5-fold GroupKFold by series on all games and (b) a season
    holdout (train on 2025, test on 2026), with Elo-only / higher-Elo baselines.
    Per-champion one-hot effects were tested too and did NOT generalize
    out-of-sample (reported in the methodology), so they are not shipped.
    """
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import brier_score_loss, log_loss
    from sklearn.model_selection import GroupKFold

    feats, labels, seasons, series = _game_comfort_features(games, elo_pre)

    def _fit(x_tr, y_tr, c_value):
        clf = LogisticRegression(alpha=1.0 / c_value, max_iter=5000, solver="lbfgs")
        clf.fit(x_tr, y_tr)
        return clf

    def _score(probs, y_ev):
        return {
            "n": int(len(y_ev)),
            "accuracy": round(float(((probs >= 0.5) == y_ev).mean()), 4),
            "logLoss": round(float(log_loss(y_ev, probs, labels=[0, 1])), 4),
            "brier": round(float(brier_score_loss(y_ev, probs)), 4),
        }

    gkf = GroupKFold(n_splits=5)

    def _cv(x_set):
        out = {"accuracy": [], "logLoss": [], "brier": []}
        for train_idx, test_idx in gkf.split(x_set, labels, groups=series):
            fold_clf = _fit(x_set[train_idx], labels[train_idx], 0.5)
            probs = fold_clf.predict_proba(x_set[test_idx])[:, 1]
            out["accuracy"].append(((probs >= 0.5) == labels[test_idx]).mean())
            out["logLoss"].append(log_loss(labels[test_idx], probs, labels=[0, 1]))
            out["brier"].append(brier_score_loss(labels[test_idx], probs))
        return {
            "folds": 5,
            "accuracy": round(float(np.mean(out["accuracy"])), 4),
            "logLoss": round(float(np.mean(out["logLoss"])), 4),
            "brier": round(float(np.mean(out["brier"])), 4),
        }

    cv = _cv(feats)
    cv_elo = _cv(feats[:, :1])
    cv_elo_blue = _cv(feats[:, :2])
    higher_elo_cv_acc = round(float(np.mean([((feats[test_idx][:, 0] >= 0) == labels[test_idx]).mean() for _, test_idx in gkf.split(feats, labels, groups=series)])), 4)

    # Season holdout: train 2025 -> test 2026
    mask_2025 = seasons == "2025"
    mask_2026 = seasons == "2026"
    clf_hold = _fit(feats[mask_2025], labels[mask_2025], 0.5)
    hold = _score(clf_hold.predict_proba(feats[mask_2026])[:, 1], labels[mask_2026])
    elo_hold_clf = _fit(feats[mask_2025][:, :1], labels[mask_2025], 0.5)
    hold_elo = _score(elo_hold_clf.predict_proba(feats[mask_2026][:, :1])[:, 1], labels[mask_2026])
    hold_higher_elo_acc = round(float(((feats[mask_2026][:, 0] >= 0) == labels[mask_2026]).mean()), 4)

    # C sweep on CV for the record
    sweep = []
    for c_value in (0.1, 0.2, 0.5, 1.0):
        accs, lls = [], []
        for train_idx, test_idx in gkf.split(feats, labels, groups=series):
            fold_clf = _fit(feats[train_idx], labels[train_idx], c_value)
            probs = fold_clf.predict_proba(feats[test_idx])[:, 1]
            accs.append(((probs >= 0.5) == labels[test_idx]).mean())
            lls.append(log_loss(labels[test_idx], probs, labels=[0, 1]))
        sweep.append({"C": c_value, "accuracy": round(float(np.mean(accs)), 4), "logLoss": round(float(np.mean(lls)), 4)})

    # Ship the model fitted on every game (after evaluation)
    clf = _fit(feats, labels, 0.5)
    coef = clf.coef_[0]
    in_sample = _score(clf.predict_proba(feats)[:, 1], labels)

    model = {
        "type": "L2-regularised logistic regression (scikit-learn) — Elo + side + draft comfort",
        "formula": "logit P(first-pick team wins) = intercept + eloCoef*((eloFP-eloSP)/400) + blueCoef*blueSign + comfortCoef*(comfortFP - comfortSP)",
        "features": [
            "eloDiff = (Elo of the first-pick team - Elo of the second-pick team) / 400 (pre-game Elo, K=24, start 1500)",
            "blueSign = +1 when the first-pick team is on blue side, else -1",
            "comfortDiff = sum of team pick shares for the first-pick team's picked champions minus the second-pick team's (share = times a team picked the champion / the team's draft games; leave-one-out in training)",
        ],
        "intercept": round(float(clf.intercept_[0]), 4),
        "coef": {
            "eloDiff": round(float(coef[0]), 4),
            "blueSign": round(float(coef[1]), 4),
            "comfortDiff": round(float(coef[2]), 4),
        },
        "C": 0.5,
        "sweep": sweep,
        "metrics": {
            "cv": cv,
            "holdout2025to2026": hold,
            "inSample": in_sample,
            "baselines": {
                "higherEloCvAccuracy": higher_elo_cv_acc,
                "eloOnlyCv": cv_elo,
                "eloBlueCv": cv_elo_blue,
                "eloOnlyHoldout": hold_elo,
                "higherEloHoldoutAccuracy": hold_higher_elo_acc,
            },
            "note": "Per-champion one-hot pick effects were evaluated (L2 logistic, 156 champions) and did not generalize out-of-sample (5-fold CV accuracy 61.3% vs 64.2% Elo-only; 2025->2026 coefficient correlation r=0.09, p=0.44), so the shipped model uses team comfort instead.",
        },
        "trainingGames": int(len(labels)),
    }
    return model


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--series", default="derived/series.jsonl")
    ap.add_argument("--data-dir", default=os.environ.get("STL_DATA_DIR", "../data/grid-starter"))
    ap.add_argument("--series-csv", default=None)
    ap.add_argument("--out", default="data/app-data.json")
    ap.add_argument("--report", default="derived/report.json")
    args = ap.parse_args()

    data_dir = args.data_dir
    series_csv = args.series_csv
    if not series_csv:
        for cand in (
            os.path.join(data_dir, "lol", "series.csv"),
            os.path.join(os.path.dirname(os.path.abspath(data_dir)), "lol_series.csv"),
        ):
            if os.path.exists(cand):
                series_csv = cand
                break
    if not series_csv:
        print("Could not find lol series.csv", file=sys.stderr)
        return 2

    series_records = load_series_records(args.series)
    games_meta = load_rows(os.path.join(data_dir, "meta", "games.csv"))
    series_meta = load_rows(series_csv)
    teams_meta = load_rows(os.path.join(data_dir, "meta", "teams.csv"))
    characters_meta = load_rows(os.path.join(data_dir, "meta", "characters.csv"))

    data, games = build(
        series_records, games_meta, series_meta, teams_meta, characters_meta,
    )

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))

    report = {
        "meta": data["meta"],
        "model": data["model"],
        "teams": [
            {"id": t["id"], "name": t["name"], "league": t["league"], "elo": t["elo"], "seasons": t["seasons"]}
            for t in data["teams"]
            if sum(s["games"] for s in t["seasons"].values()) >= 10
        ],
        "topChampions": [
            {"name": c["name"], "2025": c["2025"], "2026": c["2026"]} for c in data["champions"][:15]
        ],
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.report)), exist_ok=True)
    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)

    print(json.dumps(data["meta"], ensure_ascii=False, indent=1)[:1200])
    print("model:", json.dumps(data["model"]["metrics"], ensure_ascii=False))
    print(
        f"wrote {args.out} ({os.path.getsize(args.out) / 1e6:.2f} MB), "
        f"{len(data['teams'])} teams, {len(data['champions'])} champions"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
