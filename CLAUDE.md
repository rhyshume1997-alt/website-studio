# Notes for coding agents working on Website Studio

Read these first: `docs/MASTER-PROMPT.md` (source of truth), `docs/PHASE0-REPORT.md` (approved plan), `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`.

## Rules (from the owner)

- Free npm packages only. Pin exact versions. Direct dependencies must be MIT, Apache-2.0, BSD or ISC. Run `npm run licences` after any dependency change.
- No paid services, no client repos or assets, no deploys, no pushes to main, no destructive git, never permission-bypass modes.
- Never claim a test passed unless you ran it. Record command, versions, commit and viewport in `docs/TESTING.md`; mark anything not run as NOT RUN with the reason.
- Style edits go token first, then the scoped `<style>` block, then a named CSS file. Never inline `style=""`.
- No GSAP anywhere in Studio.
- Files are the source of truth. Studio must never write Studio code or attributes into a client project.
- Plain British English in user-facing text and docs.
- The repository is public: never commit real secrets, keys, client data or prices. Secret-shaped test values must be assembled at run time. Don't name clients in Studio's own files.
- Don't claim Windows support is verified until the owner has run docs/WINDOWS-TESTING.md.

## Working on the code

- Node 22.23.4+. `.ts` files run directly under Node's type stripping, so use **erasable syntax only**: no enums, namespaces or parameter properties. Import with explicit `.ts` extensions.
- `src/core/` must stay free of HTTP and browser code. `src/integration/bridge.js` is plain browser JavaScript injected into client pages.
- The service is the only writer of project files. Every path must go through `resolveInside()`.
- Any new message type needs a schema in `ui/src/preview-client.ts` and validation in `bridge.js`.
- Any new edit kind must: produce splices, re-parse the result before proposing, and get a unit test plus an acceptance or e2e test.

## Checks before committing

```bash
npm run typecheck && npm run licences && npm run build:ui && npm test && npm run test:phase0 && npm run test:e2e && npm run test:isolation && npm run test:platform && npm run test:workflow
```

The acceptance and e2e suites copy the fixture into `test-artifacts/` (git-ignored) and need Playwright's Chromium.
