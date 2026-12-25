# AI-Powered Workflow Story — Fearless Room

*Bonus entry: Best AI-Powered Workflow Story (Cloud9 × JetBrains: Sky's The Limit Hackathon 2026).*

## Who built this, and with what

**Fearless Room** was built by **Taean Kang** (a trade professional and student, not a full-time developer) together with his **AI coding assistant (Pickle)**, using **PyCharm Community Edition 2025.3** as the project IDE. The human set the goal, the constraints and the go/no-go decisions; the agent wrote, ran and debugged code; PyCharm provided the project model, run configurations and — importantly — the **code inspections** that caught real issues.

The whole project (data pipeline, model, static web app, tests, docs) was produced inside one working session, from the GRID feeds to a submitted, deployed product.

## The workflow that made it fast

1. **Read the rules from the source of truth, then the data.** The agent pulled the Devpost page and the official rules, then the GRID starter README and `AGENTS.md` (the hackathon's agent-facing rules: never commit the data, stream `.zst`, check `includesFullState`). That prevented the classic failure of committing proprietary data into the repo: `derived/` and `*.zst` were in `.gitignore` before the first commit, and the licence check is part of the pipeline tests.
2. **Derive rules from data instead of assuming them.** The agent did not trust a blog post for the 20-step draft order or Fearless behaviour:
   - it extracted the **last full `seriesState`** of each of the 745 LoL feeds in **17.6 s** (8 workers, streaming `.zst`, never writing decompressed files);
   - it validated the draft pattern on all 1,683 complete drafts (`10101010011001010110`, 1 anomaly excluded);
   - it proved the **Hard Fearless** lock on the corpus (556 valid multi-game series, **0 violations**);
   - it derived **First Selection** behaviour from game 2+ outcomes (e.g. Cloud9 Kia: first pick 17/23, red 6/6 when taking a side).
3. **Let the evaluation say no — twice.** The first win-probability model was a 156-champion one-hot logistic regression. The agent's own 5-fold CV said it was *worse* than Elo-only (61.3% vs 64.2% accuracy) and the 2025→2026 coefficients didn't correlate (r = 0.09, p = 0.44). Instead of shipping it, the agent reported it in the Methodology tab and tried a smaller, validated feature: **team comfort** (share of a team's games in which it picked that champion). That improved CV accuracy 64.2% → 64.9% and holdout log loss 0.665 → 0.654, so that is what shipped. The "what didn't work" note is part of the product, not hidden.
4. **Test the contract, not only the happy path.** 12 pytest tests re-check the Fearless rule, cube sums (10 picks × 1,683 drafts, bans = 2 × 10 × 1,683), Elo zero-sum, First Selection fields, model metrics and that the committed `app-data.json` equals a fresh build; 70 in-browser engine assertions cover the draft sequence, First Selection resolver, locks, win probability and match-plan export; a 32-check Playwright smoke test drives the real UI (start a Bo3, draft a full game, undo, finish, resolve First Selection, verify 10/20 Fearless locks, export the match plan, read the Methodology tab) with zero console errors.
5. **Run PyCharm's inspections and actually fix what they find.** The agent created a 30-inspection PyCharm profile, committed the `.idea/` project (run configurations for extract/build/pytest/UI smoke) and ran PyCharm's headless inspector over the whole project. The first run reported **437 problems**; the agent fixed the genuine findings (unused locals, PEP 8 naming, shadowing, inconsistent returns, unused JS imports/locals, a missing input label) and re-ran a fresh inspection: **278 problems, 0 ERROR-level in Python**, with the remainder documented as environment limits (no JS runtime library in the CLI, no Python interpreter configured in the headless model) or false positives from CSS embedded in JS template literals (`EXTERNAL_FRAGMENT`). Report: `docs/jetbrains/INSPECTION_REPORT.md`.
6. **Ship the same artefact that was tested.** The site is static ES modules with no build step (GitHub Pages), so the demo, the tests and the live deployment run identical files. `data/app-data.json` is only 0.42 MB — aggregates, not raw GRID rows.

## Where the AI helped most (and where the human mattered)

- **Speed:** 745 compressed feeds → valid rules, drafts and objectives in under 20 seconds of pipeline time; the full stack (pipeline + model + UI + tests + docs) in one session.
- **Breadth:** the agent could hold the Devpost rules, GRID schema, draft rules, model validation and UI all at once — and check each against the actual data.
- **Honesty by construction:** because the agent wrote its own evaluation script before the UI, it caught a model that looked good in-sample and rejected it.
- **Human decisions:** what to build (LoL draft room, Category 2), the submission, the public GitHub repository, and the final call to ship. The human also insisted on evidence over claims — which shaped the Methodology tab and this document.

## Stack / tools

- **JetBrains tool:** PyCharm Community Edition 2025.3 (project config + inspection profile + run configurations in `.idea/`, inspections via `inspect.sh`)
- **AI coding agent:** Pickle (the user's assistant), working in the same repository with the same files
- **Data:** GRID official esports data (Sky's The Limit 2026 starter repository) — aggregated only
- **Code:** Python 3.12 (`zstandard`, `numpy`, `scikit-learn`, `pytest`, `playwright`), vanilla ES modules, HTML/CSS; no frameworks, no build step, no servers, no API keys

## What we would do next with the workflow

- Add a second JetBrains check to CI: run `inspect.sh` in GitHub Actions with a configured Python interpreter so the type-hint/interpreter warnings disappear from the baseline.
- Have the agent write a regression fixture for every new tendency rule it adds (the Fearless check is the template).
- Keep the "evaluation says no" log as a first-class file (`docs/model-experiments.md`) so future model iterations are comparable.

*This write-up is the direct URL for the bonus prize submission: https://github.com/gamjja123/fearless-room/blob/main/AI_SHOWCASE.md*
