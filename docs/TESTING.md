# Testing

Every result here was produced by actually running the command shown. Anything not run is listed under **NOT RUN** with the reason. The latest full run is on `f6f2bc7`: [`docs/evidence/f6f2bc7/`](evidence/f6f2bc7/), described in "Final merge conditions" below. The earlier `cf396ef` run is in [`docs/evidence/cf396ef/`](evidence/cf396ef/). The reviewed run is in [`docs/evidence/d7d502f/`](evidence/d7d502f/). Earlier runs are kept in `docs/evidence/fc3070c/` and `docs/evidence/afaf46d/` for history.

Phase 0 acceptance and Phase 1 acceptance are reported separately below.

**Review status (30 Nov 2026):**
- **Phase 0:** ACCEPTED by the second independent review (app commit `d7d502f`).
- **Phase 1:** ACCEPTED WITH CONDITIONS. Windows testing, the owner's own review of the interface, and wider real-site compatibility are still outstanding.
- **Real-site trial (30 Nov 2026):** the reviewer's verdict on the D-023 round was "merge with conditions". The final conditions (D-024) are done, and the final rerun on a fresh copy passed every check (trial 5, below). The merge summary is [MERGE-REPORT.md](MERGE-REPORT.md). PR #1 stays a draft until the owner approves.

The real-site trial is summarised at the end.

## Environment for the recorded run

| Item | Value |
| --- | --- |
| Commit | `d7d502fa7a647a74cf3f702935a295e82cbe20b8`. Every suite recorded 0 uncommitted files. |
| Date | 29 Nov 2026 |
| OS | Linux x64 (cloud container). **Windows: NOT RUN.** |
| Node | v22.23.5 |
| Astro | 7.4.13, with @astrojs/react 7.1.9, React 19.3.1 and @astrojs/compiler-rs 0.5.3 |
| Browser | Chromium 158.0.8127.36 via Playwright 1.63.0 (headless) |
| Viewports | Phase 0, isolation and platform: harness 1700×1000, preview 1440 (390 where stated). E2E: 1600×1000 at 2×, preview 1440, then 390. |

## Commands and results (all on `d7d502f`)

| Command | Result | Output file |
| --- | --- | --- |
| `npm run typecheck` | Pass | `typecheck-d7d502f.txt` |
| `npm run licences` | Pass. Direct dependencies pinned and allowed; indirect exceptions approved by the owner (D-010). | `licences-d7d502f.txt` |
| `npm run build:ui` | Pass | `build-ui-d7d502f.txt` |
| `npm test` (unit) | **44 pass, 0 fail** | `test-d7d502f.txt` |
| `npm run test:phase0` | **16 pass, 0 fail** | `test-phase0-d7d502f.txt`, `phase0/phase0-results.json` |
| `npm run test:e2e` | **4 pass, 0 fail** | `test-e2e-d7d502f.txt`, `e2e/e2e-results.json` |
| `npm run test:isolation` | **4 pass, 0 fail** | `test-isolation-d7d502f.txt`, `isolation/isolation-results.json` |
| `npm run test:platform` | **6 pass, 0 fail** | `test-platform-d7d502f.txt`, `platform/platform-results.json` |
| Platform suite stability, three runs in a row (on the shutdown fix, before the final commit) | 3 of 3 runs passed 6 of 6; Studio shut down in 0 to 2 ms | scratch output, not kept |

All browser suites work on fresh copies of `fixtures/astro-basic` under `test-artifacts/` (ignored by git). The committed fixture is never edited.

### A failed run, recorded

On commit `d02783f`, every suite passed except the platform suite, which **hung** in the restart test and was stopped by hand (exit 143).

- **Likely cause:** Studio's shutdown waited for an open browser connection.
- **Fix in `d7d502f`:**
  - idle connections close at once, and the rest are forced closed after 2 seconds;
  - every suite now has a 5-minute limit per test, so a hang fails instead of blocking.

I can't prove that was the cause, because it happened once.

## Phase 0 acceptance (T1 to T16, PHASE0-REPORT.md)

| # | Test | Result | What was measured |
| --- | --- | --- | --- |
| T1 | Source tags on Astro 7 | **PASS** | 22 distinct tagged elements; 10 sampled across two files; 10/10 point exactly at `<tag` |
| T2 | Production stays clean | **PASS** | `astro build`: zero Studio attributes or bridge code, also when built through Studio's wrapper |
| T3 | Select the heading | **PASS** | `src/pages/index.astro`, line 16, `h1`, "editable text" |
| T4 | Change heading text | **PASS** | Diff −1/+1; verified after reload and after a dev server restart |
| T5 | Button colour via token | **PASS** | One line of `tokens.css`; users of the token listed; browser shows `rgb(15, 118, 110)` |
| T6 | Button padding | **PASS** | −1/+1 in `.btn`; browser shows `16px 32px` |
| T7 | Heading font and size | **PASS** | −2/+2 in `tokens.css`; font check 0 faces before (negative control), Inter Display loaded after |
| T8 | 390px override | **PASS** | One media block (+6/−0); 390: `8px 12px`; 1440 unchanged |
| T9 | React island prop | **PASS** | Only `label="Clicks"` → `label="Taps"`; island still counts |
| T10 | Temporary edits | **PASS** | 3 edits, undo 2, redo 1, preview matched each step, file hashes unchanged |
| T11 | Stale write | **PASS** | 409 `stale_write`; the script's edit is intact |
| T12 | Revert only Studio's change | **PASS** | −1/+1 on the h1 line; the outside edit and later Studio edits are kept |
| T13 | Unsupported elements | **PASS** | Card "shared" (3 copies); tagline "read only" (`site.json`); handoff with screenshot |
| T14 | Nothing broke | **PASS** | `astro build` and the fixture's test (2/2) pass after all edits |
| T15 | Security | **PASS** | Outside path 403/409; symlink (directory link) escape 403; no key 401, bad Origin 403, bad CSRF 403, spoofed Host 421; four kinds of bad preview message rejected and logged; malicious prompt inert; paid adapter needs the exact price text; unknown cost refused; sandbox unavailable (503) |
| T16 | No outside effects | **PASS** | 339 browser requests, all local; every network guard log empty; no git use in `src/` |

## Phase 1 acceptance: accepted with conditions (review of `d7d502f`)

What the end-to-end suite demonstrates on `d7d502f` (`tests/e2e/ui.test.ts`):

| Test | Result | What was measured |
| --- | --- | --- |
| Vertical slice | **PASS** | Session key stripped from URL. Safety check shown, with Approve held until its single warning (the git remote of the Studio repo) is ticked. Exact command shown. Start; click the real button. Colour source traced to the `--color-brand` token. Temporary colour and padding, with files untouched. Before/after view works. The impact panel shows "Global design token --color-brand… 1 rule, 1 known element" and "Shared CSS rule .btn… One known element". Diff has exactly the two intended line changes. Approve, then "Verified" ×2 after reload. Files differ only in those two lines; the inspector shows the new values; the change log survives a Studio reload. |
| Presets, breakpoint, E, theme, console | **PASS** | 390 preset gives 390px; "Only up to 390px wide" offered; E toggles; dark theme. The preview's attempt to read Studio's page is refused (`SecurityError`) and it cannot see its frame element. The only console message is Chrome's documented sandbox advisory (D-019). |
| Partly unknown impact | **PASS** | Heading size shows as a global token affecting h1s in two files, plus the unknown (a React component is not analysed). Approve stays disabled until the tick, then the change is saved and verified. |
| Emergency stop | **PASS** | Status "stopped"; port no longer answers |

## Regression tests added after the review (all PASS on `d7d502f`)

| Review priority | Tests | Key evidence |
| --- | --- | --- |
| 1. Source file protection | `tests/unit/save-safety.test.ts` (10); platform tests 3 and 4 | Simultaneous saves: one saved, one 409, never mixed. An outside edit just before replacing is detected. The hash is rechecked before each Windows-style lock retry. A permanent lock is refused, with the temp file removed. An interrupt after replacing is recovered as "saved (recovered)" and stays revertable. An interrupt before replacing gives "not saved". A changed file gives "unknown". Double apply is refused. **Mutation check:** with the protections switched off, 3 of the 10 fail. |
| 2. Safe revert | `tests/unit/revert-safety.test.ts` (5) | Reviewer scenario (rule removed, identical line elsewhere): refused. The copy is untouched when the original is still there. Duplicate in the same parent: refused. Neighbouring edits still revert correctly. A renamed rule is refused. **Mutation check:** the old behaviour fails 2. |
| 3. Impact and ambiguity | `tests/unit/impact.test.ts` (11); e2e test 3 | Scope, locations and elements for token, rule and element edits. Duplicate token definitions (another selector, or inside `@media`) refused, with every location listed. Clear-winner overlap allowed; equal priority across files refused; a rule Studio can't evaluate refused. Inherited source named. Breakpoint overrides listed. Computed classes refused. **Mutation check:** ignoring ambiguity fails 3. |
| 4. Client isolation | `tests/unit/safety-scan.test.ts` (5); `tests/isolation/isolation.test.ts` (4) | An `.env` file blocks approval (and blocks start if added later). Warnings need the exact list acknowledged; a changed list gives `safety_changed`. In the preview: `fetch` refused, pop-up blocked, outside link and form post cancelled and reported, script and image refused during page load and reported by the browser. Both attempted requests ended `csp` (none left). The server-side `fetch` was blocked by the network guard and logged. |
| 5. Windows readiness | `tests/unit/windows-paths.test.ts` (4); `tests/platform/platform.test.ts` (6) | Data streams, device names, trailing dots and spaces, drive letters and UNC paths refused. Accented and spaced names selectable; unsafe characters never written into pages. Different-drive fallback decided correctly with Windows path rules. A folder with spaces and an accent works end to end. CRLF kept. Emergency stop. A full restart keeps projects, log and checks, and revert works. |

## Remaining limitations

- **Writes:** a sub-millisecond gap between the final hash check and the replace remains (D-015). Use an isolated copy that only Studio edits.
- **The network guard** is not an OS sandbox: child processes, native code, and code that deliberately undoes it are not covered (ISOLATION.md).
- **The safety scan** is pattern-based and can miss things.
- **Impact analysis** does not look inside React, Vue or Svelte components or non-CSS style languages; it says so instead.
- **Remote fonts and analytics** are blocked in the preview, so a site may look slightly different there.

## NOT RUN

| What | Why |
| --- | --- |
| Anything on **Windows** | No Windows machine available, and the owner can't do the Windows run yet. **Windows support is not verified.** Procedure: [WINDOWS-TESTING.md](WINDOWS-TESTING.md). |
| macOS | No Mac available |
| Firefox and WebKit | Only Chromium is installed; the target is Chrome or Edge |
| Real file locks held by another program | Simulated in unit tests only; real Windows locks are check W5 in WINDOWS-TESTING.md |
| Real touch input, physical devices, reduced-motion mode | Not in Phase 0 or 1 scope |
| Other real client sites | Only one authorised site has been tried (three trials, below) |
| Library milestone tests (prompts, components, insertion) | Phase 2+ |
| Long sessions, several projects at once, large sites | Not tested |
| Manual visual review by a person | I reviewed the screenshots; the owner's review is still needed |

## Code commit `afaf46d`: full re-run

`afaf46d` adds safety-check redaction (including bare domains) to the reviewed code. Every suite was re-run on it with a clean tree; outputs are in [`docs/evidence/afaf46d/`](evidence/afaf46d/).

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | Pass |
| `npm test` (unit) | **45 pass, 0 fail** |
| `npm run test:phase0` | **16 pass, 0 fail** |
| `npm run test:e2e` | **4 pass, 0 fail** |
| `npm run test:isolation` | **4 pass, 0 fail** |
| `npm run test:platform` | **6 pass, 0 fail** |

Each suite recorded commit `afaf46dab82fc12abb307b89b8b1fb9f0b191b44` with 0 uncommitted files. Environment as above (Linux x64, Node 22.23.5, Chromium 158). Windows: NOT RUN.

## First real-site trial (30 Nov 2026, Studio `35a6877`, which had the first redaction step only)

Run through Studio's real interface, with the owner's authorisation, on an isolated and sanitised copy of a real Astro 7.4.13 site. Isolation is described in ISOLATION.md. The site, its source, screenshots and detailed evidence are kept privately by the owner and are **not** in this public repository. Only generic results are recorded here.

| # | Check | Result |
| --- | --- | --- |
| G1 | Import and render the copy | PASS |
| G2 | Click a real heading; exact source location | PASS |
| G3 | Heading to a locally available licensed font; font confirmed loaded | PASS |
| G4 | Heading size; diff inspected | PASS |
| G5 | Brand colour with impact review | **FAIL: refused safely**, nothing written (D-021 priority 1) |
| G6 | Button padding, colour or radius; action intact | **FAIL: refused safely**, nothing written; the button's action was unaffected (D-021 priorities 1 and 2) |
| G7 | Mobile-only typography; desktop unchanged | PASS |
| G8 | Reject an edit; all source hashes unchanged | PASS |
| G9 | Approve; restart Studio and the dev server; change persists | PASS |
| G10 | Outside edit between proposal and approval is refused and kept | PASS |
| G11 | Revert keeps unrelated changes | PASS |
| G12 | Build succeeds; functions intact; no Studio code in the build | PASS |

**Also verified:**
- the original repository was unchanged;
- the network was off at the operating-system level, and no outside request was attempted by Studio, the dev server or the preview;
- no client material went into this repository.

**Read-only sweep of the copy:** colour, background and radius were editable on 0 of 159 elements, padding on 4, and font size on 41. The causes and the next priorities are in DECISIONS D-021.

## Code commit `cf396ef`: full re-run

`cf396ef` contains the D-023 changes (code in `ad8c495` and `f0d5141`) and their documents. Every suite was run on it with a clean tree. Outputs are in [`docs/evidence/cf396ef/`](evidence/cf396ef/); each result file records commit `cf396efc3a8aee2cba75f36ef3b8da74c4fe14fc` with 0 uncommitted files.

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | Pass (no dependency changes) |
| `npm test` (unit) | **63 pass, 0 fail** (45 before; new: `selectors.test.ts`, `matching.test.ts`, and two impact tests) |
| `npm run test:phase0` | **16 pass, 0 fail** |
| `npm run test:e2e` | **6 pass, 0 fail** (new: browser confirmation, and loop copies) |
| `npm run test:isolation` | **4 pass, 0 fail** |
| `npm run test:platform` | **6 pass, 0 fail** |

Environment as above (Linux x64, Node 22.23.5, Chromium 158, viewports as listed). Windows: NOT RUN.

`2ba0b3d` then changed names inside two tests (no code change), and `npm test` was rerun on it: **63 pass, 0 fail**.

**Regression tests for each change:**

| Change | Test |
| --- | --- |
| Attribute selectors, `:not`/`:is`/`:where`/`:empty`, combinators, specificity | `selectors.test.ts` (6 tests); `matching.test.ts` "layout: attribute selectors on layout elements" |
| Class lists from loops and expressions | `selectors.test.ts` "class variants"; `matching.test.ts` "loop classes" (2 tests); `impact.test.ts` "class written as a literal expression" and "class comes from a variable" (still refused) |
| Layout and component context | `matching.test.ts` "layout: main h1", "components: ... refused if usages differ" |
| Browser confirmation | `matching.test.ts` (agreement, extra rule, missing rule, inline style, malformed input); e2e "browser confirmation" (a rule added by a script makes Studio refuse) |
| New rules, never inline | `matching.test.ts` "new rule" (3 tests) |
| Variant versus palette token | `matching.test.ts` "variant level"; `impact.test.ts` "duplicate token definitions" |
| Check and preview the clicked loop copy | e2e "loop copies". It fails without the fix (run with the fix set aside: 2 failures, including this test). |

**Test reliability:** while adding the e2e tests, three test-script timing faults (waiting for the wrong signal) made two tests fail intermittently. They were fixed in the tests, and the suite then passed 5 runs in a row before the recorded run. A real issue also showed up: if the preview can't answer while it is reloading, Studio used to fall back to source-only analysis. Now it asks again, and if the browser still can't confirm, style edits are not offered.

## Real-site trials 2 and 3 (30 Nov 2026, same site, fresh copies)

Same site, commit, authorisation, sanitisation and OS-level isolation as the first trial. Each trial used a new export of the same commit; the exports were byte-identical. The site, its source, screenshots and detailed evidence are kept privately by the owner, and only generic results are recorded here.

**Trial 2 (diagnostic, code `ad8c495`):** 12 of 13 checks passed. G6 failed. The save was correct, but Studio's check after reload looked at a different copy of a button generated by a loop. That bug was fixed in `f0d5141`, and an e2e test was added.

**Trial 3 (code `f0d5141`, fresh copy):**

| # | Check | Result |
| --- | --- | --- |
| G1 | Import and render | PASS |
| G2 | Click a real heading; exact source | PASS |
| G3 | Heading font (token); font confirmed loaded | PASS |
| G4 | Heading size; diff inspected | PASS |
| G5 | Brand colour with impact review | **PASS**. The palette token was changed after Studio listed 14 rules (including 3 tokens built from it), 5 known elements and what it couldn't determine. Verified after reload. |
| G6 | Real hero button: padding, colour and radius; action intact | **PASS**. The button is generated by a loop. Padding and radius were changed on the shared button rule. Background was changed for this button variant only, not the palette. The other hero button was unchanged in the preview and after saving. All three were verified on the edited copy. The button's link still works. |
| G7 | Mobile-only typography | PASS |
| G8 | Reject; hashes unchanged | PASS |
| G9 | Restart; change persists | PASS |
| G10 | Outside edit refused and kept | PASS |
| G11 | Revert keeps unrelated changes (including G5, G6 and the everyday edits below) | PASS |
| G12 | Build; functions intact; no Studio code | PASS: 0 Studio markers; the site's own unit tests pass as at baseline; routes and functions identical to baseline; every style difference is an approved change |

**Everyday requests on the same site:** all PASS, each approved and verified in the browser.

| Request | Check |
| --- | --- |
| Make that heading smaller | E1 |
| Make this button more rounded | G6 |
| Change this green to something softer | G5 |
| Make the button wider | G6. At phone widths an existing mobile rule keeps the side padding, and Studio showed "Overridden at". |
| Reduce this gap on mobile | E5. Only at 390 px and below; desktop unchanged. |
| Change this heading's font | G3 |

**Editing coverage, the same 159 source elements as the first trial** (read-only analysis of an unchanged copy; "before" is `7b7a319`, "after" is `f0d5141`):

| Property | Before | After | At an existing declaration or token | By a new rule or added declaration (shown in the diff) |
| --- | --- | --- | --- | --- |
| Text colour | 0 | **156** | 46 | 110 |
| Background | 0 | **154** | 28 | 126 |
| Corner radius | 0 | **155** | 12 | 143 |
| Padding | 4 | **155** | 41 | 114 |
| Font size | 41 | **157** | 52 | 105 |

**With browser confirmation** (what the interface offers): every item in the element list was clicked on 6 pages, 520 rendered elements in all. Editable: colour 514, background 506, radius 514, padding 514, font size 518. The browser's report and the source analysis disagreed on **0** of them.

**Still refused:**
- elements with no class, id or classed parent in the same file (Studio won't use inline styles);
- rules whose selectors depend on attributes set by code.

**Also verified:**
- the original repository was unchanged (all remote refs identical; the reference clone has no changes);
- the network was off at the OS level, and there were no outside requests from Studio, the dev server or the preview;
- no client material is in this repository.

## Final merge conditions (D-024): code `bdbf0a5`, tested on `f6f2bc7`

All suites were run on `f6f2bc712eaf16d94de501e69a5fea7322b29b73` with a clean tree. Outputs are in [`docs/evidence/f6f2bc7/`](evidence/f6f2bc7/).

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | Pass (no dependency changes) |
| `npm test` (unit) | **77 pass, 0 fail** |
| `npm run test:phase0` | **16 pass, 0 fail** |
| `npm run test:e2e` (`ui.test.ts` 6, `confirm.test.ts` 9) | **15 pass, 0 fail** |
| `npm run test:isolation` | **4 pass, 0 fail** |
| `npm run test:platform` | **6 pass, 0 fail** |

Every result file records commit `f6f2bc712eaf16d94de501e69a5fea7322b29b73` with 0 uncommitted files.

`ff579bb` adds this evidence and changes one code comment (a property name in an example). Typecheck and `npm test` were rerun on it with a clean tree: pass, **77 pass, 0 fail**.

**A failed run, recorded:** the first evidence run, on `271c2bd`, had 1 e2e failure: the new hover test. After Studio correctly refused, the test clicked "Dismiss", which moved focus out of the value box. That re-committed the refused value, and the test then waited for a notice that never cleared. The test was fixed in `f6f2bc7` (it retries in the same box), and passed 3 runs in a row before the full run above. No Studio code changed.

Environment: Linux x64, Node 22.23.5, Chromium 158 via Playwright 1.63.0 (headless). Viewports: unit n/a; Phase 0, isolation and platform as above; e2e 1600×1000 with the preview at 1440, and 390 where stated. Windows: NOT RUN.

**New tests for the merge conditions:**

| Condition | Tests |
| --- | --- |
| Ten saves of one radius leave one declaration | `tidy-css` "ten saves of the same radius" |
| Padding, radius and colour on an element with none: one rule; an existing rule is reused | `tidy-css` "padding, radius and colour", "an existing rule ... is reused" |
| Repeated mobile edits reuse the breakpoint and selector | `tidy-css` "repeating a mobile edit" |
| Revert removes Studio's declarations and the empty rules it created, nothing else | `tidy-css` "revert removes the rule ...", "reverting out of order ...", "one-line CSS stays one-line ..." |
| Looped variant: own rule by default; shared only when chosen | `tidy-css` "looped variants"; e2e `confirm` "looped variants in the interface" |
| Unclear targets refused | `tidy-css` "unclear insertion targets" |
| Existing tokens preferred; token values not rewritten | `tidy-css` "existing design tokens" |
| Winning declaration confirmed; missing, wrong, losing or stale confirmations refused | `matching` "winning declaration" |
| Incomplete observation refused | `matching` "does not cover the property" |
| Changed value, `!important`, specificity, order, breakpoint, missing observation, stale confirmation, hover state | e2e `confirm` (real browser), one test each |

## Real-site trials 4 and 5 (30 Nov 2026, fresh copies)

Same site, authorised commit, sanitisation and OS-level isolation as before. The details are kept privately.

**Trial 4 (diagnostic, `432114b`):** the new browser check refused one G6 step. The test's pointer was still resting on the button, and the site's hover colours really did win at that moment. Studio now says when hover or focus is the reason (`bdbf0a5`, with an e2e test), and the test driver moves the pointer away after selecting, as a person does.

**Trial 5 (final, `bdbf0a5`, fresh copy):**

| Check | Result |
| --- | --- |
| G1 to G12 | all PASS |
| G5 brand colour | PASS |
| G6 real hero button: padding, radius, and one variant's colour | PASS. Each declaration was confirmed by the browser before it was kept, the other hero button was unchanged, and the link still works. |
| E1, E5 (heading smaller; gap smaller on mobile) | PASS |
| E6 (another edit to the same one-line button rule) | PASS |
| R1: revert G6 after E6 | PASS: Studio's three values restored declaration by declaration; E6 kept; only those two lines changed |
| R2: revert the mobile gap | PASS: only that rule removed from the shared breakpoint block |
| G12 | PASS: 0 Studio markers; the site's unit tests pass as at baseline; routes, functions and console identical to baseline; the only style differences are the kept approved edits |

At the end, the site's stylesheet differs from the original by four changed lines and one new one-line `@media` block (plus the deliberate outside comment from G10). There are no stray rules or declarations.

**Coverage, the same 159 elements** (source-only, `bdbf0a5`): colour 156, background 154, radius 154, padding 154, font size 156. Before D-023 these were 0, 0, 0, 4 and 41. Two to three fewer than trial 3, because loop copies with no class of their own no longer get a rule that would also change the other copies.

**Also verified:**
- the network was off at the OS level, and nothing made outside requests;
- the local reference clone is unchanged. The client repository's refs on GitHub changed during the day; this session has read-only access and did not cause it (MERGE-REPORT.md);
- no client material is in this repository.


## Automated GitHub testing (Phase 2, slice P2-0)

The workflows run on GitHub's standard hosted runners for every pull request into `main` and every push to `main`. The results in this section were read from GitHub's own runs, not from local runs.

| Workflow | Runner | Runs | Status |
| --- | --- | --- | --- |
| `CI (Linux)`: job "Typecheck, licences, UI build, unit tests" | `ubuntu-24.04` | typecheck, licence check, UI build, unit | to be made a required check once the owner approves |
| `CI (Linux)`: job "Phase 0, end-to-end, isolation and platform tests" | `ubuntu-24.04` | Phase 0, e2e, isolation, platform | to be made a required check once the owner approves |
| `CI (Windows, reporting)` | `windows-2025` | every suite, including the licence check | reports only: a separate workflow, never required until Windows is stable and the owner decides |

**How it is protected:**
- **Token:** `permissions: contents: read`. No secrets and no deployment credentials are used.
- **Triggers:** `pull_request` and `push` only, never `pull_request_target`.
- **No third-party actions.** This session can't read other GitHub repositories, so it can't verify a commit SHA for `actions/checkout` or `actions/setup-node`. The workflows don't use them:
  - **checkout:** plain anonymous `git` (the repository is public), so no credentials persist on the runner;
  - **Node 22.23.5:** downloaded from nodejs.org and refused unless it matches the SHA-256 committed in `.github/node-checksums.txt` (taken from nodejs.org's `SHASUMS256.txt` on 30 Nov 2026; a deliberately wrong checksum was refused in a local dry run);
  - **packages:** from the lockfiles with install scripts disabled. Chromium comes from the version pinned by Playwright 1.63.0.
  - There is nothing else to pin, so no workflow lockfile is needed.
- **Fixtures:** synthetic only. Nothing is uploaded: no artifacts and no cache.
- **What GitHub shows:** `.github/scripts/run-suite.sh` keeps each suite's full output on the runner, which GitHub discards after the job. It writes two short extracts, both with long token-like strings redacted as a precaution:
  - **the job log:** for test suites, only the test result lines and the diagnostics of failing tests; for typecheck, licences and UI build, the last 40 lines;
  - **the job summary:** pass/fail counts and failing test names.
- **Earlier wording corrected:** this section previously said results went only to the job summary. Until the fix, the helper also printed the last 60 lines of raw output to the job log.
- **Limits:** timeouts of 20, 45 and 60 minutes, and cancel-in-progress per pull request.
- **Visibility guard:** every job has `if: github.event.repository.visibility == 'public'`, so no runner is allocated if the repository stops being public.
- **Skipped jobs:** GitHub may show a skipped job as successful, including as a passing required check. **A skipped job is not tested code.**
- **Visibility changes:** **disable Actions** (Settings → Actions → General) **before any future change of repository visibility.** The guard is a second line of defence, not a substitute.

**Cost boundary** (GitHub documentation, checked 30 Nov 2026):
- **Runner time:** standard runners are free and unlimited for public repositories. No larger runners are used.
- **Artifact and cache storage:** these are the billed kinds of storage, and both are zero because the workflows use neither.
- **Logs and job summaries:** GitHub's billing documentation states that a workflow's logs and job summary do not count towards the artifact storage allowance ([GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), checked 1 Dec 2026).
- **Log retention:** logs are kept for GitHub's default 90 days. For a public repository this can be set to between 1 and 90 days in the repository's Actions settings.
- **If the repository is ever made private,** runner minutes and storage become chargeable. CI must then stop for a cost review.

**Actual GitHub results** (PR #3):

| Commit | `CI (Linux)` | `CI (Windows, reporting)` |
| --- | --- | --- |
| `f5f186d` | success: unit 77, Phase 0 16, e2e 15, isolation 4, platform 6 | failure at the Node install step: Git Bash's `sha256sum` escapes Windows paths, so the checksum compared wrongly (script fixed) |
| `cf481d2` | success | typecheck, UI build, unit 77/77, platform 6/6, e2e 15/15, isolation 4/4 pass; Phase 0 15/16, T16 failing because it compared paths with backslashes (test fixed) |
| `481758e` | success | unit, platform, Phase 0 16/16 and isolation pass; e2e 14/15. "loop copies" was intermittent: after a save, the check read the old colour because the Windows dev server hadn't picked up the file before the reload. Studio reported "Mismatch" rather than success. Recorded as a Windows finding; a fix needs your approval |
| `b59ec0c` (deliberate failing unit test) | **failure, as intended**: the unit-test step failed and the check showed failed; log line `not ok 78 - deliberate failure to prove CI reports it` | (cancelled by the next push) |
| `4b5907b` (deliberate test removed) | **success**: unit 77, Phase 0 16, e2e 15, isolation 4, platform 6, all passing | **success**: every suite passed (unit 77, platform 6, Phase 0 16, e2e 15, isolation 4). One green run doesn't make the intermittent e2e finding above go away |

Windows: these runs are automated evidence on GitHub's Windows runner. Windows support is still not claimed until the owner has run `WINDOWS-TESTING.md`.

## Slice C1: select and edit component usages (5 Dec 2026)

Local run on the owner's Windows 11 machine, branch `claude/c1-component-usages` before its first commit (base `main` at `20da086`, with the C1 changes in the working tree). Node 22.23.5, Playwright 1.63.0 (Chrome for Testing), viewport 1600×1000 with the preview 1440 wide. Command: `npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`, exit 0.

| Suite | Result |
| --- | --- |
| typecheck, licences, UI build | pass |
| unit | 83/83 (6 new in `tests/unit/components.test.ts`) |
| Phase 0 | 16/16 |
| e2e | 16/16 (new: "component usage (C1)": click the server-rendered `Badge`, change its `tone` prop and its text, review the one-line diff, approve, both checks "Verified" after reload) |
| isolation | 4/4 |
| platform | 6/6 |

The first run of the chain failed Phase 0 T3 (15/16) because the test expected the heading on line 16; the fixture's new import moved it to line 17. The expectation was updated and the whole chain was run again with the results above.

Windows: this is a local run on Windows 11, not the owner's `WINDOWS-TESTING.md` run, so Windows support is still not claimed.

**GitHub results for `b35e0b4`** (rhyshume1997-alt/website-studio#12), read from the runs' summaries:

| Workflow | Result |
| --- | --- |
| `CI (Linux)` (run 47579861407) | success: typecheck, licences, UI build pass; unit 83/83, Phase 0 16/16, e2e 16/16, isolation 4/4, platform 6/6 |
| `CI (Windows, reporting)` (run 47579861397) | failure: typecheck, licences, UI build pass; unit 83/83, platform 6/6, Phase 0 16/16, isolation 4/4; e2e 15/16. The failing test is "loop copies", the intermittent Windows finding already recorded for `481758e` (the check read the old colour after a save). The C1 test passed. |

**What C1 does not do:** add props, edit inside a component's own file, CSS edits on a usage, Tailwind class edits (C2), or select usages inside loops, conditions, named slots or `.astro` components (those keep today's behaviour).

## Drag handles for width and padding (5 Dec 2026)

Local run on the owner's Windows 11 machine, branch `claude/drag-resize` (stacked on C1, `b35e0b4`), working tree before its commit. Node 22.23.5, Playwright 1.63.0, viewport 1600×1000 with the preview 1440 wide. Same full command as above, exit 0.

| Suite | Result |
| --- | --- |
| typecheck, licences, UI build | pass |
| unit | 85/85 (2 new in `tests/unit/messages.test.ts`: the `resized` message checks) |
| Phase 0 | 16/16 |
| e2e | 17/17 (new: "drag handles": drag the button's bottom edge 16px, padding becomes `24px 32px`; drag its right edge 40px, width grows 40px; files unchanged until approval; diff, approve, both "Verified" after reload) |
| isolation | 4/4 |
| platform | 6/6 |

The first e2e attempt failed: the handles' CSS sat after the overlay's closing `</style>`, so the handles were not positioned and the drag hit the section underneath. Fixed in the bridge before the run above.

**GitHub results for `a3d02bf`** (rhyshume1997-alt/website-studio#13), read from the runs' summaries:

| Workflow | Result |
| --- | --- |
| `CI (Linux)` (run 47581112627) | success: typecheck, licences, UI build pass; unit 85/85, Phase 0 16/16, e2e 17/17, isolation 4/4, platform 6/6 |
| `CI (Windows, reporting)` (run 47581112640) | success: typecheck, licences, UI build pass; unit 85/85, platform 6/6, Phase 0 16/16, e2e 17/17, isolation 4/4 |

These results are recorded on the C2 branch, which is stacked on this one, so that the drag branch does not need rewriting.

**Not covered:** touch screens (handles use pointer events but were only tested with a mouse), elements inside loops (the handle appears on the clicked copy and the edit follows the inspector's usual destination), and resizing from the left or top edges.

## Slice C2: Tailwind class edits (5 Dec 2026)

Local run on the owner's Windows 11 machine, branch `claude/c2-tailwind-classes` (stacked on the drag handles, `a3d02bf`), working tree before its commit. Node 22.23.5, Playwright 1.63.0, Tailwind 4.3.5 in the fixture, viewport 1600×1000 with the preview 1440 wide. Same full command as above, exit 0.

| Suite | Result |
| --- | --- |
| typecheck, licences, UI build | pass (licences: one new indirect exception, `graceful-fs@4.2.12` BlueOak-1.0.0, fixture only, for owner approval) |
| unit | 91/91 (6 new in `tests/unit/tailwind.test.ts`) |
| Phase 0 | 16/16 |
| e2e | 18/18 (new: "Tailwind classes (C2)": on `/tailwind`, swap `rounded-md px-4` for `rounded-none px-8` on a link and set a `Badge` usage's `className` to `rounded-md px-3`; diff, approve, both "Verified" after reload; computed radius 6px → 0px, padding-left 16px → 32px, the badge's padding-left 12px; `evil-class` refused and nothing written) |
| isolation | 4/4 |
| platform | 6/6 |

The first run of the chain failed 2 unit tests that list every page's `<h1>`: the new `/tailwind` page adds one. Their expected lists were updated and the chain was run again with the results above.

**GitHub results for `14eb53d`** (rhyshume1997-alt/website-studio#14), read from the runs' summaries and the Linux job log:

| Workflow | Result |
| --- | --- |
| `CI (Linux)` (run 47582192468) | failure: typecheck, licences, UI build pass; unit 91/91, Phase 0 16/16, isolation 4/4, platform 6/6; e2e 17/18. The new C2 test timed out (`ui.test.ts:412`) waiting for the inspector to show `<a>` after clicking the link on `/tailwind`. The page CSS check just before it passed. |
| `CI (Windows, reporting)` (run 47582192479) | failure: typecheck, licences, UI build pass; unit 91/91, platform 6/6, Phase 0 16/16, isolation 4/4; e2e 17/18. The failing test is the known intermittent "loop copies". The C2 test passed. |

Cause of the Linux failure: a race in the test. After switching to `/tailwind`, the test clicked the link as soon as it appeared, before the new page's bridge had reported ready and been put back into edit mode, so the click could follow the link instead of selecting it. The test now waits for the rebuilt element list (which Studio requests only after the bridge is ready and edit mode is re-sent) before clicking. Studio's code is unchanged. After the fix, the full local chain on the owner's Windows 11 machine (same command and versions as above, working tree on `14eb53d` plus this change) exited 0: unit 91/91, Phase 0 16/16, e2e 18/18, isolation 4/4, platform 6/6.

**GitHub results for `54ce9b4`** (the race fix):

| Workflow | Result |
| --- | --- |
| `CI (Linux)` (run 47583187859) | failure: e2e 17/18. The C2 test got past the click this time, and both checks showed "Verified". It then failed at `ui.test.ts:447`: the link's computed `padding-left` was `0px`, not `32px`. Its radius was already `0px`. |
| `CI (Windows, reporting)` (run 47583187920) | success: all suites pass, e2e 18/18. |

Cause: timing, not a wrong file. The "classes" check confirms the class string in the page. Tailwind's CSS for a utility that was not used anywhere before (`px-8`) is rebuilt from the saved file and can arrive a moment after the reload. When the test read the style, `px-4` was gone but `px-8` had not arrived yet. The test now polls the computed styles for up to 15 seconds.

The same lag can briefly show in Studio: "Verified" means the source and the page's classes match, and a brand-new utility's look can follow a second later.

A local re-run after that test change failed a different test: "drag handles", e2e 17/18. Studio reported "Mismatch" because the browser still showed the old padding and width after all three of its checks. That is the same symptom as the intermittent Windows "loop copies" failure. The saved file was correct (`padding: 24px 32px; width: 184px`). Waiting longer did not help: a trial with five checks over about 10 seconds failed the same way.

Cause, found by reading the dev page's HTML: Astro's dev server first inlines each stylesheet as a `<style>` tag. Module scripts then load the same sheets again and replace the inline copies. Studio's bridge is one of the earlier module scripts. It reported "ready" before the stylesheet scripts had run, so a check could measure the inline copy, which can be stale after a save.

Fix in `src/integration/bridge.js`: checks now wait for the page's `load` event (at most 5 seconds) before measuring. The longer-retry trial was reverted. With the fix, the full local chain exited 0 on the owner's Windows 11 machine (same command and versions as above): unit 91/91, Phase 0 16/16, e2e 18/18, isolation 4/4, platform 6/6. `npm run test:e2e` was then run twice more, 18/18 both times.

**GitHub results for `ad9f96e`** (the bridge fix):

| Workflow | Result |
| --- | --- |
| `CI (Linux)` (run 47585361555) | failure: e2e 17/18. "drag handles" now passes. The C2 test still failed at the computed-style check: after 15 seconds of polling, the new `px-8` utility had no CSS (`padding-left: 0px`). |
| `CI (Windows, reporting)` (run 47585361801) | success: all suites pass, e2e 18/18 (including "loop copies"). |

Linux failed the same way on all three runs that reached this check, and Windows passed it every time.

A first guess was Tailwind skipping the git-ignored `test-artifacts/` copy. The fixture got an `@source "../";` line (`0c3d31c`), but that made things worse: Linux still failed the C2 test (run 47586220806, e2e 17/18), and Windows failed it as well, together with "loop copies" (run 47586220811, e2e 16/18). That change has been reverted. **Open (fixed later, see "Stale CSS after save"):** on GitHub's Linux runner, a utility used for the first time by a class edit does not get CSS after the save. Windows passes it. Studio's "classes" check confirms the class string only, so Studio can say "Verified" while the new utility is not yet styled.

The stale-after-save flake is also still open (update: both problems are fixed in "Stale CSS after save" below, and GitHub CI passes on `be16e6c`): "drag handles" failed again in a local run, and "loop copies" failed on Windows. The saved file is correct, but the dev server sometimes keeps serving that file's old CSS. It predates C2 (first recorded for `481758e`) and is left for a separate investigation. The bridge's wait for `load` stays, because it removes one real race.

**Manual check on a separate demo site** (5 Dec 2026, Studio at `14eb53d` on the owner's Windows 11 machine, Studio's in-app browser pane at 1361×1245). The site is a throwaway Astro 7.4.13 project outside this repository. It has Tailwind 4 and a server-rendered React button component dropped into `src/components/`, used as `<GradientSlideButton className="rounded-3xl" colorFrom="#F54900">`. Steps:

1. Add the folder and start its dev server.
2. Pick the button from the elements list. The inspector showed `<GradientSlideButton>` (component), a "Tailwind classes" field and a `colorFrom` prop.
3. Set `colorFrom` to `#1d3557` and the classes to `rounded-md`.
4. Review the diff: one line changed in `src/pages/index.astro`. Approve.

Both checks showed "Verified" after reload. This was a manual run, not an automated test.

**Not covered:** Tailwind 3 (`@tailwind` directives are detected but no Tailwind 3 project was run), arbitrary values other than colours and plain lengths, and live preview of class edits (not offered: Tailwind builds CSS from saved files).


## Stale CSS after save (6 Dec 2026)

Branch `claude/stale-css-after-save`, based on `d12e5ad`. This covers the two open problems from the C2 section: "drag handles" and "loop copies" sometimes kept the old CSS after a save, and on GitHub's Linux runner a new Tailwind utility (`px-8`) never got CSS. They have one cause: **a stylesheet request that is already running while the dev server handles a save can be cached with the old CSS**. Every later reload is then served that cached copy (with the same ETag, so the browser gets "304 Not Modified") until the file changes again. That explains why waiting longer and reloading again never helped.

Versions: Node 22.23.5, Playwright 1.63.0, and in the fixture Astro 7.4.13, Vite 8.4.0, `@astrojs/vite-plugin-astro` 0.1.3, `@tailwindcss/vite` 4.3.5. The owner's Windows 11 machine. The e2e viewport was 1600×1000 at 2×, with the preview 1440 wide.

### How the two cases happen

Vite keeps a transform result only if the request started after the module's last *hard* invalidation (`timestamp > mod.lastInvalidationTimestamp` in `vite/dist/node/chunks/node.js`). When a file changes, Vite first hard-invalidates the file's modules and everything that imports them. Then each plugin's update hook runs, and finally Vite's update step. That step only sets a separate HMR timestamp, so it does not stop a request that is already running from being cached.

- **Tailwind (problem 2).** On the first visit to `/tailwind`, building the browser's copy of `src/styles/tailwind.css` took about 2 seconds. Tailwind scans the whole test copy, including its `node_modules`, which is 10,366 files. Tailwind tells Vite which files the stylesheet depends on only when the build finishes. In the C2 test the save landed about 1.9 seconds after that first visit, inside the build. The stylesheet had no link to `tailwind.astro` yet, so Vite did not invalidate it ("(client) [no modules matched] src/pages/tailwind.astro"). If the scan had already read the old file, the old build was cached for good. Whether the scan reads the file before or after the save depends on machine speed. That fits Linux failing every time and Windows passing, but the Linux timing is an inference, because GitHub's job logs need sign-in.
- **Component `<style>` (problem 1).** In a captured "drag handles" failure, the preview reloaded 5 ms before the save. Its request for `index.astro?astro&type=style…` arrived 6 ms after Vite invalidated the module. The rebuild read Astro's compile cache before Astro cleared it for the saved file, and finished after Vite's update step, so the old CSS (ETag `5d5-2LK5…`) was cached. The next three reloads all received that ETag, and the check failed with `padding expected "24px 32px", browser shows "16px 32px"`. The saved file was correct.

Things ruled out on the way:
- The test copy being git-ignored (Tailwind found and read the file).
- The atomic rename being reported as a new file (every save was a `change` event).
- A path mismatch between Tailwind's scanner and Vite's watcher.
- The bridge's own override `<style>`.

### Evidence

Investigation scripts, kept in `test-artifacts/tools/` (git-ignored), start a real Astro dev server on a copy of the fixture with Studio's wrapper config, and save files with Studio's own `replaceIfUnchanged()`:

| Run | Without the fix | With the fix |
| --- | --- | --- |
| `repro-race.ts`, `DELAY=1500` (open `/tailwind`, save `px-8` 1.5 s later, wait 700 ms, reload) | stale in all 6 runs that finished during the investigation (a seventh stopped with a script error); `padding-left: 0px` even after another reload, and the browser's module had no `.px-8` | 3 of 3 runs OK (`32px`); settle waited 80–92 ms |
| `repro-race.ts` with `DELAY` 0, 800, 2200 or 3500 ms | OK: outside the window | not run |
| `repro.ts`, 6 saves of `index.astro`'s `<style>` while another client keeps requesting the page and its style module | 1 stale out of 6 in one run (server-rendered CSS new, the browser module old); 0 out of 10 and 0 out of 6 in two other runs | 0 out of 6 (with a 300 ms delay added to Astro's update handling; settle waited about 313 ms, so it waits for Astro's handling to finish) |

The component case is too rare to compare directly. Its mechanism comes from the captured e2e log and from Vite's code, as described above.

### The fix

After Studio saves a file, the service calls a new endpoint in the dev-only integration (`src/integration/settle.ts`, `POST /__website_studio/settle`, checked against the session nonce), and the UI then reloads the preview as before. The endpoint:

1. Waits until the dev server has handled that save (at most 3 seconds). Its plugin hook runs after Astro's, so Astro's compile cache is already cleared.
2. Lets requests that are already running finish (at most 5 seconds).
3. Hard-invalidates every stylesheet module and the saved file's own modules in every Vite environment.

A running request can no longer be cached after step 3, and the next load rebuilds the CSS from the files on disk. If something times out, Studio still invalidates the caches and notes it in the dev server log. Nothing is written into the client project. The fixture's `@source` line stays reverted.

`tests/unit/settle.test.ts` (6 tests) covers:
- which modules count as stylesheets;
- refusing a wrong nonce, bad JSON, outside or absolute paths, and too many files;
- waiting for the update;
- not counting an update from before the save;
- waiting for running requests;
- giving up on a request that never ends.

When a style check fails, the e2e tests "loop copies", "drag handles" and "Tailwind classes (C2)" now attach a CSS diagnosis to the failure: which sheets in the preview have the new value, whether the server-rendered page and each stylesheet module have it now, and the last 40 dev server log lines.

### Results

`npm run test:e2e` five times in a row, working tree on `d12e5ad` plus this change: 18/18 in all five runs (134, 140, 142, 142 and 142 s). No settle warnings in the dev server logs. Locally the component case was already rare before the fix, so five clean local runs alone do not prove it is fixed. The repro above and GitHub's runs are the better test.

Full check chain (`npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`) on commit `6530787`, exit 0:

| Suite | Result |
| --- | --- |
| typecheck, licences, UI build | pass (no dependency changes; the licence check lists the same indirect exceptions as before) |
| unit | 97/97 (6 new in `tests/unit/settle.test.ts`) |
| Phase 0 | 16/16 |
| e2e | 18/18 (a sixth clean run in a row) |
| isolation | 4/4 |
| platform | 6/6 |

The chain ran in a fresh clone of the commit checked out with LF line endings, as the Windows CI job does (`core.autocrlf false`). The first attempt ran in this worktree, which Git had checked out with CRLF line endings (`core.autocrlf true`). There, 12 unit tests failed (85/97) because they compare edited fixture files against `
` line endings. That has nothing to do with this change: the same tests pass on the LF checkout.

**GitHub CI.** Pushing `claude/stale-css-after-save` on its own started no runs, because both workflows run only on pull requests to `main` and pushes to `main`. On 6 Dec 2026, with the owner's go-ahead, the C2 branch `claude/c2-tailwind-classes` (draft pull request 14 into `main`) was fast-forwarded to `be16e6c`, which includes this fix, and pushed. Results read from GitHub's public Actions API (run, job and step conclusions):

| Run | Runner | Result |
| --- | --- | --- |
| 47658263118, CI (Linux) | `ubuntu-24.04` | success. Job "Typecheck, licences, UI build, unit tests": every step success. Job "Phase 0, end-to-end, isolation and platform tests": Phase 0, end-to-end, isolation and platform steps all success (14:00:40 to 14:03:35 UTC) |
| 47658262928, CI (Windows, reporting) | `windows-2025` | success. Typecheck, licences, UI build, unit, platform, Phase 0, end-to-end and isolation steps all success (14:00:38 to 14:04:24 UTC) |

This is the first Linux pass of the C2 end-to-end test ("Tailwind classes (C2)"), which failed on every earlier Linux run. Per-test counts were not read, because GitHub's job logs need sign-in; a passing end-to-end step means every e2e test passed. One clean run on each platform is good evidence for the Tailwind case, which failed every time before. For the rarer component case it is one more clean run, not proof.

**Follow-up worth considering:** the e2e and acceptance tests copy the fixture *with* its `node_modules`, so Tailwind scans more than 10,000 files on every rebuild. Excluding them would make builds faster and the race window much shorter. This change doesn't need it.

## Slice C3: add a pasted component to a page (6 Dec 2026)

Branch `claude/c3-insert-component`, on top of the C2 branch at `adb107b`. Decisions in D-031: decision 2 (trust after approval), 4 (paste, or a link the owner gives) and 6 (`client:` only when the code needs it). Versions: Node 22.23.5, npm 10.9.9, Playwright 1.63.0 (Chromium 153.0.8010.12), and in the fixture Astro 7.4.13 and Vite 8.4.0. The owner's Windows 11 machine. The e2e viewport was 1600×1000 at 2×, with the preview 1440 wide.

### Full check chain

On commit `825b8bb`, in a fresh clone checked out with LF line endings (`core.autocrlf false`, as the CI jobs do), after `npm ci --ignore-scripts` in the repository and the fixture. The chain was `npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`, and it exited with 0:

| Suite | Result |
| --- | --- |
| typecheck, licences, UI build | pass (no dependency changes) |
| unit | 117/117 (20 new in `tests/unit/insert.test.ts`) |
| Phase 0 | 16/16 |
| e2e | 19/19 (1 new: "add a component (C3)") |
| isolation | 4/4 |
| platform | 6/6 |

The first chain run, on `d2ebf12`, failed T16 (15/16). T16's static check looks for the text `child_process` in Studio's source, and `insert.ts` listed it among the Node modules a pasted component may not import. `825b8bb` now takes that list from `node:module` (`builtinModules`). T16 was updated on purpose for C3: it now allows `src/service/packages.ts` as a second file that starts processes, and checks that its only `spawn` call starts npm's own CLI with the Node that runs Studio, without a shell.

### What the new e2e test does (through the real interface)

1. Selects "Book a visit" on the home page and chooses **Add a component here**.
2. Pastes a small interactive component (`"use client"`, `useState`, `onClick`), gives the licence "MIT", chooses **Below** and presses **Check**.
3. The review shows:
   - the new file `src/components/LikeButton.tsx`;
   - "Adds client:load because … starts with "use client"";
   - the import line and `<LikeButton client:load />` in the page diff;
   - "Uses packages the project already has: react".
   Nothing has been written yet, and **Approve and add** stays disabled until the tick.
4. Approves. Studio finds the new usage in the preview after reload ("LikeButton was added and Studio found it in the preview after reload"). In Browse mode, a click changes it to "Like: 1", so the island hydrated.
5. Reverts from the **Added components** tab. The page is byte-for-byte as before, the new file is gone, and `package.json` is unchanged.
6. Pastes broken TSX (`<p>oops</div>`). It is refused before anything is proposed, with the parser's own message ("Expected corresponding JSX closing tag for 'p'").

The earlier run of the same test, before it switched to Browse mode for the click, failed only at step 4's click: Edit mode catches clicks to select elements. The insertion and the check after reload had already passed.

### Real npm (manual check, not an automated test)

`test-artifacts/c3/npmcheck.ts` (git-ignored) ran on a scratch copy of the fixture, under Studio's network guard, using Studio's own `planInsert`, `lookupPackages`, `InsertionStore` and `npmTool`. The pasted component imported `cn` from `@/lib/utils`.

| Step | Result |
| --- | --- |
| Packages needed | `clsx`, `tailwind-merge` (for the standard `cn` helper Studio adds) |
| `npm view` | `clsx@2.1.1` MIT, `tailwind-merge@3.7.3` MIT (773 ms) |
| Install and write | saved (751 ms); `package.json` has `"clsx": "2.1.1"` and `"tailwind-merge": "3.7.3"`; both are in `node_modules` |
| Revert | 678 ms. `package.json`, `package-lock.json` and the page are byte-for-byte as before; `src/lib/` and the component file are gone; `tailwind-merge` is removed from `node_modules`. `clsx` stays in `node_modules`, because the fixture's lockfile already had it as an indirect dependency. |

**NOT RUN:**
- **Real npm in CI.** The automated tests use a fake package tool, so they need no registry access.
- **Pasting from a registry URL** (the second half of decision 4). It is not built yet: Studio's own process runs under the network guard. A pasted registry item (JSON) works.
- **The Tailwind set-up step** (plan section 4, C3). It is not built yet. A component that uses Tailwind classes in a project without Tailwind gets a warning before approval.

### GitHub CI

Draft pull request 15 (`claude/c3-insert-component` into `main`, stacked on pull request 14), commit `cd83112`. Results read from GitHub's public Actions API (run, job and step conclusions), 6 Dec 2026:

| Run | Runner | Result |
| --- | --- | --- |
| 47661823919, CI (Linux) | `ubuntu-24.04` | success. Job "Typecheck, licences, UI build, unit tests": every step success (14:36:12 to 14:36:30 UTC). Job "Phase 0, end-to-end, isolation and platform tests": every step success (14:36:11 to 14:38:57 UTC) |
| 47661823998, CI (Windows, reporting) | `windows-2025` | success. Typecheck, licences, UI build, unit, platform, Phase 0, end-to-end and isolation steps all success (14:36:11 to 14:41:21 UTC) |

Per-test counts were not read, because GitHub's job logs need sign-in; a passing step means every test in that suite passed. Windows support is still not claimed until the owner has run `WINDOWS-TESTING.md`.

## Open a site from a link (6 Dec 2026)

Branch `claude/import-from-link`, on top of the C3 branch at `433d010`. Decision D-032. Versions: Node 22.23.5, npm 10.9.9, Playwright 1.63.0 (Chromium 153.0.8010.12), git for Windows on the owner's Windows 11 machine, and in the fixture Astro 7.4.13 and Vite 8.4.0. The e2e viewport was 1600×1000.

### Full check chain

On commit `f04b8f2`, in a fresh clone checked out with LF line endings (`core.autocrlf false`), after `npm ci --ignore-scripts` in the repository and the fixture. The chain was `npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`, and it exited with 0:

| Suite | Result |
| --- | --- |
| Typecheck, licence check, UI build | passed |
| Unit | 133/133 (16 new in `import.test.ts`) |
| Phase 0 | 16/16 (T16 now allows git in `importer.ts` only, pinned to its one spawn line and two commands) |
| End-to-end | 22/22 (3 new in `tests/e2e/import.test.ts`) |
| Isolation | 4/4 |
| Platform | 6/6 |

### What the new e2e tests do (through the real interface)

1. **Repository link.** A local git repository of the fixture stands in for GitHub (a `file://` link, allowed only by a test seam), with a committed `.env` file. Add project → "A link (GitHub or website)" → Check link → Copy and set up. All five steps show a tick. The copy has no `.env`, no remote and one commit; the original repository is unchanged. Studio then shows the exact command; approve, start, and the preview shows the fixture.
2. **Website link, rebuilt.** The test serves a two-page site on 127.0.0.1 (a test seam) with a stylesheet, images, a `{` and `}` in a heading, scripts, an `onclick` handler, a beacon and a POST. Rebuild stays disabled until the ownership box is ticked. After the rebuild: the site got no POST; the project has both pages, a layout, shared header and footer components, the stylesheet and local images; no scripts or handlers. In the preview the heading shows the braces as text, its colour comes from the copied CSS variable, the image loads from `/site-assets/`, and the page's script did not run. Then a text edit on a paragraph is reviewed, approved and verified after reload, and the file changes by exactly that text.
3. **Linking a website to its repository** is remembered; a non-repository link is refused; a rebuild without the ownership confirmation is refused.

The install step in these tests copies the fixture's `node_modules` instead of running npm, so they need no registry.

### Real git, npm and Chromium (manual check, not an automated test)

`test-artifacts/real-import/run.ts` (git-ignored) ran Studio's `Importer` with the real tools, under Studio's network guard:

| Link | Result |
| --- | --- |
| `https://github.com/rhyshume1997-alt/website-studio/tree/main/fixtures/astro-basic` (this public repository) | done in 14 seconds. Shallow clone (1 commit, no remote), no secret files, Astro site found in `fixtures/astro-basic`, `npm ci --ignore-scripts` there. Astro 7.4.13 detected; safety scan: nothing blocking, no warnings. |
| `https://example.com` (a domain reserved for documentation examples) | done in 30 seconds. 1 page; its two inline stylesheets became two CSS files; 1 script removed; every `.astro` file parsed; `npm install --ignore-scripts` installed Astro 7.4.13 and wrote a lockfile. |

**NOT RUN:**
- **A private GitHub repository.** It needs the owner's git sign-in on this machine. Studio passes the clone to git unchanged, so git's own credential helper is used.
- **A real multi-page site with web fonts, lazy images and CSS-in-JS.** Covered by the code and by unit tests of each part, but not tried on a real site yet. The rebuilt site's look should be checked by eye.

### GitHub CI

Draft pull request 16 (`claude/import-from-link` into `main`, stacked on pull requests 15 and 14). Results read from GitHub's public Actions API, and for the failure from the job page while signed in, 6 Dec 2026:

| Commit | Run | Result |
| --- | --- | --- |
| `3ba1789` | 47665518301, CI (Linux), `ubuntu-24.04` | success |
| `3ba1789` | 47665518279, CI (Windows, reporting), `windows-2025` | **failure in the unit tests, 130/133.** Three `Importer` tests compared the result folder with the temp path as given (`C:\Users\RUNNER~1\...`), while Studio correctly returns the real long path (`C:\Users\runneradmin\...`). A test-only problem: the tests now use the real path. Platform, Phase 0, end-to-end and isolation steps passed in the same run. |
| `f0ae2f5` | 47666067962, CI (Linux), `ubuntu-24.04` | success. Both jobs, every step (15:18:12 to 15:21:22 UTC) |
| `f0ae2f5` | 47666067832, CI (Windows, reporting), `windows-2025` | success. Every suite (15:18:13 to 15:23:45 UTC) |

Windows support is still not claimed until the owner has run `WINDOWS-TESTING.md`.

## Desktop app window (D-029), branch `claude/desktop-app`

### Automated suites on the owner's Windows machine (5 Dec 2026)

Every command below was run on commit `ea40979`, in a fresh clone with `core.autocrlf=false` (the same setting the GitHub Windows workflow uses), with 0 uncommitted files. Run by the coding agent on the owner's computer.

| Item | Value |
| --- | --- |
| OS | Windows 11 Home 10.0.26300 (build 26300), 64-bit |
| Node | v22.23.5 |
| Test browser | Chrome for Testing 153.0.8010.12 via Playwright 1.63.0 (`chromium-1243`, headless) |
| Viewports | as in the existing suites; `launch.test.ts` uses 1280×800 |

| Command | Result |
| --- | --- |
| `npm run typecheck` | Pass |
| `npm run licences` | Pass (the same indirect exceptions as before, D-010) |
| `npm run build:ui` | Pass |
| `npm test` (unit) | **93 pass, 0 fail.** Includes 16 new tests in `desktop.test.ts`. |
| `npm run test:phase0` | **16 pass, 0 fail** |
| `npm run test:e2e` | **18 pass, 0 fail, 1 skipped.** Includes `launch.test.ts`: another website can't use the code; `/#launch=` signs in and the code leaves the URL; reuse shows the message. **Skipped on Windows:** "main.ts --app gives the browser a launch code, never the session key", because Windows can't run a script as a fake browser without a shell, and Studio never uses one. It runs on Linux CI. |
| `npm run test:isolation` | **4 pass, 0 fail** |
| `npm run test:platform` | **6 pass, 0 fail** |

**Failures on the way, recorded:**
- **Commit `279082f`:** Phase 0 T16 failed, as it should. Its static check lists every source file that starts processes, and the new `desktop.ts` (which starts the browser) wasn't on the list.
- **Commit `c5fda12`:** T16 now lists `desktop.ts` on purpose, and also checks it has exactly one `spawn` with `shell: false` and no `exec`. That run failed T16 again, because the new check mistook a `RegExp.exec()` for a process call.
- **Commit `ea40979`:** fixed; every suite passes.

**Line endings on this machine (finding, not caused by this change):** the owner's normal clone has `core.autocrlf=true`, so git writes the fixture files with CRLF line endings. In that clone, 12 existing unit tests fail, and they fail the same way on untouched `main` (`20da086`: 65 pass, 12 fail). The tests compare output against LF text. GitHub's Windows workflow sets `core.autocrlf false` before checkout, so CI doesn't see this. `WINDOWS-TESTING.md` doesn't mention it yet, so an owner following it in a default Git for Windows setup will hit these 12 failures. Not fixed here; it needs its own change.

### Owner-machine evidence: desktop shortcut (first real Windows run of the desktop app)

Same machine and Node. Installed browsers: Google Chrome 158.0.8127.108 (`C:\Program Files\Google\Chrome\Application`) and Microsoft Edge (`C:\Program Files (x86)\Microsoft\Edge\Application`).

| Step | Result |
| --- | --- |
| `npm ci --ignore-scripts` | Pass |
| `npm run build:ui` | Pass |
| `npm ci --ignore-scripts --prefix fixtures/astro-basic` | Pass |
| `npm run desktop-shortcut` | Wrote `C:\Users\<owner>\Desktop\Website Studio.cmd`. The registry's User Shell Folders gave `%USERPROFILE%\Desktop` (OneDrive is installed but doesn't hold the Desktop on this machine). The file has CRLF line endings, runs `C:\Program Files\nodejs\node.exe` on `src\service\main.ts --app`, and holds no key or code. |
| Opening the shortcut the way a double-click does (Explorer opening the `.cmd`) | **Worked.** A terminal window titled "Website Studio" opened, and Studio answered on `http://127.0.0.1:4317/` (HTTP 200). A Chrome window titled "Website Studio" opened, and `security.jsonl` recorded `launch-code-accepted` at 19:33:11 UTC: the window swapped the code for the session key, so it was signed in. |
| Launch code left on a command line? | No. Chrome was already running, so the launcher process handed the address to the running Chrome and exited. Straight afterwards, no `chrome.exe` process had `--app=` on its command line. |
| Seen on screen (later, 21:47 UTC, with screen access) | The Studio window from the 19:33 launch showed the full Studio interface with the "Add an Astro project" box, signed in, not the launch-failed message. The Desktop icons are hidden on this machine, so `Website Studio.cmd` was double-clicked in File Explorer's Desktop folder. That started Studio again: the terminal printed "Opened Studio in its own window (C:\Program Files\Google\Chrome\Application\chrome.exe)", and `security.jsonl` recorded `launch-code-accepted` at 21:47:18 UTC. The new window's contents weren't captured: Chrome is view-only for screen control, so the terminal and another Chrome window couldn't be moved off it. |
| Fresh start, seen on screen (21:51 UTC) | Studio was stopped, then started again from `Website Studio.cmd` (Explorer opening it, as a double-click does). `security.jsonl` recorded `launch-code-accepted` at 21:51:46 UTC. A screenshot straight afterwards showed the new "Website Studio" app window in front, with the full Studio interface and the "Add an Astro project" box: **signed in, no launch-failed message.** |

Windows support is still **not verified**. That needs the owner to run `docs/WINDOWS-TESTING.md` in full.

### GitHub runs

Both workflows ran on pull request 9 at commit `2220df3` (the code is the same as `ea40979`; `2220df3` only adds results to this file). Counts are from each run's job summary. Each step passes the suite's own exit status through (`.github/scripts/run-suite.sh`), and no step uses `continue-on-error`.

| Suite | CI (Linux), run 47570154597 | CI (Windows, reporting), run 47570154838 |
| --- | --- | --- |
| Typecheck | Pass | Pass |
| Licence check | Pass | Pass |
| UI build | Pass | Pass |
| Unit tests | 93 pass, 0 fail | 93 pass, 0 fail |
| Phase 0 acceptance | 16 pass, 0 fail | 16 pass, 0 fail |
| End-to-end | 19 pass, 0 fail, 0 skipped | 18 pass, 0 fail, 1 skipped |
| Isolation | 4 pass, 0 fail | 4 pass, 0 fail |
| Platform | 6 pass, 0 fail | 6 pass, 0 fail |
| Overall | Success (2 min 42 s) | Success (4 min 4 s) |

The Linux end-to-end run includes the fake-browser test. There, `main.ts --app` with `WS_BROWSER` received a launch code and never the session key. That test is the one skipped on Windows, for the reason given in the test.

## Combined branch: desktop app window and opening a site from a link (6 Dec 2026)

Branch `claude/studio-combined`: `claude/import-from-link` (f5ff378) with `claude/desktop-app` (14793f8) merged in, merge commit `05acca0`. Nothing merged into `main`.

Full chain run on `05acca0` in a fresh clone with LF line endings (`git clone --no-local -c core.autocrlf=false`, then `npm ci --ignore-scripts` in the repository and in `fixtures/astro-basic`), on the owner's Windows 11 Home machine, Node 22.23.5, npm 10.9.9, Playwright 1.63.0 (Chromium), default test viewports:

| Command | Result |
| --- | --- |
| `npm run typecheck` | passed |
| `npm run licences` | passed |
| `npm run build:ui` | passed |
| `npm test` | 149 of 149 passed |
| `npm run test:phase0` | 16 of 16 passed |
| `npm run test:e2e` | 25 passed, 1 skipped, 0 failed. The skip is the designed Windows skip in `tests/e2e/launch.test.ts` ("main.ts --app gives the browser a launch code"), which needs a script as a fake browser and so a shell. |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

NOT RUN: GitHub CI for this branch (no pull request opened for it). Windows support is still not claimed until the owner has run `WINDOWS-TESTING.md`.

## Agent access (D-033) and two agents at once (6 Dec 2026)

Branch `claude/agent-access` (on `claude/studio-combined`). Nothing merged into `main`.

### Full chain

Run on `52deadb` in a fresh clone with LF line endings (`git clone --no-local -c core.autocrlf=false`, `npm ci --ignore-scripts` in the repository and in `fixtures/astro-basic`), on the owner's Windows 11 Home machine, Node 22.23.5, npm 10.9.9, Playwright 1.63.0 (Chromium), default test viewports (e2e 1600x1000):

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | passed |
| `npm test` | 156 of 156 passed |
| `npm run test:phase0` | 16 of 16 passed |
| `npm run test:e2e` | 26 passed, 1 skipped (the designed Windows skip in `launch.test.ts`), 0 failed. Includes the new test where an agent with its own key edits a rebuilt copy and approves it. |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

Earlier runs on this branch: `99e9e69` failed one e2e test (the new agent test clicked an "Edit" button that is not needed, because Edit mode is the default; test fixed in `1cde544`, which then passed). `70b3a84` passed the full chain.

### Live run with two agents

On the owner's machine, Studio started from the Desktop launcher with `--app --agents` (`70b3a84`). Two AI agents (subagents of this session) were started at the same moment. Each read `agent-access.json`, opened Studio in its own tab of the browser built into the Claude app, pasted `https://github.com/rhyshume1997-alt/website-studio/tree/main/fixtures/astro-basic`, approved the copy, started its preview, made one text edit, reviewed the diff and approved it.

| Agent | Copy | Change | Studio's check |
| --- | --- | --- | --- |
| A | `StudioWork/website-studio-3` | `<h1>` text to "Welcome, from agent A" (`src/pages/index.astro:16`) | Verified in the browser after reload |
| B | `StudioWork/website-studio-2` | "Book a visit" link text to "Book a table (agent B)" (line 18) | Verified in the browser after reload |

Checked afterwards from the files: each copy has only its own change, neither copy has a git remote, and `security.jsonl` has one `agent-action` line for each agent's approval. The run found that both copies were listed as "astro-basic" in the project list; fixed in `52deadb` (the folder is added when names clash).

The live run used the built-in browser of the Claude app, not Chrome or Edge directly. Windows support is still not claimed until the owner has run `WINDOWS-TESTING.md`.

### External review and fixes (pull request 17)

Draft pull request 17 was reviewed by ChatGPT and Grok on 6 Dec 2026, each given the pull request and the changed files. ChatGPT asked for changes; Grok found no way for an agent out of StudioWork but listed the same gaps. Fixed in `df68396`:

- Agents may only use a fixed list of routes; everything else is 403 `agent_not_allowed` (security log, prompts, adapters, handoff, sandbox, linking a site).
- Only folders Studio made by importing (`import-copies.json`) count as copies; a folder placed in StudioWork by hand is refused.
- Agent imports clear git's credential helper, so only public repositories.
- An agent's emergency stop only stops copies.
- Agent POSTs are logged before (`agent-request`) and after (`agent-action` or `agent-request-failed`).

Still open, listed in D-033 and `SECURITY.md`: agents can start the dev server of code they imported (runs with the owner's permissions, no sandbox; owner decision needed), `.git` history in copies, the import's own network use, the preview's private-address check after connecting, and in-memory folder reservation.

Full chain on `df68396`, same clone method, machine and versions as above:

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | passed |
| `npm test` | 157 of 157 passed |
| `npm run test:phase0` | 16 of 16 passed |
| `npm run test:e2e` | 26 passed, 1 skipped (the designed Windows skip), 0 failed |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

GitHub runs on `c222a16`: CI (Linux) passed; CI (Windows, reporting) failed at Phase 0 acceptance, as does the latest Windows run on `main` (`20da086`), so it is not from this branch. The job log needs a GitHub sign-in and was not read.

### Second review and the owner's decision on running imported code

ChatGPT and Grok re-checked `df68396` on 6 Dec 2026. Grok: fixes correct and complete, no way round the route list or copy check; chose owner approval for running imported code. ChatGPT: "request changes, but substantially improved"; no way round the route list; chose a source list with owner approval for anything else, and listed: git could still pick up the owner's settings, copy records were paths only, imports were shared, agents could write security events, and tests were not behavioural. The owner chose both combined.

Fixed in `71d53d8` and `360fbf6`:

- An agent's copy runs only if its source is on the owner's list (Agents panel) or the owner allowed it; otherwise approving or starting it is refused with 403 `agent_needs_owner`. Rebuilt sites may run. Agents cannot plan or add components or packages.
- Agent clones run git with an empty home folder and no system or global settings. Tested with real git: a URL rewrite in the home folder's `.gitconfig` applies to the owner's clone and not to the agent's.
- Copies are recorded with the folder's identity; a folder replaced at the same path is refused. The owner's own imports stay owner-only unless shared.
- Agents only see and finish their own imports. Events from an agent's page are logged as `agent-ui`.
- Agent POSTs are logged as soon as the key is checked, before CSRF and body, with one request number. Tested with a wrong CSRF token.
- The emergency stop test now has an owner dev server running and checks it keeps running.
- New e2e test: an agent copies a repository not on the owner's list, approving is refused, the owner clicks "Allow its code to run" in the Agents panel, then the agent approves, starts the preview, edits the heading and approves it (verified after reload); a site the agent rebuilds is recorded as allowed; the owner's imports stay owner-only.

Full chain on `360fbf6`, same clone method, machine and versions as above:

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | passed |
| `npm test` | 159 of 159 passed |
| `npm run test:phase0` | 16 of 16 passed (T16's check of the git spawn line now expects `gitEnv(isolated)`) |
| `npm run test:e2e` | 26 passed, 1 skipped (the designed Windows skip), 0 failed |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

NOT RUN: a live run of the Agents panel with real agents on the owner's Studio (covered by the e2e test only).

### Third review

ChatGPT and Grok re-checked `71d53d8` and `360fbf6` on 6 Dec 2026. Grok: the combined gate is correctly implemented, with no remaining path for an agent to approve or start a source the owner has not allowed; open items are the `.git` history, the import's network use, the shared key and in-memory reservation. ChatGPT: "much closer to approval", and would approve as an experimental local editor for trusted sources once two P1s were fixed: packages were installed before the owner allowed a copy, and rebuilt sites were trusted without adversarial tests. Its P2s: withdrawing did not stop running previews, and folder identity does not prove the files are unchanged.

Fixed in `b1b8e15`, `bb79945` (and the e2e log check in between):

- A waiting copy gets no packages; the owner's Allow installs them (scripts never run), then agents may run it. Tested in the unit tests and in the e2e test (no `node_modules` before, installed after).
- `rebuiltCodeProblems` checks every generated file; a rebuilt site only runs without asking if it finds nothing. Tested with a hostile live page (quotes, braces, `</script>`, line separators, a fake frontmatter in the text) that the generator escapes, and with hand-made bad output (frontmatter code, an import outside the site, a script, a component, `set:html` and `client:load`, an extra dependency, a config with a plugin, `vite.config.mjs`, a `.ts` endpoint), each caught. An agent's rebuild with a raw expression is recorded as waiting.
- Withdrawing a copy stops its preview; removing a source puts its copies back to waiting and stops them (tested with stand-in dev servers).

Full chain on `bb79945`, same clone method, machine and versions as above:

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | passed |
| `npm test` | 160 of 160 passed |
| `npm run test:phase0` | 16 of 16 passed |
| `npm run test:e2e` | 26 passed, 1 skipped (the designed Windows skip), 0 failed |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

NOT RUN: a live run of the Agents panel with real agents on the owner's Studio (covered by the e2e test only).

### Fourth review

ChatGPT re-checked `bb79945` on 6 Dec 2026 and would approve as an experimental local editor for trusted projects, subject to a decision on rebuilt sites. The owner chose to keep rebuilt sites running without asking, checked with Astro's own parser as well. ChatGPT's two P2s: re-check the folder before installing a waiting copy's packages and before granting, and use one permission decision per import.

Fixed in `30b6d27`:

- `astroTreeProblems` parses every generated `.astro` file with `@astrojs/compiler-rs` and walks the tree, deny by default. Tested: the hostile live page gives no problems on pages, layout and components; 25 hand-made bad cases are each caught by the tree check alone (spreads, `<SCRIPT>`, JSON-LD with an expression or content, `<x.Evil />`, `define:vars`, fragments, non-string Site props, an expression attribute on Site, wrong imports, import attributes, top-level code, a line separator in the frontmatter comment, layout-only expressions in a page, an unreadable file).
- The run decision is made once per import, before packages are installed, and the copy is recorded with it; a source removed during the import leaves the copy waiting. A rebuild with problems gets no packages. Tested in `agents.test.ts`.
- Allowing a waiting copy checks the folder's identity and the install folder's real path before installing and again before granting. Tested by replacing the folder during the install: the copy stays waiting with an error.

Full chain on `30b6d27`, same clone method, machine and versions as above:

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | passed |
| `npm test` | 161 of 161 passed |
| `npm run test:phase0` | 16 of 16 passed |
| `npm run test:e2e` | 26 passed, 1 skipped (the designed Windows skip), 0 failed |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

NOT RUN: a live run of the Agents panel with real agents on the owner's Studio (covered by the e2e test only).

### Fifth review

ChatGPT and Grok re-checked `30b6d27` on 6 Dec 2026. Both: no P0 or P1; approved to merge as an experimental local editor used with agents. ChatGPT read the commit diff; neither re-ran the tests. Their remaining P2s, documented and not blocking: code still runs without a sandbox (runtime sandboxing is the next security milestone), checking a folder and then running it is not atomic, listed sources are not pinned to a version, a deferred install interrupted by Studio stopping is not recovered, secrets can remain in a copy's `.git` history, the import's git, npm and Chromium traffic runs outside the network guard, one shared agent key on disk while Studio runs, and the folder reservation is in memory only.

### After the fifth review

Two fixes from the start of the live run on the owner's Studio:

- An install the owner allowed, but that Studio stopped during, used to stay marked as installing. Now, when Studio starts, the copy keeps waiting with a note to allow it again, and `agent-copy-install-interrupted` is logged (`1f76584`, tested in `agents.test.ts`).
- The agent's link page said packages are installed, and a waiting copy only said "Not supported". Both now tell the agent the copy waits for the owner (`69cf78e`, checked in the e2e test).

Full chain on `69cf78e`, same clone method, machine and versions as above:

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | passed |
| `npm test` | 162 of 162 passed |
| `npm run test:phase0` | 16 of 16 passed |
| `npm run test:e2e` | 26 passed, 1 skipped (the designed Windows skip), 0 failed |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

### Live run of agent access on the owner's Studio

Run on 6 Dec 2026, 21:24 to 21:40, on the owner's machine (Windows 11, Node 22.23.5), with Studio at `1f76584` started from the main checkout with `--agents` on port 4317, its real data folder and the real `StudioWork` folder. Claude drove both sessions in the Claude app's browser pane (viewport 1024x768): the agent session from `agent-access.json`, and the owner's session. Neither key was shown: each was handed to the browser by a local page on 127.0.0.1. The source was the public, MIT-licensed `withastro/blog-tutorial-demo` (Astro 7.0.3), not on the owner's list.

1. Agent: pasted the link, **Check link**, **Copy and set up**. The copy was made in `StudioWork\blog-tutorial-demo` with no remote and no packages; step 5 said it waits for the owner, and checking it said Astro is not installed. Logged: `copy-recorded` with `agents: waiting` and `packagesWaiting: true`.
2. Owner: **Agents** showed "1 waiting". Claude's first attempt to click **Allow its code to run** for the owner was refused by Claude's own safety check, as it should be. The owner then told Claude in chat to do it; the click was made on the owner's instruction. Logged: `agent-copy-allowed`, then `agent-copy-installed` 10 seconds later. The panel showed "Agents can use and run it".
3. Agent: **Check again** found Astro 7.0.3 and one warning (the demo's RSS endpoint), ticked as reviewed, **Approve this folder and command**, **Start dev server** (running on 127.0.0.1:4321).
4. Agent: **Edit**, picked the `<h2>` in the Elements list, changed its text to "Edited by an agent in Website Studio", **Review diff** (one line in `src/pages/index.astro`), **Approve and write**. Studio's check after reload: "Verified: text expected "Edited by an agent in Website Studio", browser shows "Edited by an agent in Website Studio"". The file on disk has the new line; `git status` in the copy shows only that file changed.
5. Agent: **Stop dev server**.

Every agent step is in `security.jsonl` as `agent-request` and `agent-action` pairs (12 of each), including inspect, approve, `dev/start`, `propose`, `apply` and `verification`.

Found and fixed during the run:

- The owner's first Allow click went to the desktop Studio window that was open before Studio was restarted for this run. That window kept polling with its old key (15 `bad-token` events) and showed only generic errors. A window whose key stops working now shows a plain message to close it and open Studio again (`ui/src/api.ts`, tested in `tests/e2e/launch.test.ts`).
- The agent's link page and the "Not supported" message now say when a copy waits for the owner (`69cf78e`).

The copy `StudioWork\blog-tutorial-demo` is left in place for the owner to keep or delete.

Full chain on `619cac1` (with the restarted-window message and its e2e test), same clone method, machine and versions as above:

| Command | Result |
| --- | --- |
| `npm run typecheck`, `npm run licences`, `npm run build:ui` | passed |
| `npm test` | 162 of 162 passed |
| `npm run test:phase0` | 16 of 16 passed |
| `npm run test:e2e` | 27 passed, 1 skipped (the designed Windows skip), 0 failed |
| `npm run test:isolation` | 4 of 4 passed |
| `npm run test:platform` | 6 of 6 passed |

The live run above replaces the earlier NOT RUN notes for the Agents panel (each written when the run had not been done yet).

### Linux CI and folder identity

Linux CI (`CI (Linux)`, unit tests) failed from `eec93bc` to `a782a3e` and was not noticed until 6 Dec 2026: the test with a folder deleted and made again at the same path found the new folder treated as the original copy, because Linux (ext4) gives a new folder the file number of one just deleted. Windows does not reuse file numbers like this, so the local runs passed. Fixed in `34127ff`: a copy's identity is now device, file number and creation time; records with the older two-part identity still compare on device and file number (tested with such a record in `agents.test.ts`).

| Run | Result |
| --- | --- |
| GitHub Actions `CI (Linux)` on `34127ff` | passed (first green Linux run since `7756115`) |
| GitHub Actions `CI (Windows, reporting)` on `34127ff` | passed |
| Full chain on `34127ff`, same clone method, machine and versions as above | typecheck, licences and UI build passed; unit 162 of 162; Phase 0 16 of 16; e2e 27 passed, 1 skipped (the designed Windows skip); isolation 4 of 4; platform 6 of 6 |

### Library (D-034)

Branch `claude/library`. Same clone method as above (a clean LF clone of the branch), Windows 11, Node 22.23.5, Playwright 1.63.0, Chromium, viewport 1440 by 900. 7 Dec 2026.

| Run | Result |
| --- | --- |
| `node --test tests/unit/library.test.ts` on `2d0d309` | 8 of 8 passed |
| `npm test` on `2d0d309` | 170 of 170 passed |
| `node --test tests/e2e/ui.test.ts` on `2d0d309` | 11 of 11 passed, including the new library test (save a colour and a heading style from the page, ask for one like it, the answer goes through the reviewed drop-in, is found in the preview and is reverted byte for byte; a colour used on the selected element is an ordinary pending edit) |
| Full chain on `59ca937` | typecheck, licences and UI build passed; unit 170 of 170; Phase 0 15 of 16 (T15 failed once with "fetch failed" on its first call, just after T14's site build; `npm run test:phase0` again on the same commit: 16 of 16) |
| `npm run test:e2e` on `59ca937` | 27 passed, 1 skipped (the designed Windows skip), 1 failed: the agent import test timed out clicking **Allow its code to run** |
| `tests/e2e/import.test.ts` on `26cd44a` (before the library, for comparison) | the same agent test failed in the same place |

Cause found: the import tests' stand-in for a package install copied the sample site's `node_modules` (10,372 files) with a blocking copy, which froze the test process, browser driver included. That copy took 41 seconds on 7 Dec (the click waits 30). Fixed in `64cc656` (test only): the copy runs in the background, and the waits for an import and for an allowed copy are longer.

| Run | Result |
| --- | --- |
| `npm run test:e2e && npm run test:isolation && npm run test:platform` on `64cc656` | NOT a valid result: the computer was busy with other projects at the time (CPU 74 to 91%, other installs, a type-check and file syncing), and 11 e2e tests timed out, including every browser confirmation test, whose preview server did not start within 60 seconds. Isolation and platform did not run because the chain stops at the first failure. To be rerun on a quiet machine. |
| GitHub Actions on the pushed branch | see the pull request |

## Line endings on Windows (`.gitattributes`), code commit `c8c66ea`

**The problem.** Git for Windows checks text files out with Windows line endings (CRLF) by default (`core.autocrlf=true`). The fixtures then came out as CRLF and 12 unit tests failed. This happened on `main` (`20da086`: 65 pass, 12 fail) as well as on later branches. The tests' expected patterns are written for Unix line endings (LF). Studio itself was right: it wrote the new CSS rule with the file's own CRLF endings. The GitHub Windows workflow hid the problem by turning `core.autocrlf` off.

**The fix.**
- `.gitattributes` with `* text=auto eol=lf`, so every text file checks out as LF on every machine. Images and fonts are marked binary.
- Every file in the repository was already stored as LF, so no file content changed.
- Studio's handling of CRLF client files is still tested on purpose, with CRLF copies made at run time (`tests/unit/core.test.ts`, `tests/platform/platform.test.ts`).
- The Windows workflow now uses `core.autocrlf=true`, Git for Windows' default, so GitHub proves the fix. The Linux workflow keeps Git's default there (no conversion).
- `WINDOWS-TESTING.md` explains the check: `git ls-files --eol | Select-String "w/crlf"` should print nothing.

**Run on the owner's Windows 11 machine.** Windows 11 Home 10.0.26300, Node 22.23.5, Playwright 1.63.0 (Chrome for Testing 153). Fresh local clone of `c8c66ea` with `core.autocrlf=true`. `git ls-files --eol` showed 154 files `w/lf`, 12 binary and 0 `w/crlf`. Packages were copied from the main checkout (same lockfiles) instead of downloaded.

| Command | Before (`main`, autocrlf=true) | After (`c8c66ea`, autocrlf=true) |
| --- | --- | --- |
| `npm run typecheck` | not re-run | Pass |
| `npm run licences` | not re-run | Pass |
| `npm run build:ui` | not re-run | Pass |
| `npm test` | 65 pass, **12 fail** | 77 pass, 0 fail |
| `npm run test:phase0` | not re-run | 16 pass, 0 fail |
| `npm run test:e2e` | not re-run | 15 pass, 0 fail |
| `npm run test:isolation` | not re-run | 4 pass, 0 fail |
| `npm run test:platform` | not re-run | 6 pass, 0 fail |

The 12 failures before the fix were tests 29, 31 to 34, 36 to 38, 64 to 66 and 68 (matching, revert and tidy-CSS tests). Every one compared output against an LF pattern.

The first run of the four browser suites in that clone failed at once with `EPERM ... symlink`. That was my set-up: I had linked the fixture's packages to the main checkout instead of copying them. With a real copy, they passed as above. With `core.autocrlf=false`, nothing changes for checkout, because the repository is already LF. That setting is covered by the GitHub Linux run.

**GitHub runs** on pull request 10, commit `f8d91aa`. The Windows run now uses `core.autocrlf=true`. Counts are from each run's job summary.

| Suite | CI (Linux), run 47572153312 | CI (Windows, reporting), run 47572153301 |
| --- | --- | --- |
| Typecheck, licences, UI build | Pass | Pass |
| Unit tests | 77 pass, 0 fail | 77 pass, 0 fail |
| Phase 0 acceptance | 16 pass, 0 fail | 16 pass, 0 fail |
| End-to-end | 15 pass, 0 fail | 15 pass, 0 fail |
| Isolation | 4 pass, 0 fail | 4 pass, 0 fail |
| Platform | 6 pass, 0 fail | 6 pass, 0 fail |
| Overall | Success (2 min 35 s) | Success (3 min 37 s) |

## Windows verification reliability (Step 3, D-028)

**Investigation** (PR #6, temporary measurement-only test, removed before review). Real GitHub runs, Linux and Windows, measured after each save through Studio:
- when the page HTML had the new value;
- when the component's style module had it;
- when a real browser showed it;
- the dev server's raw file-watcher events.

| Windows run | Finding |
| --- | --- |
| before the fix | e2e "loop copies" reported Mismatch in 3 of 11 complete Windows runs (`481758e`, `ac1b89c`, `2f19832`) |
| investigation, `89864f6` | first save after start: HTML new after 228 ms, browser never (20 s) |
| investigation, `b248fec` | same: HTML new after 225 ms; style module stale for 20 s (HTTP 304); browser never |
| investigation, `93b3dd4` | no stale save; the watcher reported a plain `change` for every save |
| investigation, `2f19832` | a stale save while the watcher reported a normal `change`, which rules out the event type. The e2e "loop copies" failed in the same run |
| investigation, `50c60e0` | 2 stale saves, each detected at 3 s; the sync dropped 3 cached modules and the fresh CSS arrived 2–3 ms later |

Linux: no stale save in about 120 measured on GitHub.

**Regression tests** (`tests/e2e/verify.test.ts`, real browser; `tests/unit/dev-sync.test.ts`):

| Requirement | Test |
| --- | --- |
| A deliberately delayed dev server update | e2e "delayed preview update": the old style module is served for 3 s after the save. Studio waits, syncs, and verifies after at least 3 s |
| Successful verification once the updated preview is available | same test: verified, with the wait recorded in the change log |
| A genuine incorrect rendered value | e2e "genuine wrong value": the preview has the saved change but a stronger rule renders another colour. Reported as **mismatch**, with the preview shown ready |
| An update that never arrives | e2e "update never arrives": Studio reports **not verified** after the 15 s bound, not a mismatch. The save is kept |
| The selected looped button | the delayed test edits the second chip (`chip chip--alt`). The clicked copy shows the saved colour and the other copy is unchanged |
| No changes to source during verification | each of the three e2e tests polls the file every 25 ms: exactly one content change (the save) |
| Sync endpoint safety | unit: needs the secret (missing, wrong or short tokens refused), refuses paths outside the project and absolute paths, invalidates in every environment, changes no file |
| Verification outcomes | unit: `verified`, `mismatch` and `not-ready` are recorded and must agree with `ok` |
| Linux behaviour intact | all suites on Linux CI |

**Local run** (Linux, this branch before review):
- typecheck and licences pass;
- unit 80, Phase 0 16, e2e 18 (`ui` 6, `confirm` 9, `verify` 3), isolation 4, platform 6;
- 0 failures.

**Five consecutive Windows runs, first candidate `6b37cde`** (GitHub run 46611709274, attempts 1–5; Linux run 46611709285 passed every suite):

| Attempt | Result | Details |
| --- | --- | --- |
| 1 | pass | typecheck, licences, UI build; unit 80, platform 6, Phase 0 16, e2e 18, isolation 4 |
| 2 | pass | same |
| 3 | pass | same |
| 4 | **fail** | e2e 16/18. "Vertical slice" read the temporary preview straight after pressing Enter on its second edit, before Studio had applied it. Since D-024, each edit waits for Studio's impact check and the browser's confirmation, and the Windows runner was slower. The colour had applied; the padding not yet. "Impact is shown before approval" then failed because that unfinished edit was still pending. Both are timing faults in the older `ui.test.ts`, before any save; the new verification passed. |
| 5 | pass | same as 1 |

**Fix (test only):** `ui.test.ts` now waits for the Diff tab's pending count after each edit, here and in two similar places (one used a fixed 500 ms wait). Studio's behaviour is unchanged. Because the test changed, the five-run series is repeated on the new candidate.

## Combined candidate (Stage 1), branch `claude/integrated-candidate`, 10 Dec 2026

One branch combining the stack (#12 to #18, `claude/library`) with #5, #6, #7/#8, #10, #11 and the prompt library (`ag/p2-2-variables-context`). Merge notes are in PR #19.

**Fixes found by testing the combination**
- **Readiness check (D-028) ran before the page's load event.** In dev, Astro inlines each stylesheet and then replaces it from a module script. The readiness check could pass on the inline copy, and the value check (which waits for load) then saw the replaced one. The e2e "update never arrives" test reported a mismatch where it should report "not verified". Fixed in `3a80bf4`: readiness uses the same load-event wait. No bound or check was relaxed.
- **C3 e2e selector.** `/^Edit/` also matched the prompt library's new "Editor" button. The test now uses the exact name "Edit E". Test change only.
- **T16 (Phase 0)** caught that the new build-info file runs git. It is now on the reviewed list, pinned to one `spawnSync`, no shell, `rev-parse` and `status` only (`3ff8283`).

**Local run.** Linux, Node v22.23.5, Playwright 1.63.0 with Chromium, e2e viewport as each test sets. Commands as in CLAUDE.md.

| Check | `3f3f61e` (before fixes) | `3a80bf4` | `3ff8283` |
| --- | --- | --- | --- |
| typecheck, licences, build:ui | pass | pass | not rerun (test and doc change only) |
| unit | 192/192 | 194/194 | not rerun |
| Phase 0 | 16/16 | 15/16 (T16) | 16/16 |
| e2e | 31/34 | 34/34 | not rerun |
| isolation | 4/4 | 4/4 | not rerun |
| platform | 6/6 | 6/6 | not rerun |

A run from a git worktree whose `node_modules` was a symlink into another checkout gave 7 extra e2e failures: Vite refused to serve files outside the project with 403. That run is not counted. It came from the setup, not from Studio.

**GitHub Actions (PR #19)**

| Commit | Linux typecheck/unit | Linux browser suites | Windows (reporting) |
| --- | --- | --- | --- |
| `3f3f61e` | pass | fail: e2e 29, 30, 34 | fail: e2e 29, 30, 32, 34 |
| `3a80bf4` | pass | Phase 0 T16 only; e2e 34/34 | cancelled by the next push |
| `3ff8283` | pass | cancelled by the next push (docs only) | cancelled by the next push |
| `7f933fe` (same code as `3ff8283`) | pass: unit 194/194 | pass: Phase 0 16/16, e2e 34/34, isolation 4/4, platform 6/6 | **pass**: unit 194/194, platform 6/6, Phase 0 16/16, e2e 33/34 with 1 skipped (the fake-browser launch test is not run on Windows), isolation 4/4 |

Windows e2e "loop copies" and "delayed preview update", which failed on several earlier PR heads, both passed on `7f933fe`. One run is not proof of reliability. Step 3 asked for five Windows runs; four more are needed.

**Walkthrough** (`test-artifacts/tour/tour2.ts`, git-ignored). Commit `3ff8283`, Linux, Chromium, 1600×1000 plus 390 px, a disposable copy of the synthetic fixture.
- Launch code sign-in, add project, start dev server.
- Card restyle: background and 20 px radius, review diff, approve. Verified after reload (both values).
- SoftButton insertion: review, approve, found in the preview.
- Design library, Markdown prompt import (inert), 390 px view, change log.
- `astro build` of the edited copy: exit 0, 3 pages.
- Video and 12 screenshots sent to the owner.

**NOT RUN**
- Windows desktop launch on the owner's PC: needs Remote Control cloud access for that computer, or a local session.
- Windows desktop shortcut verified to open this checkout: same reason.
- macOS: no machine available.

**Windows repeat runs and the T15 "fetch failed" fix (10 Dec 2026)**
- Windows run 2 (`8a911b3`): Phase 0 15/16. T15 failed with "fetch failed" on its first request. Everything else passed, e2e 33/34 included. The same failure was seen once before on Linux (`59ca937`, above).
- **Cause (probable):** Phase 0 runs Studio in the test process. T2 and T14 built the site with `spawnSync`, which froze that process, Studio's server included. The next request could then land on a kept-alive connection the server was closing at that moment.
- **Fix (test harness only, owner approved):** the build helper now uses a non-blocking `spawn` with the same arguments, environment and 180 s limit. No assertion changed, and no retry was added.
- Local Linux, Node v22.23.5, `npm run test:phase0` twice: 16/16 both times. T2 builds exit 0 (9 files); T14 build exit 0 and fixture tests 2/2.
- Windows repeat runs on `50d4477`, GitHub `windows-latest`, Node 22.23.5, workflow run 48650845575, five attempts (unit / platform / Phase 0 / e2e / isolation):

| Run | Result |
| --- | --- |
| 1 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 2 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 3 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 4 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 5 | **fail**: 194 / 6 / 16 / e2e 32 with 1 failure / 4 |

  T15 passed in all five, so the Phase 0 fix holds there. Run 5's failure was e2e 30, the library test (D-034): right after reverting the dropped-in component, the test clicked the button in the preview and the inspector never showed it (30 s timeout). The revert makes the preview reload; a click that lands mid-reload is lost.
- **Fix (test harness only):** that step now uses a helper that clicks again if the inspector has not shown the element within 6 s (at most 5 tries). A person would do the same. No assertion changed. Studio itself needs no change: the click is lost by the browser during the reload, before Studio sees it.
  - Local Linux, Node v22.23.5, Playwright 1.63.0 Chromium, 1600×1000, `npm run typecheck && npm run build:ui && npm run test:e2e` on this commit: pass, e2e 34/34.
  - GitHub Linux on `b5ea39b`: pass.
  - Windows repeat runs on `b5ea39b`, workflow run 48659585736, five attempts (unit / platform / Phase 0 / e2e / isolation):

| Run | Result |
| --- | --- |
| 1 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 2 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 3 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 4 | **fail**: 194 / 6 / 16 / e2e 32 with 1 failure / 4 |
| 5 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |

  The library test (fixed above) passed all five times. Run 4's failure was a different test with the same cause: e2e 13 in `import.test.ts`, where an agent clicks the heading right after its dev server first starts. The inspector never showed `<h1>` (30 s timeout). On a first start the dev server can reload the page once while it prepares packages, and a click that lands mid-reload is lost.
- **Fix (test harness only, this commit):** that click also tries again, up to 5 times, waiting 6 s each time. No assertion changed. Local Linux, same versions: typecheck pass, `tests/e2e/import.test.ts` 4/4.
- **Noted:** two lost clicks in ten Windows runs, both right after the preview reloads. Other tests click and wait the same way; only the two that failed were changed. If it happens again, the better fix is in Studio: show that the preview is reloading, and hold the click until it is ready.
- Windows repeat runs on `48b861d` (the commit with both fixes), workflow run 48666366027, five attempts (unit / platform / Phase 0 / e2e / isolation):

| Run | Result |
| --- | --- |
| 1 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 2 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 3 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 4 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |
| 5 | pass: 194 / 6 / 16 / 33 (1 skipped) / 4 |

  All five passed. This is GitHub's Windows runner, not the owner's PC: Windows support is still not verified until the owner has run `docs/WINDOWS-TESTING.md` (D10).

## Library Stage 2a (D-035), branch `claude/stage2a-library`, 10 Dec 2026

Linux, Node v22.23.5, Playwright 1.63.0 Chromium, 1600×1000 @2x and 390×844.

| Check | Result |
| --- | --- |
| `tests/unit/library-stage2a.test.ts` | 6/6: categories and defaults, tags, details and secrets, format 1 → 2 migration (no rewrite on read, hashes intact, newer format refused), variants (checks, duplicates, removal, owner-only log), search |
| `tests/e2e/ui.test.ts` "library (Stage 2a)" | pass, in the real interface: search (one word, every word, no match), Edit details (category, tags, source) saved to format 2, refused tag with message and no change, category filter (Buttons, Typography, No category), search by source, favourites with search, variant saved through the API and refused for an unsafe value, History shows it, 390 px (no sideways scroll, one column, cards fit), Prompts button opens the prompt library |
| Screenshots | `13-library-desktop.png`, `13-library-390.png` in the run folder |

Full chain on commit `4e71a58` (`npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`), Linux, same versions:

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass |
| unit | 200/200 |
| Phase 0 | 16/16 |
| e2e | 35/35 |
| isolation | 4/4 |
| platform | 6/6 |

GitHub CI: NOT RUN for this branch. CI runs only on pull requests to `main`, and this PR is based on `claude/integrated-candidate`. Windows: NOT RUN for the same reason.

Found by the test and fixed: History and Requests did not show changes made while the Library window was open. They now reload when opened.

## Workshop Stage 3a (D-036), branch `claude/stage3a-workshop`, 10 Dec 2026

Linux, Node v22.23.5, Playwright 1.63.0 Chromium, 1600×1000 @2x and 390×844.

| Check | Result |
| --- | --- |
| `tests/unit/studio-piece.test.ts` | 7/7: starters valid and original, unused parameters refused, parameter and value checks for every type, markup and CSS refusals, preview page (CSP first, no scripts, no `href`, values checked again), starters added once, variants limited to declared, valid values |
| `tests/e2e/ui.test.ts` "workshop (Stage 3a)" | pass, in the real interface (details below) |
| Screenshots | `14-workshop-desktop.png`, `14-workshop-390.png` in the run folder |

What the e2e test covers:
- Starters are added once, with sandboxed, script-free thumbnails.
- **For every control on all four starters** (60 controls: 17, 18, 16 and 9), changing it changes the preview's computed style at rest, hovered, pressed or with keyboard focus. Animations are paused at 700 ms and transitions finished first, and the check is shown to be repeatable.
  - **Correction (11 Dec 2026):** this check also counted custom properties, which every element inherits, so it could not fail. It now leaves them out; see "Workshop control check corrected" below.
- The preview never navigates.
- Sliders and colour pickers drive the same values as the boxes.
- The phone preview is exactly 390 px wide inside.
- An invalid value is marked, cannot be saved, and the preview keeps the last valid value.
- Variants:
  - saving one stores only the changed values;
  - reset, then load;
  - still there after the Library window reopens;
  - removing one is logged in History.
- At 390 px the workshop window does not scroll sideways.
- The project's files are byte-for-byte unchanged.

Found by the test and fixed:
1. Links in a preview navigated it away. A srcdoc page resolves `#...` against Studio's address, and Studio's CSP (`base-uri 'none'`) rules out `<base>`. Previews now drop `href`.
2. The "390 px" preview was 388 px inside.
3. The workshop window scrolled sideways by 28 px at 390 px.
4. A test-only race: reading a value while the preview was being rebuilt.

Noticed, not changed: Studio's main editor is wider than 390 px on a phone screen. That was already true before Stage 3a. The Library and workshop windows are measured on their own.

Full chain on commit `3ebeeeb` (`npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`), Linux, same versions:

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass |
| unit | 207/207 |
| Phase 0 | 16/16 |
| e2e | 36/36 |
| isolation | 4/4 |
| platform | 6/6 |

GitHub CI and Windows: NOT RUN for this branch. CI runs only on pull requests to `main`.

## Add a Studio piece to a page, Stage 3b (D-037), branch `claude/stage3b-insert`, 10 Dec 2026

Linux, Node v22.23.5, Playwright 1.63.0 Chromium, 1600×1000 @2x and 390×844.

| Check | Result |
| --- | --- |
| `tests/unit/piece-insert.test.ts` | 3/3: component names, outer class and the generated file (provenance comment, markup, values on the outer class, piece CSS, no script); the check-after-reload ID points at the piece's outer element in the new file; refusals (bad values, `{` or `}` in markup, bad position, an existing `SoftCard.astro` with different content); apply then revert through the InsertionStore, byte-for-byte, and an identical existing file is reused |
| `tests/unit/insert.test.ts` | 20/20 unchanged after `placeUsage()` was split out of `planInsert()` |
| `tests/e2e/ui.test.ts` "add a Studio piece (Stage 3b)" | pass, in the real interface (details below) |
| Screenshots | `15-piece-added-desktop.png`, `15-piece-added-390.png` in the run folder |

What the e2e test covers, twice (changed values, then a saved variant):
- Select an element in the preview, open Soft card in the workshop, press **Add to my page**, choose Below, then Check.
- Nothing is written before approval: the page and `src/components/` are unchanged.
- The review lists `src/components/SoftCard.astro`.
- After approval Studio reports "SoftCard was added and Studio found it in the preview".
- The real page shows the chosen value: border radius 30px, or the variant's background `rgb(253, 230, 138)`.
- The new file has the provenance comment, the values, and no script or Studio attributes. The page imports it.
- **Revert** puts the page back byte-for-byte and removes the component file.

Repeat runs of `tests/e2e/ui.test.ts` on this branch: 5 of 6 passed (14/14 each). The failing run failed at the start of the new test: a Vite error overlay was already covering the preview, so the first click could not land. Its message was not captured. The test now fails with the overlay's message if one appears. The four runs since passed. A further run was cut short by a full disk (old test copies, since deleted) and is not counted.

Full chain on commit `b37c505` (`npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`), Linux, same versions:

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass |
| unit | 210/210 |
| Phase 0 | 16/16 |
| e2e | 37/37 |
| isolation | 4/4 |
| platform | 6/6 |

GitHub CI: NOT RUN for this branch, because CI runs only on pull requests to `main`. Windows: NOT RUN for this branch.

## Use a Studio piece's look, Stage 3b part 2 (D-037), branch `claude/stage3b-apply-look`, 10 Dec 2026

Linux, Node v22.23.5, Playwright 1.63.0 Chromium, 1600×1000 @2x.

| Check | Result |
| --- | --- |
| `tests/unit/studio-piece.test.ts` "use its look" | pass: the outer element's styles with values filled in, only the inspector's properties; borders, shadows, motion, hover and press, inner parts and layout listed as not used; bad and unknown values refused; `@media` left out; a `background: none` is not turned into a colour |
| `tests/e2e/ui.test.ts` "use a Studio piece's look (Stage 3b)" | pass, in the real interface |
| Screenshot | `16-piece-look.png` in the run folder |

What the e2e test covers:
- Select the page's button, open Pill button in the workshop, set the corner radius to 6px, and press **Use its look on the selected element**.
- The workshop reports what was used: padding, border-radius, background-color, color, font-weight and font-size.
- It also lists what was not used: border, box-shadow, hover and press effects, and the rest.
- The six edits appear in the Diff tab as ordinary pending edits, each with its destination and impact. For example, background colour and text colour go to the global design tokens, token first.
- The preview shows the 6px radius and the piece's text colour.
- Nothing is written to the project; **Discard all** leaves the files unchanged.

Full chain on commit `f7805e8` (`npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`), Linux, same versions:

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass |
| unit | 211/211 |
| Phase 0 | 16/16 |
| e2e | 38/38 |
| isolation | 4/4 |
| platform | 6/6 |

GitHub CI and Windows: NOT RUN for this branch, because CI runs only on pull requests to `main`.

## Workshop control check corrected, branch `claude/stage3a-workshop`, 11 Dec 2026

**What was wrong.** The workshop e2e test's "every control changes the preview" check compared every computed property of every element. Chrome lists custom properties (`--name`) among them, and every element inherits them. So changing any control always changed the snapshot, and the check could not fail. Claimed as proven in D-036, PR #21 and the owner's updates 10 and 11; it was not.

**Fix.**
- The snapshot leaves custom properties out, so only painted properties count.
- A control whose first value changes nothing is tried at the other end of its numeric range. The value used is recorded.
- Every failure is collected and reported together.

**Run.** Command `node --test --test-timeout=300000 --test-concurrency=1 tests/e2e/ui.test.ts`. Code `887b480` plus this test change, Linux, Node 22.23.5, Playwright 1.63.0 Chromium, viewport 1600 × 1000.

| Check | Result |
| --- | --- |
| `tests/e2e/ui.test.ts` | 13/13 pass |
| Controls proven | 60 of 60 on the four starters |
| Proven only at the other end | Simple nav bar "Maximum width": nothing changes at 1440 px (wider than the preview frame); the layout changes at 320 px |

No piece needed changing.

## Stage 2b, saving a page's component to the library, branch `claude/stage2b-collection`, 11 Dec 2026

**Full chain on commit `f9a2cd9`.**
- Linux, Node 22.23.5, Playwright 1.63.0 Chromium. UI e2e viewport 1600 × 1000.
- Command: `npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`.
- It ran in two parts because a container restart stopped the first run part-way through its e2e.
  - **First run:** typecheck to Phase 0.
  - **Second run:** `build:ui`, then e2e, isolation and platform, all on the same commit.
- Evidence: `test-artifacts/e2e-2026-12-11T00-24-35-496Z` (git-ignored).

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass. Licences: only the indirect exceptions already listed in DECISIONS (`lightningcss*` MPL-2.0, `tslib` 0BSD; in the fixture, `@img/sharp-*` LGPL-3.0-or-later). Corrected on 11 December 2026: this row first said `tslib` was the only one |
| unit | 211/211 |
| Phase 0 | 16/16 |
| e2e | 38/38 |
| isolation | 4/4 |
| platform | 6/6 |

**Workshop control check, with the corrected test (custom properties left out, other end of the range tried):**
- 395 of 395 controls on 30 pieces change the preview.
- Nine width and maximum-width controls change nothing at their top value, which is wider than the preview frame. They work at their bottom value. See D-038.

**Earlier run on `ce95f00`:**
- e2e 36/38. Two Stage 3b tests failed because the dev server's error overlay stayed over the preview after a revert.
- Cause: the revert deleted the component before taking it out of the page.
- Fixed in `f9a2cd9`, where the page changes first.

GitHub CI and Windows: NOT RUN for this branch, because CI runs only on pull requests to `main`.

## Stage 3c, shader pieces, branch `claude/stage3c-shaders`, 11 Dec 2026

Linux, Node 22.23.5, Playwright 1.63.0 (Chromium 158.0.8127.36). UI e2e viewport 1600 × 1000 at scale 2.

**Full chain on `2fb009a`** (`npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform`).

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass. Licences: only the indirect exceptions already listed in DECISIONS (`lightningcss*` MPL-2.0, `tslib` 0BSD; in the fixture, `@img/sharp-*` LGPL-3.0-or-later). Corrected on 11 December 2026: this row first said `tslib` was the only one |
| unit | 217/217 |
| Phase 0 | 16/16 |
| e2e | **34/39** |
| isolation | 4/4 |
| platform | 6/6 |

**The 5 e2e failures were in the tests, not in Studio:**
1. The workshop test waited for the "Added 33 Studio pieces…" message with a pattern anchored at the end. The message is followed by its dismiss button "×", so it never matched; the panel showed the correct message.
2. The 4 tests after it then failed because the Library window was still open over the page.
- Fixed in `c19dbfa`. An e2e re-run gave 38/39.
- **The last failure:** the shader insertion test compared the canvas's pixel size with its CSS size. The page runs at scale 2, and the runner sizes the canvas for the pixel ratio (2784 px for a 1392 px box), which is right. Fixed in `76f4b69`.

**e2e re-run on `76f4b69`:**
- Command: `npm run test:e2e`. Only test files changed since `2fb009a`.
- Result: **39/39**.
- Evidence: `test-artifacts/e2e-2026-12-11T00-47-56-910Z` (git-ignored).
- Workshop: 425 of 425 controls on 33 pieces change a painted style of the preview (custom properties left out).
- Each shader piece draws in its preview: shown, not hidden, and the still frame is drawn.
  - Wave lines: 622 × 640.
  - Glow and grain: 620 × 640.
  - Colour drift: 692 × 640.
- **Wave lines added to the page:**
  - one `<script is:inline>`, flagged in the review;
  - the runner set the canvas up, at 2784 × 640;
  - reverted byte-for-byte, with no dev server error overlay afterwards.

GitHub CI and Windows: NOT RUN for this branch, because CI runs only on pull requests to `main`.

## Stage 4, references and imports, branch `claude/stage4-references`, 11 Dec 2026

Linux, Node 22.23.5, Playwright 1.63.0 (Chromium 158.0.8127.36). UI e2e viewport 1600 × 1000 at scale 2.

**Full chain on `29be258`** (Stage 4 merged with Stage 3c):

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass. Licences: only the indirect exceptions already listed in DECISIONS (`lightningcss*` MPL-2.0, `tslib` 0BSD; in the fixture, `@img/sharp-*` LGPL-3.0-or-later). Corrected on 11 December 2026: this row first said `tslib` was the only one |
| unit | 221/221, including `stage4.test.ts` 4/4 |
| Phase 0 | 16/16 |
| e2e | **31/40** |
| isolation | 4/4 |
| platform | 6/6 |

**The 9 e2e failures came from one real interface fault:**
- The new "Also keep it in my library" checkbox had a label that mentioned "its licence", so the Licence field's label lookup matched two fields.
- The first test to fill in the Licence field stopped and left the add-component window open. The 8 tests after it could not click the page.
- **Fixed in `fafe66d`:** the checkbox now has a short accessible name, "Also keep it in my library", and the details are its description.

**e2e re-run on `fafe66d`:**
- Command: `npm run build:ui && npm run test:e2e`. Only `ui/src/AddComponent.tsx` changed since `29be258`.
- Result: **40/40**.
- Evidence: `test-artifacts/e2e-2026-12-11T01-04-43-179Z` (git-ignored); screenshot `19-request-screenshots.png`.

What the new e2e test checks:
- **Screenshots on a request:**
  - A request with a PNG and a JPEG screenshot stores both as WebP: at most 1600 px, `RIFF…WEBP` with no EXIF chunk, in `library/request-shots/<request>/` only.
  - Both are shown on the request; one is removed.
  - A bad data URL is refused with 400.
  - The agent hand-off mentions the screenshots.
- **Pasted code with "Personal use only. All rights reserved."** is refused, and nothing is written.
- **Pasted code with no licence and a `/pro/` source:**
  - the review lists the reasons and **Approve** stays off until the rights box is ticked;
  - applying through the API without `confirmRights` is refused with `rights_needed`;
  - with the tick, the component is added and found in the preview;
  - the library keeps it with its source and author ("Jo Example");
  - the revert is byte-for-byte.

GitHub CI and Windows: NOT RUN for this branch, because CI runs only on pull requests to `main`.

## Stage 5, the workflow acceptance suite and shadows, branch `claude/stage5-workflow`, 11 Dec 2026

Linux, Node 22.23.5, Playwright 1.63.0 (Chromium 158.0.8127.36). UI e2e viewport 1600 × 1000 at scale 2. The workflow suite runs Studio's window at 1440 × 900 and checks the preview at 1440 and 390 wide.

**Full chain on `1e48f37`** (`npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform && npm run test:workflow`):

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass. Licences: only the indirect exceptions already listed in DECISIONS (`lightningcss*` MPL-2.0, `tslib` 0BSD; in the fixture, `@img/sharp-*` LGPL-3.0-or-later). Corrected on 11 December 2026: this row first said `tslib` was the only one |
| unit | 222/222, including the new `box-shadow` test |
| Phase 0 | 16/16 |
| e2e | 40/40 (`test-artifacts/e2e-2026-12-11T01-29-42-707Z`) |
| isolation | 4/4 |
| platform | 6/6 |
| workflow | **13/13** (`test-artifacts/workflow-2026-12-11T01-35-10-702Z`, with video and 16 screenshots) |

**What the workflow run showed:**
- **Step 3, the card.** Radius 14 px, background `#fef3c7` and shadow `0 4px 12px rgba(15, 23, 42, 0.15)` were approved together and verified after reload. Studio saves all three as one change, because they are in one file.
- **Step 5, the nav.** The radius (20 px) and button colour show in the real page.
- **Step 8, the animation.** Duration 600 ms, keyframe easing `ease-out`, distance 40 px.
- **Step 9, the shader.** Each change altered the sampled pixels:
  - the glow colour turned the centre from orange (248, 117, 26) to green (37, 197, 96);
  - a bigger glow lit the edge;
  - speed changed the frame drawn at the same time;
  - a white background lifted the corner from (26, 108, 54) to (136, 220, 167).
- **Step 11, the restart.** After it, Studio still had: 2 projects, the change log, 3 added components, 34 library pieces, the "Quick rise" variant and the prompt.
- **Step 12, the build.** `astro build` exits 0, and the built page has the nav, button and note.
- **Step 13, the revert.** All 10 source files match the original byte-for-byte, except the page edited outside Studio, which keeps that edit.
- **Studio's page logged no console errors.**

**Known dev server message, seen in 2 of the last 3 runs.**
- After the revert deletes `src/components/SimpleNavBar.astro`, the site's dev server (Vite) inside the preview logs "Failed to reload /src/components/SimpleNavBar.astro?astro&type=style…" with a 500.
- It is Vite's hot reload asking for the style of a file that no longer exists. The page step is already reverted before the file is deleted (D-038).
- The preview ends with no error overlay; the suite checks this. The message is recorded in `workflow-results.json` (`previewConsole`).

**Getting the suite to pass took 8 runs.** Every fix was to the test, except the shadow property, which was a real gap:
1. The prompt library has to be outside Studio's repository.
2. The Prompts screen has two "Import Markdown" buttons.
3. A CSS animation's easing is read from its keyframes.
4. One screenshot is "1 of 1 screenshot", singular.
5. The big glow reaches the corner, so a white background cannot make it pure white.
6. After a restart, the new launch link has to be loaded afresh.
7. The three card edits are one saved change.
8. Dev server messages from the preview are recorded separately from Studio's own.

GitHub CI (where the suite is now a step on Linux and Windows) and Windows: NOT RUN for this branch, because CI runs only on pull requests to `main`. The owner's own Windows run is still D10.

## Fix: dev server error box after a revert (Linux CI on main)

**Why.** GitHub CI on `main` at `718518d` (Linux run 48736679713) failed 2 of 40 e2e tests. Windows run 48736679726 passed everything, including workflow 13/13.
- Test 35 (add a shader piece): after the revert removed `WaveLines.astro`, the preview showed the dev server's error box (`vite-error-overlay`). The old page still imported the removed file.
- Test 36 failed because that box was still over the page and blocked its click.

**Fix.**
- The bridge reports the error box through the existing `browser-error` message, with source `dev-server error box`.
- After an insertion revert, Studio reloads the preview. If the box appears, Studio clears the dev server's cached modules for the reverted files and reloads again, up to 3 times. If the box is still there, Studio says so instead of reporting a clean revert.
- Test 35 now prints the box's text if it ever fails, and checks that Studio's message says the revert was clean.

**Run.** Commit `e29f0b9`, Node 22.23.5, Playwright 1.63.0 (Chromium 158.0.8127.36), viewport 1440×900, Linux.

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass. Licences: only the indirect exceptions already listed in DECISIONS (`lightningcss*` MPL-2.0, `tslib` 0BSD; in the fixture, `@img/sharp-*` LGPL-3.0-or-later) |
| unit | 222/222 |
| Phase 0 | 16/16 |
| e2e | 40/40, run on 2 CPU cores (`taskset -c 0,1`) to copy the slower CI runner (`test-artifacts/e2e-2026-12-11T07-45-48-441Z`) |
| isolation | 4/4 |
| platform | 6/6 |
| workflow | 13/13 (`test-artifacts/workflow-2026-12-11T07-53-03-407Z`) |

The race did not happen in this local run, so this run shows the change breaks nothing; it does not prove the retry works. GitHub CI on the pull request, commit `28cc56b`:
- Linux run 48740249506: success. e2e 40/40, Phase 0 16/16, isolation 4/4, platform 6/6, workflow 13/13; typecheck, licences, UI build and unit tests pass.
- Windows run 48740249481 (reporting): success.
- The CI log does not show whether the error box appeared during this run, so it does not show whether the reload retry was needed.

## Fix: dev server error box after any save (Windows CI on main)

**Why.** After PR #28 merged, CI on `main` at `1401c5a`:
- Linux run 48743731330: success.
- Windows run 48743731396: every suite passed except the workflow suite, 12/13. Step 13 ended with the dev server's error box (`vite-error-overlay`) on the preview after the last change-log revert. Every file had reverted correctly. The preview's console was empty, so the box's text is unknown. The same suite passed on Windows in the three runs before this one.
- That run's e2e result was 39 pass and 1 skipped. The skip is the existing `launch.test.ts` test that cannot run on Windows by design.

**Fix.**
- After a reload that shows the saved files, Studio waits 600 ms for the dev server's error box. If it appears, Studio clears the dev server's cached modules for the saved files and reloads again, within the existing 15-second limit.
- If the box never clears, the save is reported as not verified, with the reason.
- The workflow test now prints the box's text if it fails.

**Run.** Commit `86380a1`, Node 22.23.5, Playwright 1.63.0 (Chromium 158.0.8127.36), viewport 1440×900, Linux.

| Check | Result |
| --- | --- |
| typecheck, licences, build:ui | pass. Licences: only the indirect exceptions already listed in DECISIONS |
| unit | 222/222 |
| Phase 0 | 16/16 |
| e2e | 40/40 (`test-artifacts/e2e-2026-12-11T08-37-06-870Z`) |
| isolation | 4/4 |
| platform | 6/6 |
| workflow | 13/13 (`test-artifacts/workflow-2026-12-11T08-43-14-709Z`) |

The Windows race cannot be reproduced on Linux, so this run shows the change breaks nothing.

**GitHub CI on the pull request, commit `e21d98d`.**
- Linux run 48747604612: success.
- Windows run 48747604478: failure, workflow 12/13, for a different reason. The error box did not appear. Instead, Studio's page logged `Failed to load resource: net::ERR_CONNECTION_REFUSED` with no address.
- The likely cause is the test, not Studio. In step 11 the test stopped Studio while Studio's page was still open, and that page's next check-in was refused. It shows only when a check-in lands in the gap.
- **Test change:**
  - Studio's page now goes to `about:blank` before Studio stops, as closing the window would.
  - The suite records every failed request with its address and frame (`failedRequests` in `workflow-results.json`), and the console check prints them.
- **Re-run:** workflow 13/13 on Linux (`test-artifacts/workflow-2026-12-11T08-57-59-207Z`). The only failed requests were `net::ERR_ABORTED` preview reloads, cut short by the next reload.

**GitHub CI after the test change.**
- On the pull request, commit `e90b639`: Linux run 48749820148 success; Windows run 48749820052 success, every suite including workflow.
- On `main` after the merge, commit `032746d`: Linux run 48752102537 success; Windows run 48752102486 success, every suite including workflow.
- Still NOT RUN: the owner's own Windows run (D10, `docs/WINDOWS-TESTING.md` and `npm run test:workflow`). Windows support is not claimed as verified until then.

### Tailwind test waits (11 Dec 2026)

`tests/e2e/ui.test.ts`: the Tailwind test now waits for the inspector to show each element's classes before typing, and for each change to be counted (`waitPending`) before going on. On a busy machine the inspector's refresh could overwrite the typed classes, so **Review diff** stayed disabled and the test failed; a debug screenshot on the library branch showed the change list empty while the box held the old classes. Test only: no application code changes.

Clean LF clone of `92efa63`, Windows 11, Node 22.23.5, Playwright 1.63.0, Chromium, viewport 1440 by 900; the file-syncing program stopped, CPU about 10%.

| Run | Result |
| --- | --- |
| `npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e` | typecheck, licences and UI build passed; unit 222 of 222; Phase 0 16 of 16; e2e 38 passed, 1 skipped (the designed Windows skip), 1 failed: `confirm.test.ts` "changed order" timed out selecting an element (not touched by this change) |
| `node --test tests/e2e/confirm.test.ts`, same commit | 9 of 9 passed |
| `npm run test:isolation && npm run test:platform && npm run test:workflow`, same commit | isolation 4 of 4; platform 6 of 6; workflow 13 of 13 |

## Design homepage, apply effects and local fonts (12 Dec 2026)

Branch `design/home-and-apply`, parent `e7d5143`. The runs below are the working tree before this section was committed. The e2e results file records that parent and 24 dirty files, which are the product changes in this commit. No new dependencies.

Windows 11 (10.0.26300), win32 x64. Node v22.23.5, npm 10.9.9, Playwright 1.63.0, Chromium 153.0.8010.12. E2e viewport 1600×1000 at 2×, preview 1440 wide, and 390×844 where a test says so. Workflow viewport 1440×900, preview checked at 1440 and 390. Manual checks at 1440×900.

| Check | Result |
| --- | --- |
| `npm run typecheck` | pass |
| `npm run licences` | pass. Same indirect exceptions already listed in DECISIONS (`lightningcss*` MPL-2.0, `tslib` 0BSD, fixture `@img/sharp-*` LGPL-3.0-or-later, BlueOak and CC0 indirect packages). No new packages |
| `npm test` | 228/228 |
| `npm run build:ui` | pass |
| `npm run test:phase0` | 16/16 |
| `npm run test:e2e` | 39 pass, 0 fail, 1 skipped. Evidence `test-artifacts/e2e-2026-12-12T17-29-04-276Z` (and the confirm, import, launch and verify folders from the same command). The skip is the existing launch test that Windows cannot run without a shell |
| `npm run test:isolation` | 4/4 |
| `npm run test:platform` | 6/6 |
| `npm run test:workflow` | 13/13. Evidence `test-artifacts/workflow-2026-12-12T17-21-37-849Z` |

**The 22 browser failures.** They came from this worktree. Its `.git` is a file that points at the main checkout, so the safety scan never read the remote and the warning checkbox never appeared. The scan now follows that link. The checkbox assertion is unchanged. An earlier full run in this session still failed the Tailwind test: after a save, the test looked for the unknown-class refusal before the diff was opened, and the inspector can still be showing the old classes. The test now waits until the field shows the saved classes, waits until the change is pending, then opens Review diff. It still requires the refusal `Not a Tailwind utility Studio knows: evil-class` and that `px-8` stays in the file. The run in the table above is the one after that test change.

**External component.** `https://21st.dev/r/shadcn/badge` returned 403 while signed out. Studio did not sign in. The public shadcn badge (`https://ui.shadcn.com/r/styles/new-york/badge.json`, MIT) was read, but the disposable site already has its own `Badge` component, so Studio refused the insert because the name collides. The public shadcn separator from the same registry (`separator.json`, MIT, author shadcn) was pasted, the licence and source were filled in, and the review installed `@radix-ui/react-separator@1.2.3`, `clsx@2.1.1` and `tailwind-merge@3.7.3`, all MIT. React was already present. The component was found in the preview and saved in the library with its source, licence, author and dependencies. That site is outside this repository.

**Apply and type.** Shadow and opacity on the selected element go through the existing review. Hover, press, transition and movement stay listed and are not written, because copying them would drop the piece's reduced-motion rule. Adding the piece is how those effects go on the page. Font family is a local stack already on the computer (system, Georgia, Consolas). No font was downloaded. On the disposable site, a heading took the display style and a button took the shadow; both were saved through review.

**Manual Windows checks** on `C:\Studio Test\astro basic` (a copy of the synthetic fixture, spaces in the path), Studio bound to 127.0.0.1.

| Check | Result |
| --- | --- |
| W1 | Pass. The approval shows the exact command with `--host 127.0.0.1` |
| W2 | Pass. The command that starts is the approved one and binds 127.0.0.1. No firewall prompt was observed |
| W3 | Pass. Padding saved and verified after reload |
| W4 | Pass. A further edit saved and verified while Notepad had the file open |
| W5 | Pass. An exclusive lock was refused: "locked by another program. Nothing was written." The file was unchanged. After the lock was released, Review diff and Approve saved and verified |
| W6 | Pass. A change made outside Studio between review and approve was refused and kept |
| W7 | Pass. With the dev server running on 127.0.0.1:4322, Emergency stop said "Emergency stop: every dev server Studio started has been stopped." The port stopped listening. Studio stayed on 127.0.0.1:4477 |
| W8 | Pass. After a restart, both projects were still listed and the change log still showed verified edits. A revert then reported "Revert saved; the preview shows the restored files." An earlier revert, made while the dev server was stopped, was saved and marked not verified |
| W9 | **NOT RUN.** The only other drive is a Google Drive mount. Creating a folder at its root fails, so it cannot hold Studio's data |

**Offline.** Dispatching the browser's offline event showed: "Offline. Local projects, the library and edits on this computer still work. Importing from the web needs a connection." The local API still answered. This was not a network adapter being unplugged. Turning the browser context offline was not used, because that also blocks 127.0.0.1.

The desktop app was left running at 127.0.0.1:4477, with the disposable site's dev server started again after W7.
