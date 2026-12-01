# Security

Status: the controls below are implemented. The "Tested" column names the automated tests that exercise each one; results and the tested commit are in [TESTING.md](TESTING.md). Client isolation procedure and limits: [ISOLATION.md](ISOLATION.md).

## Threat model in one paragraph

Studio's service can read and write files in folders you approve and start processes, so it is privileged. The things to defend against:

- other websites in your browser trying to call it (CSRF, DNS rebinding)
- the client site's own code running in the preview iframe
- malicious files or symlinks in a project
- imported prompts or components that try to give instructions
- accidental network use or cost

Other programs running as you on the same computer are inside the trust boundary: they could edit your files anyway.

## Trust boundaries and controls

| Boundary | Control | Tested |
| --- | --- | --- |
| Network exposure | Service binds `127.0.0.1` only. The dev server is started with `--host 127.0.0.1`. No tunnels or remote access. | smoke test, T16 |
| Other websites → service | Random 256-bit session token per start, sent as `Authorization: Bearer`. It arrives in the URL fragment (never sent to a server) and is removed from the address bar on load. No CORS headers; `OPTIONS` is refused. | T15 (401) |
| Cross-site writes | Separate CSRF token on every POST, JSON content type required, 1 MB body limit. | T15 (403) |
| DNS rebinding | `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>` (421 otherwise). `Origin`, if present, must be Studio's. `Sec-Fetch-Site: cross-site` is refused. | T15 (421, 403) |
| Studio UI page | CSP `default-src 'self'`, scripts self only, frames only from `127.0.0.1`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, no referrer. | E2E (no console errors) |
| Preview → Studio | `postMessage` accepted only from the iframe's window, the exact preview origin, with this session's nonce and a known schema with size limits. Anything else is ignored and logged to `security.jsonl`. | T15 |
| Studio → preview | The bridge accepts messages only from `window.parent` at the exact Studio origin with the nonce. Override values are pattern-checked. | T15 |
| Preview → service | The preview has no token. Its origin differs (another port), so calls fail and are logged. | T15 |
| Project files | Approved roots stored as canonical real paths and re-checked on use. Every path is resolved inside the root. `..`, absolute paths, drive letters and NUL are refused. Symlinks are resolved and refused if they lead outside; no writes through symlinks; listing never follows symlinks; no writes in `node_modules` or `.git`. | T15, unit tests |
| Element IDs from the browser | Strict format. The path goes through the guard. The file hash must match. The element must start at that offset after re-parsing. | T15, T3 |
| Edits | Typed operations only. CSS values are refused if they contain `; { } < > \`, comments, `url()` or `@import`, and must parse as one value. Text is entity-escaped (including `{ }`). Prop values exclude quotes, braces and `& < >`. The result must re-parse before it is proposed. | unit tests, T4 to T9 |
| Concurrent edits | Saves to one file are serialised. The base hash is checked at Apply and again immediately before every replace attempt, including Windows lock retries. Atomic temp-and-rename; hash re-check after. Journalled before and after, so an interrupted save is resolved from the file (saved, not saved, unknown). | T11, `save-safety.test.ts`, platform suite |
| Revert | Only at a location under the same enclosing rule or element, uniquely; otherwise refused | T12, `revert-safety.test.ts` |
| Ambiguous edits | Refused: duplicate token definitions, unevaluable rules that may win, equal-priority rules across stylesheets, computed classes. Impact shown before approval; partly unknown impact needs an extra tick. | `impact.test.ts`, e2e |
| Client site copy | Safety scan before approval and every start: secrets, env files and keys block; integrations, forms, data files and git remotes need acknowledgement of the exact list | `safety-scan.test.ts`, isolation suite |
| Preview browser requests | Content-Security-Policy allows only this machine; violations reported (including during page load); outside form posts and links cancelled; frame sandboxed against pop-ups and top navigation | isolation suite, e2e |
| Commands | `spawn(program, [args])` with `shell: false`. One fixed command shape per project, shown in full and approved before first use. | T16 (static check) |
| Dev server environment | Built from scratch: `PATH` and OS basics only. No inherited secrets, proxy variables or Studio token. Astro telemetry and update check off. | T16 |
| Outbound network | `netguard.mjs` (loaded with `node --import` into the service and every dev server and build) blocks and logs non-loopback connections and DNS. | T16 (logs empty), manual check that `fetch('https://example.com')` is blocked |
| Imported prompts | Stored byte-for-byte as inert data (`inert: true`) in an OS user app-data folder outside the Studio repo and every client project (canonical bidirectional overlap + symlink validation on startup, env, settings, UI change and project approval). Never templated, evaluated or executed. Approved revisions freeze both body SHA-256 and variable definitions; all approved revisions are verified on load and before writes; mutations require `expectedHash`. | T15, `prompt-library.test.ts` (L1, L2, L5, L20), `library-safety.test.ts` |
| Prompt scope & backup | Project-scoped prompts are enforced in the service on every list, read, write, compare, fill, copy-record, manifest and export (403 for other projects). Promoting/duplicating a project prompt to Global requires explicit confirmation + reviewed body hash. Full-library backup warns about multi-project contents and excludes arbitrary extra files; restore defaults to empty-only, never overwrites approved revisions, and uses a staging area with rollback. | `prompt-library.test.ts` (L16, L21), `prompt-vars.test.ts` (L16), `library-safety.test.ts`, `prompts.test.ts` |
| Prompt variables & context | Single-pass `{{UPPER_SNAKE_CASE}}` substitution only (no `eval`, no template engine, no recursive expansion; `Map` lookup blocks prototype keys). Secret-looking values refused without echoing; bounded excerpts only (never whole files); explicit review of every excerpt and the exact `expectedOutgoingHash` enforced in UI and service; global manifest history scoped to active project; switching projects aborts in-flight requests and clears all private context. | `prompt-vars.test.ts` (L3, L4, L18), `prompts.test.ts` (L17, L18) |
| Paid or unknown-cost adapters | Each adapter declares a cost model. Paid or limited needs the exact price text confirmed; unknown cost can never be enabled. | T15 |
| Untrusted code | No sandbox has been proven, so import preview returns 503 with the reason. Nothing third-party is executed. | T15 |
| Logs | Token and CSRF values and `key=`/`token=` patterns are redacted. Prompt bodies and filled values never appear in `library/log.jsonl`, `library/manifests.jsonl` or `security.jsonl` — only IDs, revision numbers, scope kinds, source names and SHA-256 hashes. | `prompt-library.test.ts` (L19), `prompt-vars.test.ts` (L19) |
| Emergency stop | `POST /api/stop` (button) stops every dev server; Ctrl+C stops everything. Shutdown closes idle connections at once and forces the rest after 2 seconds. | E2E and platform suite (port no longer answers), smoke test (Ctrl+C) |

## Known gaps (not yet handled)

- **Netguard limits.** It covers Node's `net`, `tls` and `dns`, so it covers http, https and fetch. It does not see sockets opened by native child processes. Chromium launched for handoff screenshots is outside it; it only loads the local preview.
- **Studio's own browser tab.** A malicious browser extension can read Studio's tab, like any web page.
- **Preview code.** The client site's code runs in the iframe with its own origin. It can't reach Studio's token or DOM, but it can send messages, which are validated and logged.
- **Short write window (narrowed, not closed).** The hash is now rechecked immediately before each replace attempt, which leaves a gap typically well under a millisecond between that check and the rename. Another program writing exactly then would have its edit replaced. Ordinary file APIs cannot close this gap, so Studio does not claim protection against independent writers: use an isolated copy that only Studio edits while a session is open (ISOLATION.md, DECISIONS D-015).
- **The safety scan is pattern-based.** It can miss secrets in unusual formats, binary files or dependencies, so check the copy yourself as well.
- **Chrome sandbox advisory.** Chrome warns about the preview frame's sandbox settings. That warning only applies to same-origin frames; the preview is cross-origin, and this is tested (DECISIONS D-019).
- **No OS credential store.** Studio stores no credentials, so this isn't needed yet.
- **Approval scope.** Approving a project allows Studio to edit any file under `src/` that it can parse. There is no finer permission yet.

## Reporting

This is a private tool. Note issues in the PR or in `docs/DECISIONS.md`.
