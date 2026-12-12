# Decisions

Each entry: decision, evidence, alternatives, trade-offs, approval status. "Owner" means you.

## D-001 Local browser app, no desktop shell

**Decision:** the UI runs in your normal browser, served by a local Node service on 127.0.0.1.

**Evidence:** the approved report's default. Simple install on Windows (Node only), no native build tools.

**Alternatives:** Tauri (needs a Rust toolchain on Windows, adds signing and update work); Electron (large).

**Approval:** approved (your defaults).

## D-002 Astro only, own adapter

**Decision:** a small editor of our own with an Astro adapter, reusing Astro's own parser.

**Evidence:** report findings (Onlook is Mac-only and AI-routed). Phase 0 passed 16 of 16 on Astro 7.4.13.

**Approval:** approved.

## D-003 Our own source tags, even though Astro 7.4.13 still emits its own

**Finding that differs from the report:** Astro 7.4.13 *does* add `data-astro-source-file` and `data-astro-source-loc` in dev, but only when the dev toolbar is enabled. `loc` points to the **end of the opening tag**, not its start. This was seen in a scratch probe on 29 Nov 2026 (`<h1 class="title">` → `8:19`).

**Decision:** keep our own `data-ws-id` with exact start offsets, as approved. Reasons:

- We control the format and it carries a file hash, so a stale preview is detected.
- It doesn't depend on the dev toolbar.
- It doesn't expose absolute paths in the page.

Studio disables the dev toolbar in its wrapper config only, because it overlays the preview.

**Approval:** approved approach. The independent reviewer (review of PR #1 at `5577be3`) agrees with keeping Studio's own source tags.

## D-004 Tag in the Vite `load` hook

**Evidence:** Astro 7's plugin compiles `.astro` in its own `enforce: 'pre'` transform. A `pre` transform from us ran *after* compilation (verified in the probe), whereas `load` runs before it. Offsets come from Astro's own `@astrojs/compiler-rs` 0.5.3 `parse()`. They are UTF-16 and correct with non-ASCII text, and every offset is checked against the source.

**Fallback (report):** a custom scanner. It wasn't needed: T1 passed 10/10.

## D-005 Wrapper config outside the repo, passed as a relative path

**Evidence:** Astro joins `--config` onto the project root (`path.join(root, configFile)`), so an absolute path fails with `ConfigNotFound`.

**Decision:** pass the wrapper path relative to the project. If Studio's data folder is on a different Windows drive (no relative path possible), write the wrapper into the project's `.astro/website-studio/`, Astro's own generated and normally git-ignored folder, and say so in the dev output.

**Trade-off:** that fallback is the only case where Studio writes inside a project, and it is an ignored folder.

## D-006 JSON lines, no SQLite yet

**Decision:** change log, verifications and security log are append-only `.jsonl` files. Projects are in `projects.json`.

**Evidence:** the report allows this for Phase 0. Nothing needs querying yet.

**Later:** `node:sqlite` as a rebuildable index when search over history is needed.

## D-007 Dev server: clean environment, foreground, `--ignore-lock`

**Evidence:** Astro 7.4's `astro dev` detects AI agent environments (`am-i-vibing`) and **backgrounds itself**. A clean environment avoids that. Telemetry (`ASTRO_TELEMETRY_DISABLED`) and the npm update check (`ASTRO_DISABLE_UPDATE_CHECK`) are the only outbound calls found in Astro's dev path; both are turned off.

**Decision:** `--ignore-lock`, so Studio's server doesn't interfere with `astro dev stop/status` for a server you started yourself. Studio picks its own free port.

## D-008 Network guard

**Decision:** a Node preload (`--import`) that blocks and logs non-loopback connections and DNS in the service, the dev servers and test builds.

**Evidence:** T16 (logs empty), plus a manual check that `fetch('https://example.com')` is blocked and logged.

**Trade-off:** a client site that fetches remote data at dev time will fail under Studio. That's deliberate for now; a per-project allowlist can come later with your approval.

## D-009 Verification compares browser-normalised values

**Decision:** after a save, the expected value is applied to a hidden probe element so the browser converts it, e.g. `#0f766e` → `rgb(15, 118, 110)` and `3.25rem` → `52px`. Fonts need a `document.fonts` face with status `loaded` *and* the element's first family to match, because `document.fonts.check()` returned `true` even before the font was used (seen in T7's negative control).

## D-010 Indirect licences outside the allowed list: APPROVED BY OWNER

**Status:** approved by the owner (Rhys) on 29 Nov 2026, for private commercial use. The independent reviewer recommended accepting them.

**Facts:** every package Studio chose directly is MIT, Apache-2.0, BSD or ISC, and pinned exactly. Astro 7.4.13 and Vite 8.4.0 bring in these indirect packages:

| Package family | Licence | Notes |
| --- | --- | --- |
| `lightningcss`, `lightningcss-*` | MPL-2.0 | File-level copyleft. Fine when used unmodified. |
| `@img/sharp-libvips-*`, `@img/sharp-win32-*`, `@img/sharp-wasm32` | LGPL-3.0-or-later (with Apache-2.0) | Astro's optional image service; unused by the fixture. |
| `common-ancestor-path`, `lru-cache`, `sax` | BlueOak-1.0.0 | Permissive |
| `mdn-data` | CC0-1.0 | Public domain dedication |
| `tslib` | 0BSD | Permissive |

All are free; none costs money. `npm run licences` passes only because they are listed in `scripts/licence-exceptions.json`. It checks installed packages and every platform listed in the lockfiles, and **fails on anything new**, which would need a fresh approval.

## D-011 No GSAP, no Monaco, no Babel yet

- **GSAP:** never, because of its licence (report finding 4).
- **Monaco:** deferred. A plain coloured diff view is enough for Phase 1.
- **`@babel/parser`:** deferred. Tagging JSX inside React components isn't needed for Phase 1 edits (island props are edited at the `.astro` usage).

## D-012 Temporary preview of rule edits: RESOLVED

**Was:** a temporary style edit was previewed on the selected element only, while the saved edit changes the whole rule.

**Now:** before a style edit is previewed, Studio works out its impact (D-017). Rule edits are previewed on every element the rule is known to affect; token edits change the token itself in the preview. Elements Studio cannot evaluate are listed as unknowns rather than guessed.

## D-013 Fonts

**Decision:** the fixture uses Inter Display Bold, copied from the system's Debian `fonts-inter` package with its SIL Open Font Licence (`fixtures/astro-basic/public/fonts/LICENSE-Inter-OFL.txt`). No network font services.

## D-014 TypeScript run directly by Node

**Decision:** the service and engine are `.ts` files run with Node's built-in type stripping (Node 22.18+, and Astro already needs 22.23.4+), so there's no build step. They're type-checked with TypeScript 7.0.2 (`npm run typecheck`). The UI is built with Vite.

## D-015 Saving: serialised, rechecked, journalled

**Decision:**
- Studio's saves to the same file are queued one at a time.
- The original's hash is checked when Apply starts and again immediately before **every** replace attempt, including each retry while Windows reports the file as locked.
- Each save is journalled ("started") before the file is touched and committed afterwards. If Studio stops in between, the next history read compares the file with the recorded hashes and records saved, not saved, or unknown. It never guesses.

**Remaining gap, stated plainly:** another program writing in the instant between the final check and the rename (typically well under a millisecond) would have its edit replaced. Ordinary file APIs cannot close this gap. Studio therefore requires an isolated copy that only Studio edits while a session is open (ISOLATION.md) and does not claim protection against independent writers.

**Evidence:** `tests/unit/save-safety.test.ts` (10 tests). Switching the protections off makes 3 of them fail.

## D-016 Revert is anchored to the enclosing rule or element

**Decision:** a revert is accepted only where Studio's changed lines still sit under the same enclosing lines (the CSS rule, the parent element) as when the change was made. Among those places it must be the single best match by surrounding lines; otherwise revert refuses.

**Evidence:** `tests/unit/revert-safety.test.ts`, including the reviewer's case: the original rule is removed and an identical line remains elsewhere, so revert refuses. Switching the anchoring off makes it revert the wrong line.

## D-017 Impact before approval; ambiguous sources refused

**Decision:** every proposed edit states its scope (one element, shared CSS rule, or global design token), the source locations, the known affected elements, breakpoint rules that override it, where an inherited value comes from, and explicitly what Studio could not determine. Approve needs an extra tick when impact is only partly known.

Studio refuses rather than guesses when:
- a token is defined more than once, or not on `:root`;
- a rule it cannot evaluate might win;
- two rules of equal priority in different stylesheets compete;
- the element's classes are computed by code.

**Evidence:** `tests/unit/impact.test.ts` (11 tests) and the e2e impact test.

## D-018 Client isolation: safety scan and browser-side blocking

**Decision:**
- A pattern-based safety scan runs before approval and before every dev server start. Secrets, env files and keys block. Integrations, forms, data files and git remotes need acknowledgement of the exact list; start is refused if the list changes.
- Preview pages get a Content-Security-Policy allowing only this machine. Violations are reported, including those during page load.
- Outside form posts and links are cancelled in Browse mode.
- The preview frame is sandboxed against pop-ups and top-level navigation.

The Node network guard is documented as a safety net, not an OS sandbox (ISOLATION.md).

**Evidence:** `tests/unit/safety-scan.test.ts`, `tests/isolation/isolation.test.ts`.

**Trade-off:** remote fonts and analytics don't load in the preview, so a client site may look slightly different while being edited.

## D-019 Documented exception: Chrome's sandbox advisory

Chrome prints a console warning for any frame sandboxed with both `allow-scripts` and `allow-same-origin`, because a frame on the *same* origin as its parent could remove its sandbox. The preview is on a different origin (another port), so it cannot reach Studio's page or its own frame element. The e2e test proves this: the attempt is refused with a `SecurityError`, and `frameElement` is hidden.

Removing `allow-same-origin` would give the preview an opaque origin, which breaks the site and Studio's origin checks on messages. The e2e console check allows **only this exact warning** and still fails on any other error or warning.

## D-020 Public repository hygiene

**Decision:** nothing committed may contain real secrets, keys, client private data or prices.

- Test values that look like secrets are synthetic and assembled at run time.
- The test-only paid adapter uses a synthetic price with no currency (`0.00 XXX`).
- Studio's own docs don't name clients.

**Audit (29 Nov 2026, all commits):** no real secrets, keys or private client data found.

**Earlier commits do contain synthetic values that look sensitive:**
- `91858ce` has whole fake key-shaped strings in a test file (made up, but repository secret scanners may flag them).
- Commits up to `d02783f` contain the earlier synthetic price text "GBP 10.00 per month + VAT" in a test-only adapter.

Owner's decision (29 Nov 2026, repository now public): **leave git history as it is.**

**Owner's own files:**
- The private claude.ai artifact link was removed from `docs/PHASE0-REPORT.md` at the owner's request. It remains in earlier commits, since history is left as is.
- Owner's decision: keep the client business names in `docs/MASTER-PROMPT.md` and the author email on the two initial commits as they are.

## D-021 First real-site trial: findings and next priorities

**What happened:** on 30 Nov 2026, Studio `35a6877` was used through its real interface on an isolated, sanitised copy of a real client prototype site, with the owner's authorisation. The site uses Astro 7.4.13 in a pnpm workspace. The site, its source and the detailed evidence are kept privately by the owner and are not in this repository.

**Isolation used:**
- standalone export with no history, remote or links;
- dependencies installed from the lockfile with install scripts disabled (none needed one);
- every run inside a Linux network namespace with loopback only, an empty environment, and credential and other-client folders hidden;
- the original repository was verified unchanged.

**Results:** 10 of 12 checks passed.
- **Passed:** import and render; exact source of a heading; heading font (via the token, with the font confirmed loaded); heading size; a mobile-only override; reject leaves files unchanged; persistence across restarts; outside edit refused; revert keeps unrelated changes; the build has no Studio code and functions are intact.
- **Refused safely (nothing written):** a brand-colour change, and a button's padding, colour or radius.

**Next priorities**, from what the owner would reasonably expect to edit but Studio refused:

1. **Evaluate attribute selectors** (`[data-x]`, `:not(...)`) against each element's static attributes from source. One such rule made colour, background, radius and nearly all padding refusable on every element of the site.
2. **Classes built in a loop** (e.g. a template literal choosing `card` or `card card--featured`). Recognise a fixed class prefix, or offer the shared rule with an explicit choice.
3. **Descendant rules whose ancestor is in another file** (e.g. `.intro h1`, where `.intro` is in the layout). Resolve through the page's layout chain instead of treating it as unknown.
4. **No class or no scoped style block.** Offer to create a named class rule in the site stylesheet, with the diff shown, instead of refusing.
5. **Per-variant custom properties** (e.g. `--variant-bg` set by several button variants). Ask which variant to change.
6. **Shared workspace components** outside the app folder stay unsupported until a workspace-aware project root is designed.
7. **React island internals** need an agent, as now.

**Approval:** priorities await the owner. Priorities 1 to 5 were addressed in D-023; 6 and 7 remain.

## D-022 Safety-check findings are redacted

Findings appear on screen and in logs, so they never repeat matched values. Quoted or long values become `[redacted]`. Outside URLs, including bare domains followed by a path, keep only their host. Unit-tested with synthetic values.


## D-023 Working out which CSS applies in real Astro sites

**Why:** the first real-site trial (D-021) refused every colour, background and radius edit, and most padding edits, because Studio could not evaluate attribute selectors, loop-built class lists, or rules that depend on the layout. The reviewer asked for general Astro compatibility, not site-specific fixes, and for refusal to remain the answer whenever scope is still uncertain.

**Decisions** (details in ARCHITECTURE, "Where a style value comes from"):

1. **Attribute selectors and `:not`/`:is`/`:where`/`:empty` are evaluated** against what the source says about each element. Attributes set by code, spreads, and Astro's own attributes stay unknown.
2. **Class lists built in expressions are followed** as a short list of possible class lists (at most 32). A rule counts for a looped element only if every possible class list agrees, unless the browser says which copy was selected.
3. **Layouts and component usages are followed** to find an element's real ancestors. If a component is used in places where a rule would and wouldn't match, the rule is unknown and edits that depend on it are refused.
4. **The browser confirms.** The preview reports the rules it really applies to the selected copy. If that differs from Studio's source answer for a property, the property is not editable. This is a second check, not a replacement: a rule the source can't see (for example one added by a script) makes Studio refuse.
5. **New rules are allowed, with approval.** When nothing sets a property, Studio offers to add it to an existing rule for the element or to create a named rule (class, id, or classed parent plus tag), shown in the diff. Never inline styles.
6. **Edit levels.** Token (whole palette), variant (one rule's custom property), rule, or new rule. The default stays token first. The user can pick a narrower level.
7. **Changed expectations, on purpose:**
   - A token with more than one definition was refused before. Now the definition that applies to the selected element is edited, and the others are listed as not changed. Editing a token by name, without an element, still needs exactly one definition.
   - `class={"lede"}` (a literal in braces) was treated as computed. It is now read as the class `lede`. A class from a variable is still refused.

**Limits that remain:** sibling combinators, structural pseudo-classes (`:nth-child`), nested CSS, `@layer`/`@supports`/`@container`, styles inside React components, shared workspace components outside the project root, and SCSS. All of these lead to refusal rather than a guess.

**Approval:** awaiting the owner, together with the independent review of this change.

## D-024 Tidy CSS and a winning-declaration check (merge conditions)

**Why:** the reviewer's merge conditions on `cf396ef`/`a2def0d`. Most new editing opportunities added a declaration or a rule, so Studio must not leave messy CSS. Matching rules in the browser is not the same as confirming which declaration wins.

**Decisions** (details in ARCHITECTURE):
1. **Insertion targets.** The narrowest existing rule that names the element comes first. A new narrow rule is created only when none exists. A rule that also reaches the other copies of a looped element is a separate, explicit "shared" choice, never the default. Unclear targets are refused: two equally good rules, or no stylesheet loaded on every page that shows the element.
2. **Tidiness.**
   - The stylesheet's own layout is followed (one-line rules stay one-line).
   - Several new declarations for one rule become one rule, and repeated edits change the same declaration.
   - Exact token values are written as `var(--token)`.
   - Unrelated CSS is never touched.
   - There is no separate clean-up engine. Each change records what it did, so revert can undo it precisely.
3. **Revert.**
   - Line-based when possible.
   - Otherwise it undoes Studio's own operations exactly, or refuses with the line-based reason.
   - It removes rules and `@media` blocks Studio created once the revert leaves them empty.
4. **Winning-declaration check.**
   - The browser confirms that the exact planned declaration decides the clicked element's value at the current width.
   - The proposal must carry that confirmation for the same target and file contents.
   - Incomplete observations are refused.
   - Rules that match only because of hover or focus are compared as states, as the source analysis does. If the element is hovered when the check runs, Studio refuses and says to move the pointer away.
   - No source check was relaxed.

**Approval:** awaiting independent review and the owner.

## D-025 Owner acceptance: first experimental release (v0.1.0)

**Accepted by the owner on 30 Nov 2026**, after the independent review (technical verdict: MERGE).

- Phase 0 and Phase 1 are accepted as the first experimental release of Website Studio.
- **D-023 and D-024 are approved**, including controlled CSS rule creation, variant editing, browser confirmation and declaration-level revert.
- **Windows remains untested.** Client websites must only be edited in isolated copies (ISOLATION.md).

**Release record:**
- PR #1 was merged into `main` at the reviewed head `da5ae109d8a01ff26a8ea85f6e8b15005a76e7f6`, giving merge commit `7aaacc1c3d137ff392175f3b23ba5fbbfb8af609`.
- The merged tree is identical to the reviewed tree.
- The full automated suite was run on `7aaacc1` with a clean tree, Node 22.23.5 and Chromium 158 (Playwright 1.63.0). Results: typecheck, licences and UI build pass; unit 77, Phase 0 16, end-to-end 15, isolation 4, platform 6; 0 failures. Windows: NOT RUN.
- Tag `v0.1.0` (annotated) is to be placed on `7aaacc1`. This session could not push it (the session may only push its working branch), so the owner publishes the tag.
- This entry is recorded after the merge, so that the merged head stayed exactly the reviewed one.
- No release package is published. Nothing is deployed.
- The client repository was not modified. Its branches had changed on GitHub before the merge; they were left as they are.

Phase 2 needs its own approved implementation brief.

## D-026 Phase 2 approved with amendments

**Approved by the owner on 1 Dec 2026:** the direction of `PHASE2-PLAN.md` at `f51f4dc`, with amendments A1 to A4 (section 12 of the plan).

**Approved decisions:**
1. A separate, configurable local library folder outside client projects and this repository.
2. Markdown prompt bodies with JSON metadata.
3. No database for now.
4. The proposed variable syntax and escaping.
5. Original reviewed components only, subject to the stronger isolation in A4.
6. React and TSX for initial workshop rendering.
7. `motion` is deferred until the basic workshop passes its acceptance tests.
8. Declared editable props.
9. Component insertion moves to Phase 3.
10. Automated GitHub testing on free standard runners.

**Amendments, in short:**
- **A1:** automated testing comes first, as its own pull request.
- **A2:** the prompt library is protected by the service (scope, context review, logs, safe and versioned storage, backup and restore) and complete before any workshop work.
- **A3:** the catalogue is framework-independent, with Astro, HTML and CSS entries kept inert.
- **A4:** a proven restricted environment is required before imported components run; opaque-origin messaging is authenticated properly; cleanup is tested.

Phase 1 is closed as an experimental release. Its editor and safety protections are preserved.

**Unresolved limitations at approval:**
- no proven filesystem isolation for imported component execution yet;
- Windows not verified by the owner;
- `motion` not approved.

## D-027 Automated GitHub testing without third-party actions (P2-0)

**Decision:**
- GitHub Actions on standard hosted runners: Linux (`ubuntu-24.04`) as the checks that will become required, and Windows (`windows-2025`) as a separate reporting workflow.
- No third-party actions. Checkout uses anonymous `git`. Node is checksum-verified from nodejs.org. There are no artifacts and no cache.
- Read-only token, no secrets, no `pull_request_target`.
- Jobs run only while the repository is public (a visibility guard before any runner is allocated).
- The job log shows only test result lines and failing-test diagnostics, redacted.
- Details and actual results are in TESTING.md.
- **Before any change of repository visibility, Actions must be disabled.** A skipped job may look successful but is not tested code.

**Why no actions:** the owner required verified full-commit pins. This session can't read other repositories to verify an action's SHA. Writing the few steps directly removes the dependency instead of trusting an unverified pin.

**Approval:**
- The owner approved automated testing on free standard runners as Phase 2 decision 10, with amendment 1.
- This implementation awaits review in PR #3.
- Making the Linux checks required is a repository setting for the owner.

**Accepted by the owner on 1 Dec 2026** (independent technical verdict: MERGE).
- PR #3 was merged at the reviewed head `659aeaf`, giving merge commit `9b6b503`.
- On `main` after the merge, both Linux checks passed on GitHub (run 46600416464): unit 77, Phase 0 16, end-to-end 15, isolation 4, platform 6.
- Windows, recorded separately (reporting only; run 46600416092): every suite passed. Its intermittent verification finding is being investigated separately.

## D-028 Saving and checking are separate; wait for evidence before checking (Windows reliability)

**Problem:** on GitHub's Windows runner, the check after a save sometimes reported "Mismatch" although the file was saved correctly (end-to-end "loop copies", in 3 of the 11 complete Windows runs before the fix).

**Cause, established from GitHub's Windows runs** (temporary measurement-only test, PR #6, since removed):
- After the save, the dev server's file watcher reported a normal `change`.
- The page HTML was rebuilt with the new CSS within about 100–800 ms.
- But the dev server kept serving its **old cached client style module** for that component: HTTP 304, old CSS, for 20 s and more, until the next change to the file. The browser applies that module over the HTML, so it showed the old value.
- It happened near page loads or the first save after start, in 5 of about 120 Windows saves measured. It was not seen in any of about 120 Linux saves on GitHub.
- Calling the new sync endpoint, which drops the cached modules for that one file, made the fresh CSS available within 2–3 ms in both cases tested on Windows.
- The previous code waited a fixed 700 ms, reloaded and checked, up to three times. That couldn't detect or recover from this state, so it reported a mismatch.
- A separate finding: Studio's temporary save file is created next to the target (for example in `src/pages/`), and Astro's route watcher sometimes logs an `ENOENT` error for it once it has been renamed away. That error was not present in the failing cases. It is left for a separate change.

**Decision:**
1. **Saving and checking are separate.** A save is reported as saved. The check runs only once the preview is shown to have the saved change: each saved CSS declaration in the loaded stylesheet, or the new content hash on the file's elements.
2. **Waiting:** if a reload still shows the previous version, Studio asks the dev server to drop its cached modules for exactly the saved files (dev-only, secret-token endpoint, writes nothing), then reloads and checks again. The wait is paced and bounded at 15 s. There is no fixed delay before checking, and the value is never re-checked until it happens to pass.
3. **Three outcomes:**
   - **verified;**
   - **mismatch:** the preview had the saved change but renders a different value. This is genuine and never hidden.
   - **not verified:** the preview never showed the saved change within the bound. The save is kept.

**Limits:**
- The sync works on the dev server Studio started. A site run some other way is not covered.
- The 15 s bound is fixed.
- Windows stays reporting-only until reviewed.

**Integrated (10 Dec 2026):** in the combined candidate, the separate secret-token sync endpoint from PR #6 is not used. The settle step from the stale-CSS work (`src/integration/settle.ts`) already runs after every save; when the preview still lacks the change, the UI's recovery call (`/api/projects/:id/dev/sync`) runs that same settle step again. One cache-clearing mechanism, not two. The three outcomes and the read-only readiness check are kept as decided here.

## D-029 Desktop app window with a one-time launch code

**Decision:** Studio can open in its own app window, from a desktop shortcut, already signed in. It stays a local browser app (D-001): no Electron, Tauri or new packages.
- `npm start -- --app` (or `npm run app`) finds Chrome or Edge and opens `<origin>/#launch=<code>` with `--app=`. The browser is started with `spawn` and an argument list, never a shell, and detached. `WS_BROWSER` chooses the browser. If none is found, Studio prints the usual address.
- Browsers are looked for in known places: on Windows, Program Files, Program Files (x86) and LocalAppData; on macOS, `/Applications` and `~/Applications`; on Linux, `google-chrome`, `chromium` and `microsoft-edge` (and their `-stable` and `-browser` names) on `PATH`.
- `npm run desktop-shortcut` writes a launcher to the Desktop, or to `--dir <folder>`: `Website Studio.cmd` on Windows, `Website Studio.command` on macOS, `website-studio.desktop` on Linux. It runs the current Node (`process.execPath`) on `src/service/main.ts` with `--app`. On Windows the Desktop folder comes from the registry's User Shell Folders, so a OneDrive Desktop is found. The script refuses folders that look like a project, so it never writes into a client project.
- A web app manifest and an original icon (SVG, with 192 and 512 pixel PNGs rendered by the existing Playwright) are served with the interface.

**Security reasoning:**
- Studio keeps making a new session key on every start.
- Putting the key on the browser's command line would expose it: other programs, and on a shared Linux or macOS machine other users, can read command lines with `ps`, and they stay readable for as long as the browser runs.
- Instead the service makes a single-use launch code at start: 32 random bytes, expiring after 60 seconds.
- `POST /api/launch {code}` swaps a valid code for the session key once. Only a hash of the code is kept, and comparison is in constant time on equal-length hashes.
- The route keeps the Host, Origin and cross-site checks. It is the only API route that doesn't need the session key and CSRF token, because the code takes their place.
- Wrong, reused and expired codes are refused and logged as security events.
- The page removes the code from the address bar before anything else, so it doesn't stay in history.

**Alternatives:**
- Session key on the command line: simpler, but readable by other users for as long as the window is open.
- A cookie set by a first request: needs cookie handling that Studio has avoided so far (credentials are always `omit`).
- An installed progressive web app: depends on the browser's install flow and still needs a way to sign in.
- Electron or Tauri: rejected in D-001.

**Trade-offs:**
- **Race window:** for the moment between the browser starting and the page using the code, another local user could race to use it first. If they win, the window says it has already been used, so it can't go unnoticed. Recorded under known gaps in SECURITY.md.
- **Terminal output:** the terminal still prints the full `#token=` address, as before, so the owner can reopen Studio if the window is closed.
- **Profile:** the app window uses the normal browser profile and its extensions.
- **No icon on Windows:** a `.cmd` file can't carry its own icon. A `.lnk` would need PowerShell or COM, which this change avoids.
- **Moving things:** if the repository moves or Node is updated, the shortcut must be made again.

**Approval:** awaiting independent review and the owner. Windows remains unverified until the owner has run WINDOWS-TESTING.md.

## D-030 Component drop-in: build C1 and C2 before the rest of Phase 2

**Decision:** the owner answered decision 1 of `COMPONENT-DROPIN-PLAN.md` on 5 Dec 2026 with "yes build". Slices C1 (select and edit component usages) and C2 (Tailwind class edits) come before the remaining Phase 2 slices, P2-3 and P2-4. The open prompt-library PRs (P2-1, P2-2) are unaffected.

**How it is built:** one slice at a time, each with a stop for the owner's review. C1 first.

**Still open:** decisions 2 to 6 of the plan. C1 needs none of them: it never adds a `client:` directive (decision 6 is followed by default) and never inserts code. C2 needs decision 3 (whether Studio supports Tailwind class edits), which is to be confirmed before C2 starts.

## D-031 Component drop-in: owner answers to decisions 2, 4 and 6, and a test-site licence exception

The owner answered these in the app on 6 Dec 2026.

- **Decision 2 (trust): yes.** After the owner approves an insertion, the inserted component runs in the project's dev server with the same trust as the site's own code. Before approval, Studio shows every new file in full, every package with its exact version and licence, and the static check from section 4 (C3).
- **Decision 4 (sources): paste, or a link the owner gives.** Account-gated code (for example 21st.dev) is pasted by the owner. Studio fetches a public shadcn-format registry file only from a URL the owner gives. Paid tools stay off.
- **Decision 6 (hydration): only when the component needs it.** Studio adds a `client:` directive only when the pasted component plainly needs to run in the browser (for example it uses React state, effects or event handlers). The directive is shown in the review before approval. Studio never adds one just to make a component editable.
- **Licence exception, fixture only:** `graceful-fs` (BlueOak-1.0.0), an indirect dependency of the synthetic test site, is allowed. Studio's own direct dependencies stay MIT, Apache-2.0, BSD or ISC.

**Decision 3:** the owner's message of 6 Dec 2026 ("keep going til fully complete, make this a seamless app…") was read as a yes to Tailwind class edits (C2). An explicit confirmation is asked for on the C2 pull request. The second half of decision 3 (theme and utilities only, no preflight, when Studio adds Tailwind in C3) is still open.

**Still open:** decision 5 (reading props from a component's `.tsx` file). C3 does not need it.

## D-032 Open an existing site from a link

The owner asked on 6 Dec 2026: "allow me to drop in URLs of sites to edit, that currently exist too". Asked what a link should do, the owner chose all three options offered:

- **A GitHub repository link.** Studio makes a new, isolated copy following `ISOLATION.md`: a shallow clone with git (the owner's normal git sign-in, so private repositories work), the push link removed, env files, keys, credential files and deploy links left out, and dependencies installed with `--ignore-scripts`. The copy then goes through the normal check and approval. The original repository is never changed.
- **A live website address, linked to its repository.** Studio asks once which GitHub repository the site is built from, remembers that in its data folder, and then does the same as above.
- **Any website, rebuilt.** For a site with no code the owner holds, Studio reads up to 30 public pages in Playwright's Chromium and rebuilds them as a new Astro project (pages, a shared layout, a shared header and footer when they match on every page, the stylesheets and the images and fonts they use). Scripts and inline event handlers are left out. The owner must tick that they own the site or have the owner's permission to copy it.

**Consequences:**
- Studio now runs git, in `src/service/importer.ts` only, for two commands: the clone and `git remote remove origin` in the new copy. It never pushes. T16 pins this.
- git and npm run outside the network guard. The rebuild's browser is not a Node process, so it is not covered by the guard either; it is held to GET and HEAD requests to public addresses, with analytics refused.
- Copies go in `StudioWork` in the owner's home folder, never inside Studio's own folders.
- A copy is a new project. Studio does not push changes back to the repository or the live site; publishing stays a separate step for the owner.

## D-033 Agent access: AI agents open, edit and approve copies in StudioWork

**Decision (owner, 6 Dec 2026):** AI agents may use Studio and approve their own changes, but only on copies inside the import folder (`StudioWork` in the owner's home folder by default, D-032). The owner's other projects stay owner-only.
- Off unless Studio is started with `--agents` (`npm start -- --agents`, or a launcher made with `npm run desktop-shortcut -- --agents`).
- With `--agents`, Studio makes a second session key at each start, separate from the owner's, and writes `{ url, workFolder, startedAt, pid }` to `agent-access.json` in its data folder. The file is removed when Studio stops, and a stale one is removed at start.
- An agent opens that address in a browser and uses the normal interface: open a site from a link, approve the folder, start the preview, edit, review the diff and approve. The interface shows an "Agent session" banner.
- **The agent's copies only.** A copy is a folder Studio itself made by importing, recorded in `import-copies.json` in the data folder when the import finishes, with who started it, where it came from and the folder's identity (device, file number and creation time: Linux gives a new folder the file number of one just deleted, so the number alone would not tell them apart; records from before the creation time was added compare on device and file number). A folder merely placed inside StudioWork does not count, and nor does a different folder later put at the same path. Copies an agent made are the agent's; the owner's own imports stay owner-only unless the owner shares one ("Let agents use it"). With the agent key, the service refuses (403 `agent_scope`) any project route for a project outside those copies, and checking or approving any folder that is not inside one. The project list only shows them, and agents only see and finish their own imports.
- **Running a copy's code (owner decision, 6 Dec 2026: "Both combined").** Starting a copy's dev server runs that site's own code with the owner's account permissions. So an agent's copy may only be approved and started if it came from a source on the owner's list (a GitHub account or repository, in the Agents panel) or the owner has allowed it there. Anything else is recorded as waiting: its packages are not installed (its `package.json` decides what npm downloads), and the agent can look at it, but approving or starting it is refused with 403 `agent_needs_owner`. When the owner allows it, Studio installs its packages (scripts never run) and then agents may run it. A site an agent rebuilds from its live pages may run if `rebuiltCodeProblems` finds only Studio's own generated code: fixed frontmatter, only Studio's own expressions, no script except JSON-LD data, no components or directives from the page, and no file Studio does not write. Each `.astro` file is checked twice: with patterns on the text, and by walking the tree Astro's own parser builds, which allows only known node types (deny by default). Otherwise it waits like any other, and gets no packages either. Whether a copy may run is decided once per import, before packages are installed, and the copy is recorded with that decision (it still waits if its source was taken off the list meanwhile). When the owner allows a waiting copy, Studio checks the folder's identity and that the install folder, with links resolved, is inside it, both before installing and again before letting agents run it. Withdrawing a copy stops its preview, and taking a source off the list puts copies allowed through it back to waiting and stops them. Agents cannot add components or packages, which would be new code; only the owner can.
- **Deny by default.** Agents may only use the routes on a fixed list: the session, the project list, checking and approving, imports, the preview and its logs, proposing, applying, discarding and reverting changes, discarding and reverting insertions, and the emergency stop. Anything else (the security log, prompts, adapters, handoff, the sandbox, linking a site to a repository, planning a component, the agent settings) is refused with 403 `agent_not_allowed`, and new routes stay owner-only until they are added to the list.
- **Agent imports never use the owner's GitHub sign-in.** Agent clones run git with an empty home folder and no system or global git settings, and the credential helper cleared, so no stored sign-in, credential helper or URL rewrite of the owner's applies. Agents can only copy public repositories.
- **Emergency stop.** An agent's stop only stops dev servers of copies, never the owner's other projects.
- **Logging.** Every agent POST is logged to `security.jsonl` as soon as its key is checked, before the CSRF token or body are read (`agent-request`), and again with its outcome (`agent-action`, or `agent-request-failed` with the error code), under one request number. Refusals are logged as `agent-scope-refused`, `agent-not-allowed` or `agent-needs-owner`; the owner's choices as `agent-sources-changed`, `agent-copy-allowed` and `agent-copy-withdrawn`. Security events sent from an agent's page are logged as `agent-ui`, so they cannot pass for Studio's own. Keys are redacted from logs as before.
- Several agents can share one Studio: dev servers already run per project, each on its own port.

**Security reasoning:**
- A separate key means the owner's key never has to be handed to an agent, and the service knows which requests came from an agent.
- The boundary is the copies Studio made, not the folder they sit in. Everything there was made by Studio from a link, without its push link or secret files, so an agent's mistakes stay in a throwaway copy.
- The key is on disk while Studio runs. Anything running as the owner's user account can read it, but such a program can already read and change the owner's files directly, so this adds little. On Windows the data folder sits in the owner's profile, which other accounts cannot read by default; on macOS and Linux the file is created with mode 600.
- Approvals still go through every existing check: re-parse before proposing, impact, base-hash checks, check after reload.

**Alternatives:**
- Agents only prepare changes and the owner approves: safer, but not hands-off, which is what the owner asked for.
- A separate HTTP API for agents without the interface: Studio's check after reload happens in the browser, so agents would skip it.
- Handing agents the owner's key: no boundary and no record of who did what.

**Trade-offs:**
- One agent key per Studio start, shared by every agent using that Studio. The log records agent actions, not which agent.
- **Code from a listed or allowed source still runs without a sandbox.** The list and the owner's OK decide whose code runs; they do not contain it. The source list is by account or repository, not pinned to a version, so a listed repository's later changes are trusted too. An approval trusts the copy's folder, not a reviewed version of its files.
- **npm for listed sources.** A listed source's packages are installed straight away, with npm's own settings, so its `package.json` decides what is downloaded (scripts never run).
- **Open, from the reviews:** a removed secret file can still be in the copy's `.git` history; the import's own git, npm and Playwright network use is not covered by the network guard; the preview's private-address check happens after the connection; folder reservation is in memory only and checks are not atomic against a program changing folders at the same time.

**Approval:** decided by the owner in chat on 6 Dec 2026 ("Agents approve"). Reviewed by ChatGPT and Grok on 6 Dec 2026 (PR 17), five times; both approved `30b6d27` for merge as an experimental local editor used with agents, with no P0 or P1 left. The route list, copy record, anonymous agent clones, scoped stop and logging before and after came from the first review; the isolated git settings, folder identity, own imports only, agent-ui events and logging before the CSRF check from the second; packages only after the owner allows a copy, the rebuilt-code check, and stopping withdrawn copies from the third; the check with Astro's parser (the owner's choice, 6 Dec 2026: "Astro's parser"), one decision per import and re-checking the folder around a deferred install from the fourth. On running imported code, Grok chose owner approval and ChatGPT a source list with owner approval for anything else; the owner chose both combined. The open items above remain.

## D-034 Library: the owner's own pieces, and originals made by agents

**Decision (owner, 7 Dec 2026: "A: originals only"; then "if i see a button or animation and i want it, i want to be able to use it").** Studio keeps a library of colours, fonts, heading styles, components, animations and shaders. The owner sees something they like, points at it, and gets a piece they can use. Nothing is copied from another site: a piece is either the owner's own (saved from their site or written by them) or made new by an agent in the style the owner pointed at.
- **Where.** `library/` in Studio's data folder (`.studio-data` by default, which git ignores, so nothing in it is ever committed), outside every project. Plain files, no database: `pieces/<id>/piece.json` (name, kind, where it came from, versions), `pieces/<id>/versions/<n>.json` (one version's content, written once and never changed, with its hash in `piece.json`; a version changed outside Studio is refused), `requests/<id>.json`, and `log.jsonl` (who did what: ids, kinds and version numbers, never content). Writes go through a temporary file and a rename. Every file has a format version; a newer one is refused, never overwritten.
- **Checked on the way in.** Colours must be a hex value, a colour function with plain numbers, or a colour name. Font and heading styles keep a fixed list of properties, each a plain value (no `; { } < > \`, comments, `url()` or `@import`). Code is kept as text, up to 100,000 characters. Anything that looks like a secret is refused. Ids are checked, so no path can leave the folder.
- **Nothing in the library runs.** Colours, fonts and heading styles become ordinary style edits on the selected element, shown in the preview and approved or discarded as usual. Components, animations and shaders go through the reviewed drop-in (D-031): Studio parses the code, shows every file, package and warning, and writes nothing until the owner approves; it can be reverted byte for byte. There is no separate preview that runs a piece on its own, because no sandbox has been proven (Phase 2 amendment A4): "See it in my page" is the drop-in.
- **Make me one like this.** The owner gives a link or a description, and what they want. Studio stores the request and does not fetch the link. An agent with the agent key (D-033) can list open requests, read one with instructions (originals only, one React file, no packages beyond React, no network requests, respect reduced motion) and answer it; the answer becomes a piece marked as made by an agent. The owner can ask again ("Not quite"), and the next answer becomes a new version. Without an agent, **Copy for an agent** gives the same instructions to paste into any AI chat, and **Add my own** saves the answer.
- **Agent access.** Only `GET /api/library/requests` (open requests only), `GET /api/library/requests/:id` and `POST /api/library/requests/:id/fulfil` are on the agent list. Agents cannot read the library, save, change or remove pieces, or cancel requests, and they add versions only to pieces an agent made. Each answer is logged as `library-fulfil` with ids only. Using a piece in a page stays owner-only, as before.
- **Not done.** Pieces are not shared between computers. There is no search yet. Shaders are stored and dropped in like components; nothing checks that a shader works before it is added.

## D-035 Product plan decisions, and Stage 2a: categories, tags, licence, variants and search

**Decision (owner, 10 Dec 2026, in chat: "Go do it all for me", after the Stage 1 report and `docs/PRODUCT-PLAN.md` section 8).** The owner accepted the recommendations:

| # | Decision | Status |
| --- | --- | --- |
| D1 | Studio's own pieces are Astro plus scoped CSS with declared CSS custom-property parameters; React `.tsx` only for the React category | Accepted |
| D2 | One Library window: design pieces, with prompts reached from it | Accepted (Stage 2a adds a Prompts button; full tabs come later) |
| D3 | Thumbnails rendered by Studio's own Chromium, first-party pieces only | Accepted (Stage 3a) |
| D4 | Shaders as plain WebGL2, no new dependency, first-party only until A4 | Accepted (Stage 3c) |
| D5 | Animations as CSS only; `motion` stays deferred (A5) | Accepted |
| D6 | Reference URLs stored as text, never fetched by Studio | Accepted (already true in D-034) |
| D7 | General React and Next.js project support: a separate proposal later | Accepted |
| D8 | "Make one like this" stays agent work, clearly labelled | Accepted (already true in D-034) |
| D9 | Merge PR #19 and close #5 to #18 as included | **Accepted by the owner on 10 Dec 2026** ("Go do these for me", in reply to the list of items waiting on the owner). Merged once GitHub CI on its head was green |
| D10 | Windows proof on the owner's computer | **Open**: needs the owner's computer (Remote Control access, or a local session) |
| D11 | BlueOak-1.0.0 `graceful-fs` licence for the test site | **Accepted by the owner on 10 Dec 2026**, in the same message. The exception stays in `scripts/licence-exceptions.json`: fixture only, indirect, permissive. Studio's own direct dependencies are unchanged |
| D12 | Delete the public `docs/design-finds` branch | Accepted. A private backup (bundle and notes) was sent to the owner first. Deleting the branch from this session was refused by the session's permission check, so the owner deletes it on GitHub |

**Stage 2a (this decision's first step).** Library format 2:
- **Category:** one of twelve (cards and boxes, buttons, navigation bars, menus, headers and heroes, footers, forms, React components, carousels, typography, animations, shaders and backgrounds), or none.
  - Fonts and heading styles default to typography, animations to animations, and shaders to shaders.
  - Components and colours start with none, and the owner picks.
- **Tags:** at most 12, each a short word of letters, digits, spaces and hyphens. They are lower-cased and de-duplicated.
- **Licence:** plain words, at most 120 characters. The default is "Your own work", or "Original, made for you by an agent".
- **Source:** the existing "made from" field, now editable by the owner.
- **Variants:** a named set of parameter values for one version of a piece.
  - Names look like `--radius`. Values are plain CSS values, checked like other library styles: no `;`, braces, URLs, `var()`, comments or escapes.
  - Owner only. Variants are stored, not applied: parameters are declared by the Stage 3 renderer, and an interface for variants before then would be a control that changes nothing.
- **Search:** every word must match the name, kind, category, tags, source or licence. It can be combined with a category filter and favourites.
  - The code lives in `src/core/library-search.ts`, with no Node or browser APIs, so the service and the interface share it.
- **Secrets:** names, sources, tags, licences and variants are scanned for secrets, like content.

**Compatibility:**
- Format 1 pieces are read with the defaults above. They are written as format 2 only when they change; reading never rewrites a file, and version hashes are untouched.
- Studio 0.1 refuses format 2 pieces as "saved by a newer Studio" rather than overwriting them.

**Agents:** no new agent routes. Variants and detail edits are owner-only (deny by default, D-033).

## D-036 Stage 3a: Studio pieces and the visual workshop

**What (10 Dec 2026, continuing D-035's "Go do it all for me").** A new library kind, **Studio piece**, and a **workshop** that edits one with real controls.

**A Studio piece** is static HTML, scoped CSS and declared parameters (`src/core/studio-piece.ts`):
- **Parameters.** Each one is a CSS custom property with a label, a type and a group.
  - Types: length, colour, number, time, easing, select and shadow.
  - Groups: corners, spacing, size, colours, border, shadow, text, opacity, hover and press, motion, and animation.
  - Lengths, numbers and times must declare a range.
- **No decorative controls.** A parameter the CSS never uses as `var(--name)` is refused when the piece is saved. The e2e test also checks, for every control of every starter piece, that changing it changes a painted computed style (not a custom property) at rest, hovered, pressed or with keyboard focus. **Correction (11 Dec 2026):** the first version of this check also counted custom properties (`--name`), which Chrome lists in computed styles and every element inherits, so it could not fail. With custom properties left out, Simple nav bar's "Maximum width" changed nothing at its top value (1440 px is wider than the preview frame) but does at its bottom value, so the test now tries the other end of a numeric range before calling a control decorative, and records which value it used.
- **Values** are checked for their type and range on every save, every variant and every preview. Anything that could end a declaration or load something is refused: `;`, braces, `<`, `>`, backslashes, comments, `url()`, `var()` and `expression()`.
- **Markup** is static only:
  - Refused tags: script, frames, object, embed, link, meta, base, style and template.
  - Also refused: `on...` handlers, inline `style=""`, attributes that load or send anything, and script URLs.
  - Links and sources must be `#...` or an inline image.
- **CSS** refuses `@import`, `@font-face`, outside `url()`, expressions and escapes.
- **D1 fit.** Static HTML with classes is valid Astro markup, so Stage 3b can insert a piece as an `.astro` component with its scoped `<style>`, through the existing reviewed drop-in, without converting it.

**Previews.** Every preview (library card, workshop desktop and workshop 390 px) is an iframe with `sandbox=""`:
- no scripts and an opaque origin;
- the piece's own CSP: `default-src 'none'; style-src 'unsafe-inline'; img-src data:`.
- Nothing can run or be fetched, even if a check above missed something.
- Links in a preview lose their `href` and stay keyboard-focusable. The saved piece keeps them. A srcdoc page resolves `#book` against Studio's own address, and Studio's CSP (`base-uri 'none'`, which srcdoc inherits) rules out a `<base>` tag. So clicking a link replaced the preview with an error page; the new e2e test found this. Forms are already stopped by the sandbox.

**Changed from D3; confirmed by the owner (10 Dec 2026, in chat: "Whatever works", in reply to "D3 change OK or keep Chromium thumbnails").** D3 said Studio would render thumbnails with its own Chromium. Stage 3a uses the same sandboxed, script-free iframe for thumbnails instead:
- no extra browser process and no new dependency;
- thumbnails are always current;
- the containment is the same.

Chromium-rendered images can still be added later if the live previews prove too slow in a large library.

**Starter pieces (`src/core/starter-pieces.ts`).** Four originals written for Studio: Soft card, Pill button, Simple nav bar and Pulse badge.
- They are added by the owner with **Add Studio starter pieces**: once, matched by name. Pieces the owner removed stay removed.
- Licence: "Studio original (written for Website Studio)".
- Every one respects `prefers-reduced-motion`.
- The full collection, about three per category, is Stage 2b.

**The workshop (`ui/src/Workshop.tsx`):**
- Controls are generated from the parameters and grouped:
  - sliders with a value box for lengths, numbers and times;
  - a colour picker with a value box for colours;
  - presets plus a `cubic-bezier()` box for easing;
  - a list for select;
  - a box for shadows.
- Live previews at desktop width and at exactly 390 px.
- Invalid values are marked and cannot be saved. The previews keep the last valid values.
- Variants use the D-035 variants API and are kept per version. **Save as variant** stores only the values that differ from the defaults. **Load**, **Remove** and **Reset to defaults** are there too.
- For Studio pieces, variants may only set declared parameters, each checked for its type.

**API and agents.** One new owner-only route, `POST /api/library/starters`. No agent routes. Agents can still answer "make me one like this" requests for a Studio piece: the handoff text describes the JSON form, and the service checks it like any other piece.

**Not in 3a:**
- inserting a piece into a page (3b);
- script-enabled shaders (3c);
- Chromium thumbnails (see above).

## D-037 Stage 3b: add a Studio piece to a page

**What (10 Dec 2026, continuing "Go do it all for me" and "Keep going").** In the workshop, **Add to my page** turns the piece, with the values on screen or a saved variant, into a new Astro component and proposes it through the existing reviewed drop-in (C3, D-031). Nothing is written until the owner approves.

**What is written (`src/core/piece-insert.ts`):**
- A new file `src/components/<Name>.astro`. The name comes from the piece and the variant in PascalCase, for example `SoftCard` or `SoftCardSunny`.
  - The frontmatter holds one comment: the piece's name, version, variant, licence and the date it was added. Nothing else of Studio's goes into the project: no Studio attributes, no script, no package.
  - Then the piece's markup, unchanged.
  - Then a scoped `<style>`: the values as custom properties on the piece's outer class, then the piece's own CSS.
- An import and one usage on the page, above, below or inside the selected element. This reuses the C3 placement code (`placeUsage()` in `insert.ts`, split out of `planInsert()` with no change in behaviour; `insert.test.ts` still passes unchanged).

**Checks before anything is proposed:**
- The piece and every value pass the D-036 checks again on the server.
- The markup must have exactly one outer element with a plain class (where the values go), and no `{` or `}` (Astro would read them as code).
- The new component must parse as Astro.
- The selected element must be in a page or component under `src/` and rendered once (not in a loop, condition or expression).
- If `src/components/<Name>.astro` already exists, Studio reuses it only when it is byte-for-byte the same; otherwise it refuses and does not overwrite.

**Review, check and revert.** The same InsertionStore as C3:
- The review lists the new file and the page change.
- After approval Studio reloads the preview and looks for the piece's outer element. An `.astro` component's usage is not marked in the preview, so the check uses the outer element's ID in the new component's own file.
- **Revert** removes the component file and puts the page back byte-for-byte (unit test and e2e test).

**Who can do it.** One new owner-only route, `POST /api/projects/:id/insert/piece`. It is not open to agent keys. It needs the dev server running, as C3 does.

**Use its look on an existing element (second part of 3b).** In the workshop, **Use its look on the selected element** takes the styles of the piece's outer element, with the values filled in, and hands them to the same path as the Library's "Use as background" (D-034):
- They become ordinary pending edits on the selected element. Each one goes through the impact check, the browser's confirmation, the destination rule (token first, then the scoped style block, then a named CSS file), the diff review and approval.
- Only what Studio's inspector edits on an existing element is used: colour, background colour, font family, size and weight, line height, padding and corner radius (`pieceLook()` in `studio-piece.ts`). A `background` shorthand that is a plain colour counts as background colour.
- Everything else is listed in the workshop as not used, never written another way: borders, motion, hover and press rules, styles of inner parts, and layout (display, width, gap).
- `@media` blocks in the piece are left out.

**Extended 12 Dec 2026 (owner: finish apply effects and type, keep the same screen).** Shadow and opacity on the outer element are included in `pieceLook()`, because the inspector already edits them and they do not replace the element's states. Hover, press, transition and movement stay listed and are not written onto the existing element: copying them would drop the piece's `prefers-reduced-motion` rule. Adding the piece is how those effects go on the page. Font family is chosen from faces already on the computer (`system-ui`, `sans-serif`, `serif`, `monospace`, Georgia, Consolas). No font is downloaded.

**Not in 3b:**
- pieces with scripts (3c);
- the full piece collection (2b).


## D-038 Stage 2b: the starter collection

**What (10 Dec 2026, continuing the owner's "Go do these for me, and do this overnight until fully complete").** Studio's starter pieces grow from 4 to 30 (`src/core/starter-collection.ts`): three in every category that needs no script.

| Category | Pieces |
| --- | --- |
| Cards and boxes | Soft card, Feature card, Stat card |
| Buttons | Pill button, Ghost button, Arrow link |
| Navigation bars | Simple nav bar, Underline nav, Floating nav |
| Menus | Hover dropdown, Side menu, Tab bar |
| Headers and heroes | Centred hero, Split hero, Page banner |
| Footers | Simple footer, Column footer, Sign-off band |
| Forms | Contact form, Newsletter sign-up, Search field |
| Carousels | Snap card row, Name strip, Quote slider |
| Typography | Display heading, Pull quote, Article text |
| Animations | Pulse badge, Fade-up lines, Shimmer placeholder |

**Same rules as D-036:**
- Original work, written for Studio. Licence: "Studio original (written for Website Studio)".
- Static HTML, scoped CSS and declared parameters. Every parameter is used by the CSS.
- Motion respects `prefers-reduced-motion`.
- Every piece can be added to a page (D-037) and its look used on an element.

**Choices made here:**
- **Carousels without scripts.** CSS scroll snapping (Snap card row, Quote slider) and a CSS-only moving strip (Name strip) that pauses on hover. Scripted carousels come with Stage 3c.
- **Dropdown without scripts.** The Hover dropdown opens on hover and on keyboard focus (`:focus-within`), so it works with a keyboard.
- **Forms.** No `action` attribute (pieces may not send anything; D-036). The owner, or an agent, wires the form in the project after adding it. The Search field's label is visually hidden, not removed.
- **Names in pieces** (studios, partners and people in quotes) are made up and generic.
- **React and shader pieces** need scripts, so they come with Stage 3c (D4). With them the collection reaches about 36, as planned.

**Thumbnails.** Library thumbnails are now drawn at twice the size and scaled to half, so the whole piece shows on its card. The sandbox and CSP are unchanged.

**Tested:**
- The workshop e2e test changes **every control on all 30 pieces** (395 controls). Each one changes a painted computed style of the preview at rest, hovered, pressed or with keyboard focus.
- **Correction (11 Dec 2026).** The first version of this note, PR #21 to #23 and the owner's updates 10 and 11 said this was proven. It was not: the check also counted custom properties (`--name`), which Chrome lists in `getComputedStyle` and which every element inherits, so changing any control always "changed" the snapshot. The check now leaves custom properties out. With that fixed, 9 controls changed nothing at their top value: the widths and maximum widths of Name strip, Snap card row, Column footer, Sign-off band, Split hero, Simple footer, Centred hero, Underline nav and Simple nav bar, whose top values (960 to 1440 px) are wider than the preview frame. Each does change the preview at the bottom of its range, so the test now tries the other end of a numeric range before calling a control decorative, and records which value it used.
- **Also fixed:** reverting an insertion changes the page **before** deleting the component file. Before, the dev server could briefly see an import of a missing file, and Vite's error overlay could stay over the preview and block later clicks (seen in the Stage 2b full e2e run on `ce95f00`).
- Each script-free category shows three pieces with live previews.

## D-039 Stage 3c: shader pieces

**What (11 Dec 2026, continuing the owner's "Go do these for me, and do this overnight until fully complete").** Studio pieces can now carry a shader. Studio adds three original shader starters, so every category except React has at least three pieces (33 in all).

| Piece | What it draws | Shader controls |
| --- | --- | --- |
| Colour drift | Two colours drifting over a base | first colour, second colour, base, speed, softness |
| Wave lines | Moving wave lines | background, lines, number of lines, waves across, wave height, line thickness, speed |
| Glow and grain | A drifting, pulsing glow with film grain | glow, background, glow size, grain, drift speed, pulse length |

**How it works:**
- A shader piece is a normal Studio piece (markup, scoped CSS, declared parameters). It also has a GLSL ES 3.00 fragment shader body, at most 8,000 characters.
- **The piece supplies no JavaScript.** Studio's fixed WebGL2 runner (`src/core/shader-runtime.ts`, about 3.6 KB) is the only script. It does four things:
  - draws a full-screen triangle into each `<canvas>` inside the piece;
  - reads the uniform values from the piece's CSS custom properties, so the workshop controls, variants and "Add to my page" work as they do for static pieces;
  - makes no requests and loads nothing;
  - with reduced motion, draws one still frame. Without WebGL2, it hides the canvas so the piece's CSS background shows.
- A parameter counts as used if the CSS has `var(--name)` **or** the shader reads `u_name` (`--wave-speed` becomes `u_wave_speed`). A shader can read numbers, colours, lengths and times. Times are sent in seconds.
- **The shader is checked:** plain ASCII, no `#` lines (Studio writes the version and precision), a `void main()`, and a `<canvas>` in the markup.

**Previews:**
- A `srcdoc` frame inherits Studio's own CSP, which blocks inline scripts. So shader previews are served by Studio at `/piece-frame/<32 hex key>`.
- The page's header CSP is `default-src 'none'; script-src 'nonce-…'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts`.
- It is shown in an iframe with `sandbox="allow-scripts"`, so it has an opaque origin: no access to Studio, its storage or its session key.
- Only the owner can create one (`POST /api/piece-frames`). Keys are random, kept in memory, expire after 15 minutes, and at most 200 are kept.
- Previews keep the drawing buffer and expose the runner's draw function as `wsShaderStill`, so tests can compare pixels. Neither is written into projects.

**Adding a shader piece to a page (D-037 path):**
- The component gets the runner as one `<script is:inline>`, pointed at the piece's outer class.
- The review shows a warning on that line: it runs a small script in visitors' browsers, with what it does and doesn't do, and that a site with a strict CSP may need to allow it. The owner approves it like any other insertion.
- The runner sets up each canvas once, even if the piece is used twice on a page.

**Agents:** agents cannot save shader pieces yet (`library.add`, `addVersion` and `fulfil` refuse them). Only the owner and Studio's own starters can. This keeps D4's "first-party only" until A4.

**Deferred, with reasons:**
- **React pieces.** They need a TSX compiler and a hydration path in the preview. Pasted React components already go through C3.
- **Scripted carousels.** The three CSS carousels (D-038) cover scrolling, snapping and a moving strip. A scripted one would need a general script sandbox, which Studio does not have (T15).


## D-040 Stage 4: references and imports

**What (11 Dec 2026, continuing the owner's "Go do these for me, and do this overnight until fully complete").** PRODUCT-PLAN §4.

**Screenshots on "Make me one like this" requests:**
- The owner can attach up to 4 PNG, JPEG or WebP screenshots to a request.
- **Re-encoded in the owner's browser first.** The image is drawn onto a canvas and saved again as WebP, at most 1600 px on its longer side and at most 1.4 MB. That keeps only the pixels: location, camera and editing metadata are dropped.
- **Checked again by Studio's service.** The type comes from the file's signature and must match what the page says; the width and height come from the header; limits are 1.5 MB and 4096 px a side. Anything else, an SVG for example, is refused.
- **Stored only in Studio's data folder** (`library/request-shots/<request>/<n>.webp`), never in a project, with a SHA-256 recorded. A file changed on disk afterwards is not served.
- Shown on the request as `data:` images. Studio's own CSP already allows `data:` images, and no other image source is added.
- Agents that answer requests can read them (`GET /api/library/requests/<id>/screenshots/<n>`), as they read the request itself. The hand-off text says: use them for the look only; do not copy text, logos, photos or other assets.
- Reference links are still only text: Studio never fetches them (D6).
- Creating an original from a reference is still agent work, and the interface still says so.

**Pasted code (C3), its licence and where it came from:**
- **Refused:** a licence, or a comment in the code, that forbids passing the code on. That covers "no redistribution", "personal use only", "all rights reserved", "proprietary" and "non-commercial". A component added to a site is passed on to every visitor.
- **The owner must confirm their right to use it** in three cases:
  - no licence was given, or Studio does not recognise it;
  - the licence is copyleft (GPL family);
  - the source or the code's comments look like a paid or members-only library: "premium", "licensed to", a `/pro/` path and similar.
  - The review lists the reasons and adds a tick box. The service refuses to apply without it (`rights_needed`), and the security log records that the owner confirmed.
- **No questions** for common permissive licences (MIT, Apache-2.0, BSD, ISC, 0BSD, Unlicense, CC0 and similar) and for the owner's own work.
- These are plain text checks on what was pasted. Studio never signs in to, fetches from, scrapes or bypasses any registry or paid library.
- **Kept with its details:** a new "Author" field and "Also keep it in my library". After the page change is saved, the code goes into the library as a component with where it came from, its licence, its author and the packages it needs. These are shown on the library card.

**Unchanged:** the P2-1 Markdown prompt import, and design descriptions creating requests (D-034).

## D-041 Stage 5: the workflow acceptance suite, and shadows

**What (11 Dec 2026, continuing the owner's "Go do these for me, and do this overnight until fully complete").** PRODUCT-PLAN §5.

**`tests/acceptance/workflow.test.ts` (`npm run test:workflow`)** runs the owner's 13 steps in one Studio and one recorded browser window, on disposable copies of the fixture:
1. Launching with a one-time code.
2. Importing a repository link (a local git copy of the fixture stands in for GitHub) and a local folder.
3. Restyling a card's radius, background and shadow in the inspector.
4. Inserting the Pill button from the library.
5. Customising the Simple nav bar in the workshop, then inserting it.
6. Importing a Markdown prompt.
7. Asking for an original from a reference with a screenshot. A scripted agent answers, using its own key, and the result goes into the page through the review.
8. Customising Fade-up lines' duration, distance and easing.
9. Customising Glow and grain's colours, size and speed. Checked by reading canvas pixels from a still frame drawn at a fixed time.
10. Saving a variant.
11. Restarting Studio on the same address and checking what is still there.
12. `astro build` of the edited copy.
13. Reverting everything. An edit made outside Studio to the same page, while Studio is running, must be kept.

The page is also checked at 1440 and 390 wide.

**Evidence.** The run keeps screenshots, a video (`video/`) and `workflow-results.json` under `test-artifacts/workflow-<time>/`.

**CI.** The suite runs in GitHub CI on Linux and Windows as "Workflow acceptance". The owner's own Windows run, with `docs/WINDOWS-TESTING.md`, is still D10.

**Shadows.**
- **Why:** step 3 changes a card's shadow, and the inspector could not edit `box-shadow`.
- **What changed:**
  - It is now inspected (a new "Effects" section).
  - The browser reports and confirms it like the other properties: matched rules, and a winning-declaration probe with two test shadows.
  - It is edited through the same reviewed path, with the same value checks: no `url()`, no `;`, braces or comments.
- **Tested:**
  - a unit test (`matching.test.ts`);
  - this suite, where the edit is previewed, approved, verified after reload and reverted.
