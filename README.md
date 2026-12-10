# Website Studio

## Built with Grok

This project was built mostly with [Grok](https://grok.com) by xAI, used for architecture, code generation and iteration, with ChatGPT and Claude used to finish and polish it.

A local visual editor for Astro websites. Open a real Astro site, click an element in the running page, change it, review the exact source diff, approve it, and see the change verified in the browser after a reload. No AI model is involved in routine edits, and nothing costs money.

Client sites stay ordinary repositories. Studio writes nothing of its own into them: its dev-only tagging is added through a wrapper config kept outside the project, and the production build contains no trace of Studio.

**Status (30 Nov 2026):**
- **Phase 0** (feasibility proof): accepted by independent review.
- **Phase 1** (minimal UI shell): accepted with conditions. Still outstanding are Windows testing, the owner's own review of the interface, and wider real-site compatibility.
- **Real-site trials:** the first trial on an isolated copy of a real Astro 7.4.13 site passed 10 of 12 checks. The other two, a brand colour and a hero button, were refused safely. After D-023 and the merge conditions in D-024, the final rerun on a fresh copy passed all 12 checks, the everyday requests and two revert scenarios. Reviewer verdict: merge with conditions. The pull request stays a draft until the owner approves. Summary: [docs/MERGE-REPORT.md](docs/MERGE-REPORT.md).

Results: [docs/TESTING.md](docs/TESTING.md). The master spec is [docs/MASTER-PROMPT.md](docs/MASTER-PROMPT.md); the approved plan is [docs/PHASE0-REPORT.md](docs/PHASE0-REPORT.md).

## What works now

- Add a local Astro 7 project. Studio checks the folder and shows the exact command it will run before anything runs.
- Start the project's dev server (127.0.0.1 only, clean environment, outbound network blocked).
- Click an element (Edit mode, key **E**) to see its source file and line, its label (editable text, style only, shared, read only, island) and where each style value comes from.
- Four kinds of edit:
  - static text in `.astro`
  - a CSS token value
  - one CSS declaration on a known rule, for all sizes or "only up to N px"
  - a new declaration when nothing sets the property yet: added to the narrowest existing rule for the element, or a new rule, in the file's own layout
  - a plain string prop on a React island
- Style edits go to the token first, then the component's `<style>` block, then a named CSS file. Never inline styles. You can choose a narrower level: one variant's value (for example one button style) instead of the whole palette token, or just the rule.
- Studio works out which CSS applies to an element from source. It follows attribute selectors, class lists built in loops, layouts and every place a component is used. The running browser then confirms the answer. If the two disagree, Studio refuses.
- Before an edit is kept, the browser also confirms that the exact declaration Studio will change is the one that decides the element's value at this width. If it isn't (a more specific rule, `!important`, a breakpoint, a hover style), Studio refuses and says why.
- Revert removes only what Studio wrote, including rules it created that end up empty.
- Temporary edits show in the preview only. You get undo, redo and a before/after view.
- **Review diff**, then **Approve and write**. Studio refuses the write if the file changed underneath, writes atomically, reloads the preview and checks the computed values.
- A change log that survives restarts, with **Revert** that removes only Studio's own change.
- Before approval, Studio shows what an edit affects (one element, a shared CSS rule or a global design token), the affected elements and locations, and anything it could not determine. Ambiguous sources are refused.
- A safety check of each site copy before it starts. Outside requests from the preview are blocked and listed. See [docs/ISOLATION.md](docs/ISOLATION.md) before using a real site copy.
- For anything Studio can't edit safely (loops, data-driven text, unmapped elements), a structured **handoff** you copy to an agent yourself.
- Device presets 320 to 1920 plus a custom width. Light and dark themes. Emergency stop.

## Requirements

- **Node.js 22.23.4 or newer** (Astro 7.4 requires it). Check with `node -v`.
- Git, to get the code.
- Chromium for the automated tests (installed by Playwright, see below). Studio itself runs in any modern browser.

## Quick start (macOS or Linux)

```bash
npm ci --ignore-scripts
```

```bash
npm run build:ui
```

```bash
npm start
```

Open the address it prints, which ends with `#token=...`. That part is your session key for this run. Then use **Add project** and give it a folder containing an Astro 7 site with its dependencies installed. To try the included synthetic site:

```bash
cd fixtures/astro-basic && npm ci --ignore-scripts && cd ../..
```

Then add the full path to `fixtures/astro-basic`. Work on a copy if you want to keep the fixture pristine; the tests always use a copy.

## Windows setup

Tested status: **NOT RUN on Windows. Windows support is not verified** (no Windows machine has been available yet). The test procedure is in [docs/WINDOWS-TESTING.md](docs/WINDOWS-TESTING.md). The code handles Windows specifically: no shell use, `taskkill` for stopping the process tree, retries when Windows briefly locks a file during save, CRLF line endings (unit-tested), case-insensitive path checks, and a fallback when Studio and the project are on different drives. Please treat the first run as a test and send me anything odd.

1. Install Node.js 22 LTS (22.23.4 or newer) from nodejs.org, using the Windows Installer (.msi). Accept the defaults. You don't need the "Tools for Native Modules" option.
2. Install Git for Windows from git-scm.com, if you don't have it.
3. Open **PowerShell** (not as Administrator) and run these one at a time:

```powershell
git clone https://github.com/rhyshume1997-alt/website-studio.git
```

```powershell
cd website-studio
```

```powershell
git checkout main
```

```powershell
npm ci --ignore-scripts
```

```powershell
npm run build:ui
```

```powershell
npm start
```

4. Copy the printed `http://127.0.0.1:4317/#token=...` address into Edge or Chrome.
5. To use the synthetic site, install its dependencies once:

```powershell
cd fixtures\astro-basic; npm ci --ignore-scripts; cd ..\..
```

Then in Studio choose **Add project** and paste the full path, for example `C:\Users\you\website-studio\fixtures\astro-basic`.

To run the automated tests on Windows you also need Playwright's Chromium, a one-off download of about 150 MB:

```powershell
npx playwright install chromium
```

```powershell
npm test; npm run test:platform; npm run test:phase0; npm run test:e2e; npm run test:isolation
```

### Windows troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| `Unsupported engine` or Astro refuses to start | Node is older than 22.23.4. Install the current Node 22 LTS. |
| Windows Defender Firewall prompt when starting | Studio and the dev server listen on 127.0.0.1 only. You can choose **Cancel** or allow private networks only; Studio doesn't need public network access. |
| "Port 4317 in use" | Another Studio is running. Close it, or run `npm start -- --port 4400`. |
| Save fails with EPERM or EBUSY | Something (antivirus, an editor, OneDrive) is holding the file. Studio retries briefly; if it still fails, nothing is written. Close the other program and approve again. Avoid keeping projects inside OneDrive-synced folders. |
| Project on a different drive from Studio | Supported. Studio then puts its temporary wrapper config in the project's `.astro\website-studio\` folder, which is Astro's own generated folder and normally ignored by git. |
| Blank preview or "dev server exited" | Open the **Dev server output** tab. Usually the project's dependencies aren't installed: run `npm ci` in the project. |
| "Session key out of date" | Studio was restarted. Use the new address it printed. |

## Desktop app

Studio can open in its own window, like an installed app, and sign you in without copying an address. It needs Google Chrome or Microsoft Edge. No extra software is installed.

1. Do the setup above once (`npm ci --ignore-scripts` and `npm run build:ui`).
2. Make a desktop shortcut:

```bash
npm run desktop-shortcut
```

3. Double-click **Website Studio** on your Desktop. A terminal window opens and starts Studio, then Studio opens in its own window, already signed in.

Keep the terminal window open while you work: closing it stops Studio and any dev server it started.

What the shortcut is on each system:
- **Windows:** `Website Studio.cmd`. If your Desktop is in OneDrive, it goes there.
- **macOS:** `Website Studio.command`.
- **Linux:** `website-studio.desktop`. Some desktops ask you to right-click it once and choose **Allow Launching**.

To put the shortcut somewhere else, run `npm run desktop-shortcut -- --dir <folder>`. It refuses to write into a project folder. If you move this repository or update Node, make the shortcut again.

Without a shortcut, `npm run app` does the same from a terminal. If Chrome or Edge isn't found, Studio prints the usual address instead. To choose the browser yourself, set `WS_BROWSER` to its full path.

**How sign-in stays safe:** the window is opened with a one-time launch code, not your session key. The code works once, within 60 seconds, and the page swaps it for the session key straight away. This matters because other programs, and other users on a shared computer, can see a program's command line. Details are in [docs/SECURITY.md](docs/SECURITY.md) and DECISIONS D-029. If the window says it has already been used, close it and start Studio again from the shortcut.

## Stopping

Press **Ctrl+C** in the terminal running Studio. This also stops any dev server it started. The **Emergency stop** button stops dev servers without closing Studio.

## Commands

| Command | What it does |
| --- | --- |
| `npm start` | Starts Studio on 127.0.0.1:4317. Options: `--port`, `--data-dir`, `--library-dir` (prompt library), `--app`. |
| `npm run app` | Starts Studio and opens it in its own Chrome or Edge window (the same as `npm start -- --app`). |
| `npm run desktop-shortcut` | Writes a launcher to your Desktop. `--dir <folder>` chooses another place. |
| `npm run build:ui` | Builds the interface into `ui/dist`. |
| `npm test` | Engine unit tests. |
| `npm run test:phase0` | Phase 0 acceptance tests T1 to T16, against a fresh copy of the fixture. |
| `npm run test:e2e` | Phase 1 editor and Phase 2 prompt library workflows through the real interface. |
| `npm run test:isolation` | Safety scan and blocking of outside requests, on a deliberately risky synthetic copy. |
| `npm run test:platform` | Spaces and accents in paths, CRLF, simultaneous saves, emergency stop, restart persistence (the Windows-focused suite). |
| `npm run typecheck` | TypeScript check. |
| `npm run licences` | Checks every installed package's licence and that direct dependencies are pinned. |

## Where things are

| Path | Contents |
| --- | --- |
| `src/core/` | Source engine: parsing, value tracing, edits, diffs, change log, path safety, handoff, gates, prompt library |
| `src/service/` | Local service, dev server runner, network guard |
| `src/integration/` | Dev-only Astro integration and the preview bridge script |
| `ui/` | Studio interface (React) and the Phase 0 test harness |
| `fixtures/astro-basic/` | Synthetic Astro 7 site |
| `tests/` | Unit, Phase 0 acceptance and end-to-end tests |
| `.studio-data/` | Created at runtime: approved projects, change log, default library folder, screenshots, logs. Not committed. |

## More documentation

[Architecture](docs/ARCHITECTURE.md) · [Prompts](docs/PROMPTS.md) · [Security](docs/SECURITY.md) · [Isolation](docs/ISOLATION.md) · [Windows testing](docs/WINDOWS-TESTING.md) · [Testing](docs/TESTING.md) · [Decisions](docs/DECISIONS.md) · [Changelog](CHANGELOG.md) · [Notes for coding agents](CLAUDE.md)
