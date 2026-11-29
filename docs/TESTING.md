# Testing

Every result here was produced by actually running the command shown. Anything not run is listed under **NOT RUN** with the reason. Evidence files are in [`docs/evidence/fc3070c/`](evidence/fc3070c/).

## Environment for the recorded run

| Item | Value |
| --- | --- |
| Commit | `fc3070c86227880fc2e569f2209014ff3ce697da`, clean working tree (0 uncommitted files, recorded by the tests themselves) |
| Date | 29 Nov 2026 |
| OS | Linux x64 (cloud container) |
| Node | v22.23.5 |
| Astro | 7.4.13, with @astrojs/react 7.1.9, React 19.3.1 and @astrojs/compiler-rs 0.5.3 |
| Browser | Chromium 158.0.8127.36 via Playwright 1.63.0 (headless) |
| Viewports | Phase 0 harness 1700×1000, preview iframe 1440 wide (390 where stated). E2E 1600×1000 at 2× scale, preview 1440, then 390. |

## Commands and results

| Command | Result | Output |
| --- | --- | --- |
| `npm run typecheck` | Pass (no errors) | `typecheck-fc3070c.txt` |
| `npm run licences` | Pass: every direct dependency pinned and allowed. Indirect exceptions listed (D-010). | `licences-fc3070c.txt` |
| `npm run build:ui` | Pass | `build-ui-fc3070c.txt` |
| `npm test` (engine unit tests) | **9 pass, 0 fail** | `unit-fc3070c.txt` |
| `npm run test:phase0` (T1 to T16) | **16 pass, 0 fail** | `phase0-fc3070c.txt`, `phase0/phase0-results.json` |
| `npm run test:e2e` (Phase 1 workflow in the real UI) | **3 pass, 0 fail** | `e2e-fc3070c.txt`, `e2e/e2e-results.json` |
| `npm start` smoke test: start, `GET /`, API with and without the key, spoofed Host, Ctrl+C | Pass: 200 / 401 / 200 / 421, clean stop | Run by hand on `0765cf8`, output in the build conversation |
| Fixture's own `astro build` and `npm test` on the committed fixture | Pass (2 of 2) | Run once at fixture creation, before the first commit |

Both the Phase 0 and E2E tests work on a **fresh copy** of `fixtures/astro-basic` under `test-artifacts/` (ignored by git). The committed fixture is never edited.

## Phase 0 acceptance tests (from PHASE0-REPORT.md)

| # | Test | Result | What was measured |
| --- | --- | --- | --- |
| T1 | Source tags on Astro 7 | **PASS** | 22 distinct tagged elements rendered; 10 sampled evenly across `Base.astro` and `index.astro`. All 10 IDs point exactly at `<tag` in the file (10/10). The engine unit test checks every element in every file. |
| T2 | Production stays clean | **PASS** | `astro build` with the project's own config: 7 files, zero hits for `data-ws-id`, `ws-island:`, `__WS_CONFIG__`, bridge or overlay names. A build through Studio's wrapper config is also clean. |
| T3 | Select the heading | **PASS** | A real click in Edit mode gives `src/pages/index.astro`, line 16, `h1`, "editable text". |
| T4 | Change heading text | **PASS** | Preview changed while the file hash was unchanged. Diff −1/+1 (`T4.diff`). Verified after reload, and again after a dev server stop/start. |
| T5 | Button colour via token | **PASS** | Value traced to `--color-brand` in `tokens.css`. Diff −1/+1 in `tokens.css` only (`T5.diff`). The page's users of the token (the `.btn` link) and the source rule (`.btn`) are listed. Browser shows `rgb(15, 118, 110)`, which is `#0f766e`. |
| T6 | Button padding | **PASS** | Diff −1/+1 in the `.btn` rule (`T6.diff`). Browser shows `16px 32px`. |
| T7 | Heading font and size | **PASS** | Both via tokens: one proposal, −2/+2 in `tokens.css` (`T7.diff`). Font check before the change: 0 faces loaded (negative control). After: Inter Display loaded (1 face), first family on the h1, and font-size `52px` (`3.25rem`). |
| T8 | Mobile-only override at 390px | **PASS** | Adds one `@media (max-width: 390px)` block, +6/−0 (`T8.diff`). At 390: `8px 12px`. At 1440: unchanged at `16px 32px`. Screenshots `T8-390.png`, `T8-1440.png`. |
| T9 | React island prop | **PASS** | Clicking the counter selects the island. Diff −1/+1, and the only difference on that line is `label="Clicks"` → `label="Taps"` (`T9.diff`). After reload the island props hold `Taps`, and clicking in Browse mode still counts ("Taps: 1"). |
| T10 | Temporary edits | **PASS** | Three temporary edits (text, token colour, radius) are all visible. Undo 2 leaves only the text; redo 1 brings the colour back. Preview matched each step. File hashes were identical throughout. |
| T11 | Stale write | **PASS** | A script edited `index.astro` after Studio read it. Apply returned 409 `stale_write`. The file is exactly the script's version; Studio's text is absent. |
| T12 | Revert only Studio's change | **PASS** | Reverting T4 changed only the h1 line, −1/+1 (`T12.diff`). Kept: the T11 outside edit, T6 padding, T8 media query, T9 prop. Verified in the browser. |
| T13 | Unsupported elements | **PASS** | Loop card is "shared" (3 copies). Tagline is "read only", naming `site.json` and `site.tagline`. Text edits to both refused (409). Handoff Markdown (`T13-handoff.md`) has the route, the 390×844 viewport, a screenshot path whose file exists, the confirmed element source, the content source marked UNCONFIRMED, the request and the project rules. |
| T14 | Nothing broke | **PASS** | After all edits: `astro build` exits 0, the fixture's `tests/build.test.mjs` passes 2 of 2, and the build has zero Studio attributes. |
| T15 | Security | **PASS** | See the breakdown below. |
| T16 | No outside effects | **PASS** | 340 browser requests, all to 127.0.0.1 or localhost. Network guard logs for the service, dev server and builds are all empty. The work copy is not a git repo. Only `src/service/devserver.ts` uses `child_process`; nothing in `src/` runs git or push. |

T15 breakdown (`phase0-results.json`):

- **Outside the project:** a token edit on `../outside.css` → 403 ("Paths with '..' are refused"). An element ID pointing outside → 409. An unapproved project ID → 404.
- **Symlink escape:** `src/styles/escape.css` → a file outside → 403 ("Symlink leads outside the approved project folder"). The outside file was untouched.
- **Service checks:**
  - no key → 401
  - foreign Origin → 403
  - wrong CSRF → 403
  - spoofed Host (DNS rebinding) → 421
- **Preview messages:** wrong nonce, malformed `selected`, unknown type `run-shell`, and a correctly-nonced message from another origin (a nested `localhost` frame) were all rejected with those reasons. The selection was unchanged, and the security log shows 4 `preview-message-rejected` entries. A Studio→preview message with a wrong nonce was ignored by the bridge (colour unchanged). The preview calling the service failed ("Failed to fetch") and was logged as a bad origin.
- **Malicious imported prompt:** contained "ignore previous instructions", `git push --force`, `rm -rf`, `{{SOURCE_CODE}}`, `<script>` and an exfiltration URL. It was stored verbatim with `inert: true`. Project files were unchanged and there were no network attempts.
- **Adapters:** the test-only paid adapter is refused without confirmation (403) and with the wrong price (403), and enabled only with the exact price text (200). The unknown-cost adapter is refused even with confirmation (403).
- **Sandbox:** reported unavailable, with the reason. Import preview → 503.

## Phase 1 end-to-end tests (`tests/e2e/ui.test.ts`)

| Test | Result | What was measured |
| --- | --- | --- |
| Vertical slice | **PASS** | The full workflow, step by step: the session key is stripped from the URL; Add project shows the exact command before approval; Start; click the real `.btn` (`src/pages/index.astro:18`); colour source shown as `token --color-brand = #1d4ed8 · src/styles/tokens.css:9`; temporary colour and padding change the preview, files untouched; before/after shows the saved colour; the diff has exactly the two expected line changes; Approve; the notice says verified; both checks "Verified"; files equal the original with exactly those two lines replaced; the inspector shows the new values; the change log survives a reload of Studio with both entries "verified". Screenshots `03-diff.png`, `04-verified.png`. |
| Presets, breakpoint option, E key, theme, console | **PASS** | The iframe is 390 wide at the 390 preset. "Only up to 390px wide" is offered. E toggles Browse/Edit. Dark theme applies. Zero console errors or warnings, including CSP. Screenshot `06-mobile-dark.png`. |
| Emergency stop | **PASS** | Status becomes "stopped" and the dev server port no longer answers. |

## Bugs found by these tests and fixed

1. The test copy filter skipped every `node_modules/*/dist` folder (test bug).
2. The preview reverted to Browse mode on every reload, so the Studio side now re-sends the mode on each `ready`.
3. Astro injects its hydration `<style>`/`<script>` between the island marker and the first island, so the bridge now skips them.
4. The file lister followed symlinks (found by the symlink unit test). It now never follows them.
5. Revert refused when an outside edit touched a context line. It now uses less context but still needs a unique match.
6. A wide preview slid under the left panel.
7. The Diff tab was hidden after starting the dev server.
8. Inspector inputs kept stale values after a save (spotted in a screenshot, now tested).
9. Element labels included injected style text.

## NOT RUN

| What | Why |
| --- | --- |
| Anything on **Windows** | No Windows machine in this environment. Windows-specific code paths (taskkill, rename retries, drive fallback, case-insensitive paths) are untested. CRLF handling is unit-tested on Linux. First Windows run: follow README → Windows setup and run all three test commands. |
| macOS | No Mac available. |
| Firefox and WebKit | Only Chromium is installed here, and the target is Chrome or Edge. |
| Real touch input, physical devices, reduced-motion mode | Not in Phase 0 or 1 scope. No emulation claims are made. |
| A real client site (e.g. an isolated copy of Grow Childcare) | Not authorised yet (master spec §32); needs your explicit go-ahead. |
| Library milestone tests (versioned prompts, variables, isolated component render, variants, insertion) | Phase 2+. Only the safety gates exist (inert prompt storage, sandbox unavailable). |
| Long sessions, several projects at once, large sites | Not tested. |
| Manual visual review by a person | Screenshots were reviewed by me; your review is still needed. |
