// Path safety. Every file Studio reads or writes for a project goes through resolveInside().
// Approved roots are stored as canonical real paths. Relative paths with "..", absolute paths,
// drive letters, NUL bytes and symlinks that lead outside the root are refused.
import { realpathSync, existsSync, statSync, lstatSync, readlinkSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep, basename, resolve, posix, win32 } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';

export class PathRefused extends Error {
  readonly code = 'PATH_REFUSED';
}

const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
const norm = (p: string) => (caseInsensitive ? p.toLowerCase() : p);

export function canonicalRoot(dir: string): string {
  if (typeof dir !== 'string' || !dir || dir.includes('\0')) throw new PathRefused('Folder path is empty or invalid');
  if (!existsSync(dir)) throw new PathRefused(`Folder does not exist: ${dir}`);
  const real = realpathSync.native(dir);
  if (!statSync(real).isDirectory()) throw new PathRefused(`Not a folder: ${dir}`);
  return real;
}

export function isInside(root: string, candidate: string): boolean {
  const r = norm(root);
  const c = norm(candidate);
  return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep);
}

const BLOCKED_SEGMENTS = new Set(['node_modules', '.git']);

/**
 * Resolves a project-relative path (forward or back slashes) to an absolute real path inside
 * root. For files that do not exist yet, the parent folder must exist and be inside root.
 */
export function resolveInside(root: string, rel: unknown, opts: { forWrite?: boolean } = {}): string {
  if (typeof rel !== 'string' || !rel || rel.length > 400 || rel.includes('\0')) throw new PathRefused('Path is empty or invalid');
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\') || rel.startsWith('/')) throw new PathRefused(`Absolute paths are refused: ${rel}`);
  const segments = rel.split(/[\\/]+/);
  if (segments.some((s) => s === '..')) throw new PathRefused(`Paths with ".." are refused: ${rel}`);
  // Windows specifics, refused on every platform so behaviour is the same everywhere:
  // "name:stream" (alternate data streams), reserved device names, and trailing dots or spaces
  // (Windows strips them, so two different names could reach the same file).
  if (rel.includes(':')) throw new PathRefused(`Paths containing ":" are refused: ${rel}`);
  if (segments.some((s) => /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(s))) throw new PathRefused(`Reserved Windows device name in path: ${rel}`);
  if (segments.some((s) => s !== '.' && s !== '' && /[. ]$/.test(s))) throw new PathRefused(`Path segments ending in a dot or space are refused: ${rel}`);
  if (opts.forWrite && segments.some((s) => BLOCKED_SEGMENTS.has(s))) throw new PathRefused(`Studio does not write inside ${segments.find((s) => BLOCKED_SEGMENTS.has(s))}: ${rel}`);
  const joined = join(root, ...segments.filter((s) => s && s !== '.'));
  if (!isInside(root, joined)) throw new PathRefused(`Outside the approved project folder: ${rel}`);
  let real: string;
  if (existsSync(joined)) {
    real = realpathSync.native(joined);
  } else {
    const parent = dirname(joined);
    if (!existsSync(parent)) throw new PathRefused(`Parent folder does not exist: ${rel}`);
    real = join(realpathSync.native(parent), basename(joined));
  }
  if (!isInside(root, real)) throw new PathRefused(`Symlink leads outside the approved project folder: ${rel}`);
  if (existsSync(real) && lstatSync(real).isSymbolicLink()) throw new PathRefused(`Refusing to write through a symlink: ${rel}`);
  return real;
}

export function toRel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/');
}

/** The file on disk is no longer the version Studio checked. Nothing was replaced. */
export class FileChangedError extends Error {
  readonly code = 'FILE_CHANGED';
}

/** The file stayed locked by another program (Windows) for every retry. Nothing was replaced. */
export class FileLockedError extends Error {
  readonly code = 'FILE_LOCKED';
}

/**
 * Test seams only. Production code passes nothing. They let tests make another writer act at an
 * exact moment, or make a rename fail the way Windows does when a file is open elsewhere.
 */
export interface ReplaceHooks {
  beforeAttempt?: (attempt: number) => Promise<void> | void;
  rename?: (from: string, to: string) => Promise<void>;
}

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

function hashOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Replaces a file only if it still has the expected content hash.
 *
 * 1. The new content goes to a temp file in the same folder, flushed to disk.
 * 2. Immediately before EVERY replace attempt (including each retry while Windows reports the file
 *    as locked) the original is re-read and its hash compared. If it changed, the temp file is
 *    removed and nothing is replaced.
 * 3. The temp file is renamed over the original (an atomic replace on the same volume).
 *
 * Remaining gap, which no ordinary file API can close: another program could write to the file in
 * the instant between the final hash check (step 2) and the rename (step 3), typically well under a
 * millisecond. Its edit would then be replaced. Studio does not claim protection against
 * independent writers during that instant; work on an isolated copy that only Studio edits
 * (docs/ISOLATION.md).
 */
export async function replaceIfUnchanged(absPath: string, content: string, expectedHash: string, hooks: ReplaceHooks = {}): Promise<void> {
  const dir = dirname(absPath);
  const tmp = join(dir, `.${basename(absPath)}.ws-${randomBytes(6).toString('hex')}.tmp`);
  let mode: number | undefined;
  try { mode = (await fsp.stat(absPath)).mode; } catch { mode = undefined; }
  const fh = await fsp.open(tmp, 'wx', mode);
  try {
    await fh.writeFile(content, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
  const rename = hooks.rename ?? ((a: string, b: string) => fsp.rename(a, b));
  try {
    for (let attempt = 0; ; attempt++) {
      await hooks.beforeAttempt?.(attempt);
      let current: string;
      try { current = await fsp.readFile(absPath, 'utf8'); } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code && RETRYABLE.has(code) && attempt < 6) { await new Promise((r) => setTimeout(r, 40 * (attempt + 1))); continue; }
        if (code && RETRYABLE.has(code)) throw new FileLockedError(`${basename(absPath)} is locked by another program. Nothing was written.`);
        throw err;
      }
      if (hashOf(current) !== expectedHash) {
        throw new FileChangedError(`${basename(absPath)} changed on disk while Studio was saving. Nothing was written.`);
      }
      try {
        await rename(tmp, absPath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code && RETRYABLE.has(code)) {
          if (attempt < 6) { await new Promise((r) => setTimeout(r, 40 * (attempt + 1))); continue; }
          throw new FileLockedError(`${basename(absPath)} stayed locked by another program. Nothing was written.`);
        }
        throw err;
      }
    }
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

/** Serialises async work per file path, so two Studio saves to one file never overlap. */
const fileQueues = new Map<string, Promise<unknown>>();
export async function withFileLock<T>(absPath: string, fn: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' || process.platform === 'darwin' ? absPath.toLowerCase() : absPath;
  const previous = fileQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => { release = r; });
  const chained = previous.then(() => mine);
  fileQueues.set(key, chained);
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (fileQueues.get(key) === chained) fileQueues.delete(key);
  }
}

// --------------------------------------------------------------------------- Private library path safety

const RESERVED_WIN_SEG = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Returns the default OS user-specific application data folder for Studio's private library,
 * always outside the public Studio repository.
 */
export function defaultUserLibraryDir(opts: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
} = {}): string {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.homeDir ?? homedir();

  if (platform === 'win32') {
    const base = (env.LOCALAPPDATA && env.LOCALAPPDATA.trim())
      || (env.APPDATA && env.APPDATA.trim())
      || win32.join(home, 'AppData', 'Local');
    return win32.join(base, 'WebsiteStudio', 'library');
  }
  if (platform === 'darwin') {
    return posix.join(home, 'Library', 'Application Support', 'WebsiteStudio', 'library');
  }
  const xdg = env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim()
    ? env.XDG_DATA_HOME.trim()
    : posix.join(home, '.local', 'share');
  return posix.join(xdg, 'website-studio', 'library');
}

function normalisePathForOverlap(p: string, ci: boolean): string {
  let s = p.replace(/\\/g, '/');
  if (s.startsWith('//')) {
    s = '//' + s.slice(2).replace(/\/+/g, '/');
  } else {
    s = s.replace(/\/+/g, '/');
  }
  if (s.length > 1 && !/^[A-Za-z]:\/$/.test(s)) {
    s = s.replace(/\/+$/, '');
  }
  return ci ? s.toLowerCase() : s;
}

function normContains(parent: string, child: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith('/') ? parent : parent + '/';
  return child.startsWith(prefix);
}

/**
 * True if paths `a` and `b` are equal, or either contains the other.
 * Handles both POSIX and Windows separators and optional case-insensitive matching.
 */
export function pathsOverlap(a: string, b: string, opts: { caseInsensitive?: boolean } = {}): boolean {
  const ci = opts.caseInsensitive ?? caseInsensitive;
  const na = normalisePathForOverlap(a, ci);
  const nb = normalisePathForOverlap(b, ci);
  return normContains(na, nb) || normContains(nb, na);
}

function validateNewSegment(seg: string, fullPath: string): void {
  if (!seg || seg === '.' || seg === '..') throw new PathRefused(`Invalid path segment in ${fullPath}`);
  if (seg.includes(':')) throw new PathRefused(`Paths containing ":" are refused: ${fullPath}`);
  if (RESERVED_WIN_SEG.test(seg)) throw new PathRefused(`Reserved Windows device name in path: ${fullPath}`);
  if (/[. ]$/.test(seg)) throw new PathRefused(`Path segments ending in a dot or space are refused: ${fullPath}`);
}

/**
 * Resolves a folder path (which may not exist yet) to its canonical real path without creating
 * anything on disk. Follows existing and dangling symlinks so symlink aliases cannot hide where
 * a path actually leads.
 */
export function canonicalisePath(target: string, depth = 0): string {
  if (typeof target !== 'string' || !target.trim() || target.includes('\0')) {
    throw new PathRefused('Folder path is empty or invalid');
  }
  if (depth > 20) throw new PathRefused(`Too many symbolic link hops while resolving: ${target}`);

  const abs = resolve(target.trim());
  const missing: string[] = [];
  let cur = abs;

  while (true) {
    let st;
    try {
      st = lstatSync(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        const parent = dirname(cur);
        if (parent === cur) throw new PathRefused(`Folder path root does not exist: ${target}`);
        missing.unshift(basename(cur));
        cur = parent;
        continue;
      }
      throw new PathRefused(`Cannot inspect path ${target}: ${(err as Error).message}`);
    }

    if (st.isSymbolicLink()) {
      let realLink: string | null = null;
      try {
        realLink = realpathSync.native(cur);
      } catch {
        realLink = null;
      }
      if (realLink !== null) {
        if (!statSync(realLink).isDirectory()) {
          throw new PathRefused(`Path points to a file, not a folder: ${target}`);
        }
        for (const seg of missing) validateNewSegment(seg, target);
        return missing.length ? join(realLink, ...missing) : realLink;
      }
      // Dangling symlink: resolve its target so we still detect where it points.
      const linkTarget = readlinkSync(cur);
      const nextTarget = resolve(dirname(cur), linkTarget, ...missing);
      return canonicalisePath(nextTarget, depth + 1);
    }

    if (!st.isDirectory()) {
      throw new PathRefused(`Path points to a file, not a folder: ${target}`);
    }

    const realBase = realpathSync.native(cur);
    for (const seg of missing) validateNewSegment(seg, target);
    return missing.length ? join(realBase, ...missing) : realBase;
  }
}

/**
 * Validates that a candidate library folder is safe and does not overlap (in either direction)
 * the Studio repository or any approved client project. Checks both logical and canonical real
 * paths so symlinks pointing into or out of protected folders are refused.
 */
export function validateLibraryDir(
  candidate: string,
  opts: {
    repoRoot?: string;
    projectRoots?: { name?: string; root: string }[];
    caseInsensitive?: boolean;
  } = {},
): string {
  if (typeof candidate !== 'string' || !candidate.trim() || candidate.includes('\0')) {
    throw new PathRefused('Library folder path is empty or invalid');
  }
  const logicalCandidate = resolve(candidate.trim());
  const canonicalCandidate = canonicalisePath(logicalCandidate);
  const candidateForms = logicalCandidate === canonicalCandidate
    ? [canonicalCandidate]
    : [logicalCandidate, canonicalCandidate];

  const overlapOpts = opts.caseInsensitive !== undefined ? { caseInsensitive: opts.caseInsensitive } : {};

  if (opts.repoRoot) {
    const repoLogical = resolve(opts.repoRoot);
    let repoCanonical = repoLogical;
    try { repoCanonical = canonicalisePath(repoLogical); } catch { /* keep logical */ }
    const repoForms = repoLogical === repoCanonical ? [repoCanonical] : [repoLogical, repoCanonical];
    for (const c of candidateForms) {
      for (const r of repoForms) {
        if (pathsOverlap(c, r, overlapOpts)) {
          throw new PathRefused(
            'Library folder must be outside the Website Studio repository and cannot contain it. Choose a private user folder.',
          );
        }
      }
    }
  }

  for (const proj of opts.projectRoots ?? []) {
    const projLogical = resolve(proj.root);
    let projCanonical = projLogical;
    try { projCanonical = canonicalisePath(projLogical); } catch { /* keep logical */ }
    const projForms = projLogical === projCanonical ? [projCanonical] : [projLogical, projCanonical];
    for (const c of candidateForms) {
      for (const pr of projForms) {
        if (pathsOverlap(c, pr, overlapOpts)) {
          throw new PathRefused(
            `Library folder cannot overlap approved project "${proj.name ?? proj.root}". Choose a separate private folder.`,
          );
        }
      }
    }
  }

  return canonicalCandidate;
}
