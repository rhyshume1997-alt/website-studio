// Proposals, approval, the change log and revert.
//
// A proposal is computed in memory from the file as it is on disk right now, together with the
// SHA-256 of that content. Approving re-reads the file: if the hash no longer matches, the write
// is refused and nothing is lost. Otherwise the new content is written atomically and the change
// is logged (JSON lines, survives restart) with the exact hunks, so it can be reverted later
// without touching anything else in the file.
import MagicString from 'magic-string';
import { createTwoFilesPatch, diffArrays } from 'diff';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { indexAstro } from './astro-source.ts';
import { parseCss, type Splice } from './css.ts';
import { atomicWrite, resolveInside } from './paths.ts';
import { sha256, type ProjectFiles } from './project.ts';
import { EditRefused, type PlannedOp } from './styles.ts';

export interface Hunk { before: string[]; removed: string[]; added: string[]; after: string[] }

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
  /** Latest browser check after reload, if one was recorded. */
  verification?: VerificationRecord;
}

export interface VerificationRecord { changeId: string; time: string; ok: boolean; detail: string }

function splitLines(text: string): string[] {
  return text.length ? text.split(/(?<=\n)/) : [];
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
    hunks.push({ before: b.slice(Math.max(0, startNew - context), startNew), removed, added, after: b.slice(newPos, newPos + context) });
  }
  return hunks;
}

function findUnique(hay: string[], needle: string[]): number | -1 | -2 {
  let found = -1;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break; }
    if (ok) { if (found !== -1) return -2; found = i; }
  }
  return found;
}

/**
 * Applies hunks in reverse (new -> old). Each hunk is located by its changed lines plus up to two
 * lines of surrounding context; if outside edits touched the context, it retries with less context,
 * but the changed lines themselves must still be found in exactly one place. Otherwise it refuses.
 */
export function reverseHunks(current: string, hunks: Hunk[]): string {
  let lines = splitLines(current);
  for (const h of [...hunks].reverse()) {
    let done = false;
    let ambiguous = false;
    const maxCtx = Math.max(h.before.length, h.after.length);
    for (let c = maxCtx; c >= (h.added.length ? 0 : 1) && !done; c--) {
      const before = h.before.slice(Math.max(0, h.before.length - c));
      const after = h.after.slice(0, c);
      const needle = [...before, ...h.added, ...after];
      const at = findUnique(lines, needle);
      if (at === -2) { ambiguous = true; continue; }
      if (at === -1) continue;
      lines = [...lines.slice(0, at), ...before, ...h.removed, ...after, ...lines.slice(at + needle.length)];
      done = true;
    }
    if (!done) {
      throw new EditRefused(ambiguous
        ? 'Cannot revert: the changed lines appear more than once, so the exact spot is ambiguous'
        : 'Cannot revert: the lines Studio changed have since been edited by something else');
    }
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
      out.push(this.store({ projectId, file: f.rel, baseHash: f.hash, oldContent: f.content, newContent, summaries: fileOps.map((o) => o.summary), kind: 'edit', revertOf: null }));
    }
    return out;
  }

  private store(p: { projectId: string; file: string; baseHash: string; oldContent: string; newContent: string; summaries: string[]; kind: 'edit' | 'revert'; revertOf: string | null }): Proposal {
    const diff = createTwoFilesPatch(`a/${p.file}`, `b/${p.file}`, p.oldContent, p.newContent, '', '', { context: 3 });
    const body = diff.split('\n').filter((l) => !l.startsWith('---') && !l.startsWith('+++'));
    const proposal: Proposal = {
      id: randomUUID(), projectId: p.projectId, file: p.file, baseHash: p.baseHash, newHash: sha256(p.newContent), newContent: p.newContent, diff,
      linesRemoved: body.filter((l) => l.startsWith('-')).length, linesAdded: body.filter((l) => l.startsWith('+')).length,
      summaries: p.summaries, kind: p.kind, revertOf: p.revertOf, createdAt: new Date().toISOString(),
    };
    this.proposals.set(proposal.id, proposal);
    return proposal;
  }

  get(id: string): Proposal | undefined { return this.proposals.get(id); }

  discard(id: string): boolean { return this.proposals.delete(id); }

  /** Writes an approved proposal. Refuses if the file changed since the proposal was made. */
  async apply(id: string, projectId: string, files: ProjectFiles): Promise<ChangeEntry> {
    const p = this.proposals.get(id);
    if (!p || p.projectId !== projectId) throw new EditRefused('Unknown or expired proposal');
    const abs = resolveInside(files.root, p.file, { forWrite: true });
    const current = await readFile(abs, 'utf8');
    if (sha256(current) !== p.baseHash) {
      this.proposals.delete(id);
      throw new StaleWrite(`${p.file} changed on disk after Studio read it. Nothing was written. Make the change again to see a fresh diff.`);
    }
    const oldContent = current;
    await atomicWrite(abs, p.newContent);
    const written = await readFile(abs, 'utf8');
    if (sha256(written) !== p.newHash) throw new EditRefused('Write check failed: file content after writing is not what was approved');
    this.proposals.delete(id);
    const entry: ChangeEntry = {
      id: randomUUID(), projectId, time: new Date().toISOString(), kind: p.kind, file: p.file, baseHash: p.baseHash, resultHash: p.newHash,
      summaries: p.summaries, hunks: computeHunks(oldContent, p.newContent), revertOf: p.revertOf, proposalId: p.id,
    };
    appendFileSync(this.logPath, JSON.stringify(entry) + '\n', 'utf8');
    return entry;
  }

  private get verifyPath(): string { return this.logPath.replace(/changes\.jsonl$/, 'verifications.jsonl'); }

  history(projectId: string): ChangeEntry[] {
    if (!existsSync(this.logPath)) return [];
    const checks = new Map<string, VerificationRecord>();
    if (existsSync(this.verifyPath)) {
      for (const l of readFileSync(this.verifyPath, 'utf8').split('\n').filter(Boolean)) { const v = JSON.parse(l) as VerificationRecord; checks.set(v.changeId, v); }
    }
    return readFileSync(this.logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as ChangeEntry)
      .filter((e) => e.projectId === projectId).map((e) => (checks.has(e.id) ? { ...e, verification: checks.get(e.id) } : e));
  }

  /** Records what the browser measured after reload. Studio never marks a change verified without it. */
  recordVerification(projectId: string, changeId: string, ok: boolean, detail: string): VerificationRecord {
    if (!this.history(projectId).some((e) => e.id === changeId)) throw new EditRefused('Unknown change');
    const v: VerificationRecord = { changeId, time: new Date().toISOString(), ok: ok === true, detail: String(detail).slice(0, 4000) };
    appendFileSync(this.verifyPath, JSON.stringify(v) + '\n', 'utf8');
    return v;
  }

  proposeRevert(projectId: string, files: ProjectFiles, changeId: string): Proposal {
    const hist = this.history(projectId);
    const entry = hist.find((e) => e.id === changeId);
    if (!entry) throw new EditRefused('Unknown change');
    if (entry.kind !== 'edit') throw new EditRefused('Only Studio edits can be reverted');
    if (hist.some((e) => e.revertOf === changeId)) throw new EditRefused('That change was already reverted');
    const f = files.read(entry.file);
    const reverted = reverseHunks(f.content, entry.hunks);
    validateContent(entry.file, reverted);
    return this.store({ projectId, file: f.rel, baseHash: f.hash, oldContent: f.content, newContent: reverted, summaries: [`Revert: ${entry.summaries.join('; ')}`], kind: 'revert', revertOf: changeId });
  }
}

export class StaleWrite extends EditRefused {}
