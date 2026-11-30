// Path safety. Every file Studio reads or writes for a project goes through resolveInside().
// Approved roots are stored as canonical real paths. Relative paths with "..", absolute paths,
// drive letters, NUL bytes and symlinks that lead outside the root are refused.
import { realpathSync, existsSync, statSync, lstatSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep, basename } from 'node:path';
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
