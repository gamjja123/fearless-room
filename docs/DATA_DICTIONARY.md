# Data dictionary — `data/app-data.json`

Built by `scripts/build_dataset.py`. Aggregates only (counts, ratings, model parameters) — no raw GRID rows.

```
{
  meta: {
    generatedAt, source,
    seriesCount, gameCount, draftGameCount, teamCount, championCount,
    seasons: ["2025","2026"], firstGameAt, lastGameAt,
    events: [{ name, season, league, games, series }],
    excluded: { invalid_series, incomplete_draft, draft_pattern_mismatch },
    draftOrderPattern: "10101010011001010110"
  },

  champions: [                       // index = champion index used in cubes
    { name, id, "2025": {picks, wins, bans}, "2026": {picks, wins, bans} }
  ],

  teams: [{
    id, name, league,                // league = latest season's league
    leagueBySeason: {"2025":"LTA North","2026":"LCS"},
    seasons: { "2025": {games, wins}, "2026": {games, wins} },
    elo,                             // end of 2026-10 (K=24, start 1500)
    recent: [[date, oppId, "W"|"L", side, "FP"|"SP", patch, event, gameNumber], ...] // last 12
    firstSelection: { n, pickOrder, side, blue, red } | null,   // 2026, game 2+ after a loss
    objectives: { "2025"|"2026": { metric: { first, games } } }
       // metrics: firstBlood, firstTurretPlate, firstTower, firstDragon,
       //          firstVoidgrub, firstHerald, firstBaron, firstAtakhan
  }],

  cells: {                           // the scouting cube
    [teamId]: {
      "2026|first|G1": [             // season | pickOrder | gameBucket (G1, G2, G3+)
        games, wins,
        [ [champIdx, picks, wins, bansFor, bansAgainst, sumPickIndex, earlyPicks], ... ]
      ], ...
    }, ...
  },

  leagueCube: { [season]: { "2026|G1": [[champIdx, picks, wins, bans], ...] } },

  model: {
    type, formula, features,
    intercept, coef: { eloDiff, blueSign, comfortDiff }, C, sweep,
    metrics: {
      cv: {folds, accuracy, logLoss, brier},
      holdout2025to2026: {n, accuracy, logLoss, brier},
      inSample: {n, accuracy, logLoss, brier},
      baselines: { higherEloCvAccuracy, eloOnlyCv, eloBlueCv, eloOnlyHoldout, higherEloHoldoutAccuracy },
      note
    },
    trainingGames
  }
}
```

## Formulas used by the UI (`js/engine.js`)

- `pickRate = picks / games`, `banRate = bansFor / games`, `bannedAgainstRate = bansAgainst / games`
- `presence = picks + bansFor + bansAgainst`; `presenceRate = presence / games`
- `winRate = wins / picks`; `avgSlot = sumPickIndex / picks`
- `share(team, champ) = Σ picks / Σ games` (all seasons, all cells)
- `comfortDiff = Σ share_FP(pick) − Σ share_SP(pick)` over picks so far in the current game
- `logit P(FP wins) = intercept + eloDiff·(eloFP − eloSP)/400 + blueSign·(±1) + comfortDiff·comfortDiff`

## Slice filters in the Opponent Scout

`season ∈ {all, 2025, 2026}`, `order ∈ {all, first, second}` (`first` = first-pick team), `bucket ∈ {all, G1, G2, G3+}` — implemented by summing the matching cells (client-side, exact).
