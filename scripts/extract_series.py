#!/usr/bin/env python3
"""Extract LoL series records (games, drafts, objectives) from the GRID starter feeds.

The hackathon data license forbids committing the GRID files or extracts of them, so this
script streams the `.zst` feeds in place (`STL_DATA_DIR`) and writes one compact JSON line
per series into an ignored directory (`derived/series.jsonl`). Only aggregates derived from
that file are committed (see `build_dataset.py`).

Usage:
    python scripts/extract_series.py --data-dir ../stl-hackathon-2026-grid-starter \
        --out derived/series.jsonl --workers 8
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone

import zstandard

DURATION_RE = re.compile(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?")
FULL_STATE_MARKERS = ('"includesFullState":true', '"includesFullState": true')


def parse_iso_duration(value: str | None) -> float | None:
    """Convert an ISO-8601 duration such as ``PT30M32.879S`` to seconds."""
    if not value:
        return None
    m = DURATION_RE.fullmatch(value.strip())
    if not m:
        return None
    hours, minutes, seconds = m.groups()
    total = 0.0
    if hours:
        total += int(hours) * 3600
    if minutes:
        total += int(minutes) * 60
    if seconds:
        total += float(seconds)
    return round(total, 3)


def _is_full_state_line(line: str) -> bool:
    # Fast substring gate before paying for json.loads on the (large) full-state lines.
    return ('"includesFullState":true' in line) or ('"includesFullState": true' in line)


def read_best_series_state(path: str):
    """Return the most complete full ``seriesState`` snapshot in one GRID feed.

    A feed can contain two sessions (e.g. LCS Split 1 2026 series 2885343): the second
    starts from an empty game list.  The snapshot with the most games, then finished/valid,
    then the latest one wins.
    """
    best = None
    best_key = None
    with zstandard.open(path, "rt", encoding="utf-8") as fh:
        for line in fh:
            if not _is_full_state_line(line):
                continue
            envelope = json.loads(line)
            for event in envelope.get("events", []):
                if not (event.get("includesFullState") and event.get("seriesState")):
                    continue
                state = event["seriesState"]
                games = state.get("games") or []
                key = (len(games), bool(state.get("finished")), bool(state.get("valid")))
                if best_key is None or key >= best_key:
                    best, best_key = state, key
    return best


def _team_objectives(team: dict) -> list[dict]:
    out = []
    for obj in team.get("objectives") or []:
        out.append(
            {
                "type": obj.get("type"),
                "count": obj.get("completionCount", 0),
                "first": bool(obj.get("completedFirst")),
            }
        )
    return out


def _draft_actions(game: dict) -> list[dict]:
    actions = []
    for action in game.get("draftActions") or []:
        drafter = action.get("drafter") or {}
        draftable = action.get("draftable") or {}
        actions.append(
            {
                "seq": action.get("sequenceNumber"),
                "type": action.get("type"),
                "teamId": str(drafter.get("id")),
                "champ": draftable.get("name"),
                "champId": draftable.get("id"),
            }
        )
    actions.sort(key=lambda a: a["seq"] if a["seq"] is not None else 0)
    return actions


def extract_one(path: str) -> dict | None:
    state = read_best_series_state(path)
    if not state:
        return None
    series_id = str(state.get("id") or os.path.basename(path).split("_")[1])
    teams = [{"id": str(t.get("id")), "name": t.get("name")} for t in state.get("teams") or []]
    games_out = []
    for idx, game in enumerate(state.get("games") or [], start=1):
        teams_g = []
        winner = None
        for team in game.get("teams") or []:
            won = bool(team.get("won"))
            if won:
                winner = str(team.get("id"))
            teams_g.append(
                {
                    "id": str(team.get("id")),
                    "name": team.get("name"),
                    "side": team.get("side"),
                    "won": won,
                    "score": team.get("score"),
                    "kills": team.get("kills"),
                    "deaths": team.get("deaths"),
                    "firstKill": bool(team.get("firstKill")),
                    "objectives": _team_objectives(team),
                }
            )
        title_version = game.get("titleVersion") or {}
        games_out.append(
            {
                "gameId": str(game.get("id")),
                "gameNumber": game.get("gameNumber") or idx,
                "startedAt": game.get("startedAt"),
                "durationSec": parse_iso_duration(game.get("duration")),
                "patch": title_version.get("name") if isinstance(title_version, dict) else None,
                "winnerTeamId": winner,
                "teams": teams_g,
                "draft": _draft_actions(game),
            }
        )
    return {
        "seriesId": series_id,
        "format": state.get("format"),
        "valid": bool(state.get("valid")),
        "finished": bool(state.get("finished")),
        "startedAt": state.get("startedAt"),
        "teams": teams,
        "games": games_out,
    }


def _worker(path: str):
    try:
        return extract_one(path), None
    except Exception as exc:  # pragma: no cover - surfaced by the caller
        return None, f"{path}: {exc!r}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("STL_DATA_DIR", "../stl-hackathon-2026-grid-starter"),
        help="Path to the GRID starter repository (read-only).",
    )
    parser.add_argument("--out", default="derived/series.jsonl")
    parser.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 1))
    parser.add_argument("--limit", type=int, default=0, help="Only the first N feeds (debug).")
    args = parser.parse_args()

    feed_dir = os.path.join(args.data_dir, "lol")
    paths = sorted(glob.glob(os.path.join(feed_dir, "events_*_grid.jsonl.zst")))
    if not paths:
        print(f"No LoL feeds found under {feed_dir!r}", file=sys.stderr)
        return 2
    if args.limit:
        paths = paths[: args.limit]

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    t0 = time.time()
    written = 0
    errors: list[str] = []
    mode = "w"
    with open(args.out, mode, encoding="utf-8") as out:
        if args.workers <= 1:
            results = map(_worker, paths)
            for record, err in results:
                if err:
                    errors.append(err)
                    continue
                out.write(json.dumps(record, ensure_ascii=False) + "\n")
                written += 1
        else:
            with ProcessPoolExecutor(max_workers=args.workers) as pool:
                for record, err in pool.map(_worker, paths, chunksize=4):
                    if err:
                        errors.append(err)
                        continue
                    out.write(json.dumps(record, ensure_ascii=False) + "\n")
                    written += 1
    print(
        f"extracted {written} series from {len(paths)} feeds in {time.time() - t0:.1f}s "
        f"-> {args.out} ({os.path.getsize(args.out) / 1e6:.1f} MB)"
    )
    if errors:
        print(f"{len(errors)} errors:", file=sys.stderr)
        for err in errors[:10]:
            print("  ", err, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
