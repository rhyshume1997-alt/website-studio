# Architecture

Status: implemented for Phase 0 and Phase 1 on Astro 7.4.13. Commit references are in [TESTING.md](TESTING.md).

## Three pieces

```
 Browser tab: Studio UI (http://127.0.0.1:4317)          Browser iframe: client site (http://127.0.0.1:4321+)
 ┌───────────────────────────────────────────┐ postMessage  ┌──────────────────────────────────────────┐
 │ React UI  ── PreviewClient ── EditSession │ ◄──────────► │ bridge.js (dev only, injected by Astro)  │
 │     │ fetch + session token + CSRF        │ origin+nonce │ overlay, selection, temp overrides,      │
 └─────┼─────────────────────────────────────┘ +schema      │ verification, token users, element tree  │
       ▼                                                     └──────────────────────────────────────────┘
 Studio service (Node, 127.0.0.1 only)                                ▲ serves
 ┌────────────────────────────────────────────┐   spawn (no shell)    │
 │ HTTP API: typed operations only            │ ────────────────────► Astro dev server (client's own Astro)
 │ core: parse, trace, plan, propose, apply   │   clean env,          node --import netguard astro dev
 │ path guard, change log, gates              │   netguard            --config <wrapper outside repo>
 │ the ONLY writer of project files           │                       + dev-only integration (tags source)
 └────────────────────────────────────────────┘
```

- The **UI** never touches files. It calls the service with a per-start session token, and a CSRF token on writes.
- The **preview** never talks to the service and never sees the token. It only exchanges validated `postMessage`s with the UI.
- The **service** re-derives everything from the files on disk. It never trusts IDs or values from the browser.

## Source mapping

1. When Studio starts a dev server, it writes a wrapper config into its own data folder: `.studio-data/run/<project>/astro.studio.config.mjs`. The wrapper imports the project's `astro.config` unchanged and adds `studioIntegration()`. Astro is started with `--config <path relative to the project>`, because Astro joins that value onto the project root.
2. The integration adds a Vite plugin (`enforce: 'pre'`, `apply: 'serve'`) with a **`load`** hook for `.astro` files. Astro compiles in its own `transform` hook, so `load` is the step that happens before compilation.
3. The plugin parses the file with `@astrojs/compiler-rs` `parse()`, the same parser Astro 7 uses. It inserts `data-ws-id="<file>:<offset>:<hash8>"` after each element's tag name. The offset is the position of `<` in the original file; `hash8` is the start of the file's SHA-256. Components get no attribute. React islands get an HTML comment marker, `<!--ws-island:ID-->`, placed before them. A component usage rendered on the server (no `client:` directive, slice C1) gets a start and an end marker around it, `<!--ws-use:ID-->` and `<!--/ws-use:ID-->`, so nothing is passed into the component. Only usages Studio can safely mark get them:
   - imported from a file that isn't `.astro` (an Astro component's own elements are already tagged in its own file);
   - not at the top level of the page (that is a layout, and a comment there would come before `<html>`);
   - not inside a loop, a condition or an expression;
   - no `slot` attribute and no spread (a comment would move into the parent's default slot);
   - not inside `<title>`, `<textarea>`, `<script>` or `<style>`, where a comment would show as text.
4. In dev the integration also sends a Content-Security-Policy with every response (only this machine; violations reported to `/__website_studio/csp-report`). It does nothing when `command !== 'dev'`. Production builds use the project's own config, so there are zero Studio attributes (T2).
   After Studio saves a file, the service calls the integration's `/__website_studio/settle` endpoint (POST, with the session nonce) before the UI reloads the preview. It waits until the dev server has handled the save (at most 3 seconds), lets requests that are already running finish (at most 5 seconds), then drops every cached stylesheet and the saved file's own modules. Without this, a stylesheet request that was running during the save could be cached with the old CSS and served on every reload (see `docs/TESTING.md`, "Stale CSS after save"). It only clears caches in the dev server's memory and writes nothing to the project. The preview page also knows the nonce, so it could call this endpoint too; the worst it could do is make the dev server rebuild its CSS.
5. On click, the bridge finds the island's marker comment, or else walks up to the nearest element that is either tagged (`[data-ws-id]`) or the first element after a `ws-use` start marker, and sends the ID to the UI. A usage counts only if its end marker follows, so a component that rendered no element never claims the next element on the page.
6. The service parses the ID and checks the path is inside the approved root. It re-reads the file and checks the hash, so a stale preview is refused, then re-parses and finds the element whose tag starts at that offset. Parser offsets are checked against the source text (`<tag` must be at the offset) and anything else fails closed.

Positions from `compiler-rs` are UTF-16 offsets, verified with curly apostrophes, accents and emoji.

## What an element is (labels)

| Label | Meaning | Text edit | Style edit |
| --- | --- | --- | --- |
| editable text | Single static text child in this file | yes | yes |
| style only | Mixed content or no text | needs agent | yes |
| shared | Inside a loop (`.map(...)` and similar) | no (handoff) | yes: changes every copy, said in the UI |
| read only | Text from an expression; a data file is named when traceable (e.g. `site.json`) | no (handoff) | yes |
| island | React component with `client:*` | plain string props only | no |
| (conditional) | Inside `&&` or `?:` | yes, with a warning | yes |

## Where a style value comes from

`src/core/styles.ts`, `css.ts`, `context.ts` and `impact.ts`. For a property on an element, Studio collects the stylesheets:

- every CSS file imported from any `.astro` frontmatter, in order;
- the element's own file's `<style>` blocks (scoped, or `is:global`);
- the `is:global` blocks of the layouts and components the element sits inside.

**What Studio knows about the element** (`astro-source.ts`, from source only):

- tag, `id`, and every attribute written as a fixed value; attributes set by code are marked as unknown;
- the class list. Class lists built from literals, template literals, `? :`, `&&`, `+` and `class:list` arrays or objects become a short list of possible class lists (variants), e.g. `` `card${i === 0 ? '' : ' card--featured'}` `` gives `card` or `card card--featured`. A variable, function call or spread means "unknown";
- whether it is empty (for `:empty`).

**Where it sits** (`context.ts`). In Astro a page's markup is placed in a layout's `<slot />`, and a component's markup appears wherever the component is used. Studio follows both: a component usage leads to the matching slot (named or default) and the layout elements around it; the top of a component file leads to every place it is used. Each route to `<html>` is a chain of ancestors. If a chain can't be followed (a component from outside the project, no slot), it is marked incomplete.

**Matching** (`css.ts`). Selectors are parsed into compounds and combinators. Supported: type, class, id, attribute selectors with every operator and the `i` flag, `:not`, `:is`, `:where`, `:empty`, `:root`, `:link`, descendant and child combinators. Each test gives yes, no, state (hover, focus, pseudo-elements) or unknown. Siblings (`+`, `~`), structural pseudo-classes, attributes Studio can't see, and missing ancestors give unknown. A rule matches a looped element only if every class-list variant agrees. Scoped rules only reach elements of their own component. Global rules must give the same answer on every chain; if they don't, the answer depends on where a component is used, which is unknown.

The winner is chosen by `!important`, then specificity (`:where` counts zero; `:is`/`:not` take their most specific argument; scoped rules +1 class, matching Astro's `[data-astro-cid]`), then order. Studio refuses when an unknown rule might win, when two equal-priority rules sit in different stylesheets, or when the class list comes from code.

**Browser confirmation.** When an element is selected, the bridge reports which stylesheet rules the browser really applies to that exact copy, per property, and its class list. Studio's own preview styles are skipped. The service:

- uses the class list to pick the loop variant that was clicked (refusing if it isn't one Studio predicted);
- compares the browser's rules (file and selector, Astro's scoping attributes removed) with its own answer for each property. Any difference, an inline `style` attribute, a rule inside `@supports`/`@layer`, or a stylesheet the browser can't read makes that property not editable, with the reason shown.

The observation is untrusted input: the service checks its shape and size before using it.

**Edit levels**, widest first. The first is the default (token first, as approved). The UI shows a choice when there is more than one.

1. **Token:** the winning value is `var(--x)` and the definition that applies here is on `:root` in a CSS file. Changes everything that uses it. Other definitions of the same token (another selector, inside `@media`) are listed and left unchanged.
2. **Variant:** the definition of `--x` that applies here is on another rule (e.g. `.card--featured { --card-bg: ... }`). Changes only that variant. The global palette is not changed. Chains of variables are followed (up to 5).
3. **Rule:** the winning declaration in its scoped `<style>` block or named CSS file. If the winner is a shorthand, a longhand is added after it.
4. **Adding a declaration** (nothing sets the property yet). In order of preference:
   - **Narrowest existing rule.** Among existing rules that certainly reach the element and name it by class or id (not `*`, `p` or `main h1`), Studio picks the one that reaches the fewest elements. For a loop copy, the rule must not reach the other copies. Two equally good rules are refused, not guessed.
   - **New rule.** Studio creates one only when no such rule exists. The selector is the copy's own class for a loop, else the element's first class, else its `id`, else its nearest classed parent in the same file plus the tag. It goes in the component's own `<style>` block, else in a stylesheet that is imported on every route to the element. If no stylesheet is certain to apply, Studio refuses.
   - **Shared.** A rule that would also change the other copies of a looped element is offered separately, labelled with its real scope. It is never the default. If it is the only option, the person must choose it explicitly.

Breakpoint overrides use the same selector inside `@media (max-width: Npx)` in the same stylesheet as the base rule (or the chosen insertion target). An existing rule there is edited or added to, an existing `@media` block with the same condition is reused, and otherwise one is appended.

**Keeping the CSS tidy** (D-024):
- New declarations and rules follow the stylesheet's own layout. In a file written with one rule per line, they are written on one line too.
- Several new declarations for the same rule in one review are combined into one rule (`planEdits`).
- Repeated edits find what the last edit wrote and change it in place.
- A value equal to an existing global colour, spacing or radius token (and only one) is written as `var(--token)`.
- Studio never reorders or reformats CSS it isn't changing.

**Winning-declaration check** (D-024). Matching rules is not enough: before a temporary edit is kept, the interface asks the preview to confirm the exact declaration Studio plans to change. The service's plan names it (file, style block, selector, `@media`, position among same-selector rules, property, current value). The bridge:
- sets a test value there (or inserts the planned rule at the same place, with the component's scope attribute);
- checks the clicked element's computed value changes to it;
- restores everything at once.

Studio's own preview styles and the element's transitions are switched off during the check. It refuses when:
- the browser's value differs from the file (stale);
- another declaration wins at this width (specificity, order, `!important`, a breakpoint, or a hover or focus state, which it names);
- the rule can't be found exactly.

The proposal must carry the confirmation for the same target and the same file contents. Otherwise it is refused, for example if a stylesheet changed after the check. Edits without a browser observation (the API, tests) use the source analysis only; the interface never offers them.

**Revert** restores the exact lines when it can. If a later change shares the lines (common in one-line CSS), it undoes Studio's own recorded operations instead: it restores a value Studio set, or removes a declaration Studio added. It refuses if any operation can't be found exactly once. Either way, rules and `@media` blocks that Studio created and that the revert leaves empty are removed. Empty rules that were already empty are left alone.

Never inline `style=""`.

## Edit, approve, verify

```
temporary edit (browser only) → propose (service, in memory) → diff shown → approve → write → wait until the preview shows the saved change → verify once
```

- **Temporary edits** (`ui/src/edit-session.ts`): a list with undo/redo. The bridge shows them as `!important` override rules (a token override on `:root`, or an override on the element's `data-ws-id`) and as text swaps. Files are untouched.
- **Propose** (`src/core/changes.ts`): each typed operation becomes exact splices. The splices are applied to the file content with `magic-string`. The result must re-parse (Astro or postcss) or it is refused. One proposal per file, with a unified diff (`diff` package) and the base SHA-256.
- **Apply** (serialised per file):
  1. Re-read the file. If the hash differs, refuse with `stale_write`.
  2. Journal the change as started in `changes.jsonl`.
  3. Write a temp file in the same folder and fsync it.
  4. Immediately before each rename attempt (including Windows lock retries), check the original's hash again.
  5. Rename over the original.
  6. Re-read to confirm, then journal the commit.

  Interrupted saves are resolved from the file contents on the next history read.
- **Impact** (`src/core/impact.ts`): each planned edit carries its scope (element, shared rule, global token), source locations, known affected elements across the project, breakpoint overrides, inherited source and explicit unknowns. Ambiguous sources are refused in `analyse()` (`styles.ts`).
- **Wait for the preview** (D-028). Saving and checking are separate steps. After the write, the service returns what the preview must show:
  - each saved CSS declaration (file, style block, selector, `@media`, property, value);
  - for an `.astro` file with no CSS change, the file's new content hash, which every element's `data-ws-id` carries.

  The UI reloads the preview and asks the bridge, read-only, whether the page shows them.
  - If a reload still shows the previous version, the UI asks the service to sync. The service makes the dev server drop its cached modules for exactly those files, through a dev-only endpoint with a secret token. The UI then reloads and checks again.
  - Checks are paced at 250 ms, 500 ms, then 1 s, up to 15 s in total.
  - If the evidence never arrives, the save is reported as **not verified**, never as a mismatch, and nothing is rolled back.
- **Verify** (once the preview shows the saved change): the UI clears the temporary overrides and finds the element again by its position in the page. It asks the bridge for computed values. Expected values are normalised by the browser itself, using a hidden probe element given the requested value. Fonts are checked with `document.fonts` (a face must be `loaded` and be the element's first family). The value is checked once. The outcome is stored in `verifications.jsonl` as `verified`, `mismatch` (the preview had the saved change but renders a different value) or `not-ready`.
- **Revert**: the reverse of a logged change. Each hunk records its enclosing lines (nearest lines above with less indentation: the CSS rule, the parent element). A location is accepted only under the same enclosing lines, and only if it is the single best match by surrounding context; otherwise the revert is refused. The revert is itself a proposal with a diff.

## Add a component (slice C3)

```
paste → plan (service, in memory) → syntax check (dev server's own Vite) → package lookup (npm) → review → approve files (+ packages) → write all together → reload → found in the preview
```

- **Plan** (`src/core/insert.ts`): the input is one component file, or a shadcn-format registry item pasted as JSON. Studio reads it as text and runs nothing.
  - **File paths are Studio's choice, never the input's.** Only the file name is kept; it goes to `src/components/`, `src/components/ui/`, `src/lib/` or `src/hooks/` by its registry type.
  - **Imports.** `@/...` aliases become relative paths, so no project config changes. If the code imports `@/lib/utils` and the project has none, Studio adds the standard `cn` helper (and its packages `clsx` and `tailwind-merge`).
  - **Refused:** Node modules, imports that are neither in the paste nor in the project, an existing file with different content, a name the page already imports from elsewhere, and elements inside loops or conditions.
  - **Warned about** before approval: fetch and other network APIs, outside URLs, `eval`, `new Function`, `dangerouslySetInnerHTML`, cookies and storage, `process.env`, `require` and dynamic `import()`.
  - **`client:` directive** (D-031, decision 6): `client:load` only when the code plainly needs the browser: a `"use client"` line, React state or effect hooks, event handlers, or an animation package. A CSS-only hover effect stays server-rendered.
  - **The page edit.** The import goes after the frontmatter's last import (a frontmatter is created if there is none). The usage goes above, below or at the end of the selected element, with its indentation. The result is re-parsed with Astro's parser, and the new usage must be found at the planned offset.
  - **Provenance.** Each new code file starts with a two-line comment: the date, the source and the licence as the owner gave them. Nothing else is added and nothing names Studio.
- **Syntax check** (`src/integration/check-code.ts`, `POST /__website_studio/check-code` with the session nonce): the dev server parses each new file with the project's own Vite (`transformWithOxc`). Nothing is run or written. A syntax error stops the plan.
- **Packages** (`src/service/packages.ts`): `npm view` gives the exact version, licence and install scripts. A package with an install script is refused. A licence other than MIT, ISC, Apache-2.0 or BSD is shown as a warning. The owner approves the files and the packages separately.
- **Apply** (`src/core/insertions.ts`):
  1. Lock every file involved and check each is still exactly as reviewed.
  2. Back up every file that will change, and journal "started".
  3. Install the packages (`npm install --save-exact --ignore-scripts`), then write the files.
  4. If anything fails, put every file back from the backups and re-sync `node_modules`, then journal "rolled back". Otherwise journal "committed".
- **Check after reload**: the UI reloads the preview and asks the bridge for its element list. The new usage must be there under the ID the plan predicted.
- **Revert** of an insertion:
  - The page is undone with the same hunk-based revert as other changes, so later edits elsewhere in the page survive.
  - New files are deleted only if unchanged, and folders Studio created are removed if empty.
  - `package.json` and the lockfile are restored from the backup only if they are unchanged since the insertion, then `npm install --ignore-scripts` re-syncs `node_modules`.

## Open a site from a link (D-032)

```
paste a link -> what it is (repository / website) -> new copy in StudioWork -> normal check and approve -> edit
```

- **What a link is** (`src/core/site-link.ts`): `github.com/owner/repo` (also `.git`, `/tree/branch/folder` and `git@github.com:`) is a repository. Any other public http(s) address is a website. Links with a user name or password, local and private network addresses, and other schemes are refused.
- **Repository** (`src/service/importer.ts`), each step shown on screen:
  1. `git clone --depth 1 --single-branch --no-tags` into a new folder under `StudioWork` (symlinks checked out as plain files, `file` and `ext` protocols off). The owner's normal git sign-in handles private repositories.
  2. `git remote remove origin` in the copy.
  3. Env files, keys, credential files, `.vercel`, `.netlify` and `.npmrc` files with tokens are left out.
  4. Astro sites are found (the top folder and up to three levels down). With more than one, the owner picks.
  5. `npm ci --ignore-scripts` where the lockfile is (or `npm install --ignore-scripts` without one).
- **Website linked to a repository**: Studio asks once which repository the site comes from and keeps the answer in `site-links.json` in its data folder. After that the website address works like the repository link.
- **Website rebuilt**:
  1. Capture (`src/service/capture.ts`): Playwright's Chromium visits up to 30 same-site pages (links found on the pages, no queries, no admin or cart paths), scrolls each to load lazy images, and reads the rendered page. The page's own scripts run while reading, but every request is limited to GET and HEAD on public addresses, with analytics refused. In the page, Studio takes a copy of the body without scripts, `on*` handlers, comments or attributes Astro would misread, and marks braces and URLs so nothing needs re-parsing.
  2. Rebuild (`src/core/rebuild.ts`, pure): one `.astro` page per address, `src/layouts/Site.astro` with the head and the stylesheets every page shares, `SiteHeader.astro` and `SiteFooter.astro` when they are identical on every page, the other stylesheets imported by their pages, and images, fonts and icons in `public/site-assets/`. Stylesheets keep their `url()`s pointing at the local copies, and captured `@import`s are inlined.
  3. Every `.astro` file is parsed before anything is written. The files go into a new folder, then `npm install --ignore-scripts` installs Astro.
- **Then** the folder goes through the same check (safety scan, exact command) and approval as a folder the owner typed in. Nothing about the copy is special after that.

## Data (files are the source of truth)

`.studio-data/` (or `--data-dir`):

| File | Contents |
| --- | --- |
| `projects.json` | Approved projects: canonical real path, Astro version, config file, the exact approved command |
| `projects/<id>/changes.jsonl` | Change log: base and result hashes, summaries, hunks |
| `projects/<id>/verifications.jsonl` | Browser checks after reload |
| `projects/<id>/insertions/insertions.jsonl` | Component insertions and their reverts: files, hashes, packages, page hunks |
| `projects/<id>/insertions/backups/<id>/` | Copies of every file an insertion or revert changed, taken before it changed them |
| `security.jsonl` | Refused requests and rejected preview messages (redacted) |
| `run/<id>/blocked-requests.jsonl` | Outside requests the preview's browser refused, as reported by the browser |
| `netguard.log` | Any blocked non-local connection from a dev server (empty in all test runs) |
| `run/<id>/astro.studio.config.mjs` | Generated wrapper config |
| `settings.json` | Studio settings (such as a custom library folder path) |
| Private library folder (`--library-dir`, `WS_LIBRARY_DIR`, or OS user app-data default outside the repository) | Prompt library (`library.json`, `prompts/<id>/prompt.json`, `prompts/<id>/revisions/<n>.md`, `log.jsonl`, `manifests.jsonl`), validated to never overlap this repository or any approved project in either direction. See [PROMPTS.md](PROMPTS.md) |
| `screenshots/` | Handoff screenshots |

There is no database: search over the prompt library uses an in-memory index rebuilt from files on startup (DECISIONS D-006, D-026).

## Interface (Phase 1, P2-1 and P2-2)

Only working panels are shown:

- **Header:** project picker, Add project (check, then approve the exact command), dev server status and start/stop, theme, emergency stop.
- **Left:** pages, element tree (tagged elements only).
- **Centre:** Browse/Edit (E), presets 320 to 1920 plus custom width, before/after, reload, the live iframe. In Edit mode the selected element has drag handles: right edge for width, bottom edge for top and bottom padding. They are shown only where the inspector could edit that property, and a release becomes an ordinary temporary style edit.
- **Right:** label and reason, file:line, Text, component props (islands and server-rendered usages), "Applies to" (all sizes or up to the current width), Typography, Colour, Spacing, Layout. Each property shows its value source, the current computed value and what an edit would change. "Who uses --token?" lists elements on the page and rules in source. There's a read-only source excerpt and a handoff button.
- **Bottom:** Diff (temporary changes, undo/redo, review, approve), Change log (with check status and revert), Browser errors (including rejected messages), Dev server output.

- **Header:** workspace switcher (**Editor** / **Prompts**), project picker, Add project (check, then approve the exact command), dev server status and start/stop, theme, emergency stop.
- **Editor workspace:**
  - **Left:** pages, element tree (tagged elements only).
  - **Centre:** Browse/Edit (E), presets 320 to 1920 plus custom width, before/after, reload, the live iframe.
  - **Right:** label and reason, file:line, Text, island props, "Applies to" (all sizes or up to the current width), Typography, Colour, Spacing, Layout. Each property shows its value source, the current computed value and what an edit would change. "Who uses --token?" lists elements on the page and rules in source. There's a read-only source excerpt, a handoff button and a **Use with prompt** shortcut.
  - **Bottom:** Diff (temporary changes, undo/redo, review, approve), Change log (with check status and revert), Browser errors (including rejected messages), Dev server output.
- **Prompts workspace (P2-1 and P2-2):**
  - **Left:** search, scope/favourite/category/tag/state filters, create, Markdown import, collection export, library location and backup/restore.
  - **Main:** revision selector, immutable approved revisions, Markdown editor, **Use & fill** variables workbench (active project CSS tokens, selected element and bounded source/requirements excerpts, secret refusal, explicit review checkboxes, exact outgoing prompt preview and metadata-only context manifests), line-by-line revision comparison, metadata and variable declarations, duplication and individual export.

Not built yet: resizable panels, contrast warnings, Monaco, side-by-side devices, touch emulation and reduced-motion modes, git status, undo of saved changes other than revert.

## Framework compatibility (as tested)

| Capability | Astro 7.4 `.astro` | React island (in `.astro`) | Inside React components | Next.js / Vite React |
| --- | --- | --- | --- | --- |
| Element selection and source location | yes | island usage; server-rendered usage of a non-`.astro` component (C1) | no (deferred) | not started |
| Static text | yes | plain text between the tags of a server-rendered usage (C1); not for islands | no | no |
| Tokens / declarations / breakpoints | yes (CSS, scoped `<style>`) | no (refused on usages: change props or class names instead) | no | no |
| Props | n/a | existing plain string literal props, islands and server-rendered usages (C1); adding props is not supported | no | no |
| SCSS / `lang` styles | no (styles with `lang` are skipped) | no | no | no |
| Tailwind classes (C2) | plain `class` strings that already use utilities, whole-word swaps from a known list | plain `className`/`class` strings on server-rendered usages; islands use the prop | no | no |
