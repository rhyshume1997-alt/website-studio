# Merge report: PR #1 (Phase 0 and Phase 1)

30 Nov 2026. For the independent reviewer and the owner. **PR #1 stays a draft until the owner explicitly approves the merge.**

## Final commits

| What | Commit |
| --- | --- |
| Last code change | `bdbf0a5` |
| Final tested commit (code as `bdbf0a5`, plus documents and one e2e test fix) | `f6f2bc712eaf16d94de501e69a5fea7322b29b73` |
| This report and the evidence | the commits after it: documents, plus one code comment made generic (typecheck and unit suite rerun on them, see TESTING.md) |
| Evidence | [`docs/evidence/f6f2bc7/`](evidence/f6f2bc7/) |

## Reviewer's final merge conditions

| Condition | Status | Where |
| --- | --- | --- |
| 1. No messy CSS: one declaration after ten saves; several new declarations for one element go into one existing or new rule; mobile edits reuse the breakpoint and selector; revert removes Studio's declarations and the empty rules it created; a looped variant's new declaration doesn't change the other variant (shared is a separate, explicit choice with its scope shown); unclear targets refused; existing tokens preferred; unrelated CSS untouched | Done | D-024; `tests/unit/tidy-css.test.ts` (11 tests); `tests/e2e/confirm.test.ts` (shared choice in the interface) |
| 2. Stronger browser check: confirm the declaration that actually wins; tests for changed values, priority (specificity, order, `!important`), responsive rules, and missing, incomplete or stale observations | Done | D-024; `tests/unit/matching.test.ts`; `tests/e2e/confirm.test.ts` (9 real-browser tests) |
| 3. Every automated suite on the final commit | Done | below and TESTING.md |
| 3. G5, G6, the mobile edit and the revert tests on a fresh sanitised copy of the real site; all of G1 to G12 | Done: all PASS | below |
| 3. No client material in the public repo; private evidence outside it | Done | below |
| 3. Windows | **NOT RUN** | `docs/WINDOWS-TESTING.md` |

## Automated suites on `f6f2bc7`

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | Pass (no dependency changes) |
| `npm test` (unit) | **77 pass, 0 fail** |
| `npm run test:phase0` | **16 pass, 0 fail** |
| `npm run test:e2e` (`ui.test.ts` 6, `confirm.test.ts` 9) | **15 pass, 0 fail** |
| `npm run test:isolation` | **4 pass, 0 fail** |
| `npm run test:platform` | **6 pass, 0 fail** |

Every result file records commit `f6f2bc712eaf16d94de501e69a5fea7322b29b73` with 0 uncommitted files.

**A failed run, recorded:** the first evidence run, on `271c2bd`, had 1 e2e failure: the new hover test. After Studio correctly refused, the test clicked "Dismiss", which moved focus out of the value box. That re-committed the refused value, and the test then waited for a notice that never cleared. The test was fixed in `f6f2bc7` (it retries in the same box), and passed 3 runs in a row before the full run above. No Studio code changed.

## Real site (isolated, sanitised copy of the authorised commit; details kept privately)

| Check | Result |
| --- | --- |
| G1 to G12 | all PASS |
| G5 brand colour | PASS (palette token, impact shown, verified) |
| G6 real hero button: padding, radius, colour | PASS: shared button rule for padding and radius, one variant's colour only; the other hero button unchanged; each declaration confirmed by the browser before it was kept; link intact |
| Mobile edits | PASS: one breakpoint block, written in the file's one-line style, reused by the second mobile edit |
| Revert after a later change on the same line | PASS: only Studio's three values restored; the later change kept; exactly two lines changed |
| Revert of a mobile rule | PASS: only that rule removed from the shared breakpoint block |
| Everyday requests (heading smaller, button more rounded, softer green, button wider, smaller gap on mobile, heading font) | all PASS |
| Build | 0 Studio markers; the site's own unit tests pass as at baseline; routes and functions identical to baseline |

Two diagnostic reruns found real issues, both fixed with tests before the final run:
- **Trial 2:** the check after reload looked at the wrong copy of a looped button.
- **Trial 4:** while the test's pointer rested on a button, its hover style won. Studio now says so.

**Editing coverage, the same 159 elements** (source-only, before → after):
- colour 0 → 156;
- background 0 → 154;
- radius 0 → 154;
- padding 4 → 154;
- font size 41 → 156.

Most of the gain comes from adding a declaration or a rule, which is now done tidily.

**Note for the owner:** the client repository's branches on GitHub changed today between the trials. The authorised branch no longer points to the authorised commit. This session has read-only access and did not cause it. The trials used the authorised commit, and the new one was not tested.

## Public repository

- No client source, screenshots, names of client pages, selectors or values.
- The private trial evidence stays outside the repository.
- The check is recorded in TESTING.md.

## Remaining limits

- Refused rather than guessed:
  - sibling and structural selectors;
  - nested CSS, `@layer`, `@supports`, `@container`;
  - attributes set by code;
  - elements with no class, id or classed parent;
  - styles inside React components;
  - shared workspace components outside the project root;
  - SCSS.
- The browser check confirms the declaration at the current preview width and in the resting state. Studio lists breakpoint overrides at other widths, but doesn't confirm them in the browser.
- Edits made through the API without a browser observation use the source analysis only. The interface never does this.
- A sub-millisecond write gap remains (D-015). The network guard is a safety net, not an OS sandbox.
- **Windows: NOT RUN.** Windows support is not verified.
