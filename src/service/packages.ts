// Looks up and installs npm packages for a component insertion (slice C3). Only ever runs npm,
// from the Node that runs Studio, with a fixed argument list and no shell:
//   npm view <name>@<range> name version license scripts --json
//   npm install --save-exact --ignore-scripts --no-audit --no-fund <name>@<version> ...
//   npm install --ignore-scripts --no-audit --no-fund           (after a rollback or revert)
// Package scripts never run (--ignore-scripts, and npm_config_ignore_scripts as well). A package
// that declares an install script is refused before approval.
//
// npm needs the public npm registry, so these processes are NOT started under Studio's network
// guard. They are the only Studio-started processes allowed to reach the internet, they run only
// after the owner asked for the lookup or approved the install, and they get the same clean
// environment as the dev server (no Studio token, no proxy settings).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanEnv } from './devserver.ts';
import type { ApprovedPackage, PackageTool } from '../core/insertions.ts';
import type { PackageNeed } from '../core/insert.ts';

const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(-[0-9A-Za-z.-]{1,40})?$/;
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'];
/** Licences the owner's rules list as fine. Anything else is shown as a warning, not refused. */
const USUAL_LICENCES = /^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|0BSD)$/;

export interface PackageInfo extends ApprovedPackage {
  /** Why it is needed (which file imports it). */
  reason: string;
  /** Shown before approval; never blocks on its own. */
  warning: string | null;
}

export function npmCli(execPath = process.execPath): string | null {
  const dir = dirname(execPath);
  for (const c of [join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]) if (existsSync(c)) return c;
  return null;
}

export function npmEnv(): Record<string, string> {
  const env = cleanEnv('');
  delete env.WS_NETGUARD_LOG;
  delete env.WS_NETGUARD_MODE;
  // A fixed flag, not the parent's NODE_OPTIONS. On Windows, Node otherwise does not use the
  // machine's certificate store, so the registry lookup hangs instead of answering.
  return { ...env, NODE_OPTIONS: '--use-system-ca', npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false', npm_config_loglevel: 'error' };
}

export function runNpm(root: string, args: string[], timeoutMs = 180_000): Promise<{ code: number; stdout: string; stderr: string }> {
  const cli = npmCli();
  if (!cli) return Promise.reject(new Error('npm was not found next to the Node that runs Studio'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, env: npmEnv(), shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { if (stdout.length < 2_000_000) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 200_000) stderr += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`npm took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped`)); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

/** Exact version, licence and install scripts of each package, from the npm registry. */
export async function lookupPackages(root: string, needs: PackageNeed[], run = runNpm): Promise<PackageInfo[]> {
  const out: PackageInfo[] = [];
  for (const n of needs) {
    const spec = `${n.name}@${n.range ?? 'latest'}`;
    const r = await run(root, ['view', spec, 'name', 'version', 'license', 'scripts', '--json'], 60_000);
    if (r.code !== 0) throw new Error(`npm could not find ${spec}: ${(r.stderr || r.stdout).split('\n').find((l) => l.trim())?.slice(0, 200) ?? 'no details'}`);
    let data: unknown;
    try { data = JSON.parse(r.stdout || 'null'); } catch { throw new Error(`npm gave an unreadable answer for ${spec}`); }
    const last = (Array.isArray(data) ? data[data.length - 1] : data) as { name?: unknown; version?: unknown; license?: unknown; scripts?: Record<string, unknown> } | null;
    if (!last || last.name !== n.name || typeof last.version !== 'string' || !VERSION.test(last.version)) throw new Error(`npm did not report a version for ${spec}`);
    const scripts = Object.keys(last.scripts ?? {}).filter((s) => INSTALL_SCRIPTS.includes(s));
    if (scripts.length) throw new Error(`${n.name}@${last.version} has an install script (${scripts.join(', ')}). Studio never runs package scripts, and will not add a package that expects one.`);
    const licence = typeof last.license === 'string' ? last.license.slice(0, 60) : 'not stated';
    out.push({ name: n.name, version: last.version, licence, reason: n.reason, warning: USUAL_LICENCES.test(licence) ? null : `Licence "${licence}" is not one of MIT, ISC, Apache-2.0 or BSD. Check it allows your use.` });
  }
  return out;
}

export const npmTool: PackageTool = {
  async install(root, packages) {
    for (const p of packages) if (!VERSION.test(p.version) || !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(p.name)) throw new Error(`Refusing an unexpected package: ${p.name}@${p.version}`);
    const r = await runNpm(root, ['install', '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund', ...packages.map((p) => `${p.name}@${p.version}`)]);
    if (r.code !== 0) throw new Error(`npm install failed: ${(r.stderr || r.stdout).split('\n').filter((l) => l.trim()).slice(-3).join(' ').slice(0, 300)}`);
  },
  async sync(root) {
    const r = await runNpm(root, ['install', '--ignore-scripts', '--no-audit', '--no-fund']);
    if (r.code !== 0) throw new Error(`npm install failed: ${(r.stderr || r.stdout).split('\n').filter((l) => l.trim()).slice(-3).join(' ').slice(0, 300)}`);
  },
};
