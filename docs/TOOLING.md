# JetBrains tooling — what we used and what it did

**JetBrains tool used:** **PyCharm Community Edition 2025.3** (`PY-253.28294.336`), the free JetBrains Python IDE.

The hackathon asks entrants to build with at least one JetBrains tool (a JetBrains IDE such as IntelliJ IDEA, PyCharm, WebStorm, Rider or DataGrip; JetBrains Air; or AI Coding Agent Junie) and encourages committing `.idea/` as supporting evidence. This repository carries its PyCharm project configuration and the output of PyCharm's own inspections.

## What PyCharm did in this project

| Area | Use |
|---|---|
| Project model | `.idea/` — module (`fearless-room.iml`, Python module, `derived/` excluded from the project), `modules.xml`, `misc.xml`, pytest test-runner service. |
| Run configurations | `.idea/runConfigurations/`: **Pipeline - extract_series**, **Pipeline - build_dataset**, **Tests - pytest**, **UI smoke - Playwright** — the exact commands used to rebuild the dataset and run the tests. |
| Inspection profile | `.idea/inspectionProfiles/Fearless_Room_inspections.xml` + `profiles_settings.xml` (project profile set as default): 30 Python inspections — unresolved references, argument lists, unbound locals, type checker, unused locals/imports, shadowing, PEP 8 naming/style, broad exceptions, redundant parentheses, simplified booleans, chained comparisons, comparison with None, statement effects, unreachable code, duplicate dict keys, tuple assignment balance, inconsistent returns, exception clauses order, … plus the JS/CSS/HTML inspections bundled with PyCharm Community. |
| Inspections (headless) | `bin/inspect.sh <project> docs/jetbrains/fearless-room-inspections.xml <out> -format json -v2` over the whole project (scripts, tests, JS, CSS, HTML, docs). |
| Findings fixed | First run: 437 problems → Python findings fixed in code: 6 unused locals/parameters, 5 PEP 8 naming findings, 7 name-shadowing findings, 2 inconsistent-return notices; JS: 2 unused imports, 4 unused locals/parameters, 1 redundant local; HTML: 1 missing label. Second (fresh) run: 278 problems, **0 ERROR-level findings in Python**; remaining are the environment/false-positive categories documented in `docs/jetbrains/INSPECTION_REPORT.md`. |

The profile file and report live in `docs/jetbrains/`:

- `docs/jetbrains/fearless-room-inspections.xml` — the inspection profile (also installed in `.idea/inspectionProfiles/`)
- `docs/jetbrains/INSPECTION_REPORT.md` — before/after counts, per-inspection breakdown, what each remaining category is
- `docs/jetbrains/inspection-summary.json` — machine-readable summary

## How the inspection was run

```bash
# PyCharm Community 2025.3 (Linux tarball from download.jetbrains.com)
pycharm/bin/inspect.sh "$PWD/fearless-room" \
  "$PWD/fearless-room/docs/jetbrains/fearless-room-inspections.xml" \
  "$PWD/fearless-room/derived/inspect2" -format json -v2
```

(The command-line inspector was run with a reduced JVM heap in the headless container; the profile and code are unchanged from what a desktop PyCharm uses.)

## What is where

- `.idea/` — committed PyCharm project config (hackathon asks for `.idea`, `.junie` or `.air` as supporting evidence)
- `docs/TOOLING.md` — this file (the "Tooling Explanation" required in the submission)
- `docs/jetbrains/` — inspection profile + report

## Beyond the IDE

The data pipeline (`scripts/extract_series.py`, `scripts/build_dataset.py`) is plain Python 3.12 + `zstandard`, `numpy`, `scikit-learn`; the app is a static ES-module site with no build step and no server. Tests: `pytest` (12), in-browser engine tests (70 assertions), Playwright UI smoke (32 checks). The coding agent that assisted the build is described in `AI_SHOWCASE.md`.
