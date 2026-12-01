# Prompt Library

Status: slice **P2-1** implemented (plain-file library, immutable approved revisions, comparison, search/filter/favourites, duplication, Markdown round-trip export/import, project scope enforcement, backup and restoration).

## Storage architecture (no database)

Prompts are stored as ordinary Markdown and JSON files outside every client project and outside this public repository.

- **Default location:** `<Studio data folder>/library` (typically `.studio-data/library`).
- **Configurable:** pass `--library-dir <path>`, set `WS_LIBRARY_DIR`, or change the folder in **Prompts → Library & backup**. Studio refuses any library path that overlaps an approved client project folder.
- **Readable without Studio:** every prompt is a folder of plain files:

```text
library/
  library.json                    formatVersion, createdAt, updatedAt
  prompts/<prompt-id>/
    prompt.json                   formatVersion and full metadata
    revisions/<n>.md              one UTF-8 Markdown file per revision (approved revisions are hash-locked)
  log.jsonl                       metadata-only audit log (IDs, revision numbers, scope kinds, SHA-256 hashes)
```

Search and filtering use an in-memory index rebuilt from the files on startup (Decision 3, D-026).

## Format versioning and migrations

Every `library.json`, `prompt.json`, exported `studio-prompt` header and backup bundle carries `formatVersion` (currently `2`).

- Supported older versions (`formatVersion: 1`) are deterministically migrated to `2` on load while keeping all revisions, states and SHA-256 hashes intact.
- Newer unknown versions (`formatVersion > 2`) are refused with an explicit error so Studio never corrupts data written by a newer release.

## Revisions, immutability and tamper detection

- Every prompt starts at revision `r1` in `draft` state.
- Editing a `draft` revision updates its `.md` file atomically using temp-file, `fsync`, expected-hash check and rename.
- **Approving** a revision locks its SHA-256 hash (`state: "approved"`).
- Approved revisions are **immutable**:
  - Direct overwrites are refused by the service (`409 approved_immutable`).
  - Editing the body of an approved prompt leaves the approved revision untouched and creates a new draft revision (`r<n+1>`) in a brand-new exclusive file (`wx`).
- On every read, comparison, export and backup, Studio re-hashes the revision file and compares it with `revisions[i].sha256`. Any outside tampering is flagged and refused (`409 revision_tampered`).
- Concurrent edits are serialised per prompt and checked against `expectedHash` (`409 conflict`), so simultaneous saves never interleave or overwrite silently.

## Markdown round-trip format

Studio exports individual prompts as plain Markdown prefixed with a fenced `studio-prompt` JSON metadata block:

````markdown
```studio-prompt
{
  "formatVersion": 2,
  "kind": "website-studio-prompt",
  "name": "...",
  "category": "...",
  "scope": { "kind": "global" },
  "sha256": "..."
}
```

<exact prompt body bytes>
````

- **Single export & import:** preserves all metadata fields and the exact prompt body byte-for-byte (including CRLF/LF line endings, trailing whitespace, code blocks and literal braces).
- **Collection export & import:** explicitly shows every chosen prompt's scope before exporting, enforces project scope in the service, and uses `bodyLength` framing so prompts containing code fences round-trip cleanly.
- **Plain Markdown import:** accepts ordinary `.md` documents (such as the owner's local creative director, starter, SEO/AEO, attention/search and agent discovery documents), preserves them byte-for-byte as inert text, infers a title from the first heading and detects `{{UPPER_SNAKE_CASE}}` placeholders.

## Scope, inert data and logging rules

- **Project scope in the service:** every list, read, update, approve, duplicate, compare and export endpoint enforces scope against the active approved project. Requests targeting another project's prompt are refused (`403 scope_refused`) and recorded in `security.jsonl`.
- **Inert text only:** every imported or created prompt has `inert: true`. Studio never executes, evaluates or follows instructions inside a prompt.
- **No secrets or bodies in logs:** `library/log.jsonl` and `security.jsonl` never record prompt bodies, notes or variable values — only IDs, revision numbers, scope kinds and SHA-256 hashes.

## Backup and restoration

- **Backup (`POST /api/library/backup`):** verifies every revision's SHA-256 hash first, then produces a checksummed JSON backup containing all prompts, revisions, hashes, scopes and any non-prompt library files (such as future component ownership and variants).
- **Restore (`POST /api/library/restore`):** validates `formatVersion`, every path (rejecting traversal, symlinks, drive letters and reserved names) and every SHA-256 hash before writing anything. Restoring never executes anything.
