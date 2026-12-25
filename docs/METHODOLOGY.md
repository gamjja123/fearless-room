# Methodology — Fearless Room

*Category 2 (LoL): Macro Scouting & Draft Management System — Cloud9 × JetBrains: Sky's The Limit Hackathon 2026.*

## 1. Approach in one paragraph

Coaches do not need another dashboard of static stats; they need the **pre-match draft workflow** done right for the **2026 ruleset**. Fearless Room takes the official GRID League of Legends feeds (745 series feeds, 1,740 game states across LCK, LEC, LCS and LTA North/South, Jan 2025 – Oct 2026), extracts every complete 20-step draft plus objective results, and turns them into three connected tools: an **Opponent Scout** (context-sliced pick/ban tendencies, First Selection behaviour, Fearless pool shift, macro fingerprint), a **Draft Room** that simulates the real 20-step order with **First Selection** and **Hard Fearless** locks and recommends picks/bans with the evidence shown, and a **calibrated win-probability model** that reacts to the picks. Everything ends in a downloadable match plan the coach can bring to the team meeting.

## 2. Data and extraction

| Step | What happens |
|---|---|
| Source | `cloud9esports/stl-hackathon-2026-grid-starter` (LoL feeds, `.zst` JSON Lines, proprietary license) |
| Extraction (`scripts/extract_series.py`) | Streams each of the 745 feeds and keeps only the **last complete `seriesState`** (`includesFullState: true`; most games, then finished, then valid — this also handles the one two-session file, series 2885343). Emits one record per series: series/team/game metadata, the 20 `draftActions` (sequence, type, drafter, champion), final team objectives (`completedFirst` flags), `firstKill`, duration, patch. |
| Joins | `meta/games.csv` (patch, session validity), `lol/series.csv` (event, stage, schedule), `meta/teams.csv` (latest name), `meta/characters.csv` (ids) |
| Exclusions | 17 GRID-invalid series (`valid: false`), 14 games with feed gaps in the draft (18–19 actions), 1 game whose draft does not follow the standard order → **1,683 complete drafts** from 1,697 valid games. |
| Licence handling | Raw GRID files and extracts never leave the local `derived/` directory (git-ignored, incl. `*.zst`, `*.jsonl`). Only aggregates and model parameters are written to `data/app-data.json`. |

Events covered: LCK (Cup 2025, Split 2/3 2025), LEC (Winter/Spring/Summer 2025, Versus 2026, Spring 2026), LTA North/South (Splits 1–3 2025, Cross-Conference 2025), LCS (Split 1/2/3 2026, Promotion 2026) — 20 events, 44 teams, 156 champions.

## 3. Draft rules derived from the data

The draft order in every complete game was verified against one pattern relative to the **first-pick team (FP)**:

```
step  1–6   bans    FP SP FP SP FP SP
step  7–12  picks   FP SP SP FP FP SP      (pick index 1..6)
step 13–16  bans    SP FP SP FP
step 17–20  picks   SP FP FP SP            (pick index 7..10)
```

- Pattern string: `10101010011001010110`. 1,682 of 1,683 complete drafts match it exactly (1 anomaly excluded from the cube).
- **Hard Fearless validation:** for every valid multi-game series in 2025 and 2026 (556 series), the 10 champions picked in a game never appear in a later game of the same series → **0 violations**. Bans repeat freely (expected).
- **First Selection (2026):** the rule gives the holder a choice between *side* and *draft order*; the opponent gets the remaining choice. From Game 2 on, the loser of the previous game holds it, so each game 2+ shows **what the holder actually chose**:
  - holder ended up with first pick → they chose *draft order*;
  - holder ended up with second pick → they chose *side* (and we record blue/red).
  Result: e.g. **Cloud9 Kia** held First Selection 23 times in 2026 (G2+) → took **first pick 17/23 (74%)**, a side 6/23 — always **red (6/6)**. Sentinels 14/16 first pick; Team Liquid Alienware 13/15; FlyQuest 13/16.
- The 2025 season has standard side-selection (blue side = first pick); the app treats 2025 accordingly ("first pick" = blue side) and shows First Selection stats for 2026 only.

## 4. Aggregation design (what the app stores)

`data/app-data.json` holds **counts only**, per team, in a slice cube:

- dimensions: `season` (2025, 2026) × `pickOrder` (first, second) × `gameBucket` (G1, G2, G3+)
- each cell: `[games, wins, [[champIdx, picks, wins, bansFor, bansAgainst, sumPickIndex, earlyPicks], …]]`
- plus: per-team Elo, per-season W–L, First Selection outcomes, objective first-rates, last 12 results, league-wide cube, 156-champion table, model coefficients and metrics.

`bansFor` = bans made by the team; `bansAgainst` = bans made by its opponents in those games; `earlyPicks` = picks in the team's first three pick slots; **presence** = picks + bansFor + bansAgainst (÷ games). Every scout row is a sum over matching cells, so any filter combination (season × order × bucket) is exact and instant, and every number shows its `n` (games).

## 5. Win-probability model

**Target:** *P(first-pick team wins)*. **Rows:** 1,683 complete drafts. **Fit:** L2-regularised logistic regression (scikit-learn; `alpha = 1/C`, C = 0.5 chosen on CV log loss).

| Feature | Definition |
|---|---|
| `eloDiff` | (pre-game Elo of FP − pre-game Elo of SP) / 400. Elo: start 1500, K = 24, chronological over all 1,697 valid games. |
| `blueSign` | +1 if the first-pick team is on blue side, else −1. (In 2026 side and pick order are independent thanks to First Selection.) |
| `comfortDiff` | Σ `share_FP(pick)` − Σ `share_SP(pick)` over picks made so far; `share(team, champ)` = games in which the team picked the champion ÷ the team's draft games (2025–2026, leave-one-out in training). |

**Shipped coefficients:** intercept −0.0319 · eloDiff 2.4952 · blueSign 0.1601 · comfortDiff 1.2652.

**Evaluation** (both splits computed inside `scripts/build_dataset.py`):

| Evaluation | n | Accuracy | Log loss | Brier |
|---|---:|---:|---:|---:|
| 5-fold GroupKFold by series (shipped model) | 1,683 | **64.94%** | **0.6294** | 0.2193 |
| Baseline: higher Elo wins | 1,683 | 64.29% | – | – |
| Baseline: Elo-only logistic (CV) | 1,683 | 64.29% | 0.6371 | 0.2229 |
| Baseline: Elo + side (CV) | 1,683 | 64.29% | 0.6362 | 0.2226 |
| Holdout: train 2025 → test 2026 | 443 | 62.98% | 0.6536 | 0.2281 |
| Holdout baseline: Elo-only | 443 | 62.98% | 0.6645 | 0.2330 |
| Holdout baseline: higher Elo | 443 | 61.85% | – | – |
| In-sample (all games) | 1,683 | 64.71% | 0.6279 | 0.2186 |

**What we tried that did not work (and why it is not shipped):**

- **Per-champion one-hot pick effects** (156 coefficients, signed +1/−1 for FP/SP picks). In 5-fold CV the model reached 61.3% accuracy / 0.658 log loss — *worse* than Elo-only (64.2% / 0.636). Fitting on 2025 and testing on 2026, the champion coefficients did not carry over (Pearson r = 0.09, p = 0.44). Patch changes move the meta faster than 1,683 games can learn it.
- **League-wide meta presence** (pick + ban rate of the picked champion) as an extra feature: no measurable gain on top of comfort (CV log loss 0.6263 vs 0.6265 — noise), coefficient ~0.2.

So the shipped model is deliberately small: **team strength (Elo) + side + team comfort**. In the Draft Room, unfilled pick slots add 0 comfort (league-average), so the bar begins at the Elo+side prior and moves only through picks. The bar shows the prior marker so a coach can see the draft edge separately.

**Why comfort?** It is the one draft input the data supports out-of-sample: drafting champions a team actually plays correlates with winning beyond Elo (CV accuracy 64.2% → 64.9%, log loss 0.637 → 0.629; holdout log loss 0.665 → 0.654). It is also directly actionable: "our comfort", "their comfort", "denies their pool".

## 6. Recommendation engine

For the current step, the app builds a **context slice** for the opponent and for us: `2026 · this game's pick order (first/second) · game bucket (G1/G2/G3+)`. If a slice has **fewer than 4 games**, it falls back progressively (drop bucket → drop order → all games) and always displays the scope and `n`.

- **Ban score** = opponent pick rate + 0.6 × opponent all-time comfort + 0.2 × how often they ban against it.
- **Pick score** = our pick rate + 0.6 × our comfort + 0.35 × their pick rate + 0.25 × their comfort (a pick denies their pool too).
- Each recommendation shows its reasons (e.g. *"they pick it 37% (17/46) · 61% win with it"*, *"our comfort 24%"*) and the **model Δ win probability** of that pick.
- On the opponent's turn, "Play opponent turn" takes their most frequent available action in the same slice; "Opponent at a glance" shows their most picked and most banned champions in the slice.

## 7. Limitations

- Tendencies are descriptive frequencies with the sample shown — not causal claims, and no significance testing per row.
- GRID's LoL feeds here carry no roles, player-level draft slots or per-patch meta modelling; champion effects did not generalize across seasons.
- Elo is a single rating (K=24) — no Glicko, roster changes or form weighting; promotion teams have small samples.
- Comfort treats champions as one-hot team affinity — no champion pairs, counters or composition modelling.
- First Selection choices are observable only from Game 2 onward; Game 1 is a coach input (the app shows the tendency as a hint).
- The app uses 2026-season slices by default for recommendations, while the comfort term pools 2025–2026 (leave-one-out during training) — intentional, to keep enough sample for small teams.

## 8. Reproducibility

```bash
git clone https://github.com/cloud9esports/stl-hackathon-2026-grid-starter.git ../data/grid-starter
python scripts/extract_series.py --data-dir ../data/grid-starter --out derived/series.jsonl   # 17.6 s
python scripts/build_dataset.py --series derived/series.jsonl --data-dir ../data/grid-starter  # ~25 s
python -m pytest tests/test_pipeline.py -q        # 12 passed
python tests/run_engine_tests.py                  # 70 passed (in-browser engine tests)
python tests/ui_smoke.py                          # 32 checks (Playwright)
```

Everything in `data/app-data.json` is regenerated by these two scripts; `tests/test_pipeline.py::test_shipped_app_data_matches_build` asserts the committed file equals a fresh build.
