// A project is an approved folder. Studio reads its files fresh from disk for every operation:
// files are the source of truth, nothing is cached across requests except by content hash.
import { readFileSync, readdirSync, existsSync, lstatSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { resolveInside, toRel } from './paths.ts';
import { indexAstro, type AstroIndex } from './astro-source.ts';

export interface SourceFile { rel: string; abs: string; content: string; hash: string }

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export class ProjectFiles {
  readonly root: string;
  constructor(root: string) { this.root = root; }

  read(rel: string): SourceFile {
    const abs = resolveInside(this.root, rel);
    const content = readFileSync(abs, 'utf8');
    return { rel: toRel(this.root, abs), abs, content, hash: sha256(content) };
  }

  exists(rel: string): boolean {
    try { return existsSync(resolveInside(this.root, rel)); } catch { return false; }
  }

  index(rel: string): { file: SourceFile; index: AstroIndex } {
    const file = this.read(rel);
    return { file, index: indexAstro(file.content) };
  }

  /** All .astro files under src/, sorted. Skips node_modules, dot folders and symlinks. */
  listAstro(): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name.startsWith('.') || name === 'node_modules') continue;
        const abs = join(dir, name);
        const st = lstatSync(abs);
        if (st.isSymbolicLink()) continue; // never follow links while listing
        if (st.isDirectory()) walk(abs);
        else if (name.endsWith('.astro')) out.push(toRel(this.root, abs));
      }
    };
    const src = join(this.root, 'src');
    if (existsSync(src)) walk(src);
    return out.sort();
  }

  listPages(): { route: string; file: string }[] {
    return this.listAstro()
      .filter((f) => f.startsWith('src/pages/') && !/\[/.test(f))
      .map((file) => {
        let route = '/' + file.slice('src/pages/'.length).replace(/\.astro$/, '');
        route = route.replace(/\/index$/, '/').replace(/^\/index$/, '/');
        if (route !== '/' && route.endsWith('/')) route = route.slice(0, -1);
        return { route: route || '/', file };
      })
      .sort((a, b) => (a.route === '/' ? -1 : b.route === '/' ? 1 : a.route.localeCompare(b.route)));
  }

  /** CSS files imported from any .astro frontmatter, in first-seen order. */
  globalCss(): string[] {
    const seen: string[] = [];
    for (const f of this.listAstro()) {
      let idx: AstroIndex;
      try { idx = indexAstro(this.read(f).content); } catch { continue; }
      for (const spec of idx.cssImports) {
        if (!spec.startsWith('.')) continue;
        const rel = posix.normalize(posix.join(posix.dirname(f), spec));
        if (!rel.startsWith('..') && !seen.includes(rel) && this.exists(rel)) seen.push(rel);
      }
    }
    return seen;
  }

  /** Resolves an import specifier used in `fromFile` to a project-relative path, if inside. */
  resolveImport(fromFile: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null;
    const rel = posix.normalize(posix.join(posix.dirname(fromFile), spec));
    return rel.startsWith('..') ? null : rel;
  }
}

export function detectAstroProject(root: string): { ok: true; astroVersion: string; configFile: string; astroBin: string } | { ok: false; reason: string } {
  const pj = join(root, 'package.json');
  if (!existsSync(pj)) return { ok: false, reason: 'No package.json in this folder' };
  const pkg = JSON.parse(readFileSync(pj, 'utf8'));
  const declared = pkg.dependencies?.astro ?? pkg.devDependencies?.astro;
  if (!declared) return { ok: false, reason: 'package.json does not list astro. Only Astro projects are supported for now.' };
  const astroPkg = join(root, 'node_modules', 'astro', 'package.json');
  if (!existsSync(astroPkg)) return { ok: false, reason: 'Astro is listed but not installed. Run your package manager install in the project first.' };
  const version = JSON.parse(readFileSync(astroPkg, 'utf8')).version as string;
  const major = Number(version.split('.')[0]);
  if (major < 7) return { ok: false, reason: `Astro ${version} found. Studio's Phase 0 proof covers Astro 7 only.` };
  const configFile = ['astro.config.mjs', 'astro.config.js', 'astro.config.ts', 'astro.config.mts'].find((f) => existsSync(join(root, f)));
  if (!configFile) return { ok: false, reason: 'No astro.config file found' };
  const astroBin = join(root, 'node_modules', 'astro', 'bin', 'astro.mjs');
  if (!existsSync(astroBin)) return { ok: false, reason: 'Astro CLI entry not found at node_modules/astro/bin/astro.mjs' };
  return { ok: true, astroVersion: version, configFile, astroBin: dirname(astroBin) ? astroBin : astroBin };
}
