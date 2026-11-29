# Changelog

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
