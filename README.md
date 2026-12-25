# Fearless Room

> **Scout smarter. Draft sharper.** A Fearless-Draft-ready opponent scouting board, draft room and live win-probability model for League of Legends coaches — built on the official GRID esports data (2025–2026).

**Live demo:** https://gamjja123.github.io/fearless-room/
**Demo video (≤3 min, YouTube):** https://youtu.be/6ufr0SOhiFM
**Hackathon:** Cloud9 × JetBrains: Sky's The Limit Hackathon 2026 — **Category 2 (LoL): Macro Scouting & Draft Management System**

---

## The problem

Pre-match draft prep for a pro League of Legends coach is still a pile of spreadsheets:

- What does this opponent pick in **Game 1** vs **Game 3** of a series?
- Who do they ban against us, and who bans against them?
- When they hold **First Selection**, do they take the side or first pick?
- What happens to their champion pool when **Fearless Draft** locks 10 champions in Game 1, 20 in Game 2, 30 in Game 3?

And the 2026 season changed the rules underneath those sheets:

- **First Selection (2026):** the team that earns selection chooses either the **side** (blue/red) or the **draft order** (first/second pick); the opponent gets the remaining choice. *Blue side no longer means first pick.*
- **Hard Fearless Draft:** a champion **picked** in any game of a series is locked for **both** teams for the rest of the series (bans do not carry over). By Game 5, 40 picks + 10 bans are out.

Existing notes and generic draft simulators assume "blue = first pick", ignore Fearless locks, and bury every tendency in a different sheet. **Fearless Room turns the 1,683 complete GRID drafts into one coach-facing loop: scout → simulate → track win probability → export a match plan.**

## What it does

### 1 · Opponent Scout (draft book)

Pick any team (LCS 2026, LCK, LEC, LTA North, LTA South) and filter by **season · draft order (first/second pick) · game in series (G1 / G2 / G3+)**:

- KPI cards: games analyzed, win rate, **first-pick win %**, **Fearless G3+ win %**, unique champions picked, top ban target.
- Champion book: picks, pick %, W–L, win %, *banned by them*, *banned against them*, presence, average pick slot — each with a bar and the sample behind it (n games).
- **Ban targets** (what they pick) and **Respect bans** (what opponents ban against them).
- **First Selection tendency**: e.g. *Cloud9 Kia held First Selection 23 times (2026, G2+): took first pick 17/23 (74%), a side 6/23 — red side 6/6.*
- **Fearless shift**: top picks per Game 1 / Game 2 / Game 3+ bucket — how their pool changes as champions lock.
- **Macro fingerprint**: first blood / first Voidgrub / first dragon / first herald / first baron / first Atakhan / first tower / first turret plate rates.
- Recent games (date, opponent, side, pick order, patch).

### 2 · Draft Room (Fearless + First Selection)

- **Series setup** with the 2026 **First Selection resolver**: choose who holds it, what the holder takes (first pick / blue side / red side), what the other team takes from the remaining option — the app derives the exact first-pick team and blue side, and shows the data-driven tendency for the holder.
- **20-step draft board** in the validated order (FP/SP bans 1–6 → FP/SP picks 1–6 → SP/FP bans 7–10 → SP/FP picks 7–10), timeline, undo, and a searchable champion pool (156 champions).
- **Recommendations for every turn** with the evidence: opponent pick rate in the exact slice, their win rate with it, our comfort, denial value, and the win-probability delta of the pick. On the opponent's turn, one click plays their most likely action from the same slice.
- **Live win probability** from a calibrated logistic model (below), with the Elo prior as a marker and the comfort edge as a number.
- **Hard Fearless locks** applied automatically: pick the winner of each game → the loser holds First Selection for the next game → the 10 picks are locked (10 locks in G2, 20 in G3 …).
- **Export match plan (.md)**: the whole series log — per-game first pick, blue side, bans, picks, winners, model win probability.

### 3 · Methodology tab

Every number in the app carries its sample; the Methodology tab documents the data, the draft-rule derivation, the model, its evaluation, **what we tried that didn't work**, and the limitations.

## Data

Official esports data from **GRID** via the hackathon starter repository (`cloud9esports/stl-hackathon-2026-grid-starter`, League of Legends feeds):

| | |
|---|---:|
| GRID series extracted | 745 |
| Valid series / games | 728 / 1,697 |
| Games with a complete 20-step draft | **1,683** |
| Teams / champions | 44 / 156 |
| Seasons | 2025-01-15 → 2026-10-13 |
| Events | 20 (LCK, LEC, LCS, LTA North/South, LCS Promotion 2026, LTA Cross-Conference 2025) |
| Excluded | 17 GRID-invalid series · 14 incomplete drafts · 1 draft-order anomaly |

**License compliance:** the GRID files are proprietary and are **never committed**. The pipeline streams the `.zst` feeds in place (`STL_DATA_DIR`) and writes one ignored `derived/series.jsonl`; only **aggregates** (counts by team × season × draft order × game index), model coefficients, Elo ratings and results ship in `data/app-data.json` (0.42 MB). Raw data is in `.gitignore`; see `.gitignore` and `docs/METHODOLOGY.md`.

## Win-probability model

L2-regularised logistic regression (scikit-learn) on the 1,683 complete drafts, predicting *P(first-pick team wins)*:

```
logit = -0.0319
  + 2.4952 · (Elo_FP − Elo_SP) / 400     # pre-game Elo (K=24, start 1500)
  + 0.1601 · blueSign                     # +1 if the first-pick team is on blue side, else −1
  + 1.2652 · comfortDiff                  # Σ share_FP(pick) − Σ share_SP(pick)
```

`comfort` = the share of a team's draft games in which it picked that champion (2025–2026; leave-one-out in training). Unfilled pick slots contribute 0 comfort, so the bar starts at the Elo + side prior and moves as picks go in.

| Evaluation | n | Accuracy | Log loss | Brier |
|---|---:|---:|---:|---:|
| **5-fold CV by series (shipped model)** | 1,683 | **64.94%** | **0.6294** | 0.2193 |
| Baseline: higher Elo wins | 1,683 | 64.29% | – | – |
| Baseline: Elo-only logistic | 1,683 | 64.29% | 0.6371 | – |
| Holdout: train 2025 → test 2026 | 443 | 62.98% | 0.6536 | 0.2281 |
| Holdout baseline: Elo-only | 443 | 62.98% | 0.6645 | – |

**What didn't work (kept honest):** per-champion one-hot pick effects (156 coefficients) did **not** generalize out-of-sample — 5-fold CV accuracy 61.3% vs 64.2% Elo-only, and 2025→2026 coefficients correlated at r = 0.09 (p = 0.44). League-wide meta presence added no measurable signal on top of comfort. So the shipped model uses team Elo + side + **team comfort** and says so. Details: `docs/METHODOLOGY.md`.

## Rules engine (validated on the data)

- The 20-step order was derived from the GRID drafts and validated on every complete draft: `10101010011001010110` (1 = first-pick team).
- **Fearless check:** across every valid multi-game series in 2025–2026 (556 series), **no champion was picked twice in the same series** — 0 violations. (Bans repeat freely, as expected.)
- **First Selection** is only observable from Game 2 onward: the loser of the previous game holds it. We derive each team's actual choice (first pick vs side, and blue/red) from the outcomes.

## Architecture

```
GRID starter repo (local clone, never committed)
   lol/events_*_grid.jsonl.zst   (745 LoL feeds)
          │  scripts/extract_series.py   (streams .zst, last full seriesState only)
          ▼
   derived/series.jsonl            (git-ignored: games, drafts, objectives)
          │  scripts/build_dataset.py    (aggregates + Elo + logistic model + metrics)
          ▼
   data/app-data.json               (committed: 0.42 MB aggregates + model)
          │
   index.html · styles.css · js/engine.js · js/ui.js · js/ui-draft.js · js/util.js
          ▼
   GitHub Pages  →  https://gamjja123.github.io/fearless-room/
```

- **No build step, no server, no API keys.** Static ES modules; works offline from any static host.
- `js/engine.js` is DOM-free and unit-tested (draft sequence, First Selection resolver, Fearless locks, win probability, recommendations, match-plan export).
- `tests/test_pipeline.py` re-checks the Fearless rule, cube invariants (10 picks × 1,683 games, bans = 2 × 10 × 1,683), Elo zero-sum, First Selection fields, model metrics and that the shipped `app-data.json` equals a fresh build.

## Run it locally

```bash
# 1. clone the hackathon data NEXT TO this repo (never inside it), then:
#    https://github.com/cloud9esports/stl-hackathon-2026-grid-starter
python -m pip install zstandard numpy scikit-learn pytest playwright
python -m playwright install chromium

# 2. extract LoL series from the GRID feeds (streams, never decompresses to disk)
python scripts/extract_series.py --data-dir ../data/grid-starter --out derived/series.jsonl

# 3. build aggregates + model  → data/app-data.json
python scripts/build_dataset.py --series derived/series.jsonl --data-dir ../data/grid-starter

# 4. tests
python -m pytest tests/test_pipeline.py -q          # 12 tests
python tests/run_engine_tests.py                     # 70 in-browser engine assertions
python tests/ui_smoke.py --shots derived/shots        # 32 Playwright UI checks

# 5. serve the static site
python -m http.server 8000    # → http://localhost:8000/
```

`STL_DATA_DIR` can override the GRID data path (default `../data/grid-starter`).

## Repository layout

```
index.html · styles.css          static app shell + theme
js/engine.js                     pure rules / aggregation / model / recommendations
js/ui.js · js/ui-draft.js · js/util.js
data/app-data.json               committed aggregates + model coefficients
scripts/extract_series.py        GRID .zst → derived/series.jsonl (ignored)
scripts/build_dataset.py         aggregates + Elo + logistic model + report
tests/test_pipeline.py           pytest: pipeline, corpus invariants, shipped data
tests/test.html                  in-browser engine unit tests (open via any static server)
tests/run_engine_tests.py · tests/ui_smoke.py   Playwright runners
docs/METHODOLOGY.md              approach, data, rules, model, limitations
docs/DATA_DICTIONARY.md          app-data.json schema
docs/TOOLING.md                  JetBrains tools used (PyCharm Community 2025.3)
docs/jetbrains/                  inspection profile + PyCharm inspection report
.idea/                           committed PyCharm project config (run configs, inspection profile)
AI_SHOWCASE.md                   bonus: Best AI-Powered Workflow Story
```

## JetBrains tools used

**PyCharm Community Edition 2025.3** (JetBrains IDE) as the project IDE:

- The repository carries its PyCharm project config (`.idea/`): module, inspection profile `Fearless Room inspections`, and run configurations for `extract_series`, `build_dataset`, `pytest` and the Playwright UI smoke test.
- **Inspections:** PyCharm's command-line inspector (`pycharm.sh inspect`) was run over the whole project with that profile. Its findings were fixed in the code and the run was repeated; the report is in `docs/jetbrains/INSPECTION_REPORT.md`.
- Details and exact commands: `docs/TOOLING.md`.

## Limitations

- Tendencies are descriptive frequencies with the sample shown — not causal claims.
- No player-level, role-level or patch-level modelling; the 2025→2026 test shows champion effects do not carry over patches.
- Elo is a single rating from results (K=24); small-sample teams (promotion teams) are noisy.
- Comfort is one-hot team affinity — no champion pairs, counters or compositions.
- First Selection choices are observable only from Game 2 onward; Game 1 is a coach input.

## Credits & license

- Code: MIT (`LICENSE`).
- Match data: © GRID eSports GmbH and Riot Games, Inc. — used only for building and demonstrating this hackathon project under the starter repository's license; not redistributed here. VALORANT and League of Legends are trademarks of Riot Games, Inc. This project is not endorsed by Riot Games.
- Built solo by Taean Kang (`@gamjja123`) for the Cloud9 × JetBrains: Sky's The Limit Hackathon 2026. AI-assisted build: see `AI_SHOWCASE.md`.
