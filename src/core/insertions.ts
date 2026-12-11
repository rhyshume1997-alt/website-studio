// Approving and reverting a component insertion (slice C3). Several files change together:
// new component files, the page, and, when packages are added, package.json and the lockfile.
// All of them change or none of them do.
//
// Apply:
//   1. take Studio's per-file lock on every file involved;
//   2. check each file is still exactly as reviewed (new files must not exist yet);
//   3. back up every file that will change, and journal "started", BEFORE touching anything;
//   4. install packages, if the owner approved them (the package tool writes package.json and
//      the lockfile), then write the files;
//   5. on any failure, put every file back from the backups and journal "rolled back";
//   6. journal "committed".
// If Studio stops between 3 and 6, the next history read compares the files with the journal.
//
// Revert restores the page with the same hunk-based undo as other changes (so later edits to the
// rest of the page survive), deletes the new files only if they are unchanged, and restores
// package.json and the lockfile only if they are unchanged since the insertion.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, lstatSync, readdirSync, rmdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { computeHunks, reverseHunks, type Hunk } from './changes.ts';
import { indexAstro } from './astro-source.ts';
import { replaceIfUnchanged, resolveInside, withFileLock, PathRefused } from './paths.ts';
import { sha256, type ProjectFiles } from './project.ts';
import { EditRefused } from './styles.ts';
import type { InsertPlan } from './insert.ts';

/** A package version the owner approved, as the package tool reported it before approval. */
export interface ApprovedPackage { name: string; version: string; licence: string }

/**
 * Installs and syncs packages. The service supplies the real one (npm with --ignore-scripts);
 * tests supply a fake. Both must change only package.json, the lockfile and node_modules.
 */
export interface PackageTool {
  install(root: string, packages: ApprovedPackage[]): Promise<void>;
  /** Makes node_modules match package.json and the lockfile again (after a rollback or revert). */
  sync(root: string): Promise<void>;
}

export interface FileStep { rel: string; beforeHash: string | null; afterHash: string | null; after: string | null; role: string }

export interface InsertionProposal {
  id: string;
  projectId: string;
  kind: 'insert' | 'revert';
  revertOf: string | null;
  createdAt: string;
  summary: string;
  steps: FileStep[];
  packages: ApprovedPackage[];
  /** Revert only: restore package.json and the lockfile from the insertion's backup, then sync. */
  restorePackages: boolean;
  /** Insert only: the reviewed plan, for the history and the check after reload. */
  componentName: string;
  usageId: string | null;
  page: string;
  /** Revert only: the page hunks to undo. */
  pageHunks: Hunk[] | null;
  /** Insert only (Stage 4, D-040): what the owner must confirm about their right to use the code. */
  rightsToConfirm: string[];
}

export interface InsertionEntry {
  id: string;
  projectId: string;
  time: string;
  kind: 'insert' | 'revert';
  revertOf: string | null;
  summary: string;
  componentName: string;
  page: string;
  usageId: string | null;
  files: { rel: string; beforeHash: string | null; afterHash: string | null; role: string }[];
  packages: ApprovedPackage[];
  /** Page hunks of an insertion, so it can be reverted later. */
  pageHunks: Hunk[];
  status: 'saved' | 'rolled-back' | 'unknown' | 'in-progress';
  statusDetail: string;
}

const PACKAGE_FILES = ['package.json', 'package-lock.json'];

type LogRecord =
  | ({ record: 'start' } & Omit<InsertionEntry, 'status' | 'statusDetail'>)
  | { record: 'commit'; id: string; time: string; files: { rel: string; afterHash: string | null }[] }
  | { record: 'rollback'; id: string; time: string; reason: string; complete: boolean };

export class InsertionStore {
  private proposals = new Map<string, InsertionProposal>();
  private inFlight = new Set<string>();
  readonly dir: string;
  private readonly logPath: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.logPath = join(dir, 'insertions.jsonl');
  }

  get(id: string) { return this.proposals.get(id); }
  discard(id: string) { return this.proposals.delete(id); }

  proposeInsert(projectId: string, files: ProjectFiles, plan: InsertPlan, packages: ApprovedPackage[]): InsertionProposal {
    if (packages.length && !files.exists('package-lock.json')) {
      throw new EditRefused('This project has no package-lock.json. Studio installs packages with npm only, and needs the lockfile so it can put it back exactly on revert.');
    }
    const page = files.read(plan.page.rel);
    if (page.hash !== plan.page.baseHash) throw new EditRefused(`${plan.page.rel} changed since Studio planned the insertion. Check the component again.`);
    const steps: FileStep[] = [];
    for (const f of plan.files) {
      if (f.exists) continue;
      if (files.exists(f.rel)) throw new EditRefused(`${f.rel} exists now. Studio will not overwrite it.`);
      steps.push({ rel: f.rel, beforeHash: null, afterHash: sha256(f.content), after: f.content, role: f.role });
    }
    steps.push({ rel: plan.page.rel, beforeHash: page.hash, afterHash: sha256(plan.page.newContent), after: plan.page.newContent, role: `The page: imports ${plan.componentName} and uses it` });
    const p: InsertionProposal = {
      id: randomUUID(), projectId, kind: 'insert', revertOf: null, createdAt: new Date().toISOString(),
      summary: `Insert ${plan.componentName} into ${plan.page.rel}${packages.length ? ` and add ${packages.map((x) => `${x.name}@${x.version}`).join(', ')}` : ''}`,
      steps, packages, restorePackages: false, componentName: plan.componentName, usageId: plan.usageId, page: plan.page.rel, pageHunks: null,
      rightsToConfirm: plan.rights ?? [],
    };
    this.proposals.set(p.id, p);
    return p;
  }

  proposeRevert(projectId: string, files: ProjectFiles, insertionId: string): InsertionProposal {
    const hist = this.history(projectId, files);
    const e = hist.find((x) => x.id === insertionId);
    if (!e || e.kind !== 'insert') throw new EditRefused('Unknown insertion');
    if (e.status !== 'saved') throw new EditRefused(`That insertion was not saved (${e.statusDetail}), so there is nothing to revert`);
    if (hist.some((x) => x.revertOf === insertionId && (x.status === 'saved' || x.status === 'in-progress'))) throw new EditRefused('That insertion was already reverted');
    const steps: FileStep[] = [];
    for (const f of e.files) {
      if (f.rel === e.page || PACKAGE_FILES.includes(f.rel)) continue;
      if (f.beforeHash !== null) continue;
      if (!files.exists(f.rel)) continue; // already gone
      const cur = files.read(f.rel);
      if (cur.hash !== f.afterHash) throw new EditRefused(`${f.rel} was changed after the insertion, so Studio will not delete it. Undo those changes, or delete the file yourself.`);
      steps.push({ rel: f.rel, beforeHash: cur.hash, afterHash: null, after: null, role: `Delete ${f.role.toLowerCase()}` });
    }
    const page = files.read(e.page);
    let reverted: string;
    try { reverted = reverseHunks(page.content, e.pageHunks); } catch (err) { throw new EditRefused(`${(err as Error).message} (in ${e.page})`); }
    try { indexAstro(reverted); } catch (err) { throw new EditRefused(`The page would not parse after the revert, so it was not proposed: ${(err as Error).message.slice(0, 200)}`); }
    // The page goes first: deleting a component while the page still imports it makes the dev server
    // report a missing file, and its error overlay can stay over the preview after the page is fixed.
    steps.unshift({ rel: e.page, beforeHash: page.hash, afterHash: sha256(reverted), after: reverted, role: `The page: remove ${e.componentName} and its import` });
    let restorePackages = false;
    if (e.packages.length) {
      for (const rel of PACKAGE_FILES) {
        const rec = e.files.find((f) => f.rel === rel);
        if (!rec) continue;
        const cur = files.exists(rel) ? files.read(rel).hash : null;
        if (cur !== rec.afterHash) throw new EditRefused(`${rel} changed after the insertion (another package was added or removed), so Studio will not put back the old one. Remove ${e.packages.map((p) => p.name).join(', ')} yourself, or undo the other change first.`);
        if (!existsSync(this.backupPath(insertionId, rel))) throw new EditRefused(`Studio's backup of ${rel} for this insertion is missing, so it cannot restore it`);
      }
      restorePackages = true;
    }
    const p: InsertionProposal = {
      id: randomUUID(), projectId, kind: 'revert', revertOf: insertionId, createdAt: new Date().toISOString(),
      summary: `Revert: remove ${e.componentName} from ${e.page}${steps.length > 1 ? `, delete ${steps.length - 1} file(s)` : ''}${restorePackages ? `, and remove ${e.packages.map((x) => x.name).join(', ')}` : ''}`,
      steps, packages: e.packages, restorePackages, componentName: e.componentName, usageId: null, page: e.page, pageHunks: e.pageHunks, rightsToConfirm: [],
    };
    this.proposals.set(p.id, p);
    return p;
  }

  private backupDir(id: string) { return join(this.dir, 'backups', id); }
  private backupPath(id: string, rel: string) { return join(this.backupDir(id), encodeURIComponent(rel)); }

  private append(rec: LogRecord) { appendFileSync(this.logPath, JSON.stringify(rec) + '\n', 'utf8'); }

  async apply(id: string, projectId: string, files: ProjectFiles, tool: PackageTool | null): Promise<InsertionEntry> {
    const p = this.proposals.get(id);
    if (!p || p.projectId !== projectId) throw new EditRefused('Unknown or expired proposal');
    if ((p.packages.length && p.kind === 'insert') || p.restorePackages) {
      if (!tool) throw new EditRefused('Studio cannot run npm here, so it cannot add or remove packages');
    }
    const rels = [...new Set([...p.steps.map((s) => s.rel), ...(p.packages.length ? PACKAGE_FILES : [])])].sort();
    const abs = new Map<string, string>();
    for (const rel of rels) abs.set(rel, resolveForWrite(files.root, rel));
    // Nested locks, always in the same (sorted) order, so two applies can never wait on each other.
    const locked = async (i: number): Promise<InsertionEntry> => i < rels.length ? withFileLock(abs.get(rels[i])!, () => locked(i + 1)) : this.applyLocked(p, projectId, files, tool, rels, abs);
    return locked(0);
  }

  private async applyLocked(p: InsertionProposal, projectId: string, files: ProjectFiles, tool: PackageTool | null, rels: string[], abs: Map<string, string>): Promise<InsertionEntry> {
    if (!this.proposals.has(p.id)) throw new EditRefused('That proposal was already used or discarded');
    // 2. Everything is still exactly as reviewed.
    const before = new Map<string, string | null>();
    for (const rel of rels) {
      const a = abs.get(rel)!;
      before.set(rel, existsSync(a) ? await readFile(a, 'utf8') : null);
    }
    for (const s of p.steps) {
      const cur = before.get(s.rel)!;
      if (s.beforeHash === null ? cur !== null : cur === null || sha256(cur) !== s.beforeHash) {
        this.proposals.delete(p.id);
        throw new EditRefused(`${s.rel} changed on disk after Studio checked it. Nothing was written. Check the component again.`);
      }
    }
    const pkgBackup = p.restorePackages ? new Map(PACKAGE_FILES.map((rel) => [rel, readFileSync(this.backupPath(p.revertOf!, rel), 'utf8')])) : null;
    if (pkgBackup) {
      for (const rel of PACKAGE_FILES) if (!abs.has(rel)) { abs.set(rel, resolveForWrite(files.root, rel)); before.set(rel, existsSync(abs.get(rel)!) ? readFileSync(abs.get(rel)!, 'utf8') : null); }
    }
    // 3. Back up, then journal, before anything changes.
    const entryId = randomUUID();
    mkdirSync(this.backupDir(entryId), { recursive: true });
    for (const [rel, content] of before) if (content !== null) writeFileSync(this.backupPath(entryId, rel), content, 'utf8');
    const pageStep = p.steps.find((s) => s.rel === p.page)!;
    const pageHunks = p.kind === 'insert' ? computeHunks(before.get(p.page)!, pageStep.after!) : [];
    const base = {
      id: entryId, projectId, time: new Date().toISOString(), kind: p.kind, revertOf: p.revertOf, summary: p.summary, componentName: p.componentName, page: p.page, usageId: p.usageId,
      files: [...before.keys()].map((rel) => { const s = p.steps.find((x) => x.rel === rel); const b = before.get(rel)!; return { rel, beforeHash: b === null ? null : sha256(b), afterHash: s ? s.afterHash : null, role: s?.role ?? (rel === 'package.json' ? 'Package list' : 'Package lockfile') }; }),
      packages: p.packages, pageHunks,
    };
    this.inFlight.add(entryId);
    this.proposals.delete(p.id);
    try {
      this.append({ record: 'start', ...base });
    } catch (e) {
      this.inFlight.delete(entryId);
      throw new EditRefused(`Studio could not write its insertion log (${(e as Error).message}), so nothing was changed`);
    }
    const created: string[] = [];
    let packagesTouched = false;
    try {
      // 4. Packages first, so the new files never import something that is not installed yet.
      if (p.kind === 'insert' && p.packages.length) {
        packagesTouched = true;
        await tool!.install(files.root, p.packages);
        checkInstalled(abs, p.packages);
      }
      for (const s of p.steps) {
        const a = abs.get(s.rel)!;
        if (s.after === null) { await rm(a); removeEmptyFolders(files.root, s.rel); continue; }
        if (s.beforeHash === null) {
          await ensureFolder(files.root, s.rel);
          await writeFile(a, s.after, { encoding: 'utf8', flag: 'wx' });
          created.push(s.rel);
        } else {
          await replaceIfUnchanged(a, s.after, s.beforeHash);
        }
      }
      if (pkgBackup) {
        packagesTouched = true;
        for (const [rel, content] of pkgBackup) await writeFile(abs.get(rel)!, content, 'utf8');
        await tool!.sync(files.root);
      }
    } catch (e) {
      const complete = await this.rollback(files, abs, before, created, packagesTouched ? tool : null);
      try { this.append({ record: 'rollback', id: entryId, time: new Date().toISOString(), reason: (e as Error).message.slice(0, 400), complete }); } catch { /* the history read resolves it */ }
      this.inFlight.delete(entryId);
      throw new EditRefused(complete
        ? `Nothing was changed: ${(e as Error).message.slice(0, 300)}. Every file was put back as it was.`
        : `Studio could not finish (${(e as Error).message.slice(0, 200)}) and could not put every file back. Check the project; the backups are in Studio's data folder.`);
    }
    const after = [...before.keys()].map((rel) => { const a = abs.get(rel)!; return { rel, afterHash: existsSync(a) ? sha256(readFileSync(a, 'utf8')) : null }; });
    try { this.append({ record: 'commit', id: entryId, time: new Date().toISOString(), files: after }); } finally { this.inFlight.delete(entryId); }
    const files2 = base.files.map((f) => ({ ...f, afterHash: after.find((x) => x.rel === f.rel)!.afterHash }));
    return { ...base, files: files2, status: 'saved', statusDetail: 'Saved' };
  }

  /** Puts every file back as it was. Returns false if any file could not be restored. */
  private async rollback(files: ProjectFiles, abs: Map<string, string>, before: Map<string, string | null>, created: string[], tool: PackageTool | null): Promise<boolean> {
    let ok = true;
    for (const [rel, content] of before) {
      const a = abs.get(rel)!;
      try {
        if (content === null) { if (existsSync(a) && (created.includes(rel) || PACKAGE_FILES.includes(rel))) await rm(a); }
        else if (!existsSync(a) || readFileSync(a, 'utf8') !== content) { mkdirSync(dirname(a), { recursive: true }); await writeFile(a, content, 'utf8'); }
      } catch { ok = false; }
    }
    for (const rel of created) removeEmptyFolders(files.root, rel);
    if (tool) { try { await tool.sync(files.root); } catch { /* node_modules only; package.json and the lockfile are already back */ } }
    return ok;
  }

  history(projectId: string, files?: ProjectFiles): InsertionEntry[] {
    if (!existsSync(this.logPath)) return [];
    const out: InsertionEntry[] = [];
    const byId = new Map<string, InsertionEntry>();
    for (const line of readFileSync(this.logPath, 'utf8').split('\n').filter(Boolean)) {
      let rec: LogRecord;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec.record === 'start') {
        if (rec.projectId !== projectId) continue;
        const { record: _r, ...rest } = rec;
        const e: InsertionEntry = { ...rest, status: this.inFlight.has(rec.id) ? 'in-progress' : 'unknown', statusDetail: 'Started; no outcome recorded' };
        out.push(e); byId.set(e.id, e);
      } else {
        const e = byId.get(rec.id);
        if (!e) continue;
        if (rec.record === 'commit') { e.status = 'saved'; e.statusDetail = 'Saved'; e.files = e.files.map((f) => ({ ...f, afterHash: rec.files.find((x) => x.rel === f.rel)?.afterHash ?? f.afterHash })); }
        else { e.status = 'rolled-back'; e.statusDetail = rec.complete ? `Not saved, everything put back: ${rec.reason}` : `Not saved, and not everything could be put back: ${rec.reason}`; }
      }
    }
    if (files) {
      for (const e of out) {
        if (e.status !== 'unknown') continue;
        const now = e.files.map((f) => ({ f, cur: files.exists(f.rel) ? files.read(f.rel).hash : null }));
        if (now.every(({ f, cur }) => cur === f.afterHash || f.afterHash === null && !PACKAGE_FILES.includes(f.rel) && cur === null)) e.statusDetail = 'Studio stopped before finishing the log, but every file matches the saved result';
        else if (now.every(({ f, cur }) => cur === f.beforeHash)) { e.status = 'rolled-back'; e.statusDetail = 'Studio stopped before changing anything; every file is as it was'; }
        else e.statusDetail = 'Studio stopped part-way. Some files match neither version; the backups are in Studio\'s data folder.';
      }
    }
    return out;
  }
}

function resolveForWrite(root: string, rel: string): string {
  // The parent folder may not exist yet (e.g. src/lib). Check the nearest existing ancestor instead.
  const parts = rel.split('/');
  for (let i = parts.length - 1; i >= 1; i--) {
    const parent = parts.slice(0, i).join('/');
    let parentAbs: string;
    try { parentAbs = resolveInside(root, parent, { forWrite: true }); } catch (e) { if (e instanceof PathRefused && /Parent folder does not exist/.test(e.message)) continue; throw e; }
    if (existsSync(parentAbs) && !lstatSync(parentAbs).isDirectory()) throw new EditRefused(`${parent} is a file, not a folder`);
    if (!existsSync(parentAbs)) continue;
    return i === parts.length - 1 ? resolveInside(root, rel, { forWrite: true }) : join(parentAbs, ...parts.slice(i));
  }
  return resolveInside(root, rel, { forWrite: true });
}

async function ensureFolder(root: string, rel: string): Promise<void> {
  const parts = rel.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const sub = parts.slice(0, i).join('/');
    const a = resolveInside(root, sub, { forWrite: true });
    if (!existsSync(a)) mkdirSync(a);
    else if (!lstatSync(a).isDirectory()) throw new EditRefused(`${sub} is a file, not a folder`);
  }
}

/** Removes folders Studio created for a file, if they are now empty. Never goes above src/. */
function removeEmptyFolders(root: string, rel: string): void {
  const parts = rel.split('/').slice(0, -1);
  for (let i = parts.length; i >= 2; i--) {
    try {
      const a = resolveInside(root, parts.slice(0, i).join('/'));
      if (existsSync(a) && readdirSync(a).length === 0) rmdirSync(a); else return;
    } catch { return; }
  }
}

function checkInstalled(abs: Map<string, string>, packages: ApprovedPackage[]): void {
  const pkg = JSON.parse(readFileSync(abs.get('package.json')!, 'utf8')) as { dependencies?: Record<string, string> };
  for (const p of packages) {
    if (pkg.dependencies?.[p.name] !== p.version) throw new Error(`npm did not record ${p.name} ${p.version} in package.json`);
  }
}

