# Changelog

## Phase 2 (in progress, not released)

### P2-2 Prompt variables and context (branch `ag/p2-2-variables-context`, Checkpoint A)

- **Variable engine & context extractor (`src/core/prompt-vars.ts`):**
  - strict single-pass `{{UPPER_SNAKE_CASE}}` syntax with `{{!NAME}}` literal escaping; preserves code braces, `${...}`, `{{lowercase}}`, `{{ spaced }}` and prototype probes verbatim (no `eval`, no template engine, no recursive expansion);
  - active-project context extraction: `CLIENT_NAME`, `FRAMEWORK`, `BUSINESS_TYPE`, `WEBSITE_URL`, `REPOSITORY`, CSS `:root` colour tokens (`BRAND_COLOURS`), typography tokens and `@font-face` rules (`FONT_SYSTEM`), bounded `APPROVED_REQUIREMENTS` excerpt, and `TEST_RESULTS`;
  - selected-element context extraction (re-derived from disk, bound to `projectId` and refusing cross-project selection payloads): `SELECTED_ELEMENT`, bounded `SOURCE_CODE` excerpt, `VIEWPORT` and local `SCREENSHOT_REFERENCE`;
  - secret refusal on variable values (`400 secret_refused`, reusing safety-scan patterns, never repeating the matched value);
  - explicit review gate with **required `expectedOutgoingHash`** enforced in both UI and service (`POST /api/prompts/:id/copy-record`), recomputing and verifying the exact outgoing prompt on the server before returning it;
  - metadata-only context manifests recorded in `library/manifests.jsonl` (never bodies or filled values), strictly filtered by active project on `GET /api/prompts/:id/manifests` so global prompts never leak another project's context metadata;
  - per-revision frozen variable definitions used when filling approved revisions;
  - switching projects immediately aborts in-flight fill, manifest, inspect, detail and search requests and clears selection, excerpts, manual values and review acknowledgements.
- **Interface (`ui/src/PromptFillPane.tsx`, `ui/src/App.tsx`):**
  - **Use & fill** tab in the Prompt Library, **Use with prompt** shortcut in the Editor inspector, project context settings modal, live exact outgoing prompt preview, per-excerpt review cards, scoped copy manifest history, and honest clipboard feedback distinguishing a recorded manifest from confirmed clipboard copy (with a manual copy box and **Select all text** fallback when clipboard access is unavailable).
- **Tests:** `tests/unit/prompt-vars.test.ts` (L3, L4, L16, L18, L19 + Priority 3/4/5) and P2-2 real-browser E2E in `tests/e2e/prompts.test.ts` (L3, L4, L17, L18, delayed async races, clipboard failure & success).

### P2-1 Prompt library (branch `ag/p2-1-prompt-library`)

- **Plain-file prompt library (`src/core/prompt-library.ts`, `src/core/paths.ts`):**
  - private OS user application data folder by default outside this repository (`%LOCALAPPDATA%\WebsiteStudio\library`, `~/Library/Application Support/WebsiteStudio/library`, `$XDG_DATA_HOME/website-studio/library`), configurable via `--library-dir`, `WS_LIBRARY_DIR` or UI, with identical canonical bidirectional overlap + symlink + Windows case-insensitive validation across startup, env, settings, UI changes and subsequent project approvals;
  - versioned metadata (`formatVersion: 3`, deterministic migration from `v1` and `v2`, future versions refused);
  - in-memory search index rebuilt from files on startup (no database);
  - full prompt metadata (§17), categories, tags, favourites, duplication, Markdown round-trip export/import (`studio-prompt` JSON header requiring verified `sha256`, and plain Markdown) and project-scoped collection export with scope preview;
  - immutable, hash-locked approved revisions freezing both body SHA-256 and per-revision variable definitions (editing either creates a new draft revision; direct overwrite refused; all approved revisions verified on load and before mutations; orphan files cleaned up on partial write failure);
  - per-prompt file locking and required `expectedHash` (plus optional `expectedRevisionHash`) on all mutations;
  - service-enforced project scope on every list, read, write, compare and export endpoint, plus explicit confirmation and reviewed body hash required to convert or duplicate a project prompt into Global scope;
  - metadata-only audit log (`library/log.jsonl`) — never records prompt bodies or filled values;
  - full-library backup clearly distinguished from project-scoped export with explicit multi-project privacy warning and strict library schema allowlist; safe staged restoration defaulting to `empty-only`, recognising identical entries without rewriting, never silently overwriting approved revisions, and rolling back cleanly on interruption.
- **Interface (`ui/src/PromptLibraryView.tsx`):**
  - **Editor** / **Prompts** workspace switcher in the header, standalone usability without a project, light and dark modes, revision comparison diff view, import/export, project→global confirmation, and full-library backup/restore modals with async request cancellation on project switch.
- **Tests:** `tests/unit/prompt-library.test.ts` (L1, L2, L5, L13, L16, L19, L20, L21, L22), `tests/unit/library-safety.test.ts` (Priorities 1, 2, 3, 5) and `tests/e2e/prompts.test.ts` (real-browser E2E, added to `npm run test:e2e`).
- **Docs:** added `docs/PROMPTS.md` (including remaining storage limitations); updated `docs/ARCHITECTURE.md` and `docs/SECURITY.md`.

## 0.4.0 (30 Nov 2026), final merge conditions, not released

- **Tidy CSS:**
  - new declarations follow the file's own layout;
  - several for one rule become one rule;
  - repeated edits change the same declaration;
  - breakpoints are reused;
  - exact token values are written as `var(--token)`;
  - the narrowest existing rule that names the element is preferred;
  - for a looped variant, the other copies are never changed by default (the shared rule is a separate, explicit choice);
  - unclear insertion targets are refused.
- **Revert** undoes Studio's own declarations when a later change shares the same line, and removes empty rules Studio created.
- **Winning-declaration check:** before an edit is kept, the browser confirms the exact declaration Studio will change really decides the element's value. Stale values, changed priority, breakpoints and hover states are refused, with the reason shown.
- **Tests:**
  - `tidy-css.test.ts` (11 tests);
  - confirmation unit tests;
  - `tests/e2e/confirm.test.ts` (9 real-browser tests), now part of `npm run test:e2e`.
- **Real-site rerun** on a fresh copy: G1 to G12, the everyday requests and two revert scenarios all passed (TESTING.md, MERGE-REPORT.md).

## 0.3.0 (30 Nov 2026), response to the reviewer's "do not merge yet", not released

- **Which CSS applies, in real Astro sites** (D-023):
  - attribute selectors, `:not`, `:is`, `:where` and `:empty` are evaluated from source;
  - class lists built in loops and expressions are followed;
  - rules that depend on the layout, or on where a component is used, are matched through `<slot />` and every usage.
- **Browser confirmation:** the preview reports the rules the browser really applies to the selected copy. Studio refuses a property if the browser and the source analysis disagree.
- **New rules:** when nothing sets a property, Studio offers to add it to the element's rule or create one, shown in the diff. Never inline styles.
- **Edit levels:** change the whole palette token, one variant's value, or just the rule. Token first stays the default.
- **Check after reload** now checks the exact copy of a looped element that was edited. Temporary previews only change the copies a rule really reaches.
- **Real-site rerun:** all 12 checks passed on a fresh copy, including the brand colour and a real hero button. Coverage and details are in TESTING.md.
- **Tests:** new unit tests for selectors, loops, layouts, components, browser confirmation, new rules and variant edits. A new end-to-end test checks the browser observation is sent and that a script-added rule makes Studio refuse.

## 0.2.1 (30 Nov 2026), not released

- **Safety-check privacy:** findings no longer repeat secret-looking values. Outside web addresses keep only the host name, with paths, form IDs and query strings removed. This also covers bare domains without `https://`; that gap was found while checking this round's evidence and is now unit-tested.
- **Real-site trial:** first trial on an isolated copy of a real site, outside network cut off at the operating-system level. 10 of 12 checks passed; 2 were refused safely. Details are kept privately; the generic findings and next priorities are in DECISIONS D-021.

## 0.2.0 (29 Nov 2026), response to the independent review of `5577be3`, not released

- **Saving:**
  - saves to one file are serialised
  - the file is rechecked immediately before every replace attempt, including Windows lock retries
  - each save is journalled, so an interrupted save is recovered and reported as saved, not saved or unknown
  - shutdown can no longer hang
- **Revert:** anchored to the enclosing CSS rule or element; refuses when the original place can't be established.
- **Impact before approval:**
  - shows scope (one element, shared rule or global token), source locations, affected elements, breakpoint overrides, inherited source and explicit unknowns
  - ambiguous sources are refused
  - rule edits preview on every affected element
- **Client isolation:**
  - safety scan before approval and every start
  - Content-Security-Policy on preview pages, with violation reports
  - outside forms and links cancelled; sandboxed preview frame
  - procedure and network guard limits in docs/ISOLATION.md
- **Windows readiness:**
  - path guard refuses alternate data streams, device names and trailing dots or spaces
  - accented file names selectable; `taskkill.exe` by absolute path
  - platform test suite and docs/WINDOWS-TESTING.md. Windows NOT verified.
- **Public repository:** synthetic test secrets assembled at run time; synthetic test price with no currency; client names removed from Studio's docs.
- D-010 indirect licences approved by the owner.

## 0.1.0 (29 Nov 2026), branch `claude/hopeful-knuth-i24tzf`, not released

### Phase 0: feasibility proof (passes T1 to T16)

- Synthetic Astro 7.4.13 fixture: tokens, heading, button with scoped style, loop of cards, conditional notice, JSON-driven tagline, React island with typed props, `/contact`, local OFL font, build test.
- Source engine:
  - exact element positions from Astro's own parser
  - dev-only `data-ws-id` tagging
  - style value tracing (token → scoped style → CSS file)
  - typed edits: text, token, declaration and breakpoint, island prop
  - proposals with unified diffs
  - hash-checked atomic writes
  - JSONL change log
  - revert of Studio's own hunks only
- Local service:
  - 127.0.0.1 only, with session token, CSRF token, and Host/Origin checks
  - path guard with symlink checks
  - dev server started from an approved command with a clean environment
  - network guard
- Preview bridge with origin, nonce and schema checks. Structured manual handoff for unsupported elements.
- Gates: adapter cost model with price confirmation, inert prompt import, sandbox unavailable.

### Phase 1: minimal UI shell

- **Header:** project picker, folder check with exact-command approval, dev server start and stop, theme, emergency stop.
- **Left:** pages and element tree.
- **Centre:** Browse/Edit (E), device presets 320 to 1920 plus custom, before/after, live preview.
- **Right:** inspector with label, source, value sources and edit targets, text, island props, breakpoint option, token users, handoff.
- **Bottom:** Diff with undo/redo/review/approve, change log with check status and revert, browser errors, dev server output.
- After approval: reload, re-find the element, verify computed values, store the result.

### Tooling

- Licence check over installed packages and lockfiles for every platform.
- Unit, acceptance and end-to-end test suites. Evidence in `docs/evidence/fc3070c/`.
