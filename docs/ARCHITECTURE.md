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
3. The plugin parses the file with `@astrojs/compiler-rs` `parse()`, the same parser Astro 7 uses. It inserts `data-ws-id="<file>:<offset>:<hash8>"` after each element's tag name. The offset is the position of `<` in the original file; `hash8` is the start of the file's SHA-256. Components get no attribute. React islands get an HTML comment marker, `<!--ws-island:ID-->`, placed before them.
4. In dev the integration also sends a Content-Security-Policy with every response (only this machine; violations reported to `/__website_studio/csp-report`). It does nothing when `command !== 'dev'`. Production builds use the project's own config, so there are zero Studio attributes (T2).
5. On click, the bridge finds the nearest `[data-ws-id]`, or the island's marker comment, and sends the ID to the UI.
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

`src/core/styles.ts`. For a property on an element, Studio collects the stylesheets:

- every CSS file imported from any `.astro` frontmatter, in order
- the element's own file's `<style>` blocks (scoped, or `is:global`)

It matches selectors against what is known statically: tag, `class` (literal), `id` and ancestors in the same file. Supported selectors are simple compounds plus descendant and child combinators. State pseudo-classes are listed separately; anything else is reported as "uncertain" rather than guessed. The winner is chosen by `!important`, then specificity (scoped rules +1 class, matching Astro's `[data-astro-cid]`), then order.

Edit target, in the approved order:

1. If the winning value is exactly `var(--token)` and the token is defined in `:root` of a CSS file, the **token** is edited.
2. Otherwise the winning declaration is edited in place: the **scoped `<style>` block** or the **named CSS file**. If the winner is a shorthand (e.g. `background` for `background-color`), a longhand is added right after it.
3. If nothing sets the property, a declaration is added to the element's first-class rule in its scoped block (created if needed).
4. Breakpoint overrides: the same selector inside `@media (max-width: Npx)` in the same stylesheet as the base rule, edited if it exists, else appended.

Never inline `style=""`.

## Edit, approve, verify

```
temporary edit (browser only) → propose (service, in memory) → diff shown → approve → write → reload → verify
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
- **Verify**: the UI clears the temporary overrides, reloads the preview and finds the element again by its position in the page. It asks the bridge for computed values. Expected values are normalised by the browser itself, using a hidden probe element given the requested value. Fonts are checked with `document.fonts` (a face must be `loaded` and be the element's first family). The result is stored in `verifications.jsonl`.
- **Revert**: the reverse of a logged change. Each hunk records its enclosing lines (nearest lines above with less indentation: the CSS rule, the parent element). A location is accepted only under the same enclosing lines, and only if it is the single best match by surrounding context; otherwise the revert is refused. The revert is itself a proposal with a diff.

## Data (files are the source of truth)

`.studio-data/` (or `--data-dir`):

| File | Contents |
| --- | --- |
| `projects.json` | Approved projects: canonical real path, Astro version, config file, the exact approved command |
| `projects/<id>/changes.jsonl` | Change log: base and result hashes, summaries, hunks |
| `projects/<id>/verifications.jsonl` | Browser checks after reload |
| `security.jsonl` | Refused requests and rejected preview messages (redacted) |
| `run/<id>/blocked-requests.jsonl` | Outside requests the preview's browser refused, as reported by the browser |
| `netguard.log` | Any blocked non-local connection from a dev server (empty in all test runs) |
| `run/<id>/astro.studio.config.mjs` | Generated wrapper config |
| `prompts/*.json` | Imported prompts, stored inert |
| `screenshots/` | Handoff screenshots |

There is no SQLite index yet: JSON lines were enough for Phase 0 and 1 (DECISIONS D-006).

## Interface (Phase 1)

Only working panels are shown:

- **Header:** project picker, Add project (check, then approve the exact command), dev server status and start/stop, theme, emergency stop.
- **Left:** pages, element tree (tagged elements only).
- **Centre:** Browse/Edit (E), presets 320 to 1920 plus custom width, before/after, reload, the live iframe.
- **Right:** label and reason, file:line, Text, island props, "Applies to" (all sizes or up to the current width), Typography, Colour, Spacing, Layout. Each property shows its value source, the current computed value and what an edit would change. "Who uses --token?" lists elements on the page and rules in source. There's a read-only source excerpt and a handoff button.
- **Bottom:** Diff (temporary changes, undo/redo, review, approve), Change log (with check status and revert), Browser errors (including rejected messages), Dev server output.

Not built yet: resizable panels, contrast warnings, Monaco, side-by-side devices, touch emulation and reduced-motion modes, git status, undo of saved changes other than revert.

## Framework compatibility (as tested)

| Capability | Astro 7.4 `.astro` | React island (in `.astro`) | Inside React components | Next.js / Vite React |
| --- | --- | --- | --- | --- |
| Element selection and source location | yes | island usage | no (deferred) | not started |
| Static text | yes | no | no | no |
| Tokens / declarations / breakpoints | yes (CSS, scoped `<style>`) | no | no | no |
| Props | n/a | plain string literal props | no | no |
| SCSS / `lang` styles, Tailwind classes | no (styles with `lang` are skipped) | no | no | no |
