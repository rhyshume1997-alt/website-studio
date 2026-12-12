// Pre-start safety scan for a website copy. Runs before a project is approved and again before
// every dev server start. It reads files only; it never runs anything.
//
// "block" findings stop approval and start (remove them from the isolated copy first):
//   environment files, private keys and credential files, secrets that look live.
// "warn" findings must be acknowledged: live form endpoints, remote scripts and services, server
//   code that runs in dev, install scripts, data files, git remotes.
// The scan is a safety net, not a guarantee: it uses patterns and can miss things.
import { readdirSync, readFileSync, lstatSync, existsSync, statSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { toRel } from './paths.ts';

export type Severity = 'block' | 'warn';
export interface Finding { severity: Severity; kind: string; file: string; line: number | null; detail: string }
export interface SafetyReport { findings: Finding[]; blocking: number; warnings: number; scannedFiles: number; warningsHash: string; limits: string }

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.astro', '.cache', '.turbo', '.output']);
const TEXT_EXT = /\.(astro|ts|tsx|js|jsx|mjs|cjs|json|md|mdx|html|css|scss|sass|less|yml|yaml|toml|txt|svelte|vue|env|example|sample|template|npmrc|xml|svg)$/i;
const MAX_BYTES = 1_000_000;

const BLOCK_FILES: [RegExp, string][] = [
  [/^\.env(\..+)?$/i, 'Environment file. Astro loads .env files into the dev server, so live keys or settings in it would be used.'],
  [/\.(pem|key|p12|pfx|jks|keystore)$/i, 'Private key or certificate file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, 'SSH key file'],
  [/^(credentials|client_secret.*|service[-_]?account.*)\.json$/i, 'Credentials file'],
  [/^\.netrc$/i, 'Stored login credentials (.netrc)'],
];
const ENV_TEMPLATES = /^\.env\.(example|sample|template|dist)$/i;

/** Why a file with this name blocks approval (env file, key, credentials), or null. Used by imports to leave such files out of a new copy. */
export function secretFileReason(name: string): string | null {
  if (ENV_TEMPLATES.test(name)) return null;
  return BLOCK_FILES.find(([re]) => re.test(name))?.[1] ?? null;
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'Private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\b(sk|rk)_live_[0-9a-zA-Z]{10,}/, 'Stripe live secret key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/, 'GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/, 'SendGrid API key'],
  [/service_role/, 'Supabase service-role key reference'],
  [/_authToken\s*=/, 'npm auth token'],
];
/** The kind of secret a text seems to hold (a private key, a live API key, a token), or null. */
export function secretIn(text: string): string | null {
  return SECRET_PATTERNS.find(([re]) => re.test(text))?.[1] ?? null;
}
const WARN_PATTERNS: [RegExp, string, string][] = [
  [/<form\b[^>]*\baction\s*=\s*["']https?:\/\//i, 'live-form', 'Form posts to an outside address'],
  [/\b(formspree\.io|getform\.io|usebasin\.com|web3forms\.com|formsubmit\.co|list-manage\.com|hsforms\.(com|net)|api\.emailjs\.com|forms\.hubspot\.com)\b/i, 'live-form', 'Form or mailing-list service'],
  [/\bdata-netlify\b|\bnetlify-honeypot\b/i, 'live-form', 'Netlify form'],
  [/<script\b[^>]*\bsrc\s*=\s*["'](https?:)?\/\//i, 'remote-script', 'Script loaded from another site'],
  [/\b(googletagmanager\.com|google-analytics\.com|plausible\.io|static\.hotjar\.com|connect\.facebook\.net|clarity\.ms|cdn\.segment\.com|umami\.is)\b/i, 'analytics', 'Analytics or tracking'],
  [/\b(fetch|axios\.\w+|axios)\s*\(\s*[`'"]https?:\/\//, 'remote-request', 'Code requests an outside address'],
  [/<link\b[^>]*\bhref\s*=\s*["']https?:\/\/fonts\.(googleapis|gstatic)\.com/i, 'remote-font', 'Font loaded from Google Fonts'],
  [/\b(secret|api[_-]?key|access[_-]?token|password)\s*[:=]\s*["'][^"'\s]{12,}["']/i, 'possible-secret', 'Looks like a hard-coded secret (may be a placeholder)'],
  [/import\.meta\.env\.(?!PUBLIC_|MODE\b|DEV\b|PROD\b|BASE_URL\b|SITE\b|SSR\b)[A-Z0-9_]+/, 'private-env', 'Uses a private environment variable'],
];
const REMOTE_PACKAGES: [RegExp, string][] = [
  [/^@astrojs\/(vercel|netlify|cloudflare|node|deno)$/, 'Deployment adapter: the site can run server code'],
  [/^(@supabase\/supabase-js|firebase|firebase-admin|stripe|@stripe\/stripe-js|@sendgrid\/mail|resend|nodemailer|@sanity\/client|contentful|@prismicio\/client|airtable|@notionhq\/client|@vercel\/kv|@upstash\/redis|mongodb|pg|mysql2|@prisma\/client)$/, 'Package that talks to a remote service'],
];
const DATA_FILES = /\.(csv|tsv|xlsx?|ods|sqlite3?|db|sql|mbox|eml|vcf|bak|dump)$/i;

export interface SecretMatch { kind: string; detail: string }

const VALUE_SECRET_PATTERNS: [RegExp, string, string][] = [
  ...SECRET_PATTERNS.map(([re, what]): [RegExp, string, string] => [re, 'secret', what]),
  [/\b(secret|api[_-]?key|access[_-]?token|password|client[_-]?secret)\s*[:=]\s*["']?[^\s"']{12,}["']?/i, 'possible-secret', 'Looks like a hard-coded secret or credential'],
  [/\bBearer\s+[A-Za-z0-9._-]{24,}\b/, 'bearer-token', 'Bearer token'],
];

/**
 * Checks a single text value (such as a prompt variable value or default) against Studio's
 * secret patterns. Never returns or repeats the matched value itself.
 * Note: pattern-based detection is an extra protection, not a guarantee.
 */
export function scanTextForSecrets(text: string): SecretMatch[] {
  const matches: SecretMatch[] = [];
  for (const [re, kind, detail] of VALUE_SECRET_PATTERNS) {
    if (re.test(text)) matches.push({ kind, detail });
  }
  return matches;
}

/**
 * Findings are shown on screen and kept in logs, so they never repeat a value that could be secret
 * or identifying: quoted values become [redacted], and outside URLs keep only their host
 * (form-service IDs and API paths sit in the path or query).
 */
export function redactSnippet(text: string): string {
  return text
    .replace(/\b(https?:)?\/\/([A-Za-z0-9.-]+)(:\d+)?[^\s"'`<>)]*/g, (_all, scheme: string | undefined, host: string, port: string | undefined) => `${scheme ?? ''}//${host}${port ?? ''}/[path redacted]`)
    // A bare domain followed by a path (no scheme), e.g. a form-service ID after its host name.
    .replace(/(?<![\w./-])((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\/(?!\[path redacted\])[^\s"'`<>)]+/g, '$1/[path redacted]')
    .replace(/(["'`])(?![a-z]*:?\/\/)([^"'`\s]{6,})\1/g, '$1[redacted]$1')
    .replace(/(?<!https?)([:=]\s*)(?!["'`]|\/\/)([A-Za-z0-9_\-+/=.]{12,})/g, '$1[redacted]')
    .slice(0, 120);
}

function lineOf(text: string, idx: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < idx; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** The text of a git config, following a worktree `gitdir:` pointer to the common config. Reads that file only. */
function readGitConfig(dotGit: string): string | null {
  try {
    const st = statSync(dotGit);
    if (st.isDirectory()) {
      const cfg = join(dotGit, 'config');
      return existsSync(cfg) && statSync(cfg).isFile() ? readFileSync(cfg, 'utf8') : null;
    }
    if (!st.isFile() || st.size > 1000) return null;
    const m = /^gitdir:\s*(.+?)\s*$/im.exec(readFileSync(dotGit, 'utf8'));
    if (!m) return null;
    const gitdir = resolve(dirname(dotGit), m[1]);
    let base = gitdir;
    const commonFile = join(gitdir, 'commondir');
    if (existsSync(commonFile) && statSync(commonFile).isFile() && statSync(commonFile).size < 500) {
      const rel = readFileSync(commonFile, 'utf8').trim();
      if (rel && !rel.includes('\0')) base = resolve(gitdir, rel);
    }
    const cfg = join(base, 'config');
    return existsSync(cfg) && statSync(cfg).isFile() && statSync(cfg).size < 1_000_000 ? readFileSync(cfg, 'utf8') : null;
  } catch { return null; }
}

export function scanProject(root: string): SafetyReport {
  const findings: Finding[] = [];
  let scannedFiles = 0;
  const add = (severity: Severity, kind: string, abs: string, line: number | null, detail: string) => findings.push({ severity, kind, file: toRel(root, abs) || '.', line, detail });

  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const abs = join(dir, name);
      let st;
      try { st = lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) { add('warn', 'symlink', abs, null, 'Symbolic link: Studio will not follow it, but other tools might'); continue; }
      if (st.isDirectory()) {
        if (name === '.vercel' || name === '.netlify') add('warn', 'deploy-link', abs, null, `Folder linked to a ${name.slice(1)} deployment. Remove it from the isolated copy.`);
        if (!SKIP_DIRS.has(name)) walk(abs);
        continue;
      }
      const blockRule = !ENV_TEMPLATES.test(name) && BLOCK_FILES.find(([re]) => re.test(name));
      if (blockRule) { add('block', 'secret-file', abs, null, blockRule[1]); continue; }
      if (ENV_TEMPLATES.test(name)) add('warn', 'env-template', abs, null, 'Environment template. Check it holds no real values.');
      if (DATA_FILES.test(name)) add('warn', 'data-file', abs, null, 'Data or backup file that may contain private records');
      if (!(TEXT_EXT.test(name) || name === '.npmrc' || name.startsWith('.env')) || st.size > MAX_BYTES) continue;
      let text: string;
      try { text = readFileSync(abs, 'utf8'); } catch { continue; }
      scannedFiles++;
      for (const [re, what] of SECRET_PATTERNS) { const m = re.exec(text); if (m) add('block', 'secret', abs, lineOf(text, m.index), `${what} found in the file`); }
      for (const [re, kind, what] of WARN_PATTERNS) {
        const m = re.exec(text);
        if (m) add('warn', kind, abs, lineOf(text, m.index), `${what}: ${redactSnippet(text.slice(m.index, m.index + 200).split(/\r?\n/)[0])}`);
      }
      if (name === 'package.json' && dir === root) {
        try {
          const pj = JSON.parse(text);
          for (const s of ['preinstall', 'install', 'postinstall', 'prepare']) if (pj.scripts?.[s]) add('warn', 'install-script', abs, null, `Install script "${s}": ${redactSnippet(String(pj.scripts[s]).slice(0, 160))}. Install dependencies with --ignore-scripts.`);
          for (const dep of Object.keys({ ...pj.dependencies, ...pj.devDependencies })) {
            const r = REMOTE_PACKAGES.find(([re]) => re.test(dep));
            if (r) add('warn', 'remote-service', abs, null, `${r[1]}: ${dep}`);
          }
        } catch { add('warn', 'package-json', abs, null, 'package.json could not be read'); }
      }
      if (/^astro\.config\.(mjs|js|ts|mts)$/.test(name) && dir === root && /output\s*:\s*['"](server|hybrid)['"]/.test(text)) add('warn', 'server-output', abs, null, 'Server output: server code runs in the dev server');
      if (/[\\/]src[\\/]pages[\\/]/.test(abs) && /\.(ts|js|mjs)$/.test(name)) add('warn', 'endpoint', abs, null, 'Server endpoint: its code runs in the dev server when requested');
    }
  };
  walk(root);

  // A git remote in this folder or any folder above it means some tool could push this copy.
  // A worktree's .git is a file that points at the real git directory; the remote still counts.
  for (let d = root, i = 0; i < 40; i++) {
    const dot = join(d, '.git');
    if (existsSync(dot)) {
      const cfg = readGitConfig(dot);
      if (cfg !== null) {
        const m = /\[remote "([^"]+)"\][^[]*url\s*=\s*(\S+)/.exec(cfg);
        if (m) add('warn', 'git-remote', dot, null, `${d === root ? 'This folder is' : `This folder is inside ${basename(d)}, which is`} a git repository with remote "${m[1]}". Studio never pushes, but use an isolated copy without remotes so nothing can be pushed by mistake.`);
        break;
      }
    }
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }

  const warnings = findings.filter((f) => f.severity === 'warn');
  const warningsHash = createHash('sha256').update(JSON.stringify(warnings.map((w) => [w.kind, w.file, w.line, w.detail]))).digest('hex').slice(0, 16);
  return {
    findings, blocking: findings.length - warnings.length, warnings: warnings.length, scannedFiles, warningsHash,
    limits: 'Pattern-based scan of text files up to 1 MB, skipping node_modules, .git, dist and .astro. It can miss secrets in unusual formats, binary files or dependencies. It does not replace checking the copy yourself.',
  };
}
