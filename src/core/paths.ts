// Path safety. Every file Studio reads or writes for a project goes through resolveInside().
// Approved roots are stored as canonical real paths. Relative paths with "..", absolute paths,
// drive letters, NUL bytes and symlinks that lead outside the root are refused.
import { realpathSync, existsSync, statSync, lstatSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep, basename } from 'node:path';
import { randomBytes } from 'node:crypto';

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

/**
 * Writes a file atomically: temp file in the same folder, flush, then rename over the target.
 * On Windows the rename can briefly fail if another process (editor, antivirus, the dev server's
 * watcher) has the file open, so it retries a few times before giving up.
 */
export async function atomicWrite(absPath: string, content: string): Promise<void> {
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
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(tmp, absPath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt < 6 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
        continue;
      }
      await fsp.rm(tmp, { force: true });
      throw err;
    }
  }
}
