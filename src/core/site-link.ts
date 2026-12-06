// Opening a site from a link (D-032). Pure helpers: what a pasted link means, where its copy goes,
// which files a new copy must not keep, and where the Astro app sits inside a repository.
// Nothing here touches the network or runs anything.
import { readdirSync, existsSync, readFileSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { secretFileReason } from './safety-scan.ts';

export interface RepoSource {
  kind: 'repo';
  /** Clone address Studio passes to git: always https://github.com/owner/repo.git (or file:// in tests). */
  cloneUrl: string;
  /** owner/repo, for display and for naming the copy. */
  label: string;
  repoName: string;
  branch: string | null;
  /** Folder inside the repository the site lives in, from a /tree/branch/path link. */
  subdir: string | null;
}
export interface WebsiteSource {
  kind: 'website';
  /** Normalised https://host/path, no credentials, no fragment. */
  url: string;
  /** Lower-case host name, the key for remembered repository links. */
  host: string;
}
export type LinkSource = RepoSource | WebsiteSource;

export class LinkRefused extends Error {}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const REF = /^[A-Za-z0-9._-][A-Za-z0-9._\/-]{0,199}$/;
const SEGMENT = /^[A-Za-z0-9._ -]{1,100}$/;

function checkRef(ref: string): string {
  if (!REF.test(ref) || ref.includes('..') || ref.endsWith('/') || ref.endsWith('.lock') || ref.startsWith('-')) throw new LinkRefused('That branch name is not one Studio accepts');
  return ref;
}

/**
 * A /tree/<branch>/<folder> link is ambiguous when the branch name has a slash in it
 * (/tree/feature/new-look/site could be branch "feature" or "feature/new-look"). Studio cannot ask
 * GitHub which branches exist, so it tries the shortest branch first and then moves one folder
 * name at a time into the branch, up to 4 tries in all.
 */
export function branchSplits(src: Pick<RepoSource, 'branch' | 'subdir'>): { branch: string | null; subdir: string | null }[] {
  const out = [{ branch: src.branch, subdir: src.subdir }];
  if (!src.branch || !src.subdir) return out;
  const parts = src.subdir.split('/');
  for (let n = 1; n <= Math.min(3, parts.length); n++) {
    const branch = [src.branch, ...parts.slice(0, n)].join('/');
    try { checkRef(branch); } catch { break; }
    out.push({ branch, subdir: parts.slice(n).join('/') || null });
  }
  return out;
}

/** True when git's message says the branch asked for does not exist. */
export function isMissingBranch(gitOutput: string): boolean {
  return /Remote branch .{1,200} not found/i.test(gitOutput);
}

/**
 * Reads a pasted link. GitHub repository links (https://github.com/owner/repo, .git, /tree/branch/path,
 * git@github.com:owner/repo.git) become a repository source. Any other http(s) address is a website.
 * `allowFileRepos` is a test seam for local repositories (file:// links); production never sets it.
 */
export function parseLink(input: string, opts: { allowFileRepos?: boolean; allowLoopbackSites?: boolean } = {}): LinkSource {
  let text = String(input ?? '').trim();
  if (!text || text.length > 2000) throw new LinkRefused('Paste a link');
  if (/\s/.test(text)) throw new LinkRefused('A link cannot contain spaces');
  const ssh = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(text);
  if (ssh) text = `https://github.com/${ssh[1]}/${ssh[2]}`;
  if (opts.allowFileRepos && /^file:\/\//i.test(text)) {
    const name = basename(decodeURIComponent(new URL(text).pathname).replace(/[\\/]+$/, '')).replace(/\.git$/, '') || 'repo';
    return { kind: 'repo', cloneUrl: text, label: name, repoName: name.replace(/[^A-Za-z0-9._-]/g, '-'), branch: null, subdir: null };
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let u: URL;
  try { u = new URL(text); } catch { throw new LinkRefused('That is not a web address Studio can read'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new LinkRefused('Only http and https links can be opened');
  if (u.username || u.password) throw new LinkRefused('Links with a user name or password in them are refused. Studio uses your normal git sign-in for private repositories.');
  const host = u.hostname.toLowerCase();
  if (host === 'github.com' || host === 'www.github.com') {
    const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
    if (parts.length < 2) throw new LinkRefused('Use a repository link, like https://github.com/you/your-site');
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/, '');
    if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') throw new LinkRefused('That does not look like a GitHub repository link');
    let branch: string | null = null;
    let subdir: string | null = null;
    if (parts[2] === 'tree' && parts[3]) {
      branch = checkRef(parts[3]);
      const rest = parts.slice(4);
      if (rest.some((p) => !SEGMENT.test(p) || p === '.' || p === '..')) throw new LinkRefused('That folder path is not one Studio accepts');
      subdir = rest.length ? rest.join('/') : null;
    } else if (parts.length > 2 && parts[2] !== 'tree') {
      throw new LinkRefused('Use the repository page, or a /tree/branch/folder link');
    }
    return { kind: 'repo', cloneUrl: `https://github.com/${owner}/${repo}.git`, label: `${owner}/${repo}`, repoName: repo, branch, subdir };
  }
  if (!opts.allowLoopbackSites && isPrivateHost(host)) throw new LinkRefused('Studio only rebuilds public websites. Local and private network addresses are refused.');
  if (!host.includes('.') && !opts.allowLoopbackSites) throw new LinkRefused('Use a full web address, like https://example.co.uk');
  u.hash = '';
  return { kind: 'website', url: u.toString(), host };
}

/** Loopback, private, link-local and other non-public addresses, by name or IP literal. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === '') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true;
    if (/^f[cd]/.test(h) || /^fe[89ab]/.test(h)) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateHost(mapped[1]);
  }
  return false;
}

/** A folder name for the copy: letters, digits, dot, dash and underscore only. */
export function safeFolderName(name: string): string {
  const s = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60);
  return s || 'site';
}

/** First free `parent/name`, `parent/name-2`, ... */
export function freeFolder(parent: string, name: string, taken: ReadonlySet<string> = new Set()): string {
  const base = safeFolderName(name);
  for (let i = 1; i < 1000; i++) {
    const p = join(parent, i === 1 ? base : `${base}-${i}`);
    if (!existsSync(p) && !taken.has(p)) return p;
  }
  throw new LinkRefused('Could not find a free folder name');
}

/** Files a fresh copy must not keep: env files, keys, credential files and deploy links. Relative paths, '/' separated. */
export function filesToLeaveOut(root: string): { rel: string; reason: string }[] {
  const out: { rel: string; reason: string }[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > 12) return;
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const abs = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try { st = lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (name === '.vercel' || name === '.netlify') { out.push({ rel: r, reason: `Linked to a ${name.slice(1)} deployment` }); continue; }
        if (name === '.git' || name === 'node_modules') continue;
        walk(abs, r, depth + 1);
        continue;
      }
      const why = secretFileReason(name);
      if (why) out.push({ rel: r, reason: why });
      else if (name === '.npmrc') {
        try { if (/_authToken|_auth\s*=|_password/.test(readFileSync(abs, 'utf8'))) out.push({ rel: r, reason: 'npm settings with a login token' }); } catch { /* unreadable: the safety scan reports it */ }
      }
    }
  };
  walk(root, '', 0);
  return out;
}

/** Folders (relative, '/' separated, '' for the top) that hold an Astro site: a package.json listing astro and an astro.config file. */
export function findAstroApps(root: string, maxDepth = 3): string[] {
  const found: string[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    const pj = join(dir, 'package.json');
    if (existsSync(pj)) {
      try {
        const pkg = JSON.parse(readFileSync(pj, 'utf8'));
        const hasAstro = !!(pkg.dependencies?.astro ?? pkg.devDependencies?.astro);
        const hasConfig = ['astro.config.mjs', 'astro.config.js', 'astro.config.ts', 'astro.config.mts'].some((f) => existsSync(join(dir, f)));
        if (hasAstro && hasConfig) found.push(rel);
      } catch { /* not readable: not a candidate */ }
    }
    if (depth >= maxDepth) return;
    let names: string[];
    try { names = readdirSync(dir).sort(); } catch { return; }
    for (const name of names) {
      if (name.startsWith('.') || name === 'node_modules' || name === 'dist') continue;
      const abs = join(dir, name);
      try { if (!lstatSync(abs).isDirectory()) continue; } catch { continue; }
      walk(abs, rel ? `${rel}/${name}` : name, depth + 1);
    }
  };
  walk(root, '', 0);
  return found;
}

/** Where to run the dependency install for an app: the nearest folder at or above it (inside the copy) with a lockfile, else the app itself. */
export function installFolder(root: string, appRel: string): { rel: string; command: 'ci' | 'install'; note: string | null } {
  const parts = appRel ? appRel.split('/') : [];
  for (let i = parts.length; i >= 0; i--) {
    const rel = parts.slice(0, i).join('/');
    if (existsSync(join(root, rel, 'package-lock.json'))) return { rel, command: 'ci', note: null };
    for (const other of ['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock']) {
      if (existsSync(join(root, rel, other))) return { rel, command: 'install', note: `The site uses ${other}. Studio installs with npm, so versions may differ slightly from the live site.` };
    }
  }
  return { rel: appRel, command: 'install', note: 'No lockfile: npm picks current versions within package.json\'s ranges.' };
}

/** Remembered "this website is built from that repository" links, kept in Studio's data folder. */
export class SiteLinks {
  private readonly file: string;
  constructor(file: string) { this.file = file; }
  all(): Record<string, string> {
    try { const v = JSON.parse(readFileSync(this.file, 'utf8')); return v && typeof v === 'object' ? v.links ?? {} : {}; } catch { return {}; }
  }
  get(host: string): string | null { return this.all()[host.toLowerCase()] ?? null; }
  /** Remembers (or with null forgets) the repository link for a website host. */
  set(host: string, repoLink: string | null): void {
    const links = this.all();
    if (repoLink) links[host.toLowerCase()] = repoLink; else delete links[host.toLowerCase()];
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ links }, null, 2));
  }
}
