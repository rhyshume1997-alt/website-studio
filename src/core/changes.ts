// Proposals, approval, the change log and revert.
//
// A proposal is computed in memory from the file as it is on disk right now, together with the
// SHA-256 of that content. Approving a proposal:
//   1. waits for any other Studio save to the same file (saves are serialised per file);
//   2. re-reads the file; if the hash no longer matches, refuses (nothing written);
//   3. journals the change as "started" in the change log BEFORE touching the file;
//   4. replaces the file only if it still has the expected hash, checked again immediately before
//      every replace attempt (see replaceIfUnchanged for the remaining sub-millisecond gap);
//   5. journals "committed".
// If Studio stops between 3 and 5, the next read of the history compares the file on disk with the
// recorded hashes and records what actually happened: saved, not saved, or unknown.
import MagicString from 'magic-string';
import { createTwoFilesPatch, diffArrays } from 'diff';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { indexAstro } from './astro-source.ts';
import { parseCss, type Splice } from './css.ts';
import { replaceIfUnchanged, resolveInside, withFileLock, FileChangedError, FileLockedError, type ReplaceHooks } from './paths.ts';
import { sha256, type ProjectFiles } from './project.ts';
import { EditRefused, type PlannedOp, type CssOp } from './styles.ts';
import { semanticRevert, removeEmptyCreated } from './css-revert.ts';
import type { Impact } from './impact.ts';

export interface Hunk {
  before: string[];
  removed: string[];
  added: string[];
  after: string[];
  /**
   * The lines that enclose the change, nearest first: each is the closest line above with less
   * indentation (e.g. the CSS rule "  .btn {" or the element "<section class=\"hero\">").
   * Revert only accepts a location that sits under the same enclosing lines.
   */
  parents?: string[];
}

export interface Proposal {
  id: string;
  projectId: string;
  file: string;
  baseHash: string;
  newHash: string;
  newContent: string;
  diff: string;
  linesRemoved: number;
  linesAdded: number;
  summaries: string[];
  kind: 'edit' | 'revert';
  revertOf: string | null;
  createdAt: string;
  /** What each edit in this proposal affects, worked out before approval. */
  impacts: Impact[];
  /** Studio's CSS operations, so a later revert can undo them declaration by declaration. */
  cssOps: CssOp[];
}

export interface ChangeEntry {
  id: string;
  projectId: string;
  time: string;
  kind: 'edit' | 'revert';
  file: string;
  baseHash: string;
  resultHash: string;
  summaries: string[];
  hunks: Hunk[];
  revertOf: string | null;
  proposalId: string;
  /** Studio's CSS operations in this change (absent in logs written before they were recorded). */
  cssOps?: CssOp[];
  /** What is known about whether this change reached the file. */
  status: ChangeStatus;
  statusDetail: string;
  /** Latest browser check after reload, if one was recorded. */
  verification?: VerificationRecord;
}

/**
 * saved           committed normally
 * saved-recovered Studio stopped before finishing the log; the file on disk matches the saved result
 * not-saved       Studio stopped or failed before replacing the file; the file still matches the original
 * unknown         Studio stopped mid-save and the file now matches neither version, so Studio cannot tell
 * in-progress     the save is running right now
 */
export type ChangeStatus = 'saved' | 'saved-recovered' | 'not-saved' | 'unknown' | 'in-progress';

type LogRecord =
  | ({ record: 'change' } & Omit<ChangeEntry, 'status' | 'statusDetail' | 'verification'>)
  | { record: 'commit'; id: string; time: string }
  | { record: 'abort'; id: string; time: string; reason: string }
  | { record: 'recovery'; id: string; time: string; outcome: 'saved-recovered' | 'not-saved' | 'unknown'; fileHash: string | null };

export interface ApplyHooks extends ReplaceHooks {
  /** Test seam: runs after the file is replaced and before the change is committed in the log. */
  beforeCommit?: () => Promise<void> | void;
}

/**
 * outcome: verified (the preview had the saved change and showed the expected value); mismatch (it
 * had the saved change but showed a different value); not-ready (the preview never showed the saved
 * change within the time limit, so nothing could be checked). Older records have no outcome.
 */
export type VerificationOutcome = 'verified' | 'mismatch' | 'not-ready';
export interface VerificationRecord { changeId: string; time: string; ok: boolean; detail: string; outcome?: VerificationOutcome }

function splitLines(text: string): string[] {
  return text.length ? text.split(/(?<=\n)/) : [];
}

const indentOf = (line: string) => line.length - line.replace(/^[ \t]+/, '').length;
const blank = (line: string | undefined) => line === undefined || line.trim() === '';

/** Enclosing lines of position `at` (index of the first changed line), nearest first. */
function parentsAt(lines: string[], at: number, firstChanged: string | undefined, depth = 2): string[] {
  if (blank(firstChanged)) return [];
  let indent = indentOf(firstChanged!);
  const out: string[] = [];
  for (let i = at - 1; i >= 0 && out.length < depth; i--) {
    if (blank(lines[i])) continue;
    if (indentOf(lines[i]) < indent) { out.push(lines[i]); indent = indentOf(lines[i]); }
  }
  return out;
}

export function computeHunks(oldText: string, newText: string, context = 2): Hunk[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const parts = diffArrays(a, b);
  const hunks: Hunk[] = [];
  let newPos = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p.added && !p.removed) { newPos += p.count ?? p.value.length; continue; }
    const removed: string[] = [];
    const added: string[] = [];
    const startNew = newPos;
    while (i < parts.length && (parts[i].added || parts[i].removed)) {
      if (parts[i].added) { added.push(...parts[i].value); newPos += parts[i].value.length; } else removed.push(...parts[i].value);
      i++;
    }
    i--;
    const firstIdx = added.findIndex((l) => !blank(l));
    const parents = firstIdx >= 0 ? parentsAt(b, startNew + firstIdx, added[firstIdx]) : [];
    hunks.push({ before: b.slice(Math.max(0, startNew - context), startNew), removed, added, after: b.slice(newPos, newPos + context), parents });
  }
  return hunks;
}

function matchesAt(hay: string[], at: number, needle: string[]): boolean {
  if (at < 0 || at + needle.length > hay.length) return false;
  for (let j = 0; j < needle.length; j++) if (hay[at + j] !== needle[j]) return false;
  return true;
}

/** How many context lines still sit next to the candidate, counting outwards from it. */
function contextScore(lines: string[], at: number, len: number, h: Hunk): number {
  let score = 0;
  for (let k = 1; k <= h.before.length && lines[at - k] === h.before[h.before.length - k]; k++) score++;
  for (let k = 0; k < h.after.length && lines[at + len + k] === h.after[k]; k++) score++;
  return score;
}

/**
 * Applies hunks in reverse (new -> old). For each hunk, every place where Studio's changed lines
 * appear is a candidate. A candidate is accepted only if:
 *   - it sits under the same enclosing lines as when Studio made the change (same CSS rule, same
 *     parent element), or, when there are no enclosing lines, at least one neighbouring line is
 *     unchanged; and
 *   - it is the single best match by surrounding context.
 * Otherwise the revert is refused: Studio never guesses which copy of a line it changed.
 */
export function reverseHunks(current: string, hunks: Hunk[]): string {
  let lines = splitLines(current);
  for (const h of [...hunks].reverse()) {
    let at: number;
    if (h.added.length === 0) {
      // Studio only deleted lines; restoring them needs both neighbours, uniquely.
      const needle = [...h.before, ...h.after];
      const hits = lines.map((_, i) => i).filter((i) => matchesAt(lines, i, needle));
      if (hits.length !== 1 || h.before.length === 0 || h.after.length === 0) throw new EditRefused('Cannot revert: the place where Studio removed lines can no longer be identified with certainty');
      at = hits[0] + h.before.length;
    } else {
      const firstIdx = h.added.findIndex((l) => !blank(l));
      const candidates = lines.map((_, i) => i).filter((i) => matchesAt(lines, i, h.added)).map((i) => {
        const parentsOk = h.parents && h.parents.length
          ? parentsAt(lines, i + Math.max(firstIdx, 0), h.added[Math.max(firstIdx, 0)], h.parents.length).join('\u0000') === h.parents.join('\u0000')
          : true;
        return { i, parentsOk, score: contextScore(lines, i, h.added.length, h) };
      });
      const viable = candidates.filter((c) => c.parentsOk && (h.parents?.length ? true : c.score >= 1));
      if (viable.length === 0) {
        throw new EditRefused(candidates.length
          ? 'Cannot revert: the changed lines still exist, but not in their original place (the rule or element around them is gone or different), so Studio will not guess'
          : 'Cannot revert: the lines Studio changed have since been edited by something else');
      }
      const best = Math.max(...viable.map((c) => c.score));
      const top = viable.filter((c) => c.score === best);
      if (top.length !== 1) throw new EditRefused('Cannot revert: the changed lines appear more than once in the same place, so the exact spot is ambiguous');
      at = top[0].i;
    }
    lines = [...lines.slice(0, at), ...h.removed, ...lines.slice(at + h.added.length)];
  }
  return lines.join('');
}

function validateContent(rel: string, content: string): void {
  try {
    if (rel.endsWith('.astro')) indexAstro(content);
    else if (rel.endsWith('.css')) parseCss(content, rel);
  } catch (e) {
    throw new EditRefused(`The result would not parse, so it was not proposed: ${(e as Error).message.slice(0, 200)}`);
  }
}

export class ChangeStore {
  private proposals = new Map<string, Proposal>();
  readonly logPath: string;
  constructor(logPath: string) {
    this.logPath = logPath;
    mkdirSync(dirname(logPath), { recursive: true });
  }

  propose(projectId: string, files: ProjectFiles, ops: PlannedOp[]): Proposal[] {
    if (!ops.length) throw new EditRefused('Nothing to propose');
    const byFile = new Map<string, PlannedOp[]>();
    for (const op of ops) byFile.set(op.file, [...(byFile.get(op.file) ?? []), op]);
    const out: Proposal[] = [];
    for (const [rel, fileOps] of byFile) {
      const f = files.read(rel);
      const splices: Splice[] = fileOps.flatMap((o) => o.splices).sort((x, y) => x.start - y.start);
      for (let i = 1; i < splices.length; i++) {
        const prev = splices[i - 1];
        const cur = splices[i];
        if (cur.start < prev.end || cur.start === prev.start) throw new EditRefused(`Two edits touch the same place in ${rel}; apply them one at a time`);
      }
      const s = new MagicString(f.content);
      for (const sp of splices) {
        if (sp.start < 0 || sp.end > f.content.length || sp.start > sp.end) throw new EditRefused('Edit position out of range');
        if (sp.start === sp.end) s.appendLeft(sp.start, sp.text);
        else s.overwrite(sp.start, sp.end, sp.text);
      }
      const newContent = s.toString();
      if (newContent === f.content) throw new EditRefused('That value is already in the source; nothing to change');
      validateContent(rel, newContent);
      out.push(this.store({ projectId, file: f.rel, baseHash: f.hash, oldContent: f.content, newContent, summaries: fileOps.map((o) => o.summary), kind: 'edit', revertOf: null, impacts: fileOps.flatMap((o) => o.impacts ?? [o.impact]), cssOps: fileOps.flatMap((o) => o.cssOps ?? []) }));
    }
    return out;
  }

  private store(p: { projectId: string; file: string; baseHash: string; oldContent: string; newContent: string; summaries: string[]; kind: 'edit' | 'revert'; revertOf: string | null; impacts: Impact[]; cssOps: CssOp[] }): Proposal {
    const diff = createTwoFilesPatch(`a/${p.file}`, `b/${p.file}`, p.oldContent, p.newContent, '', '', { context: 3 });
    const body = diff.split('\n').filter((l) => !l.startsWith('---') && !l.startsWith('+++'));
    const proposal: Proposal = {
      id: randomUUID(), projectId: p.projectId, file: p.file, baseHash: p.baseHash, newHash: sha256(p.newContent), newContent: p.newContent, diff,
      linesRemoved: body.filter((l) => l.startsWith('-')).length, linesAdded: body.filter((l) => l.startsWith('+')).length,
      summaries: p.summaries, kind: p.kind, revertOf: p.revertOf, createdAt: new Date().toISOString(), impacts: p.impacts, cssOps: p.cssOps,
    };
    this.proposals.set(proposal.id, proposal);
    return proposal;
  }

  get(id: string): Proposal | undefined { return this.proposals.get(id); }

  discard(id: string): boolean { return this.proposals.delete(id); }

  private inFlight = new Set<string>();

  private append(rec: LogRecord): void {
    appendFileSync(this.logPath, JSON.stringify(rec) + '\n', 'utf8');
  }

  /** Writes an approved proposal. Refuses if the file changed since the proposal was made. */
  async apply(id: string, projectId: string, files: ProjectFiles, hooks: ApplyHooks = {}): Promise<ChangeEntry> {
    const p = this.proposals.get(id);
    if (!p || p.projectId !== projectId) throw new EditRefused('Unknown or expired proposal');
    const abs = resolveInside(files.root, p.file, { forWrite: true });
    return withFileLock(abs, async () => {
      if (!this.proposals.has(id)) throw new EditRefused('That proposal was already used or discarded');
      let current: string;
      try { current = await readFile(abs, 'utf8'); } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') throw new FileLocked(`${p.file} is locked by another program. Nothing was written.`);
        throw e;
      }
      if (sha256(current) !== p.baseHash) {
        this.proposals.delete(id);
        throw new StaleWrite(`${p.file} changed on disk after Studio read it. Nothing was written. Make the change again to see a fresh diff.`);
      }
      const base = {
        id: randomUUID(), projectId, time: new Date().toISOString(), kind: p.kind, file: p.file, baseHash: p.baseHash, resultHash: p.newHash,
        summaries: p.summaries, hunks: computeHunks(current, p.newContent), revertOf: p.revertOf, proposalId: p.id, cssOps: p.cssOps,
      };
      this.inFlight.add(base.id);
      try {
        try { this.append({ record: 'change', ...base }); } catch (e) {
          throw new EditRefused(`Studio could not write its change log (${(e as Error).message}), so it did not save the file.`);
        }
        try {
          await replaceIfUnchanged(abs, p.newContent, p.baseHash, hooks);
        } catch (e) {
          try { this.append({ record: 'abort', id: base.id, time: new Date().toISOString(), reason: (e as Error).message.slice(0, 300) }); } catch { /* recovery will resolve it */ }
          if (e instanceof FileChangedError) { this.proposals.delete(id); throw new StaleWrite(`${p.file} changed on disk while Studio was saving. Nothing was written; the other change is intact.`); }
          if (e instanceof FileLockedError) throw new FileLocked(e.message);
          // replaceIfUnchanged only returns after a successful rename, so any failure here means
          // the original file was not replaced.
          throw new EditRefused(`Nothing was saved: ${(e as Error).message.slice(0, 200)}`);
        }
        this.proposals.delete(id);
        const written = await readFile(abs, 'utf8');
        if (sha256(written) !== p.newHash) {
          this.append({ record: 'commit', id: base.id, time: new Date().toISOString() });
          throw new EditRefused(`Saved, but ${p.file} was changed again by something else immediately afterwards. Check the file.`);
        }
        await hooks.beforeCommit?.();
        try { this.append({ record: 'commit', id: base.id, time: new Date().toISOString() }); } catch (e) {
          throw new HistoryIncomplete(`${p.file} was saved, but Studio could not finish its change log entry (${(e as Error).message}). Studio will confirm the save from the file contents next time it reads the history.`);
        }
        return { ...base, status: 'saved', statusDetail: 'Saved' };
      } catch (e) {
        if (e instanceof EditRefused || e instanceof HistoryIncomplete) throw e;
        // Anything else after the journal entry (e.g. a crash simulated by a test) leaves it pending.
        throw new HistoryIncomplete(`Saving ${p.file} was interrupted (${(e as Error).message}). Studio will check the file and record what happened.`);
      } finally {
        this.inFlight.delete(base.id);
      }
    });
  }

  private get verifyPath(): string { return this.logPath.replace(/changes\.jsonl$/, 'verifications.jsonl'); }

  /**
   * The change log, oldest first. Interrupted saves are resolved against the file on disk when
   * `files` is given (the service always passes it), and the outcome is recorded once.
   */
  history(projectId: string, files?: ProjectFiles): ChangeEntry[] {
    if (!existsSync(this.logPath)) return [];
    const checks = new Map<string, VerificationRecord>();
    if (existsSync(this.verifyPath)) {
      for (const l of readFileSync(this.verifyPath, 'utf8').split('\n').filter(Boolean)) { const v = JSON.parse(l) as VerificationRecord; checks.set(v.changeId, v); }
    }
    const entries: ChangeEntry[] = [];
    const byId = new Map<string, ChangeEntry>();
    for (const line of readFileSync(this.logPath, 'utf8').split('\n').filter(Boolean)) {
      let rec: LogRecord | (ChangeEntry & { record?: undefined });
      try { rec = JSON.parse(line); } catch { continue; } // a torn last line from a crash is ignored
      if (!rec.record) { // log written before journalling existed: always committed
        const e = { ...(rec as ChangeEntry), status: 'saved' as ChangeStatus, statusDetail: 'Saved' };
        if (e.projectId === projectId) { entries.push(e); byId.set(e.id, e); }
        continue;
      }
      if (rec.record === 'change') {
        if (rec.projectId !== projectId) continue;
        const { record: _r, ...rest } = rec;
        const e: ChangeEntry = { ...rest, status: this.inFlight.has(rec.id) ? 'in-progress' : 'unknown', statusDetail: 'Save started; no outcome recorded yet' };
        entries.push(e); byId.set(e.id, e);
        (e as ChangeEntry & { _open?: boolean })._open = true;
        continue;
      }
      const e = byId.get(rec.id);
      if (!e) continue;
      const open = e as ChangeEntry & { _open?: boolean };
      if (rec.record === 'commit') { e.status = 'saved'; e.statusDetail = 'Saved'; open._open = false; }
      else if (rec.record === 'abort') { e.status = 'not-saved'; e.statusDetail = `Not saved: ${rec.reason}`; open._open = false; }
      else if (rec.record === 'recovery') { e.status = rec.outcome; e.statusDetail = recoveryText(rec.outcome); open._open = false; }
    }
    for (const e of entries) {
      const open = e as ChangeEntry & { _open?: boolean };
      if (open._open && !this.inFlight.has(e.id) && files) {
        let fileHash: string | null = null;
        try { fileHash = files.read(e.file).hash; } catch { fileHash = null; }
        const outcome = fileHash === e.resultHash ? 'saved-recovered' : fileHash === e.baseHash ? 'not-saved' : 'unknown';
        this.append({ record: 'recovery', id: e.id, time: new Date().toISOString(), outcome, fileHash });
        e.status = outcome;
        e.statusDetail = recoveryText(outcome);
      }
      delete open._open;
      if (checks.has(e.id)) e.verification = checks.get(e.id);
    }
    return entries;
  }

  /** Records what the browser measured after reload. Studio never marks a change verified without it. */
  recordVerification(projectId: string, changeId: string, ok: boolean, detail: string, outcome?: VerificationOutcome): VerificationRecord {
    const e = this.history(projectId).find((x) => x.id === changeId);
    if (!e) throw new EditRefused('Unknown change');
    if (e.status !== 'saved' && e.status !== 'saved-recovered') throw new EditRefused('Only saved changes can be marked as checked');
    if (outcome !== undefined && !['verified', 'mismatch', 'not-ready'].includes(outcome)) throw new EditRefused('Unknown verification outcome');
    if (outcome !== undefined && (outcome === 'verified') !== (ok === true)) throw new EditRefused('Verification outcome and result disagree');
    const v: VerificationRecord = { changeId, time: new Date().toISOString(), ok: ok === true, detail: String(detail).slice(0, 4000), ...(outcome ? { outcome } : {}) };
    appendFileSync(this.verifyPath, JSON.stringify(v) + '\n', 'utf8');
    return v;
  }

  proposeRevert(projectId: string, files: ProjectFiles, changeId: string): Proposal {
    const hist = this.history(projectId, files);
    const entry = hist.find((e) => e.id === changeId);
    if (!entry) throw new EditRefused('Unknown change');
    if (entry.kind !== 'edit') throw new EditRefused('Only Studio edits can be reverted');
    if (entry.status !== 'saved' && entry.status !== 'saved-recovered') throw new EditRefused(`That change was not confirmed as saved (${entry.statusDetail}), so there is nothing safe to revert`);
    if (hist.some((e) => e.revertOf === changeId && (e.status === 'saved' || e.status === 'saved-recovered' || e.status === 'in-progress'))) throw new EditRefused('That change was already reverted');
    const f = files.read(entry.file);
    // Line by line first (restores the exact text). If a later change touched the same lines, undo
    // Studio's own CSS operations instead: restore values it set, remove declarations it added.
    let reverted: string;
    let how: string;
    try {
      reverted = reverseHunks(f.content, entry.hunks);
      how = `Restores the lines Studio changed in ${entry.file} to what they were before (${entry.hunks.length} place(s)).`;
    } catch (e) {
      if (!entry.cssOps?.length) throw e;
      // If Studio's own declarations can't be found exactly either, keep the line-based reason.
      try { reverted = semanticRevert(f.content, entry.file, entry.cssOps); } catch { throw e; }
      how = `Undoes Studio's ${entry.cssOps.length} CSS change(s) in ${entry.file} declaration by declaration, because later changes share the same lines.`;
    }
    // Rules Studio created, in this file, that this revert leaves empty are removed too.
    const created = hist.filter((h) => h.kind === 'edit' && h.file === entry.file).flatMap((h) => (h.cssOps ?? []).filter((o) => o.kind === 'new-rule'));
    const cleaned = created.length ? removeEmptyCreated(f.content, reverted, entry.file, created) : { content: reverted, removed: [] };
    reverted = cleaned.content;
    if (reverted === f.content) throw new EditRefused('Nothing to revert: the file already has the earlier values');
    validateContent(entry.file, reverted);
    const tail = cleaned.removed.length ? ` Also removes the now-empty rule(s) Studio had created: ${cleaned.removed.join(', ')}.` : '';
    return this.store({ projectId, file: f.rel, baseHash: f.hash, oldContent: f.content, newContent: reverted, summaries: [`Revert: ${entry.summaries.join('; ')}`], kind: 'revert', revertOf: changeId, cssOps: [],
      impacts: [{ scope: 'rule', summary: `${how}${tail} Nothing else in the file changes.`, rules: [], elements: [], certainty: 'known', unknowns: [], overriddenAt: [], notes: [] }] });
  }
}

function recoveryText(o: 'saved-recovered' | 'not-saved' | 'unknown'): string {
  if (o === 'saved-recovered') return 'Saved (Studio stopped before finishing the log; confirmed from the file contents)';
  if (o === 'not-saved') return 'Not saved (the save was interrupted before the file was replaced; the file is unchanged)';
  return 'Unknown (the save was interrupted and the file now matches neither the original nor the saved version)';
}

export class StaleWrite extends EditRefused {}
export class FileLocked extends EditRefused {}
/** The file was (probably) written but the change log is incomplete. Resolved on the next history read. */
export class HistoryIncomplete extends Error {}
