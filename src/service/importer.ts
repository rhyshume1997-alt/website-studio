// Opening a site from a link (D-032). Makes a new, isolated copy that Studio can then check and
// approve like any other folder:
//   - a GitHub repository: shallow clone, push link (remote) removed, secret files left out,
//     dependencies installed without scripts;
//   - any public website: its pages captured in Chromium (src/service/capture.ts) and rebuilt as
//     a new Astro project (src/core/rebuild.ts), then dependencies installed without scripts.
//
// git runs with a fixed argument list and no shell. It is the only git Studio runs, and only for
// these two commands:
//   git -c ... clone --depth 1 --single-branch --no-tags [--branch <b>] -- <https://github.com/o/r.git> <new folder>
//   git remote remove origin                       (in the new folder)
// It is not started under the network guard, so it can reach GitHub. For the owner's imports it uses
// the owner's normal git sign-in for private repositories. Agent imports (D-033) run git with an
// empty home folder and no system or global git settings, so no sign-in, credential helper or URL
// rewrite of the owner's applies. It never pushes, fetches again, or touches another folder.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { cleanEnv } from './devserver.ts';
import { runNpm } from './packages.ts';
import { captureSite, type CaptureOptions, type CaptureResult } from './capture.ts';
import { canonicalRoot, isInside, resolveInside } from '../core/paths.ts';
import { branchSplits, filesToLeaveOut, findAstroApps, freeFolder, installFolder, isMissingBranch, type RepoSource, type WebsiteSource } from '../core/site-link.ts';
import { buildAstroSite, rebuiltCodeProblems } from '../core/rebuild.ts';
import { indexAstro } from '../core/astro-source.ts';

export interface ImportTools {
  /** `isolated`: run without the owner's git settings or sign-in (agent imports, D-033). */
  git(args: string[], cwd: string, opts?: { isolated?: boolean }): Promise<{ code: number; stdout: string; stderr: string }>;
  install(folder: string, command: 'ci' | 'install'): Promise<void>;
  capture(opts: CaptureOptions): Promise<CaptureResult>;
}

const GIT_ENV_KEEP = ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'CommonProgramFiles', 'USERNAME', 'USER', 'LOGNAME', 'HOMEDRIVE', 'HOMEPATH', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK'];

let emptyHome: string | null = null;
/** An empty folder with an empty .gitconfig, used as home by isolated git runs. */
function isolatedHome(): string {
  if (!emptyHome || !existsSync(join(emptyHome, '.gitconfig'))) {
    emptyHome = mkdtempSync(join(tmpdir(), 'ws-git-'));
    writeFileSync(join(emptyHome, '.gitconfig'), '');
  }
  return emptyHome;
}

export function gitEnv(isolated = false): Record<string, string> {
  const env = cleanEnv('');
  delete env.WS_NETGUARD_LOG;
  delete env.WS_NETGUARD_MODE;
  for (const k of GIT_ENV_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  if (isolated) {
    // No system or global git settings and an empty home folder: no credential helper, stored
    // sign-in, URL rewrite or extra header of the owner's can apply. Only public repositories work.
    const home = isolatedHome();
    for (const k of ['HOMEDRIVE', 'HOMEPATH', 'SSH_AUTH_SOCK', 'APPDATA', 'LOCALAPPDATA']) delete env[k];
    Object.assign(env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_ASKPASS: '', SSH_ASKPASS: '' });
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '0' };
}

function runGit(args: string[], cwd: string, isolated: boolean, timeoutMs = 300_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: gitEnv(isolated), shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { if (stdout.length < 200_000) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 200_000) stderr += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`git took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped`)); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('git is not installed or not on PATH. Install Git for Windows (free), then try again.') : e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

/** The only clone Studio runs. `allowFile` is the test seam for local repositories. */
export function cloneArgs(src: RepoSource, dest: string, allowFile = false, anonymous = false): string[] {
  return [
    // Anonymous (agent imports, D-033): no credential helper, so only public repositories can be copied.
    ...(anonymous ? ['-c', 'credential.helper='] : []),
    '-c', 'core.symlinks=false', '-c', 'core.longpaths=true', '-c', 'advice.detachedHead=false',
    '-c', 'protocol.ext.allow=never', '-c', `protocol.file.allow=${allowFile ? 'always' : 'never'}`,
    'clone', '--depth', '1', '--single-branch', '--no-tags', ...(src.branch ? ['--branch', src.branch] : []), '--', src.cloneUrl, dest,
  ];
}
export const REMOVE_REMOTE_ARGS = ['remote', 'remove', 'origin'];

export const realImportTools: ImportTools = {
  git: (args, cwd, opts) => runGit(args, cwd, !!opts?.isolated),
  async install(folder, command) {
    const r = await runNpm(folder, [command, '--ignore-scripts', '--no-audit', '--no-fund'], 900_000);
    if (r.code !== 0) throw new Error(`npm ${command} failed: ${(r.stderr || r.stdout).split('\n').filter((l) => l.trim()).slice(-3).join(' ').slice(0, 400)}`);
  },
  capture: captureSite,
};

export type StepState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
export interface ImportJob {
  id: string;
  kind: 'repo' | 'website';
  label: string;
  folder: string;
  status: 'running' | 'needs-choice' | 'done' | 'failed';
  /** Who started it. Agents only see their own imports (D-033). */
  by: 'owner' | 'agent';
  steps: { name: string; state: StepState; detail: string }[];
  /** Astro apps found, when there is more than one and the owner must choose. */
  choices: string[];
  /** The folder to check and approve, when done. */
  root: string | null;
  notes: string[];
  error: string | null;
  started: string;
  finished: string | null;
}

export interface ImportSettings {
  parent: string; allowFileRepos: boolean; allowLoopbackSites: boolean; tools: ImportTools; date?: () => string; forbidden: string[];
  /** Called with the copy's folder when an import finishes, so the service can record which folders Studio made
   * and who may use them (D-033). A returned note is shown with the import. */
  onCopyReady?: (folder: string, info: CopyInfo) => string | void;
  /** Whether packages may be installed now. An agent's copy from a source the owner has not listed waits:
   * its package.json decides what npm downloads, so nothing is installed until the owner allows it (D-033). */
  mayInstall?: (info: CopyInfo) => boolean;
}

/** What an import made: who started it and where it came from (owner/repo, or the rebuilt site's host). */
export interface CopyInfo {
  by: 'owner' | 'agent'; kind: 'repo' | 'website'; source: string;
  /** Set when installing packages was put off until the owner allows the copy. */
  install?: { dir: string; command: 'ci' | 'install' };
  /** For a rebuilt site: anything in the generated files that is not Studio's own code (rebuiltCodeProblems). */
  codeProblems?: string[];
  /** The service's decision, made once in mayInstall and used again when the copy is recorded, so the two agree. */
  allowedBy?: 'source' | 'rebuilt' | null;
}

export class Importer {
  readonly jobs = new Map<string, ImportJob>();
  private readonly s: ImportSettings;
  private readonly pendingInstall = new Map<string, { copy: string; source: string }>();
  constructor(settings: ImportSettings) { this.s = settings; }
  /** Where new copies go. */
  get parent(): string { return this.s.parent; }

  private newJob(kind: ImportJob['kind'], label: string, folder: string, steps: string[], by: ImportJob['by']): ImportJob {
    const job: ImportJob = { id: randomBytes(9).toString('base64url'), kind, label, folder, status: 'running', by, steps: steps.map((name) => ({ name, state: 'waiting', detail: '' })), choices: [], root: null, notes: [], error: null, started: new Date().toISOString(), finished: null };
    this.jobs.set(job.id, job);
    return job;
  }

  private parentFolder(): string {
    mkdirSync(this.s.parent, { recursive: true });
    const p = canonicalRoot(this.s.parent);
    for (const f of this.s.forbidden) if (isInside(f, p) || isInside(p, f)) throw new Error('The folder for new copies cannot be inside, or contain, Studio\'s own folders');
    return p;
  }

  private async step<T>(job: ImportJob, i: number, fn: (say: (d: string) => void) => Promise<T>): Promise<T> {
    job.steps[i].state = 'running';
    try {
      const out = await fn((d) => { job.steps[i].detail = d.slice(0, 300); });
      job.steps[i].state = 'done';
      return out;
    } catch (e) {
      job.steps[i].state = 'failed';
      job.steps[i].detail = (e as Error).message.slice(0, 500);
      throw e;
    }
  }

  private fail(job: ImportJob, e: unknown, removeCopy: string | null) {
    job.status = 'failed';
    job.error = (e as Error).message.slice(0, 600);
    job.finished = new Date().toISOString();
    for (const s of job.steps) if (s.state === 'waiting') s.state = 'skipped';
    // Only a copy this job created, still unapproved, is removed.
    if (removeCopy && existsSync(removeCopy)) { try { rmSync(removeCopy, { recursive: true, force: true, maxRetries: 3 }); job.notes.push('The unfinished copy was removed.'); } catch { job.notes.push(`The unfinished copy is still at ${removeCopy}; you can delete it.`); } }
  }

  /** Folders chosen by jobs in this run. Several agents can start imports at once (D-033), and a
   * folder is only created when git or the writer gets to it, so names are reserved here first. */
  private readonly reserved = new Set<string>();
  private reserve(folder: string): string { this.reserved.add(folder); return folder; }

  startRepo(link: RepoSource, opts: { by?: 'owner' | 'agent' } = {}): ImportJob {
    let src = link;
    const by = opts.by ?? 'owner';
    const isolated = by === 'agent';
    const parent = this.parentFolder();
    const dest = this.reserve(freeFolder(parent, src.repoName, this.reserved));
    const job = this.newJob('repo', src.label + (src.branch ? ` (${src.branch})` : ''), dest, ['Copy the repository (latest version only)', 'Remove the push link', 'Leave out secret files', 'Find the Astro site', 'Install packages (scripts never run)'], by);
    void (async () => {
      try {
        await this.step(job, 0, async (say) => {
          say(`Copying ${src.label} into ${dest}`);
          // A branch name with a slash is ambiguous in a /tree/ link: try each reading in turn.
          const splits = branchSplits(link);
          let r = { code: 1, stdout: '', stderr: '' };
          for (const [i, split] of splits.entries()) {
            src = { ...link, ...split };
            r = await this.s.tools.git(cloneArgs(src, dest, this.s.allowFileRepos, isolated), parent, { isolated });
            if (r.code === 0 || i === splits.length - 1 || !isMissingBranch(r.stderr + r.stdout)) break;
            if (existsSync(dest)) rmSync(dest, { recursive: true, force: true, maxRetries: 3 });
          }
          if (r.code === 0 && src.branch !== link.branch) {
            job.label = `${src.label} (${src.branch})`;
            say(`Copied branch ${src.branch}${src.subdir ? `, site in ${src.subdir}` : ''}`);
          }
          if (r.code !== 0) {
            const why = (r.stderr || r.stdout).split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ');
            throw new Error(/not found|could not read Username|Authentication failed|terminal prompts disabled/i.test(why)
              ? isolated ? `GitHub refused the copy. Agents can only copy public repositories, without your GitHub sign-in. git said: ${why.slice(0, 200)}` : `GitHub refused the copy. If the repository is private, sign in to GitHub with git on this computer first (for example by cloning it once yourself), then try again. git said: ${why.slice(0, 200)}`
              : `git could not copy the repository: ${why.slice(0, 300)}`);
          }
        });
        await this.step(job, 1, async (say) => {
          const r = await this.s.tools.git(REMOVE_REMOTE_ARGS, dest, { isolated });
          if (r.code !== 0) throw new Error(`git could not remove the push link: ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
          say('This copy has no remote, so nothing can be pushed from it by mistake.');
        });
        await this.step(job, 2, async (say) => {
          const out = filesToLeaveOut(dest);
          for (const f of out) rmSync(resolveInside(dest, f.rel, { forWrite: true }), { recursive: true, force: true });
          say(out.length ? `Left out: ${out.map((f) => `${f.rel} (${f.reason})`).join('; ')}` : 'None found.');
          if (out.length) job.notes.push(`Left out of the copy: ${out.map((f) => f.rel).join(', ')}. The site may need some of these settings to talk to live services; the copy works without them.`);
        });
        const apps = await this.step(job, 3, async (say) => {
          const found = findAstroApps(dest);
          if (src.subdir) {
            if (!found.includes(src.subdir)) throw new Error(`No Astro site in ${src.subdir}. Astro sites found: ${found.length ? found.map((f) => f || '(top folder)').join(', ') : 'none'}.`);
            say(src.subdir);
            return [src.subdir];
          }
          if (!found.length) throw new Error('No Astro site was found in this repository. Studio edits Astro sites. For another kind of site, paste its web address and choose "Rebuild from the live pages".');
          say(found.length === 1 ? (found[0] || 'the top folder') : `${found.length} sites: ${found.map((f) => f || '(top folder)').join(', ')}`);
          return found;
        });
        if (apps.length > 1) {
          job.status = 'needs-choice';
          job.choices = apps;
          this.pendingInstall.set(job.id, { copy: dest, source: src.label });
          return;
        }
        await this.finishRepo(job, dest, apps[0], src.label);
      } catch (e) { this.fail(job, e, dest); }
    })();
    return job;
  }

  /** The owner picked one of several Astro sites in the repository. */
  choose(jobId: string, app: string): ImportJob {
    const job = this.jobs.get(jobId);
    const pending = this.pendingInstall.get(jobId);
    if (!job || !pending || job.status !== 'needs-choice') throw new Error('Nothing to choose for this import');
    if (!job.choices.includes(app)) throw new Error('Choose one of the sites listed');
    this.pendingInstall.delete(jobId);
    job.status = 'running';
    job.steps[3].detail = app || 'the top folder';
    void this.finishRepo(job, pending.copy, app, pending.source).catch((e) => this.fail(job, e, pending.copy));
    return job;
  }

  private async finishRepo(job: ImportJob, dest: string, app: string, source: string) {
    const info: CopyInfo = { by: job.by, kind: 'repo', source };
    if (this.s.mayInstall && !this.s.mayInstall(info)) {
      const where = installFolder(dest, app);
      info.install = { dir: canonicalRoot(resolveDir(dest, where.rel)), command: where.command };
      job.steps[4].state = 'skipped';
      job.steps[4].detail = 'Waits for the owner: packages are installed when the owner allows this copy.';
    } else await this.step(job, 4, async (say) => {
      const where = installFolder(dest, app);
      say(`npm ${where.command} --ignore-scripts in ${where.rel || 'the top folder'}`);
      if (where.note) job.notes.push(where.note);
      await this.s.tools.install(resolveDir(dest, where.rel), where.command);
    });
    job.root = resolveDir(dest, app);
    const note = this.s.onCopyReady?.(canonicalRoot(dest), info);
    if (note) job.notes.push(note);
    job.status = 'done';
    job.finished = new Date().toISOString();
  }

  startWebsite(src: WebsiteSource, maxPages: number, by: ImportJob['by'] = 'owner'): ImportJob {
    const parent = this.parentFolder();
    const dest = this.reserve(freeFolder(parent, `${src.host.replace(/^www\./, '')}-rebuilt`, this.reserved));
    const job = this.newJob('website', src.url, dest, ['Read the live pages', 'Rebuild them as an Astro project', 'Check every page parses', 'Write the new project', 'Install Astro (scripts never run)'], by);
    let cancelled = false;
    let codeProblems: string[] = [];
    void (async () => {
      let created = false;
      try {
        const cap = await this.step(job, 0, (say) => this.s.tools.capture({ url: src.url, maxPages, allowLoopback: this.s.allowLoopbackSites, progress: say, isCancelled: () => cancelled }).then((c) => {
          say(`${c.pages.length} page(s), ${c.sheets.length} stylesheet(s), ${c.assets.length} file(s)${c.refused.length ? `; refused ${c.refused.length} request type(s)` : ''}`);
          if (c.skipped.length) job.notes.push(`Not rebuilt: ${c.skipped.slice(0, 8).join('; ')}${c.skipped.length > 8 ? ` and ${c.skipped.length - 8} more` : ''}.`);
          if (c.refused.length) job.notes.push(`Refused while reading: ${c.refused.slice(0, 6).join('; ')}${c.refused.length > 6 ? ' and more' : ''}.`);
          return c;
        }));
        const date = (this.s.date ?? (() => new Date().toISOString().slice(0, 10)))();
        const built = await this.step(job, 1, async (say) => {
          const r = buildAstroSite({ origin: cap.origin, pages: cap.pages, sheets: cap.sheets, assets: cap.assets, date, siteName: src.host.replace(/^www\./, '') });
          say(`${r.pages.length} page(s): ${r.pages.map((p) => p.route).join(', ')}`);
          job.notes.push(...r.notes);
          return r;
        });
        await this.step(job, 2, async (say) => {
          for (const f of built.files) if (f.rel.endsWith('.astro')) {
            try { indexAstro(f.content as string); } catch (e) { throw new Error(`${f.rel} would not parse: ${(e as Error).message.slice(0, 200)}`); }
          }
          codeProblems = rebuiltCodeProblems(built.files);
          say(codeProblems.length ? `Every page parses, but ${codeProblems.length} part(s) are not plain generated code, so agents need the owner's OK to run it.` : "Every page and component parses, and the code is only Studio's own.");
          if (codeProblems.length) job.notes.push(`Not plain generated code: ${codeProblems.slice(0, 5).join('; ')}${codeProblems.length > 5 ? ` and ${codeProblems.length - 5} more` : ''}.`);
        });
        await this.step(job, 3, async (say) => {
          mkdirSync(dest);
          created = true;
          const root = canonicalRoot(dest);
          for (const f of built.files) {
            if (f.rel.split('/').some((s) => s === '..' || s === '' || s === '.')) throw new Error(`Refused a generated path: ${f.rel}`);
            // resolveInside needs the parent folder to exist; the path was checked above.
            mkdirSync(dirname(join(root, ...f.rel.split('/'))), { recursive: true });
            writeFileSync(resolveInside(root, f.rel, { forWrite: true }), f.content, { flag: 'wx' });
          }
          say(`${built.files.length} file(s) in ${dest}`);
        });
        const info: CopyInfo = { by, kind: 'website', source: src.host, codeProblems };
        if (this.s.mayInstall && !this.s.mayInstall(info)) {
          info.install = { dir: canonicalRoot(dest), command: 'install' };
          job.steps[4].state = 'skipped';
          job.steps[4].detail = 'Waits for the owner: packages are installed when the owner allows this copy.';
        } else await this.step(job, 4, async (say) => {
          say('npm install --ignore-scripts');
          await this.s.tools.install(dest, 'install');
        });
        job.root = canonicalRoot(dest);
        const note = this.s.onCopyReady?.(job.root, info);
        if (note) job.notes.push(note);
        job.status = 'done';
        job.finished = new Date().toISOString();
      } catch (e) { cancelled = true; this.fail(job, e, created ? dest : null); }
    })();
    return job;
  }

  get(id: string): ImportJob | null { return this.jobs.get(id) ?? null; }

  /** Installs a copy's packages that were put off until the owner allowed it (scripts never run). */
  installLater(dir: string, command: 'ci' | 'install'): Promise<void> { return this.s.tools.install(dir, command); }
}

function resolveDir(root: string, rel: string): string {
  return rel ? join(root, ...rel.split('/')) : root;
}
