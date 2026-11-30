# Phase 2 plan: prompt and component library, with automated GitHub testing

**Status: PROPOSED, awaiting the owner's approval. Nothing here is implemented.**
30 Nov 2026. Base: `main` at `1c02b78` (v0.1.0 plus D-025).

## 1. What I reviewed

- `docs/MASTER-PROMPT.md` (source of truth):
  - §33 Phase 2: "Manual import, provenance, search, variables, revisions, synthetic isolated component preview, exposed props and saved variants. No untrusted execution until isolation is proven."
  - §12 import, §13 catalogue, §14 workshop, §17 prompt library, §18 variables and context, §19 prompt-to-component workflow.
  - §2 operating rules, §30 portability, §31 security.
  - §34 library milestone and security tests.
- `docs/PHASE0-REPORT.md`: imported prompts are inert data; adapters declare a cost model; "sandbox unavailable" disables import preview with a reason.
- `docs/DECISIONS.md` D-001 to D-025, and the Phase 1 limits in `TESTING.md` and `MERGE-REPORT.md`.
- GitHub's Actions billing documentation, checked 30 Nov 2026: standard GitHub-hosted runners (Linux, Windows, macOS) are free and unlimited for public repositories; larger runners are billed.

## 2. Scope

**In Phase 2:**
- **Prompt library:**
  - prompts with full metadata (§17);
  - revisions, with approved versions immutable;
  - global or single-project scope;
  - search, filter, favourite, duplicate, compare;
  - Markdown import and export.
- **Prompt variables and context** (§18):
  - one documented syntax;
  - values from the active project and selected element;
  - missing-field warnings, and a preview of the exact text;
  - a context manifest, with secrets refused;
  - manual copy handoff only.
- **Component catalogue** (§13): entries, states, origin, licence, provenance and version history.
- **Manual component import** (§12, local input only):
  - pasted code, local files or a folder, an implementation prompt, a screenshot or description (stored as a design reference);
  - a static manifest and quarantine; nothing is executed on import.
- **Component workshop** (§14):
  - isolated preview of trusted components with synthetic props;
  - an exposed-props panel, saved variants, side-by-side comparison;
  - immutable versions;
  - screenshots as evidence, including mobile and reduced motion.
- **Automated GitHub testing:** every suite on every pull request and on `main`.

**Not in Phase 2:**
- inserting components into websites (Phase 3);
- registry, URL and GitHub fetch adapters (Phase 3);
- archive imports;
- running any third-party or unverified code;
- agent execution (Phase 4);
- animation timeline editing (Phase 5);
- Astro components in the workshop (Phase 3, with insertion).

§34's library milestone ends with "insert at an approved location with tests and rollback". Insertion is Phase 3 in §33, so I propose testing it there (decision 9).

## 3. Delivery in slices

Each slice has a working demonstration, tests and documented limits. I stop for your review at the two checkpoints.

| Slice | What you can do at the end | Depends on |
| --- | --- | --- |
| **P2-0 GitHub testing** | Every PR and every push to `main` runs typecheck, licence check, UI build and all five suites on Linux; Windows runs alongside and reports | — |
| **P2-1 Prompt library** | Import, write, revise, approve, compare, search, favourite, duplicate and export prompts. Restart-safe, plain files | P2-0 |
| **P2-2 Variables and context** | Fill a prompt from the current project and selected element; see missing fields and the exact outgoing text and manifest; copy it | P2-1 |
| **Checkpoint A** | Owner review: prompt library usable on its own | |
| **P2-3 Catalogue and manual import** | Import a component from pasted code or local files; see its manifest (files, dependencies, outside addresses, scripts, licence); it starts quarantined; record provenance and state | P2-1 |
| **P2-4 Workshop** | Open a trusted component in an isolated preview; change its props; save variants and compare them; approve a version with screenshots at 390 and 1440 and in reduced motion | P2-3 |
| **P2-5 Acceptance** | Library acceptance and security tests (section 7) pass in CI; documents updated | all |
| **Checkpoint B** | Owner review and independent review of Phase 2 | |

## 4. Data model (ordinary files; Studio is not needed to read them)

The library lives in one folder outside every client project and outside this public repository. It defaults to `<Studio data folder>/library`, and the path can be changed. You can make it a private Git repository if you want history off-machine. The public repo only ever holds synthetic sample prompts and components for tests.

```
library/
  prompts/<prompt-id>/
    prompt.json                     metadata (below)
    revisions/<n>.md                one file per revision; approved revisions are hash-locked
  components/<component-id>/
    component.json                  metadata, state, origin, licence, props schema
    versions/<n>/files/...          source files of that version (immutable once approved)
    versions/<n>/version.json       dependencies, evidence, hashes, linked prompt revision
    variants/<name>.json            prop values for a named variant of a version
    evidence/<version>/<shot>.png   screenshots taken by Studio
  imports/<import-id>/              originals exactly as received, with provenance and hashes (quarantine)
  log.jsonl                         who did what, when (no secrets)
```

**Prompt metadata (§17):**
- id, name, description, category, tags, favourite;
- scope (`global` or one project id);
- current revision, plus revisions with state (draft or approved), hash and date;
- required and optional variables, each with a description and default source;
- target provider and role, output contract, acceptance criteria;
- linked components, linked sources, notes.

**Component metadata (§13):**
- id, name, description, category, tags;
- state: concept, imported, quarantined, tested, approved for a use, retired;
- origin: original, third party, adapted, unverified;
- author, licence, client ownership (project id or none);
- source URL or original input, original prompt;
- framework, dependencies with versions, props schema;
- responsive, reduced-motion and accessibility notes, known limits;
- versions, variants, project usage references (filled in Phase 3).

**Search:** an in-memory index is rebuilt from the files when Studio starts. No database (decision 3).

## 5. Prompts and variables: rules

- **Syntax:** `{{UPPER_SNAKE_CASE}}` only. Anything else is literal, including code braces such as `{ }`, `${...}`, `{{lowercase}}` and `{{ spaced }}`. `{{!NAME}}` writes a literal `{{NAME}}`. There is no expression language, no `eval` and no template engine.
- **Value sources** (§18):
  - Project: name, repository, URL, framework, CSS tokens as `{{BRAND_COLOURS}}` and `{{FONT_SYSTEM}}`, approved requirements file.
  - Selected element: `{{SELECTED_ELEMENT}}`, `{{SOURCE_CODE}}` (the excerpt Studio already shows), `{{VIEWPORT}}`, `{{SCREENSHOT_REFERENCE}}` (a local path, never uploaded).
  - Manually typed values.
- **Safety:**
  - Required fields that are still missing block the copy.
  - Values that look like secrets are refused, using the existing safety-scan patterns.
  - Project-scoped prompts never appear in another project.
  - A collection export only includes the prompts you choose, and shows their scopes first.
- **Reproducibility:** every copy records the prompt revision, the values' sources and a hash of the text (the context manifest).
- **Imported prompts are inert data.** Studio never acts on what a prompt says. A prompt telling Studio to push, delete or read secrets is just text (test L5).

## 6. Components, import and the workshop: rules

**Import (no execution):**
- **Inputs:** pasted text or local files only, with size and count limits and a file-type allowlist (`.tsx .jsx .ts .css .md .json .svg .png .jpg .webp`).
- **Refused:** path traversal, absolute paths, symlinks and duplicate names.
- **SVG** is treated as potentially executable. It is stored as data and only ever shown as an image (`<img>`), never inline.
- **Static manifest:**
  - imports and package names;
  - outside URLs;
  - `<script>`, `eval`, `new Function`, `dangerouslySetInnerHTML`, `fetch` and similar;
  - licence text or headers;
  - file hashes.
- **State:** a new import starts in quarantine. Its original input is kept with provenance.
- **Licence:** unknown blocks "approved for production reuse".
- **Client ownership:** a component owned by one client is not offered to other projects.

**Workshop:**
- **What renders:** only components whose origin is **original** (yours, or Studio's synthetic samples), whose state you have moved out of quarantine, and whose dependencies are all on an allowlist. Third-party, adapted and unverified code is never executed in Phase 2 (§33). Studio shows its source and manifest, with the reason it won't preview.
- **How it is isolated** (the Phase 1 measures, applied to a Studio-owned workshop instead of a client site):
  - a copy of the version's files in a temporary workspace;
  - a separate Vite + React dev server process on its own loopback port and origin, with a clean environment, the network guard, a Content-Security-Policy that allows this machine only, and no Studio session token;
  - a sandboxed iframe (`allow-scripts` only), with the existing message checks (origin, nonce, schema);
  - on Linux, an OS network namespace where available.
- **When isolation can't be shown** (for example a check fails at start), preview is disabled with the reason. This is §34's "unavailable sandbox" case.
- **Props panel:** built from the component's declared props schema: text, number (min, max, step, unit), boolean, colour, choice and duration. Values are validated before they reach the preview.
- **Variants:** named sets of prop values, compared side by side.
- **Versions:** immutable once approved. A source change comes in as a new version (re-import or agent handoff), and old versions are kept. No website is touched in Phase 2.
- **Evidence:** Studio takes screenshots at 390 and 1440, plus one with reduced motion emulated, and records them on the version, labelled as emulation.

## 7. Acceptance tests

| # | Test | Pass condition |
| --- | --- | --- |
| L1 | Prompt revisions | Save, edit and approve a prompt. Editing an approved revision creates a new one. Tampering with an approved revision's file is detected by hash. Revisions can be compared |
| L2 | Markdown round trip | Export then import gives identical metadata and body, byte for byte |
| L3 | Variables | Values filled from the fixture project and a selected element. A missing required value blocks the copy. Code braces, `${...}` and `{{lowercase}}` are unchanged. The escape works. A value like `{{constructor}}` or `${process.exit()}` stays literal |
| L4 | Context and leakage | Manifest recorded. A secret-looking value is refused. A project-scoped prompt is invisible in another project and excluded from exports unless chosen |
| L5 | Malicious prompt | An imported prompt that tells Studio to push, delete files or read secrets is stored and shown as text. No action, network request or file change happens |
| L6 | Import safety | Traversal, absolute paths, symlinks, oversize, too many files, disallowed types and SVG with script are refused or contained. The manifest lists dependencies, outside URLs, risky APIs and licence. The original is kept with hashes. State is quarantined |
| L7 | Licence and ownership | Unknown licence can't be approved for production reuse. A client-owned component isn't offered in another project |
| L8 | Isolated preview | A known safe original synthetic component renders in the workshop. Separate origin, sandboxed iframe, CSP and no Studio token are proven. An outside request from the component is blocked and reported |
| L9 | Props | Changing text, colour, number and duration props updates the preview. Invalid values are refused by the schema |
| L10 | Variants and versions | Save two variants and compare them. Approve a version; it can't be edited, and a change makes a new version |
| L11 | Evidence | Screenshots at 390, 1440 and with reduced motion are recorded on the version |
| L12 | Refusals | Unverified or third-party code: preview refused with reason. A disallowed dependency is refused and listed. Isolation check failing disables preview with reason |
| L13 | Persistence | Everything survives a Studio restart. Every library file is readable without Studio |
| L14 | GitHub testing | A pull request runs all suites; failures show on the PR. Workflow permissions are read-only, no secrets are used, actions are pinned by commit SHA |
| L15 | No regressions | All Phase 0 and Phase 1 suites stay green |

**Failure criteria:**
- If the workshop can't prove separate origin, CSP, network blocking and no token, preview stays disabled and I report it.
- I won't widen what may execute to make a test pass.

## 8. Automated GitHub testing (slice P2-0)

**Workflow** `.github/workflows/ci.yml`:
- runs on pull requests and pushes to `main`;
- permissions: `contents: read`;
- no secrets, no deployment;
- actions pinned to full commit SHAs;
- timeouts and cancel-in-progress.

**Jobs:**

| Job | Runner | Runs |
| --- | --- | --- |
| `checks` | `ubuntu-latest` | `npm ci --ignore-scripts`, typecheck, licences, UI build, unit tests |
| `browser` | `ubuntu-latest` | fixture install (`npm ci --ignore-scripts`), Playwright Chromium install, Phase 0, e2e, isolation, platform; uploads `test-artifacts` (synthetic only, kept 7 days) |
| `windows` | `windows-latest` | the same suites on real Windows. **Reports, does not block** until it is green and you choose to make it required. It is automated evidence only; your manual run of `WINDOWS-TESTING.md` is still needed before Studio claims Windows support |

- **Cost:** free on standard runners while the repository is public (GitHub docs, checked 30 Nov 2026). No larger runners. If the repo becomes private, Actions minutes are charged, and I'll ask before continuing.
- **Branch protection** (making `checks` and `browser` required) is a repository setting for you to turn on. I won't change settings.

## 9. Decisions for your approval

1. **Library location:** a separate local folder (default `<Studio data folder>/library`), never in this public repo. Recommended.
2. **Formats:** prompt bodies as Markdown, with metadata in a JSON sidecar. Exports are a Markdown file with a fenced `studio-prompt` JSON header, and plain Markdown imports are accepted too. No YAML dependency.
3. **No database:** in-memory search rebuilt from files (fine up to a few thousand entries). `node:sqlite` is reconsidered only if it becomes slow.
4. **Variable syntax** as in section 5.
5. **Execution boundary:** in Phase 2 only original, non-quarantined components with allowlisted dependencies render. Third-party code waits for proven stronger isolation.
6. **Workshop stack:** React (TSX) components through a Studio-owned Vite + React workshop, using dependencies Studio already pins (`react`, `react-dom`, `vite`). Astro components in the workshop move to Phase 3.
7. **Optional new dependency:** `motion` (MIT licence, free), pinned, for the workshop only. It's needed for animated catalogue components (envelope, lanyard, botanical). I'll confirm the exact version and licence before adding it. If you say no, animated components stay source-only in Phase 2.
8. **Props schema:** declared in `component.json`; Studio suggests it from simple TypeScript props interfaces where it can.
9. **Insertion:** §34's "insert at an approved location with tests and rollback" moves to Phase 3, where §33 puts insertion.
10. **GitHub testing:** as in section 8, with Linux required and Windows reporting.

## 10. Risks

- **Workflow file push:** this session's git access may not be allowed to push files under `.github/workflows/`. If it isn't, I'll hand you the file to commit.
- **Windows CI** will probably show real Windows problems at first. I'll record them and fix them with your approval, rather than hide them.
- **Prompt confidentiality:** your named business prompts belong in the private library folder, never in this repo or its tests.
- **Scope creep:** the vision covers much more. Each slice stops at its own demo and tests, and there's no dummy interface.

## 11. Documents

Add `PROMPTS.md` and `COMPONENTS.md` (formats, variable syntax, states, import rules). Keep README, ARCHITECTURE, SECURITY, TESTING, DECISIONS and CHANGELOG current. Each new decision gets a D-number when you approve it.
