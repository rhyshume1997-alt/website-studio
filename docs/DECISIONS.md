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
