#!/usr/bin/env python3
"""Unit + data-contract tests for the Fearless Room pipeline.

Covers the draft-rule parser, Elo, the aggregation invariants and the shipped
dataset/model, and re-checks the Fearless rule directly on the extracted series
records (no champion picked twice in the same valid series).

Run: python -m pytest tests/test_pipeline.py -q
"""
from __future__ import annotations

import csv
import json
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import build_dataset as bd  # noqa: E402

SERIES_PATH = os.path.join(ROOT, "derived", "series.jsonl")
APP_DATA_PATH = os.path.join(ROOT, "data", "app-data.json")


def _data_dir() -> str:
    for cand in (
        os.path.join(ROOT, "..", "data", "grid-starter"),
        os.path.join(ROOT, "..", "grid-starter"),
        os.path.join(ROOT, "..", "stl-hackathon-2026-grid-starter"),
    ):
        if os.path.isdir(os.path.join(cand, "meta")):
            return cand
    return os.path.join(ROOT, "..", "data", "grid-starter")


HAVE_INPUTS = os.path.exists(SERIES_PATH) and os.path.isdir(os.path.join(_data_dir(), "meta"))


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------


def make_actions(fp="A", sp="B", with_names=True):
    """Build a valid 20-action draft following DRAFT_PATTERN."""
    champs = [f"Champ{i}" for i in range(20)] if with_names else [None] * 20
    actions = []
    for i, bit in enumerate(bd.DRAFT_PATTERN):
        seq = i + 1
        if seq <= 6:
            typ = "ban"
        elif seq <= 12:
            typ = "pick"
        elif seq <= 16:
            typ = "ban"
        else:
            typ = "pick"
        actions.append({"seq": seq, "type": typ, "teamId": fp if bit == "1" else sp, "champ": champs[i]})
    return actions


def test_draft_pattern_shape():
    assert len(bd.DRAFT_PATTERN) == 20
    assert bd.DRAFT_PATTERN.count("1") == 10 and bd.DRAFT_PATTERN.count("0") == 10
    # bans 1-6 alternate starting with FP; picks 1-6 start FP then SP SP FP FP SP
    assert bd.DRAFT_PATTERN[0:6] == "101010"
    assert bd.DRAFT_PATTERN[6:12] == "100110"
    assert bd.DRAFT_PATTERN[12:16] == "0101"
    assert bd.DRAFT_PATTERN[16:20] == "0110"


def test_parse_draft_accepts_valid_draft():
    parsed = bd.parse_draft(make_actions())
    assert parsed is not None
    assert parsed["fpTeamId"] == "A"
    assert parsed["patternOk"] is True
    picks = [a for a in parsed["actions"] if a["type"] == "pick"]
    assert [a["pickIndex"] for a in picks] == list(range(1, 11))
    assert sum(1 for a in parsed["actions"] if a["isFirstPickTeam"]) == 10


def test_parse_draft_rejects_incomplete_and_misordered():
    actions = make_actions()
    assert bd.parse_draft(actions[:19]) is None
    broken = make_actions()
    broken[6]["teamId"] = "B"  # first pick by the wrong team -> still parses, flips fp, pattern breaks
    parsed = bd.parse_draft(broken)
    assert parsed is not None and parsed["fpTeamId"] == "B"
    wrong_types = make_actions()
    wrong_types[0]["type"] = "pick"
    assert bd.parse_draft(wrong_types) is None
    gap = make_actions()
    gap[3]["seq"] = 99
    assert bd.parse_draft(gap) is None


def test_game_bucket():
    assert bd.game_bucket(1) == "G1"
    assert bd.game_bucket(2) == "G2"
    assert bd.game_bucket(3) == "G3+"
    assert bd.game_bucket(5) == "G3+"


def test_league_of_event():
    assert bd.league_of_event("LCK - Split 2 2025") == "LCK"
    assert bd.league_of_event("LCS - Split 3 2026") == "LCS"
    assert bd.league_of_event("LTA North - Split 2 2025") == "LTA North"
    assert bd.league_of_event("LTA Cross-Conference - Split 1 2025") == "LTA Cross"


def test_compute_elo_moves_in_the_right_direction():
    def g(gid, a, b, winner):
        return {"gameId": gid, "teams": [{"id": a}, {"id": b}], "winnerTeamId": winner}

    pre, final = bd.compute_elo([g("g1", "A", "B", "A"), g("g2", "A", "B", "A")])
    assert pre["g1"] == (1500.0, 1500.0)
    assert final["A"] > 1500 > final["B"]
    assert abs((final["A"] - 1500) + (final["B"] - 1500)) < 1e-6  # zero-sum
    assert pre["g2"][0] > 1500 > pre["g2"][1]


# ---------------------------------------------------------------------------
# Corpus-level invariants (need the extracted series + meta CSVs)
# ---------------------------------------------------------------------------

requires_inputs = pytest.mark.skipif(not HAVE_INPUTS, reason="derived/series.jsonl or GRID meta not present")


@requires_inputs
def test_fearless_rule_holds_across_corpus():
    """No champion picked in a valid series is picked again in a later game of it."""
    checked = 0
    violations = []
    with open(SERIES_PATH, encoding="utf-8") as fh:
        for line in fh:
            rec = json.loads(line)
            if not rec.get("valid") or len(rec.get("games") or []) < 2:
                continue
            seen = set()
            for game in rec["games"]:
                draft = bd.parse_draft(game.get("draft") or [])
                if not draft:
                    continue
                picks = [a["champ"] for a in draft["actions"] if a["type"] == "pick"]
                dup = seen.intersection(picks)
                if dup:
                    violations.append((rec["seriesId"], game.get("gameNumber"), sorted(dup)))
                seen.update(picks)
            checked += 1
    assert checked > 500, f"expected >500 multi-game valid series, got {checked}"
    assert violations == [], f"Fearless violations: {violations[:5]}"


@requires_inputs
def test_valid_game_and_draft_counts():
    records = bd.load_series_records(SERIES_PATH)
    assert len(records) == 745
    valid_games = 0
    complete_drafts = 0
    for rec in records:
        if not rec.get("valid") or not rec.get("finished"):
            continue
        for game in rec["games"]:
            if not game.get("startedAt") or not game.get("winnerTeamId"):
                continue
            valid_games += 1
            draft = bd.parse_draft(game.get("draft") or [])
            if draft and draft["patternOk"]:
                complete_drafts += 1
    assert valid_games == 1697
    assert complete_drafts >= 1682


@pytest.fixture(scope="session")
def built():
    if not HAVE_INPUTS:
        pytest.skip("derived/series.jsonl or GRID meta not present")
    data_dir = _data_dir()
    series_csv = None
    for cand in (
        os.path.join(data_dir, "lol", "series.csv"),
        os.path.join(os.path.dirname(os.path.abspath(data_dir)), "lol_series.csv"),
    ):
        if os.path.exists(cand):
            series_csv = cand
            break
    records = bd.load_series_records(SERIES_PATH)
    data, games = bd.build(
        records,
        bd.load_rows(os.path.join(data_dir, "meta", "games.csv")),
        bd.load_rows(series_csv),
        bd.load_rows(os.path.join(data_dir, "meta", "teams.csv")),
        bd.load_rows(os.path.join(data_dir, "meta", "characters.csv")),
    )
    return data, games


@requires_inputs
def test_build_totals_and_cube_consistency(built):
    data, games = built
    meta = data["meta"]
    assert meta["gameCount"] == 1697
    assert meta["draftGameCount"] == 1683
    assert meta["teamCount"] == 44
    assert meta["championCount"] == 156
    assert meta["seasons"] == ["2025", "2026"]

    # each draft game adds one game + one win per team; cube sums must agree
    total_cell_games = sum(cell[0] for team in data["cells"].values() for cell in team.values())
    assert total_cell_games == 2 * meta["draftGameCount"]
    total_cell_wins = sum(cell[1] for team in data["cells"].values() for cell in team.values())
    assert total_cell_wins == meta["draftGameCount"]

    # picks per cell: the 10 picks of each game are distributed to the two teams
    total_picks = sum(row[1] for team in data["cells"].values() for cell in team.values() for row in cell[2])
    assert total_picks == 10 * meta["draftGameCount"]
    total_bans = sum(
        row[3] + row[4] for team in data["cells"].values() for cell in team.values() for row in cell[2]
    )
    assert total_bans == 2 * 10 * meta["draftGameCount"]  # 10 bans per game, counted for both teams

    # Cloud9 Kia corpus
    c9 = next(t for t in data["teams"] if t["name"] == "Cloud9 Kia")
    assert c9["id"] == "47351"
    assert c9["seasons"]["2025"]["games"] + c9["seasons"]["2026"]["games"] == 142
    cell_games = sum(cell[0] for cell in data["cells"][c9["id"]].values())
    assert cell_games == 142


@requires_inputs
def test_first_selection_and_elo_fields(built):
    data, games = built
    c9 = next(t for t in data["teams"] if t["name"] == "Cloud9 Kia")
    fs = c9["firstSelection"]
    assert fs["n"] > 0
    assert fs["pickOrder"] + fs["side"] == fs["n"]
    assert fs["blue"] + fs["red"] == fs["side"]
    # Cloud9 Kia's documented tendency: 17 of 23 First Selection spots took first pick
    assert fs["n"] == 23 and fs["pickOrder"] == 17 and fs["red"] == 6

    elos = {t["name"]: t["elo"] for t in data["teams"]}
    assert all(1000 < v < 2000 for v in elos.values())
    assert abs(sum(elos.values()) / len(elos) - 1500) < 80  # centred near the 1500 start


@requires_inputs
def test_model_metrics_and_coefficients(built):
    data, _ = built
    model = data["model"]
    m = model["metrics"]
    assert 0.60 <= m["cv"]["accuracy"] <= 0.75
    assert m["cv"]["logLoss"] < m["baselines"]["eloOnlyCv"]["logLoss"]
    assert m["cv"]["accuracy"] >= m["baselines"]["higherEloCvAccuracy"] - 0.005
    assert m["holdout2025to2026"]["n"] == 443
    assert m["holdout2025to2026"]["logLoss"] < m["baselines"]["eloOnlyHoldout"]["logLoss"]
    assert model["coef"]["eloDiff"] > 0
    assert model["coef"]["comfortDiff"] > 0
    assert set(model["coef"]) == {"eloDiff", "blueSign", "comfortDiff"}
    assert "did not generalize" in m["note"]


@requires_inputs
def test_shipped_app_data_matches_build(built):
    """The committed data/app-data.json is the one produced by the current pipeline."""
    if not os.path.exists(APP_DATA_PATH):
        pytest.skip("data/app-data.json missing")
    data, _ = built
    shipped = json.load(open(APP_DATA_PATH, encoding="utf-8"))
    assert shipped["meta"]["gameCount"] == data["meta"]["gameCount"]
    assert shipped["meta"]["draftGameCount"] == data["meta"]["draftGameCount"]
    assert shipped["meta"]["teamCount"] == data["meta"]["teamCount"]
    assert shipped["meta"]["championCount"] == data["meta"]["championCount"]
    assert shipped["model"]["coef"] == data["model"]["coef"]
    assert abs(shipped["model"]["intercept"] - data["model"]["intercept"]) < 1e-9
    for tid, cells in data["cells"].items():
        assert set(shipped["cells"][tid].keys()) == set(cells.keys())
        for key, cell in cells.items():
            assert shipped["cells"][tid][key] == cell
    # champion names must round-trip
    assert [c["name"] for c in shipped["champions"]] == [c["name"] for c in data["champions"]]
