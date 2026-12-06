# Importing a trusted, isolated website copy

Use this procedure before any real client site is opened in Studio. **Studio has not accessed any real client repository.** The first client trial needs the owner's explicit go-ahead.

## Why a copy, and why "exclusive"

Studio edits files. It refuses a save if the file changed since Studio read it, and checks again immediately before replacing it. But no ordinary file API can stop another program writing in the sub-millisecond gap between that last check and the replacement (see SECURITY.md). So:

- Work on a **copy that only Studio edits** while a Studio session is open. Close editors, sync tools and coding agents that might write to the same folder.
- Never point Studio at the live repository, a folder synced by OneDrive or Dropbox, or a folder another agent is working in.

**Shortcut (D-032):** Add project, then "A link (GitHub or website)", does steps 1, 2, 3 and 5 for a GitHub repository: a new copy in `StudioWork` in your home folder, without a remote, without env files, keys, credential files or deploy links, with dependencies installed using `--ignore-scripts`. Step 4 is still yours, and the safety check in step 6 still runs.

## Procedure

1. **Make the copy somewhere local and unsynced**, e.g. `C:\StudioWork\client-trial-copy`. Avoid OneDrive and Desktop, which are often synced.
2. **Copy the source without history or remotes.** Either export the files (no `.git` folder at all), or clone and then remove the remote:

   ```powershell
   git clone --no-hardlinks <source> C:\StudioWork\client-trial-copy
   ```

   ```powershell
   cd C:\StudioWork\client-trial-copy; git remote remove origin
   ```

   Studio never pushes, and without a remote no other tool can push this copy by mistake either. Studio warns if the folder, or a folder above it, has a git remote.
3. **Remove secrets and live settings from the copy:**
   - `.env`, `.env.*` (Astro loads these into the dev server)
   - key and certificate files
   - `credentials*.json`, `.npmrc` with tokens
   - `.vercel/` and `.netlify/` folders

   Studio **refuses to approve or start** a copy that still contains env files, keys, credential files or live-looking secrets.
4. **Neutralise live integrations** in the copy where they would act on real systems:
   - form actions that post to a live endpoint
   - mailing-list sign-ups
   - payment, CMS or database clients, and server endpoints under `src/pages/` that send email or write data

   Replace them with a harmless local action or comment them out. Studio **warns** about these. In the browser they are blocked anyway (below), but server code runs in the dev server.
5. **Install dependencies without running install scripts:**

   ```powershell
   npm ci --ignore-scripts
   ```

   Studio warns if `package.json` has install scripts.
6. **Add the project in Studio.** Studio shows the exact dev command and the safety check results:
   - Fix anything marked **Must fix**.
   - Read each **Warning**, then tick "I have reviewed these warnings". The approval records that exact list.
   - If the list changes later (new files, new endpoints), Studio **refuses to start** until you review and approve it again.
7. **Start the dev server and check:**
   - The **Browser errors** tab lists every outside request the preview refused. Expect remote fonts and analytics there; the page may look slightly different without them.
   - The **Dev server output** tab shows the network guard blocking any server-side outside call.
8. **When finished**, stop the dev server (or press Emergency stop), and keep or delete the copy as you see fit. Studio's change log is in `.studio-data/projects/<id>/`; it is not inside the copy.

## What Studio blocks, and how

| Where | Mechanism | Blocks | Tested |
| --- | --- | --- | --- |
| Before approval and before every start | Safety scan (`src/core/safety-scan.ts`) | Env files, keys, credential files and live-looking secrets block. Forms, remote scripts and fonts, analytics, outside `fetch`, private env vars, data files, install scripts, remote-service packages, server output and endpoints, deploy links, git remotes and symlinks need acknowledgement. | `tests/unit/safety-scan.test.ts`, `tests/isolation/` |
| Preview page (browser) | Content-Security-Policy on every dev response: only this machine's addresses may be loaded, called, framed or posted to. Violations are reported back to the dev server (including ones during page load). | Outside scripts, images, fonts, `fetch`/XHR/WebSocket, frames, form posts | `tests/isolation/` |
| Preview page (browser) | Bridge cancels outside form posts and outside links in Browse mode and reports them. | Navigation away from the site | `tests/isolation/` |
| Preview frame | `sandbox` without `allow-popups` or `allow-top-navigation`. Studio's own page only allows frames from `127.0.0.1`. | Pop-up windows, navigating Studio itself, framing outside sites | `tests/isolation/` |
| Dev server and Studio service (Node) | Network guard (`--import netguard.mjs`) | Node `net`, `tls` and `dns` connections to non-loopback hosts, which covers http, https, fetch and undici | `tests/isolation/`, T16 |

## Stronger isolation used in the first real-site trial (Linux)

The first trial didn't rely only on Studio's guards. After installing dependencies, every command ran through a small wrapper that:

- used a fresh **network namespace** (`unshare --net`) with only the loopback interface and no routes, so nothing could reach the internet whatever the code did;
- started from an **empty environment** (`env -i`): no proxy settings, tokens or keys;
- **hid** the user's home folder and any folder holding other client sites behind empty mounts.

Proof checks before the trial showed:
- only `lo` exists, with 0 routes;
- an outside `fetch` fails;
- the hidden folders are empty;
- no proxy or token variables are set.

On Windows, the closest equivalents are Windows Sandbox or a VM with networking switched off. These are not tested.

## Limits: the network guard is not an operating-system sandbox

The guard is a small piece of JavaScript loaded into Node processes. It is a safety net against accidents and is not security isolation:

- **Child processes are not covered.** A Node child process started by the site or a plugin (`child_process.spawn('node', ...)`) does not inherit `--import`, so it runs without the guard. Neither do native programs (image tools, compilers) that open their own connections.
- **Native add-ons** can open sockets without going through Node's `net` module.
- **Code can undo it.** Code running in the dev server can restore the original functions if it is written to do so.
- **Not a filesystem boundary.** The dev server runs as you and can read and write anything you can. Studio's path guard only governs what *Studio* writes.
- **Studio's own browser tab** (Studio's page, not the preview) and the user's other browser tabs are outside it.
- **Headless Chromium for screenshots** is a separate process. It only loads the local preview, which carries the same Content-Security-Policy.

Real isolation would need an OS-level sandbox: a separate user account, a container or VM, or Windows Sandbox, with networking switched off. That is not built. Until it is, only open **trusted** site copies prepared as above, and never run untrusted third-party code in Studio (import preview stays disabled; SECURITY.md).
