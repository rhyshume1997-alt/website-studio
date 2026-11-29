// Scans installed packages (direct and indirect) and reports any licence outside the
// allowed list: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC.
// Usage: node scripts/check-licences.ts [projectDir ...]   (defaults: Studio root and the fixture)
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ALLOWED = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC']);

interface Finding { pkg: string; version: string; licence: string; where: string }

function licenceOf(pj: Record<string, unknown>): string {
  const l = pj.license ?? pj.licenses;
  if (typeof l === 'string') return l;
  if (Array.isArray(l)) return l.map((x) => (typeof x === 'string' ? x : (x as { type?: string }).type)).join(' OR ');
  if (l && typeof l === 'object') return String((l as { type?: string }).type);
  return 'UNKNOWN';
}

// An SPDX expression passes if it is allowed outright, or an OR-choice where at least one
// option is allowed (we then use the package under that option). AND requires all parts.
function allowed(expr: string): boolean {
  const e = expr.replace(/[()]/g, '').trim();
  if (ALLOWED.has(e)) return true;
  if (/ OR /.test(e)) return e.split(/ OR /).some((p) => allowed(p));
  if (/ AND /.test(e)) return e.split(/ AND /).every((p) => allowed(p));
  return false;
}

function scan(nodeModules: string, out: Map<string, Finding>, where: string): void {
  if (!existsSync(nodeModules)) return;
  for (const entry of readdirSync(nodeModules)) {
    if (entry.startsWith('.')) continue;
    const dir = join(nodeModules, entry);
    if (entry.startsWith('@')) { scan(dir, out, where); continue; }
    const pjPath = join(dir, 'package.json');
    if (existsSync(pjPath)) {
      const pj = JSON.parse(readFileSync(pjPath, 'utf8'));
      const key = `${pj.name}@${pj.version}`;
      if (!out.has(key)) out.set(key, { pkg: pj.name, version: pj.version, licence: licenceOf(pj), where });
    }
    const nested = join(dir, 'node_modules');
    if (existsSync(nested) && statSync(nested).isDirectory()) scan(nested, out, where);
  }
}

const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ['.', 'fixtures/astro-basic'];
const exceptions: Record<string, string> = JSON.parse(
  readFileSync(new URL('./licence-exceptions.json', import.meta.url), 'utf8'),
).exceptions;

const excepted = (name: string) => Object.keys(exceptions).some((k) => (k.endsWith('*') ? name.startsWith(k.slice(0, -1)) : name === k));

let failed = false;
for (const d of dirs) {
  const root = resolve(d);
  const pj = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const direct = new Set([...Object.keys(pj.dependencies ?? {}), ...Object.keys(pj.devDependencies ?? {})]);
  // Exact pins only for direct dependencies.
  for (const [name, range] of Object.entries({ ...pj.dependencies, ...pj.devDependencies })) {
    if (!/^\d+\.\d+\.\d+$/.test(String(range))) { console.log(`  NOT PINNED: ${name} "${range}" in ${d}`); failed = true; }
  }
  const all = new Map<string, Finding>();
  scan(join(root, 'node_modules'), all, d);
  // The lockfile also lists packages for other platforms (e.g. Windows binaries) that are not
  // installed on this machine. Check those too.
  const lockPath = join(root, 'package-lock.json');
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    for (const [path, info] of Object.entries(lock.packages ?? {}) as [string, { version?: string; license?: string; name?: string }][]) {
      if (!path) continue;
      const name = info.name ?? path.split('node_modules/').pop()!;
      const key = `${name}@${info.version}`;
      if (!all.has(key)) all.set(key, { pkg: name, version: info.version ?? '?', licence: info.license ?? 'UNKNOWN', where: `${d} (lockfile)` });
    }
  }
  const bad = [...all.values()].filter((f) => !allowed(f.licence));
  console.log(`${d}: checked ${all.size} packages, installed and listed in the lockfile for any platform (${direct.size} direct).`);
  for (const f of bad.sort((a, b) => a.pkg.localeCompare(b.pkg))) {
    if (direct.has(f.pkg)) { console.log(`  BLOCKED (direct): ${f.pkg}@${f.version} ${f.licence}`); failed = true; }
    else if (excepted(f.pkg)) console.log(`  indirect exception (needs owner approval): ${f.pkg}@${f.version} ${f.licence}`);
    else { console.log(`  NEW indirect licence to review: ${f.pkg}@${f.version} ${f.licence}`); failed = true; }
  }
}
console.log(failed ? 'Licence check FAILED.' : 'Licence check passed: every direct package is pinned and allowed; indirect exceptions listed above.');
process.exit(failed ? 1 : 0);
