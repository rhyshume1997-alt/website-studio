# Prompt Library

Status: slices **P2-1** and **P2-2** implemented (Checkpoint A: plain-file prompt library outside the repository, immutable approved revisions and variable definitions, comparison, search/filter/favourites, duplication, Markdown round-trip export/import, project scope enforcement, safe staged backup/restoration, variables, project and selected-element context, explicit review gates with outgoing-hash binding, honest clipboard fallback and scoped reproducible context manifests).

## Storage architecture (no database)

Prompts are stored as ordinary Markdown and JSON files outside every client project and outside this public repository.

- **Default location:** an OS user-specific application data folder outside this repository:
  - Windows: `%LOCALAPPDATA%\WebsiteStudio\library` (falls back to `%APPDATA%` or `~/AppData/Local`)
  - macOS: `~/Library/Application Support/WebsiteStudio/library`
  - Linux: `$XDG_DATA_HOME/website-studio/library` (falls back to `~/.local/share/website-studio/library`)
- **Configurable & validated:** pass `--library-dir <path>`, set `WS_LIBRARY_DIR`, or change the folder in **Prompts → Library & backup**. Identical canonical path validation (`validateLibraryDir`) applies to startup arguments, environment variables, saved `settings.json`, the default path, and UI location changes:
  - Refuses any library folder overlapping this Studio repository or any approved client project in **either direction** (inside, equal to, or containing it).
  - Resolves existing and dangling symlinks as well as Windows case-insensitive paths.
  - Approving a new client project (`POST /api/projects/approve`) likewise refuses any folder overlapping the active library folder in either direction.
- **Readable without Studio:** every prompt is a folder of plain files:

```text
library/
  library.json                    formatVersion, createdAt, updatedAt
  prompts/<prompt-id>/
    prompt.json                   formatVersion and full metadata (including per-revision variable snapshots)
    revisions/<n>.md              one UTF-8 Markdown file per revision (approved revisions are hash-locked)
  log.jsonl                       metadata-only audit log (IDs, revision numbers, scope kinds, SHA-256 hashes)
  manifests.jsonl                 reproducible copy manifests (IDs, revision, variable sources & hashes — never bodies or values)
```

Search and filtering use an in-memory index rebuilt from the files on startup (Decision 3, D-026).

## Format versioning and migrations

Every `library.json`, `prompt.json`, exported `studio-prompt` header and backup bundle carries `formatVersion` (currently `3`).

- Supported older versions (`formatVersion: 1` and `2`) are deterministically migrated to `3` on load (snapshotting `variables` onto each revision entry) while keeping all revisions, states and SHA-256 hashes intact.
- Newer unknown versions (`formatVersion > 3`) are refused with an explicit error so Studio never corrupts data written by a newer release.

## Revisions, immutability and tamper detection

- Every prompt starts at revision `r1` in `draft` state.
- Every mutation to an existing prompt (`update`, `approve`, `overwriteRevision`) **requires** `expectedHash` (the current `prompt.json` SHA-256; missing returns `400 bad_input`, stale returns `409 conflict`) and supports optional `expectedRevisionHash`.
- Editing a `draft` revision updates its `.md` file atomically using temp-file, `fsync`, expected-hash check and rename. If committing `prompt.json` fails, newly created revision files are removed (and draft body changes rolled back) so no orphan files remain.
- **Approving** a revision locks both its body SHA-256 hash and its frozen `variables` definition snapshot (`state: "approved"`).
- Approved revisions are **immutable**:
  - Direct overwrites are refused by the service (`409 approved_immutable`).
  - Editing the body **or** variable definitions of an approved prompt leaves the approved revision file and its variable definitions untouched and creates a new draft revision (`r<n+1>`) in a brand-new exclusive file (`wx`).
- On every read, mutation, duplicate, comparison, fill, export, backup and merge-restore, Studio verifies **all** approved revisions on disk (not only the current revision). Any outside tampering with any approved revision is flagged and refused (`409 revision_tampered`).
- Concurrent edits are serialised per prompt (`withFileLock`) and checked against `expectedHash` (`409 conflict`), so simultaneous saves never interleave or overwrite silently.

## Markdown round-trip format

Studio exports individual prompts as plain Markdown prefixed with a fenced `studio-prompt` JSON metadata block:

````markdown
```studio-prompt
{
  "formatVersion": 3,
  "kind": "website-studio-prompt",
  "name": "...",
  "category": "...",
  "scope": { "kind": "global" },
  "sha256": "..."
}
```

<exact prompt body bytes>
````

- **Single export & import:** preserves all metadata fields (including the exported revision's frozen variable definitions) and the exact prompt body byte-for-byte. `studio-prompt` imports require a valid `sha256` matching the body and always enter the library as a new `draft` revision.
- **Project-scoped collection export & import:** clearly distinct from full-library backup — exports ONLY prompts selected from the current view/project, enforces project scope in the service, and uses `bodyLength` framing so prompts containing code fences round-trip cleanly.
- **Plain Markdown import:** accepts ordinary `.md` documents, preserves them byte-for-byte as inert text, infers a title from the first heading and detects `{{UPPER_SNAKE_CASE}}` placeholders.

## Variables and context (P2-2)

- **Syntax:** `{{UPPER_SNAKE_CASE}}` only.
- **Escaping:** `{{!NAME}}` writes a literal `{{NAME}}`.
- **Literal preservation:** anything else — including `{ }`, `${...}`, `{{lowercase}}`, `{{ spaced }}`, `{{constructor}}` and `{{__proto__}}` — stays literal. Substitution runs in a single pass with no `eval`, no template engine and no recursive expansion.
- **Automatic context sources (active project only):**
  - Project: `{{CLIENT_NAME}}` / `{{PROJECT_NAME}}`, `{{FRAMEWORK}}`, `{{BUSINESS_TYPE}}`, `{{WEBSITE_URL}}`, `{{REPOSITORY}}`, `{{BRAND_COLOURS}}` (from `:root` colour tokens in project CSS), `{{FONT_SYSTEM}}` (from `:root` typography tokens and `@font-face` rules), `{{APPROVED_REQUIREMENTS}}` (bounded excerpt of an explicitly configured project-relative file), `{{TEST_RESULTS}}` (recent verification summary).
  - Selected element: `{{SELECTED_ELEMENT}}`, `{{SOURCE_CODE}}` (bounded excerpt around the confirmed source line, never whole files), `{{VIEWPORT}}`, `{{SCREENSHOT_REFERENCE}}` (local path only, never uploaded). Selection payloads carry and verify the active `projectId`.
  - Manual values: typed in **Prompts → Use & fill** (e.g. `{{REQUESTED_CHANGE}}`, `{{RELATED_COMPONENT}}`).
- **Safety, review-hash binding and honest clipboard feedback:**
  - Missing required fields block copying (`400 bad_input` in service; Copy disabled in UI).
  - Secret-looking values are refused using Studio's safety-scan patterns (`400 secret_refused`) without repeating the secret value in errors or logs. Pattern-based detection is an extra protection, not a guarantee.
  - Switching projects immediately aborts in-flight fill, manifest, prompt detail, search and inspect requests and clears the active selection, source excerpts, project context, manual values and review checkboxes.
  - Whole project files are never attached automatically. Every included source or requirements excerpt and the exact outgoing prompt require explicit review checkboxes before Copy is enabled.
  - `POST /api/prompts/:id/copy-record` **requires `expectedOutgoingHash`**, recomputes the exact outgoing prompt on the server, refuses missing or outdated hashes (`400 review_required`), and returns the server-verified outgoing text.
  - Studio records a metadata-only context manifest in `library/manifests.jsonl` (never prompt bodies or filled values) and **separately** reports whether clipboard copying actually succeeded. If clipboard access is unavailable or blocked, Studio clearly states that the context manifest was recorded without automatic clipboard copy and presents an honest manual copy panel with **Select all text**.
  - Global prompt manifest history (`GET /api/prompts/:id/manifests`) is filtered to the active project (plus projectless entries) so another project's private context metadata and file paths are never exposed.

## Scope, inert data and logging rules

- **Project scope in the service:** every list, read, update, approve, duplicate, compare, fill, copy-record, manifest and export endpoint enforces scope against the active approved project. Requests targeting another project's prompt are refused (`403 scope_refused`) and recorded in `security.jsonl`.
- **No accidental promotion to Global:** converting or duplicating a private project-scoped prompt into `global` scope is refused (`403 scope_refused`) unless the caller explicitly confirms (`confirmMakeGlobal: true`) with the exact reviewed body hash (`expectedBodyHash`). In the UI, the user must tick an explicit review checkbox before Save enables.
- **Async race protection:** switching projects immediately aborts in-flight list, info, detail, revision, compare, fill, manifest and element-inspect requests and discards any stale responses from the previous project.
- **Inert text only:** every imported or created prompt has `inert: true`. Studio never executes, evaluates or follows instructions inside a prompt.
- **No secrets or bodies in logs:** `library/log.jsonl`, `library/manifests.jsonl` and `security.jsonl` never record prompt bodies, notes or filled variable values — only IDs, revision numbers, scope kinds and SHA-256 hashes.

## Full-library backup and safe restoration

- **Full-library backup (`POST /api/prompt-library/backup`):** clearly distinct from project-scoped collection export. Verifies every revision's SHA-256 hash first, includes only prompts and files strictly inside the defined library storage structure (`components/<id>/...`, excluding arbitrary stray files), and embeds an explicit `scopeSummary` warning that the archive contains private prompts from all projects. In the UI, the user must acknowledge this multi-project privacy warning before downloading.
- **Safe staged restore (`POST /api/prompt-library/restore`):**
  - Validates `formatVersion`, `backupHash`, every prompt ID and file path (rejecting case-insensitive duplicates, traversal, symlinks, drive letters, reserved names and arbitrary extra files outside the defined schema) before writing anything.
  - **Defaults to `mode: "empty-only"`**, preferring restoration into a new empty library folder and refusing non-empty destinations (`409 restore_conflict`).
  - **Never silently overwrites existing approved revisions or their metadata.** In explicit `mode: "merge"`, byte-for-byte identical entries are recognised without rewriting them; differing entries either abort the whole restore (`onConflict: "fail"`, default) or stay untouched (`onConflict: "keep-existing"`).
  - Writes all new files into a temporary staging folder (`.ws-restore-stage-*`) with `fsync` before moving them into place, and rolls back every moved entry and removes the staging folder if restoration is interrupted.
  - Restoring never executes anything.

## Remaining storage limitations

Studio does not claim absolute protection against every possible OS-level or external-writer failure:

- **Sub-millisecond check-then-rename window:** `replaceIfUnchanged` re-hashes the target file immediately before every `rename`, leaving a brief window (typically under a millisecond) where an external process writing to the exact same file could be overwritten. Ordinary POSIX/Win32 file APIs cannot eliminate this without advisory locks respected by every writer; keep the library folder dedicated to Studio rather than editing its internal JSON files concurrently in another program.
- **Single-process locking:** `withFileLock` serialises concurrent writes inside one running Studio service instance; running two separate Studio processes against the exact same library folder simultaneously is not coordinated by OS file locks (though `expectedHash` checks detect conflicts).
- **Mid-commit OS crash during restore:** if the host machine loses power or receives `SIGKILL` during the brief rename loop after staging, the in-process rollback cannot run (existing approved revisions are still never overwritten because restore only moves non-existent prompt directories, and any leftover `.ws-restore-stage-*` folder is ignored by `reindex()`).
- **Same-user trust boundary:** any other program running as your OS user account can read or modify plain files on disk; Studio detects tampering with approved revisions via SHA-256 hashes on load and before mutations, rather than preventing OS-level file edits.
