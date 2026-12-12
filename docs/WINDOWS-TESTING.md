# Windows test procedure (synthetic fixture only)

**Status: this procedure was run on Windows 11 (10.0.26300) on 12 Dec 2026.** The results are in [TESTING.md](TESTING.md). W9 was not run. Windows support is not marked verified: the only other drive on this machine is a Google Drive mount, which cannot hold the data folder, and this record is for review.

Use the synthetic fixture only. No client sites.

## 1. Set up

Follow README → Windows setup (Node 22.23.4 or newer, Git, `npm ci --ignore-scripts`, `npm run build:ui`). Then, in PowerShell in the `website-studio` folder:

```powershell
cd fixtures\astro-basic; npm ci --ignore-scripts; cd ..\..
```

```powershell
npx playwright install chromium
```

Put the repository somewhere that is **not** synced by OneDrive (e.g. `C:\Dev\website-studio`), so sync locks don't confuse the lock tests.

**Line endings.** The repository's `.gitattributes` makes Git check out every text file with Unix line endings (LF), even though Git for Windows converts to Windows endings (CRLF) by default. The fixtures and expected outputs need LF. Studio's handling of CRLF files is tested separately, on copies converted at run time. Check your copy before running the suites:

```powershell
git ls-files --eol | Select-String "w/crlf"
```

This should print nothing. If it lists files, your copy was cloned before `.gitattributes` was added: make a fresh clone, then follow the set-up steps again. Otherwise 12 unit tests fail for this reason alone.

## 2. Automated suites

Run each and keep the output. Each command prints pass and fail counts at the end, and the evidence lands in `test-artifacts\`.

```powershell
npm run typecheck; npm run licences
```

```powershell
npm test
```

```powershell
npm run test:platform
```

```powershell
npm run test:phase0
```

```powershell
npm run test:e2e
```

```powershell
npm run test:isolation
```

`test:platform` is the Windows-focused suite. It copies the fixture into `test-artifacts\platform-...\Studio Test Sites\café copy` (spaces and an accent in the path) and converts every source file to Windows line endings (CRLF). Then it checks:

- the project is approved and the dev server starts from that folder
- a page with an accented file name (`café.astro`) can be clicked and traced to its source
- edits and inserted breakpoint blocks keep CRLF, with one-line diffs
- two simultaneous saves to one file give exactly one save and one refusal, never mixed content
- an outside edit made between review and approval is refused and kept
- Emergency stop ends the dev server (the port stops answering) and it can start again
- a full Studio restart keeps projects, the change log and check results, and revert still works

## 3. Manual checks in the interface

Start Studio with `npm start`, open the printed address in Edge or Chrome, then:

| # | Check | Expected |
| --- | --- | --- |
| W1 | Copy `fixtures\astro-basic` to `C:\Studio Test\astro basic` (with spaces), add it as a project | Exact command shown, safety check shows warnings only if any, project approved |
| W2 | Start dev server; watch for a Windows Defender Firewall prompt | Either no prompt or a prompt you can cancel. Studio and Astro listen on 127.0.0.1 only |
| W3 | Edit the button padding, Review diff, Approve and write | Saved and "Verified" after reload |
| W4 | Open `src\pages\index.astro` in Notepad (leave it open, unsaved), then make and approve another Studio edit | Saves normally. Notepad doesn't lock files |
| W5 | Open the same file in Word or another program that locks it, then approve an edit | "locked by another program. Nothing was written." File unchanged. Close the program and approve again: saves |
| W6 | Make an edit, Review diff, then change the same file in Notepad and save, then Approve | Refused ("changed on disk"); your Notepad change is kept |
| W7 | Emergency stop | Dev server stops. Task Manager shows no leftover `node.exe` for the dev server |
| W8 | Close Studio with Ctrl+C, start it again, open the new address | Project, change log and "verified" marks are still there. Revert works |
| W9 | Optional, only if you have a second drive: run `npm start -- --data-dir D:\studio-data` with the project on C: | Dev output says the wrapper config was placed in `.astro\website-studio`; everything else works |

## 4. What to send back

- The final pass/fail lines of each suite.
- The `*-results.json` files from `test-artifacts\` (no secrets are written there).
- W1 to W9: pass or fail, plus a screenshot of anything odd.
- Your Windows version (`winver`) and `node -v`.

## Windows code review (done on Linux, by reading the code)

| Area | What the code does | Status |
| --- | --- | --- |
| Path handling | Approved roots are real paths; comparison is case-insensitive on Windows; backslashes and slashes both accepted; drive letters, UNC paths, `..`, `name:stream`, reserved device names (`CON`, `NUL`, `COM1`...) and trailing dots or spaces are refused | Unit-tested (`windows-paths.test.ts`) |
| Element IDs | Project-relative, forward slashes, accented and spaced names allowed; quotes, `< > &` and `:` never written into the page | Unit- and platform-tested |
| File locking | Saves retry up to 6 times when Windows reports EPERM, EBUSY or EACCES, re-checking the file before each retry; a lock that never clears is reported and nothing is written; temp files are always removed | Unit-tested with simulated locks. A real exclusive lock was refused on 12 Dec 2026 (W5 in TESTING.md): the file was unchanged while locked, then saved after the lock was released |
| Process termination | `taskkill.exe /T /F` by absolute path from `%SystemRoot%`, no shell; falls back to killing the process directly | Run on 12 Dec 2026 (W7 in TESTING.md): Emergency stop closed a dev server that was listening on 127.0.0.1. Studio itself stayed up |
| Different drives | Wrapper config falls back to the project's `.astro\website-studio\` folder when no relative path exists | Decision logic unit-tested with Windows path rules; NOT RUN on Windows (W9). The only other drive here is a Google Drive mount |
| Line endings | CRLF preserved by edits, inserted blocks and revert | Unit- and platform-tested on Linux with CRLF files |
| Long paths | Node's file APIs handle paths over 260 characters | Not tested |
| Symbolic links | Tests use directory junctions on Windows, which need no admin rights | Not run on Windows |
