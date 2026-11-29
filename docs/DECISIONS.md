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

**Approval:** approved approach. This finding is for your information.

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

## D-010 Indirect licences outside the allowed list: NEEDS YOUR APPROVAL

**Facts:** every package Studio chose directly is MIT, Apache-2.0, BSD or ISC, and pinned exactly. Astro 7.4.13 and Vite 8.4.0 bring in these indirect packages:

| Package family | Licence | Notes |
| --- | --- | --- |
| `lightningcss`, `lightningcss-*` | MPL-2.0 | File-level copyleft. Fine when used unmodified. |
| `@img/sharp-libvips-*`, `@img/sharp-win32-*`, `@img/sharp-wasm32` | LGPL-3.0-or-later (with Apache-2.0) | Astro's optional image service; unused by the fixture. |
| `common-ancestor-path`, `lru-cache`, `sax` | BlueOak-1.0.0 | Permissive |
| `mdn-data` | CC0-1.0 | Public domain dedication |
| `tslib` | 0BSD | Permissive |

All are free; none costs money. Avoiding them would mean not using Astro or Vite. `npm run licences` passes only because they are listed in `scripts/licence-exceptions.json`, and it fails on anything new.

**Decision needed:** accept these as indirect exceptions, or tell me to look for alternatives.

## D-011 No GSAP, no Monaco, no Babel yet

- **GSAP:** never, because of its licence (report finding 4).
- **Monaco:** deferred. A plain coloured diff view is enough for Phase 1.
- **`@babel/parser`:** deferred. Tagging JSX inside React components isn't needed for Phase 1 edits (island props are edited at the `.astro` usage).

## D-012 Temporary preview of rule edits is per element

**Decision:** a temporary style edit is previewed on the selected element (or by overriding the token). The saved edit changes the rule, which may affect other elements with the same class. The inspector says what the edit target is, and the post-save check measures the real result.

**Later:** preview on every element the rule matches.

## D-013 Fonts

**Decision:** the fixture uses Inter Display Bold, copied from the system's Debian `fonts-inter` package with its SIL Open Font Licence (`fixtures/astro-basic/public/fonts/LICENSE-Inter-OFL.txt`). No network font services.

## D-014 TypeScript run directly by Node

**Decision:** the service and engine are `.ts` files run with Node's built-in type stripping (Node 22.18+, and Astro already needs 22.23.4+), so there's no build step. They're type-checked with TypeScript 7.0.2 (`npm run typecheck`). The UI is built with Vite.
