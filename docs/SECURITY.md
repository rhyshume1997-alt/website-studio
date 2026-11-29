# Security

Status: the controls below are implemented, and the ones marked T15 or T16 were exercised by automated tests on commit `0765cf8` (see [TESTING.md](TESTING.md)).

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
| Concurrent edits | Base-hash check before write; atomic temp-and-rename; hash re-check after write. | T11 |
| Commands | `spawn(program, [args])` with `shell: false`. One fixed command shape per project, shown in full and approved before first use. | T16 (static check) |
| Dev server environment | Built from scratch: `PATH` and OS basics only. No inherited secrets, proxy variables or Studio token. Astro telemetry and update check off. | T16 |
| Outbound network | `netguard.mjs` (loaded with `node --import` into the service and every dev server and build) blocks and logs non-loopback connections and DNS. | T16 (logs empty), manual check that `fetch('https://example.com')` is blocked |
| Imported prompts | Stored byte-for-byte as inert data. Never templated, evaluated or executed. | T15 |
| Paid or unknown-cost adapters | Each adapter declares a cost model. Paid or limited needs the exact price text confirmed; unknown cost can never be enabled. | T15 |
| Untrusted code | No sandbox has been proven, so import preview returns 503 with the reason. Nothing third-party is executed. | T15 |
| Logs | Token and CSRF values and `key=`/`token=` patterns are redacted. Only metadata is logged. | code review |
| Emergency stop | `POST /api/stop` (button) stops every dev server; Ctrl+C stops everything. | E2E (button; port no longer answers), smoke test (Ctrl+C) |

## Known gaps (not yet handled)

- **Netguard limits.** It covers Node's `net`, `tls` and `dns`, so it covers http, https and fetch. It does not see sockets opened by native child processes. Chromium launched for handoff screenshots is outside it; it only loads the local preview.
- **Studio's own browser tab.** A malicious browser extension can read Studio's tab, like any web page.
- **Preview code.** The client site's code runs in the iframe with its own origin. It can't reach Studio's token or DOM, but it can send messages, which are validated and logged.
- **Short write window.** There is a gap of milliseconds between the hash check and the rename. An edit landing exactly then would be overwritten. The post-write hash check would not detect it, because it compares against Studio's own content.
- **No OS credential store.** Studio stores no credentials, so this isn't needed yet.
- **Approval scope.** Approving a project allows Studio to edit any file under `src/` that it can parse. There is no finer permission yet.

## Reporting

This is a private tool. Note issues in the PR or in `docs/DECISIONS.md`.
