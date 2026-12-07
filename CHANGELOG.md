# Changelog

## Unreleased: library (D-034)

- **Library.** A new **Library** button keeps your colours, fonts, heading styles, components, animations and shaders, with every version and a history of what happened.
- **Save from your site.** Pick something in your page, open the library and press **Text colour**, **Background**, **Font** or **Heading style**.
- **Make me one like this.** Paste a link or describe what you saw, and say what you want. An agent makes a new one in that style; nothing is copied. Or press **Copy for an agent**, paste it into any AI chat, and save the answer with **Add my own**.
- **Use it.** Colours, fonts and heading styles go onto the selected element as normal changes you approve. Components go through the reviewed drop-in (**See it in my page**), so you see them in your page and can undo them.
- **Tests:** `tests/unit/library.test.ts` (8), a library e2e test in `tests/e2e/ui.test.ts`, and agent access checks in `tests/e2e/import.test.ts`.

## Unreleased: agent access (D-033)

- **AI agents can use Studio.** Start Studio with `--agents` (or make a launcher with `npm run desktop-shortcut -- --agents`). Agents read their own session key from `agent-access.json` in the data folder and use the normal interface. See `docs/AGENTS.md`.
- **Kept to StudioWork.** With the agent key, Studio only allows copies inside the import folder. Agents can open sites from links, edit them and approve their own changes there. Other projects are refused and hidden.
- **Logged.** Every agent change is in `security.jsonl` as `agent-action`. The interface shows an "Agent session" banner.
- **Your OK before an agent's copy runs.** The new **Agents** panel lists the GitHub accounts or repositories whose code agents may run without asking. A copy an agent makes from anywhere else gets no packages and waits there for **Allow its code to run**, which installs them. Rebuilt sites run if Studio's check, which also uses Astro's own parser, finds only its own generated code. Withdrawing a copy stops its preview. A Studio window left open while Studio restarts now says so plainly. Agents can't add components or packages.
- **Tighter after two external reviews.** Agents only use a fixed list of routes, only their own copies and imports, never your git settings or sign-in, and every request is logged before and after.
- **Fix:** GitHub links to a branch with a slash in its name (`/tree/feature/new-look/...`) now work. Studio tries each reading of the link.
- **Tests:** `tests/unit/agents.test.ts` (3), 2 new tests in `tests/unit/import.test.ts`, and an e2e test where an agent edits a rebuilt copy and approves it.

## Unreleased: slice C2, Tailwind class edits

- **Edit Tailwind classes.** In a project that uses Tailwind (it's listed in `package.json` and a CSS file imported by a page imports it), the inspector shows a "Tailwind classes" field for elements and component usages whose plain `class` or `className` string already uses Tailwind utilities. For example, swap `rounded-md` for `rounded-none`, or `px-4` for `px-8`.
- **Whole words only, no CSS written.** The class string is replaced in the source. Any class can be removed. Added classes must be on Studio's list of Tailwind utilities: spacing, sizing, radius, colour, font size and weight, border, shadow, opacity and simple layout, with breakpoint and hover prefixes, and arbitrary values limited to colours and plain lengths (`bg-[#1d3557]`, `p-[12px]`). Anything else is refused with the class named.
- **Shown after approval.** Tailwind only builds CSS for classes in saved files, so class edits are not previewed. After approval and reload, Studio checks that the element (or the component's first rendered element) has the new classes and not the removed ones.
- **Not offered:** expressions (`class={...}`), `class:list`, loops and conditions, islands (use their `className` prop), and elements with no Tailwind utility yet (Studio can't tell whether that page loads Tailwind).
- **Fixture:** gains Tailwind 4.3.5 (`tailwindcss` and `@tailwindcss/vite`, MIT, exact pins, installed with `--ignore-scripts`) and a `/tailwind` page. Tailwind's theme and utility layers only, no preflight, so the other pages are unchanged. New indirect licence: `graceful-fs@4.2.12` (BlueOak-1.0.0, fixture only) added to the exception list for owner approval.
- **Tests:** `tests/unit/tailwind.test.ts` (6) and an e2e test that swaps classes on a link and a component usage, approves, and checks the new computed radius and padding after reload.

## Unreleased: drag handles for width and padding

- **Drag to resize.** In Edit mode the selected element gets two handles: the right edge changes its width, the bottom edge its top and bottom padding. The size shows while you drag, and the files are not touched.
- **Same safety as typing a value.** Releasing a handle makes an ordinary temporary style edit, with the same destination as the inspector (token, rule, variant or breakpoint), the same browser confirmation, diff, approval and check after reload. Handles only appear for properties Studio can edit on that element, and never on components or islands.
- **Messages:** the preview sends `resized` (property and a plain px value only) and Studio sends `grips` (which handles to show). Both are checked on arrival; `tests/unit/messages.test.ts` covers the `resized` checks.
- **Tests:** 2 new unit tests and an e2e test that drags both handles on the fixture's button, approves, and checks both after reload.

## Unreleased: slice C1, select and edit component usages

- **Select a dropped-in component.** A component used in an `.astro` page without a `client:` directive (for example a React UI component from a registry) is now selectable in the preview. Clicking what it renders selects the usage, `<Badge>` say, instead of the section around it.
- **Edit the usage, not the component.** Existing plain string props (including `className` and colour props) and plain text between the tags can be changed, with the usual diff, approval and check after reload. Adding props, CSS edits on the usage and edits inside the component's own file are refused and left to an agent.
- **How it works:** the dev-only integration wraps each such usage in `<!--ws-use:ID-->` and `<!--/ws-use:ID-->` comments. Nothing is passed into the component and nothing reaches a production build (checked by Phase 0 T2). Usages it can't safely mark are left alone (ARCHITECTURE.md lists the rules).
- **Tests:** `tests/unit/components.test.ts` (6 tests) and one new end-to-end test. The fixture gains `Badge.tsx`, a server-rendered component, so five assertions in existing tests now expect line numbers in `index.astro` to be one higher (the new import adds a line). `ws-use:` is added to Phase 0's checks that builds contain no Studio markers.

## Unreleased (5 Dec 2026), desktop app window (D-029), branch `claude/desktop-app`

- **Desktop app:** `npm run app` (or `npm start -- --app`) opens Studio in its own Chrome or Edge window, already signed in. If neither browser is found, Studio prints the usual address. `WS_BROWSER` chooses the browser.
- **Desktop shortcut:** `npm run desktop-shortcut` writes a launcher to your Desktop (`Website Studio.cmd`, `Website Studio.command` or `website-studio.desktop`). `--dir <folder>` puts it somewhere else. On Windows the Desktop folder comes from the registry, so a OneDrive Desktop is found.
- **One-time launch code:** the window gets a single-use code that expires after 60 seconds, never the session key. The new `POST /api/launch` swaps it once. Wrong, reused and expired codes are refused and logged as security events. If a code has already been used, the window says so in plain words and tells you to start Studio again from the shortcut.
- **Web app manifest and icon:** `manifest.webmanifest`, an original SVG icon, and 192 and 512 pixel PNGs (`node scripts/render-icons.ts`).
- **README:** the Windows steps now check out `main` instead of an old branch. There is a new "Desktop app" section.
- **Tests:** `tests/unit/desktop.test.ts` (unit) and `tests/e2e/launch.test.ts`, now part of `npm run test:e2e`.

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
