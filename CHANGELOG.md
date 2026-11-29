# Changelog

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
