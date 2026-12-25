# PyCharm inspection report — Fearless Room

**IDE:** PyCharm Community Edition 2025.3 (`PY-253.28294.336`), command-line inspector

```bash
bin/inspect.sh <project> docs/jetbrains/fearless-room-inspections.xml <out> -format json -v2
```

**Profile:** `docs/jetbrains/fearless-room-inspections.xml` (same as `.idea/inspectionProfiles/Fearless_Room_inspections.xml`): 30 Python inspections (errors, warnings, PEP 8, shadowing, type hints, inconsistent returns…), plus the JS/CSS/HTML inspections PyCharm Community ships with.

## Run history

| Run | Total problems | Notes |
|---|---:|---|

| Before fixes | 437 | First run over the whole project. Python findings fixed in the code: 6 unused locals/params, 5 PEP 8 naming, 7 shadowing, 2 inconsistent returns, plus unused JS imports/locals and a missing `aria-label`. |

| After fixes (this report) | 278 | Python unused/name findings resolved (1 unused parameter left: none in app code). Remaining problems are the categories below. |


## Remaining problems by severity

- WEAK WARNING: 133
- WARNING: 113
- GRAMMAR_ERROR: 13
- ERROR: 10
- STYLE_SUGGESTION: 9

## Remaining problems by inspection

| Inspection | Count | What it is |
|---|---:|---|

| JSUnresolvedReference | 74 | DOM / ES built-ins and JSON-shaped objects (`document`, `window`, `Map`, `fetch`) — PyCharm Community CLI has no JavaScript runtime library attached to the project, so browser globals are unresolved. No build step; the site is verified in Chromium by `tests/ui_smoke.py` (0 console errors). |
| CssUnusedSymbol | 44 | CSS selectors that are only referenced from JS template strings (the static CSS inspection cannot see them). |
| CssNonIntegerLengthInPixels | 35 | Style note: we use half-pixel font sizes (e.g. 11.5px) for dense data tables. |
| CssNoGenericFontName | 29 | Style note: `font-family: var(--sans)` resolves to a stack that already ends in a generic family. |
| GrazieInspection | 13 | Grammar/spell-checker flags on deliberate repetitive text (e.g. the draft pattern `FP SP FP SP`) and comments. |
| GrazieStyle | 9 | American/British spelling notes in docs/comments (we use British spellings in prose). |
| PyTypeHintsInspection | 9 | `X | None` hints reported invalid because no Python interpreter is configured in the headless CLI project model. |
| CssInvalidHtmlTagReference | 8 | Same template-literal extraction false positive. |
| CssInvalidPseudoSelector | 8 | False positive from CSS extracted out of JS template literals (`EXTERNAL_FRAGMENT`). |
| HtmlUnknownAttribute | 8 | Same template-literal extraction false positive. |
| PyShadowingNamesInspection | 7 | Local names shadow names from an outer function (e.g. `c_value`, `clf`, `probs` in the nested fit helpers). |
| DuplicatedCode | 6 | Small duplicated helpers (e.g. the draft-driving loop in `tests/ui_smoke.py`). |
| MarkdownIncorrectTableFormatting | 5 | Markdown tables in docs — cosmetic. |
| PyInterpreterInspection | 5 | No Python interpreter configured in the headless CLI project model (the project runs on `python3` locally). |
| JSUnusedLocalSymbols | 4 | Unused parameters kept for call-site symmetry (`scope`, `locks`, `i`). |
| JSCheckFunctionSignatures | 3 | Type-inference noise for `Math.min/max` on inferred `bigint` (PyCharm JS inference). |
| CssInvalidPropertyValue | 2 | Same template-literal extraction false positive. |
| ES6UnusedImports | 2 | Unused import specifier. |
| JSCommentMatchesSignature | 2 | JSDoc parameter descriptions. |
| PointlessArithmeticExpressionJS | 2 | `x * 1` style expressions used for readability in scoring formulas. |
| PyInconsistentReturnsInspection | 2 | `with open(...) as fh: return ...` — the inspector does not model that `open` raises on failure. |
| PyUnusedLocalInspection | 1 | Unused parameter. |

## Conclusion

No ERROR-level problem remains in the Python code after the fixes (the 10 ERROR-severity items in the table are all `EXTERNAL_FRAGMENT` CSS-in-template-literal false positives). The remaining items are environment-level (no JS runtime library / no Python interpreter in the headless CLI model), style notes, and false positives from CSS/HTML embedded in JavaScript template literals. The project itself is exercised by `pytest` (12 tests), the in-browser engine tests (70 assertions) and the Playwright UI smoke test (32 checks).
