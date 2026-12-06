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
| Desktop app window → service (launch code) | The app window is opened with a one-time launch code on the browser's command line, never the session key. A new code is made at each start: 32 random bytes, valid for 60 seconds, usable once. `POST /api/launch {code}` swaps it for the session key. Only a hash of the code is kept, and codes are compared in constant time. Host, Origin and cross-site checks apply as for every API call. Wrong, reused and expired codes are refused and logged to `security.jsonl`. The page removes the code from the address bar at once. The browser is started with `spawn(browser, [args])`, no shell, detached. | `desktop.test.ts`, `tests/e2e/launch.test.ts` |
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
| Commands | `spawn(program, [args])` with `shell: false`. One fixed command shape per project, shown in full and approved before first use. The only other process Studio starts is the browser for the app window (`--app` only, D-029). | T16 (static check) |
| Dev server environment | Built from scratch: `PATH` and OS basics only. No inherited secrets, proxy variables or Studio token. Astro telemetry and update check off. | T16 |
| Outbound network | `netguard.mjs` (loaded with `node --import` into the service and every dev server and build) blocks and logs non-loopback connections and DNS. **Exceptions:** git and npm for opening a site from a link (D-032), and the npm processes for component packages (C3), run without it, because npm needs the public registry. They start only when the owner asks Studio to check a component that needs packages, or approves an install or a revert. | T16 (logs empty), manual check that `fetch('https://example.com')` is blocked |
| Imported prompts | Stored byte-for-byte as inert data. Never templated, evaluated or executed. | T15 |
| Paid or unknown-cost adapters | Each adapter declares a cost model. Paid or limited needs the exact price text confirmed; unknown cost can never be enabled. | T15 |
| Untrusted code | No sandbox has been proven, so import preview returns 503 with the reason. Studio never runs third-party code itself. | T15 |
| Inserted components (C3, D-031) | Pasted code is read as text and parsed, never run, before approval. File paths are chosen by Studio, never by the input. Node modules and unresolvable imports are refused; network, `eval`, raw-HTML, storage and outside-URL patterns are shown before approval. After the owner approves, the component becomes part of the site and runs in its dev server with the same trust as the site's own code (decision 2). Files, the page, `package.json` and the lockfile change together or not at all, with backups. | `insert.test.ts`, e2e |
| Package installs (C3) | Only `npm view` and `npm install --save-exact --ignore-scripts`, with a fixed argument list, `shell: false` and the clean environment. Packages that declare install scripts are refused. Files and packages need separate approvals. | `insert.test.ts` (fake npm); real npm NOT RUN in CI |
| Copies from a repository (D-032) | git runs only in `importer.ts`, with a fixed argument list and `shell: false`, for a shallow clone into a new folder and `git remote remove origin` there. No push, fetch or config. Symlinks are checked out as plain files; `file` and `ext` protocols are off. Secret files are left out of the copy, and the copy still goes through the safety scan and approval. Copies never go inside Studio's own folders. | `import.test.ts` (unit and e2e), T16 |
| Rebuilding a website (D-032) | The owner ticks that they own the site or have permission. Chromium is held to GET and HEAD requests; requests to local or private addresses (by name, IP, or the address actually connected to) are refused and stop the rebuild; analytics hosts are refused. Scripts and inline handlers are not copied. Limits: 30 pages, 600 files, 15 MB a file, 80 MB in all. | `import.test.ts` (unit and e2e) |
| AI agents (D-033) | Off unless started with `--agents`. A second random 256-bit key per start, written to `agent-access.json` in the data folder (mode 600) and removed on stop. With it, the service only allows the copies an agent made by importing, or ones the owner shared (recorded in `import-copies.json` with the folder's identity): other projects' routes, and checking or approving folders outside such a copy, are refused with 403 `agent_scope`. A copy from a source not on the owner's list gets no packages and cannot be approved or started until the owner allows it (403 `agent_needs_owner`); allowing installs its packages without scripts. A rebuilt site runs without asking only if `rebuiltCodeProblems` finds nothing but Studio's own generated code, checked with patterns and with Astro's own parser. The decision is made once per import, before packages are installed. Before installing a waiting copy's packages, and again before agents may run it, the folder's identity and the install folder's real path are checked. Withdrawing a copy, or removing its source from the list, stops its preview. Agents cannot add components or packages. Routes not on the agent list are refused with 403 `agent_not_allowed` (deny by default). Agent clones run git with no system or global settings and an empty home folder, so only public repositories. Agents only see their own imports. An agent's emergency stop only stops its copies. Every agent POST is logged when its key is checked (`agent-request`) and with its outcome (`agent-action` or `agent-request-failed`) under one request number; refusals as `agent-scope-refused`, `agent-not-allowed` or `agent-needs-owner`. Agent approvals go through the same checks as the owner's. | `agents.test.ts`, `import.test.ts` (real git), `tests/e2e/import.test.ts` |
| Logs | Token and CSRF values and `key=`/`token=` patterns are redacted. Only metadata is logged. | code review |
| Emergency stop | `POST /api/stop` (button) stops every dev server; Ctrl+C stops everything. Shutdown closes idle connections at once and forces the rest after 2 seconds. | E2E and platform suite (port no longer answers), smoke test (Ctrl+C) |

## Known gaps (not yet handled)

- **Agent key on disk (D-033):** with `--agents`, the agent key sits in `agent-access.json` while Studio runs. Programs running as the owner's account can read it. All agents share one key, so the log shows that an agent acted, not which one.
- **Agents run code the owner trusts, unsandboxed (D-033):** an agent's copy only runs if its source is on the owner's list or the owner allowed it, but then its code runs with the owner's account permissions and outside the network guard. The list is by account or repository, not pinned to a version.
- **Import leftovers (D-032, open):** secret files are left out of a copy's working folder but may still be in its `.git` history. The import's git, npm and Playwright downloads are not covered by the network guard.
- **Netguard limits.** It covers Node's `net`, `tls` and `dns`, so it covers http, https and fetch. It does not see sockets opened by native child processes. Chromium launched for handoff screenshots is outside it; it only loads the local preview.
- **Launch code race on a shared computer.** For the moment between the browser starting and the page swapping the code, another user who reads the process list could try to use the code first. If they win, the Studio window shows "already been used", so it can't go unnoticed, and the attempt is in `security.jsonl`. After that moment, or after 60 seconds, the command line holds nothing usable. The terminal still prints the full address with the session key, as before, so don't share your screen or terminal output.
- **App window profile.** The app window uses your normal Chrome or Edge profile, so your browser extensions can see it, as with any tab (below).
- **Studio's own browser tab.** A malicious browser extension can read Studio's tab, like any web page.
- **Preview code.** The client site's code runs in the iframe with its own origin. It can't reach Studio's token or DOM, but it can send messages, which are validated and logged.
- **Short write window (narrowed, not closed).** The hash is now rechecked immediately before each replace attempt, which leaves a gap typically well under a millisecond between that check and the rename. Another program writing exactly then would have its edit replaced. Ordinary file APIs cannot close this gap, so Studio does not claim protection against independent writers: use an isolated copy that only Studio edits while a session is open (ISOLATION.md, DECISIONS D-015).
- **The safety scan is pattern-based.** It can miss secrets in unusual formats, binary files or dependencies, so check the copy yourself as well.
- **Chrome sandbox advisory.** Chrome warns about the preview frame's sandbox settings. That warning only applies to same-origin frames; the preview is cross-origin, and this is tested (DECISIONS D-019).
- **No OS credential store.** Studio stores no credentials, so this isn't needed yet.
- **npm and the registry (C3).** npm reads the user's own npm configuration (for example `.npmrc`) like any npm run. Studio does not verify package contents beyond what npm checks (the lockfile integrity hashes). A package can still contain harmful code that runs in the browser or the dev server once approved; the review shows the version and licence, not the code inside packages.
- **Imports (D-032).** git uses the owner's own git configuration and sign-in, like any git run. While a website is read for a rebuild, the site's own scripts run in Chromium (as in any browser visit); only their requests are limited. A site that changes its DNS answer between the check and the connection is caught only after the connection is made (the rebuild then stops and saves nothing).
- **Approval scope.** Approving a project allows Studio to edit any file under `src/` that it can parse. There is no finer permission yet.

## Reporting

This is a private tool. Note issues in the PR or in `docs/DECISIONS.md`.
