# Website Studio: Phase 0 research and architecture report (approved for build, 29 Nov 2026)

Full version with sources: https://claude.ai/artifact/DBw5ZDGxGJQXUkVji2Bh5Q
This file holds the parts the build needs. MASTER-PROMPT.md in this folder is the source of truth; this report narrows it.

## Recommendation

Build our own small local editor with an Astro adapter. Reuse libraries for the hard parts. No AI model in the routine edit path. No cost.

Key research findings (verified 29 Nov 2026):
1. Astro 7 (current 7.4.x) Rust compiler no longer emits `data-astro-source-file` / `data-astro-source-loc` in dev (per frontman.sh Astro integration docs; Astro's upgrade guide doesn't mention it). Studio must add its own source tags via a dev-only plugin that runs BEFORE Astro compiles `.astro` files. Verify this on the fixture first (T1).
2. Onlook OSS is a Mac desktop app, Windows "coming soon", edits go through an AI agent. Not a foundation.
3. Impeccable Live Mode is AI variant generation, alpha. Later only.
4. GSAP licence prohibits use in visual no-code animation builders competing with Webflow. Never put GSAP in Studio.
5. Keep agent handoff manual (copyable Markdown).

## Decisions taken (defaults, user said "build this")

- Local browser app (React + TypeScript + Vite UI, local Node service). No Tauri.
- Astro only for now (`.astro` plus React islands).
- Files are the source of truth; SQLite (built-in `node:sqlite`, Node 22.5+) only as a rebuildable index/log. If `node:sqlite` is awkward, plain JSON log files are fine for Phase 0.
- Style edit target order: CSS token (custom property) first, then the component's scoped `<style>` block, then a named CSS file. Never inline `style=""`.
- Phase 1 edit types (only these four): static text in `.astro`; a CSS token value; one CSS declaration on a known selector (incl. breakpoint media query); a literal prop on a React island passed in `.astro`.
- Libraries: magic-string (exact splices), postcss (CSS), @babel/parser (JSX/TSX for islands), @astrojs/compiler parse() if usable for `.astro` positions (else a careful custom scanner), Playwright for automated tests, Monaco diff only later in UI.
- Nothing pushed, no remotes, no deploy, no paid service, no client repos.

## Architecture

Three pieces:
1. Studio UI page (browser, 127.0.0.1).
2. Studio service (Node, binds 127.0.0.1 only). The ONLY thing that writes files. Typed operations only.
3. Client site's Astro dev server, run in its own folder/worktree with the exact approved command, plus a dev-only Studio integration added via a wrapper config passed with `astro dev --config <wrapper>` so nothing Studio-related is committed into the client repo. (If `--config` wrapper can't work, document why and use the least invasive alternative.)

Edit flow:
1. Plugin tags each element in `.astro` source (and JSX in islands) with an ID derived from file path + start offset (e.g. `data-ws-id`). Dev only. Production build must contain zero Studio attributes and no bridge script.
2. Service re-parses the file itself to turn ID back into an exact range; never trusts the browser.
3. Click in preview -> bridge script sends ID + computed styles to the Studio page via postMessage (origin + session nonce + schema checked). Preview never talks to the service and never gets the service token.
4. Value change -> temporary CSS override in preview only (undo/redo list). Files untouched.
5. Apply to source -> typed edit applied to in-memory copy with magic-string, re-parsed to validate, unified diff shown.
6. Approve -> service checks file hash on disk still equals the hash it read; if not, refuse (stale write) and lose nothing. Else atomic write (temp file + rename), log base and result hashes.
7. Astro reloads -> Studio reloads preview, re-finds element, compares computed value to requested -> status "verified".

Revert: only Studio-owned changes, reverse patch applied only to the exact changed range when that range still matches; unrelated edits elsewhere in the file survive.

Unsupported (label, don't edit): loop-generated repeats ("shared"), text from data/JSON/collections ("read only"), props/slots from parents unless plain string one level up, conditional branches (warn), generated/hashed classes (edit source rule only), `set:html`, client-only rendered content. Unsupported -> "Copy handoff" structured Markdown (route, viewport, screenshot path, best-guess source marked unconfirmed, user request, project rules block).

## Security (must be in code)

- Service: bind 127.0.0.1, random session token per start (header), Origin + Host checks, no CORS, CSRF token on writes.
- Approved project roots stored as canonical realpaths; every path realpath-resolved and checked inside root; symlinks escaping root refused; reject `..`.
- Commands: no shell strings; spawn program + fixed argument array; only approved commands; show exact command before first run.
- Dev server env built from scratch (no secrets, no Studio token).
- Imported prompts are inert data. Adapters declare cost model (free / limited / paid / unknown); paid or unknown can't enable without a price confirmation step. "Sandbox unavailable" disables import preview with a reason.
- Redact secrets in logs. Emergency stop kills dev server and test runs.

## Phase 0 fixture (synthetic, from scratch)

- Astro 7.4 + @astrojs/react + React 19, one local open-licence font file (or a font generated/bundled locally; no network font).
- `src/styles/tokens.css`: `--color-brand`, `--space-3`, `--font-heading`, `--size-h1`.
- `src/pages/index.astro`: heading, `.btn` link with scoped `<style>`, loop of 3 cards, one conditional block, one line of text from a JSON file, React island `<Counter label="Clicks" start={0} client:load />` with typed props.
- Second page `/contact`, one simple test, `astro build` as build check.

## Acceptance tests

| # | Test | Pass means |
| --- | --- | --- |
| T1 | Source tags on Astro 7 | 10 of 10 sampled elements resolve to the exact tag start in the file |
| T2 | Production stays clean | `astro build` output has zero Studio attributes and no bridge script |
| T3 | Select the heading | Shows `src/pages/index.astro`, line, tag `h1`, label "editable text" |
| T4 | Change heading text | One-line diff; text still there after dev server restart and browser reload |
| T5 | Change button colour via token | Diff touches one line of tokens.css; Studio lists every element using that token; colour checked after reload |
| T6 | Change button padding | One-line diff in the `.btn` rule; checked after reload |
| T7 | Change heading font and size | Diff correct; font confirmed loaded with `document.fonts`, not just named |
| T8 | Mobile-only override at 390px | Adds or edits one media query; 1440px rendering unchanged |
| T9 | React island prop | `label` "Clicks" -> "Taps"; only that attribute changes |
| T10 | Temporary edits | 3 temporary changes, file hashes unchanged, undo 2, redo 1, preview matches |
| T11 | Stale write | Script edits same file after Studio read it; Apply refused; script's edit intact |
| T12 | Revert only Studio's change | After T4 plus an outside edit, revert removes only T4's change |
| T13 | Unsupported elements | Loop card "shared"; JSON text "read only"; Copy handoff Markdown as above |
| T14 | Nothing broke | `astro build` and fixture test pass after all edits |
| T15 | Security | Outside-root path refused; symlink escape refused; wrong-origin or malformed message ignored and logged; malicious imported prompt stays inert; paid adapter can't enable without price screen; sandbox unavailable disables preview with reason |
| T16 | No outside effects | No git push / remotes; service only talked to localhost after the install |

Record for every result: exact command, versions, commit, viewport, artefact path. Tests not run are listed as NOT RUN, never claimed.

Failure criteria: T1 fails -> try fallback (parse `.astro` ourselves and match); if still not 10/10 for text, stop and report narrower options. Any diff changing more than intended lines = fail. Any write after file changed underneath = fail and stop. Studio attributes in production build = fail.

## Phase 1 (only after Phase 0 passes): minimal UI shell

Left: project picker, page list, element tree. Centre: live site iframe, Browse/Edit toggle (E), device presets 320 360 390 430 768 1024 1440 1920 + custom, before/after. Right: inspector (Text, Typography, Colour, Spacing, Layout) showing value source and label (editable / shared / read only / needs agent). Bottom: Diff, Change log, Browser errors, Dev server output. Light and dark. Only show panels that work.
