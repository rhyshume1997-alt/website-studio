// Website Studio service. The only part of Studio that reads project files, writes them, or starts
// processes. Binds to 127.0.0.1 only. Every API call needs the per-start session token; writes also
// need the CSRF token. Host and Origin are checked; there are no CORS headers, so other websites
// in your browser cannot read responses or make authenticated calls.
import { screenshotFromDataUrl, ScreenshotRefused, MIME as SHOT_MIME } from '../core/screenshots.ts';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, statSync, rmSync, cpSync } from 'node:fs';
import { join, extname, resolve, relative, sep, basename } from 'node:path';
import { conceptSkipped } from '../core/concept-copy.ts';
import { fileURLToPath } from 'node:url';
import type { BuildInfo } from './build-info.ts';
import { canonicalRoot, isInside, resolveInside, defaultUserLibraryDir, pathsOverlap, validateLibraryDir, PathRefused } from '../core/paths.ts';
import { ProjectFiles, detectAstroProject } from '../core/project.ts';
import { indexAstro } from '../core/astro-source.ts';
import { inspect, planEdit, planEdits, tokenUsage, validObserved, EditRefused, type EditRequest } from '../core/styles.ts';
import { ChangeStore, StaleWrite, FileLocked, HistoryIncomplete, type Proposal } from '../core/changes.ts';
import { buildHandoff } from '../core/handoff.ts';
import { AdapterRegistry, PromptStore, GateRefused, SANDBOX_STATUS } from '../core/gates.ts';
import { Library, LibraryRefused } from '../core/library.ts';
import {
  PromptLibrary,
  PromptValidationError,
  PromptNotFoundError,
  PromptScopeError,
  PromptConflictError,
  RestoreConflictError,
  ApprovedRevisionImmutableError,
  RevisionTamperedError,
  FormatVersionError,
  type CreatePromptInput,
  type UpdatePromptInput,
  type PromptScope,
  type RestoreMode,
  type RestoreConflictPolicy,
} from '../core/prompt-library.ts';
import {
  extractProjectContext,
  fillPrompt,
  listContextManifests,
  recordContextManifest,
  validateProjectContextMeta,
  SecretValueRefusedError,
  ReviewRequiredError,
  type ProjectContextMeta,
  type SelectionContextInput,
} from '../core/prompt-vars.ts';
import { DevServer, commandFor } from './devserver.ts';
import { scanProject } from '../core/safety-scan.ts';
import { planInsert, type InsertPlan, type Position } from '../core/insert.ts';
import { planPieceInsert } from '../core/piece-insert.ts';
import { checkStudioPiece, scriptPreviewDocument, scriptPreviewCsp, PieceRefused, type StudioPieceContent } from '../core/studio-piece.ts';
import { InsertionStore, type InsertionProposal, type PackageTool } from '../core/insertions.ts';
import { lookupPackages, npmTool, type PackageInfo } from './packages.ts';
import { createTwoFilesPatch } from 'diff';
import { homedir } from 'node:os';
import { Importer, realImportTools, type ImportTools, type CopyInfo } from './importer.ts';
import { parseLink, SiteLinks } from '../core/site-link.ts';
import { LaunchCodes } from './launch.ts';

export interface StudioOptions {
  port: number; dataDir: string; uiDir: string; testAdapters?: boolean; launchCodes?: LaunchCodes; libraryDir?: string; repoRoot?: string;
  /** Which copy of Studio is running (folder, branch, commit), shown in the interface. */
  build?: BuildInfo;
  /** Agent access (D-033): a second session key for AI agents, written to agent-access.json in the data folder. Agents may only work on copies in the import folder. */
  agents?: boolean;
  /** Test seam: replaces npm for component insertions (lookups and installs). Production passes nothing. */
  packages?: { tool: PackageTool; lookup: typeof lookupPackages };
  /** Test seams for opening a site from a link: replacement tools, local sources, and where copies go. Production passes nothing. */
  imports?: { tools?: Partial<ImportTools>; allowLocalSources?: boolean; parent?: string };
}

interface ProjectRecord {
  id: string;
  name: string;
  root: string;
  framework: 'astro';
  astroVersion: string;
  configFile: string;
  astroBin: string;
  approvedCommand: string;
  approvedAt: string;
  /** Hash of the exact set of safety warnings the owner acknowledged at approval. */
  acknowledgedWarningsHash: string | null;
  /** Optional non-secret project context used when filling prompt variables. */
  context?: ProjectContextMeta;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join('[redacted]');
  return out.replace(/((?:token|key|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[redacted]');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function startStudio(opts: StudioOptions) {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  const agentToken = opts.agents ? randomBytes(32).toString('base64url') : null;
  const secrets = agentToken ? [token, csrf, agentToken] : [csrf, token];
  // Single-use code for opening the app window without putting the session key on a command line.
  const launchCodes = opts.launchCodes ?? new LaunchCodes();
  const launchCode = launchCodes.issue();
  mkdirSync(opts.dataDir, { recursive: true });
  const dataDir = canonicalRoot(opts.dataDir);
  process.env.WS_NETGUARD_LOG ??= join(dataDir, 'netguard.log');
  const projectsFile = join(dataDir, 'projects.json');
  const settingsFile = join(dataDir, 'settings.json');
  const securityLog = join(dataDir, 'security.jsonl');
  const prompts = new PromptStore(join(dataDir, 'prompts'));
  /** The owner's library (D-034): in Studio's data folder (git-ignored by default), outside every project. */
  const library = new Library(join(dataDir, 'library'));
  // Stage 3c (D-039): shader previews served from /piece-frame/<key>; in memory only, few and short-lived.
  const pieceFrames = new Map<string, { html: string; nonce: string; expires: number }>();
  const PIECE_FRAME_LIMIT = 200;
  const PIECE_FRAME_MS = 15 * 60_000;
  const studioRepoRoot = resolve(opts.repoRoot ?? fileURLToPath(new URL('../..', import.meta.url)));
  const defaultLibraryDir = defaultUserLibraryDir();
  const loadProjects = (): ProjectRecord[] => (existsSync(projectsFile) ? JSON.parse(readFileSync(projectsFile, 'utf8')).projects : []);
  const saveProjects = (list: ProjectRecord[]) => writeFileSync(projectsFile, JSON.stringify({ projects: list }, null, 2));
  const loadSettings = (): { libraryDir?: string } => {
    if (!existsSync(settingsFile)) return {};
    try { return JSON.parse(readFileSync(settingsFile, 'utf8')) as { libraryDir?: string }; } catch { return {}; }
  };
  const saveSettings = (s: { libraryDir?: string }) => writeFileSync(settingsFile, JSON.stringify(s, null, 2) + '\n');
  const resolveAndValidateLibraryDir = (candidate: string): string => {
    const dir = validateLibraryDir(candidate, {
      repoRoot: studioRepoRoot,
      projectRoots: loadProjects().map((p) => ({ name: p.name, root: p.root })),
    });
    // The prompt library (P2-1) and the design library (D-034) are separate stores: never the same folder.
    if (pathsOverlap(dir, join(dataDir, 'library'))) throw new PathRefused('The prompt library cannot share a folder with the design library in Studio\'s data folder');
    return dir;
  };
  const envLibraryDir = process.env.WS_LIBRARY_DIR && process.env.WS_LIBRARY_DIR.trim()
    ? process.env.WS_LIBRARY_DIR.trim()
    : undefined;
  const savedLibraryDir = loadSettings().libraryDir;
  const rawInitialLibDir = opts.libraryDir ?? envLibraryDir ?? savedLibraryDir ?? defaultLibraryDir;
  const initialLibDir = resolveAndValidateLibraryDir(rawInitialLibDir);
  let promptLibrary = new PromptLibrary(initialLibDir);
  const adapters = new AdapterRegistry(!!opts.testAdapters);
  const devServers = new Map<string, DevServer>();
  const changeStores = new Map<string, ChangeStore>();
  const insertionStores = new Map<string, InsertionStore>();
  const packageTool = opts.packages?.tool ?? npmTool;
  const packageLookup = opts.packages?.lookup ?? lookupPackages;
  /** Reviewed plans by proposal ID, kept with the proposal until it is applied or discarded. */
  const insertPlans = new Map<string, { plan: InsertPlan; packages: PackageInfo[] }>();
  let origins: string[] = [];
  const siteLinks = new SiteLinks(join(dataDir, 'site-links.json'));
  const importer = new Importer({
    parent: opts.imports?.parent ?? join(homedir(), 'StudioWork'),
    allowFileRepos: !!opts.imports?.allowLocalSources,
    allowLoopbackSites: !!opts.imports?.allowLocalSources,
    tools: { ...realImportTools, ...opts.imports?.tools },
    // Copies never go inside Studio's data or its own code (tests choose a folder under test-artifacts/).
    forbidden: opts.imports?.parent ? [dataDir] : [dataDir, resolve(opts.uiDir, '..', '..')],
    onCopyReady: (folder, info) => recordCopy(folder, info),
    // One decision per import: made here, kept on the copy's info and used again when the copy is recorded.
    mayInstall: (info) => { info.allowedBy = runsWithoutAsking(info); return info.allowedBy !== null || info.by === 'owner'; },
  });
  /** Agents (D-033) only work on copies Studio itself made from a link (recorded here when an import
   * finishes) inside the import folder, never on the owner's other projects or anything else placed there. */
  // Each copy records the folder's identity (device and file number), so a different folder later
  // put at the same path is not mistaken for it. `agents`: 'no' (owner's copy, owner-only), 'waiting'
  // (an agent's copy from a source not on the owner's list: agents may look but not run it) or 'yes'.
  // `allowedBy`: why agents may run it (its source is on the list, the owner allowed it, or Studio generated it).
  // `install`: packages not installed yet, because the owner had not allowed the copy when it was made.
  type CopyRecord = { path: string; id: string; by: 'owner' | 'agent'; kind: 'repo' | 'website'; source: string; made: string; agents: 'no' | 'waiting' | 'yes';
    allowedBy?: 'source' | 'owner' | 'rebuilt' | null; install?: { dir: string; command: 'ci' | 'install' } | null; installing?: boolean; installError?: string | null };
  const copiesFile = join(dataDir, 'import-copies.json');
  const loadCopies = (): CopyRecord[] => { try { return (JSON.parse(readFileSync(copiesFile, 'utf8')).copies ?? []).filter((c: unknown) => !!c && typeof (c as CopyRecord).path === 'string' && typeof (c as CopyRecord).id === 'string'); } catch { return []; } };
  const saveCopies = (list: CopyRecord[]) => writeFileSync(copiesFile, JSON.stringify({ copies: list }, null, 2));
  // A folder's identity: device, file number and creation time. The file number alone is not enough, because
  // Linux gives a new folder the number of one just deleted. Records made before the creation time was added
  // (two parts) are compared on device and file number.
  const folderId = (p: string): string => { try { const s = statSync(p, { bigint: true }); return s.isDirectory() ? `${s.dev}:${s.ino}:${s.birthtimeNs}` : ''; } catch { return ''; } };
  const sameFolder = (id: string | undefined, p: string): boolean => {
    const now = folderId(p);
    if (!id || !now) return false;
    return id.split(':').length === 2 ? now.split(':').slice(0, 2).join(':') === id : now === id;
  };
  // The owner's list of sources whose code agents may run without asking: "owner" or "owner/repo" on GitHub.
  const sourcesFile = join(dataDir, 'agent-sources.json');
  const loadSources = (): string[] => { try { return (JSON.parse(readFileSync(sourcesFile, 'utf8')).sources ?? []).filter((s: unknown) => typeof s === 'string'); } catch { return []; } };
  const onList = (label: string) => { const l = label.toLowerCase(); return loadSources().some((s) => (s.includes('/') ? l === s : l.split('/')[0] === s)); };
  /** Why an agent's copy may run without the owner being asked, or null. A rebuilt site is Studio's own
   * generated code (checked by rebuiltCodeProblems before it is written); a repository's only if its source is listed. */
  const runsWithoutAsking = (info: CopyInfo): 'rebuilt' | 'source' | null => (info.by !== 'agent' ? null : info.kind === 'website' ? (info.codeProblems?.length ? null : 'rebuilt') : onList(info.source) ? 'source' : null);
  function recordCopy(folder: string, info: CopyInfo): string | void {
    // The decision made before installing, so packages and permission agree. If its source was taken off the
    // list while the import ran, it waits after all (its packages are already installed, without scripts).
    let allowedBy = info.allowedBy !== undefined ? info.allowedBy : runsWithoutAsking(info);
    if (allowedBy === 'source' && !onList(info.source)) allowedBy = null;
    const agents: CopyRecord['agents'] = info.by === 'owner' ? 'no' : allowedBy ? 'yes' : 'waiting';
    const rec: CopyRecord = { path: folder, id: folderId(folder), by: info.by, kind: info.kind, source: info.source, made: new Date().toISOString(), agents, allowedBy, install: info.install ?? null };
    saveCopies([...loadCopies().filter((c) => c.path !== folder), rec]);
    security('service', 'copy-recorded', { folder, by: info.by, source: info.source, agents, packagesWaiting: !!info.install });
    if (agents === 'waiting') return `${info.source} is not on the owner's list of sources, so this copy waits for the owner. Its packages are installed, and its code can run, only once the owner allows it. Until then an agent can look at it but not approve or start it.`;
  }
  /** The real install folder for a copy, if the copy is still the folder Studio made (same identity, inside the
   * import folder) and the install folder, with links resolved, is inside it. Null otherwise. */
  function installDirOf(c: CopyRecord, dir: string): string | null {
    if (!sameFolder(c.id, c.path)) return null;
    let parent: string; let real: string; let copy: string;
    try { parent = canonicalRoot(importer.parent); copy = canonicalRoot(c.path); real = canonicalRoot(dir); } catch { return null; }
    if (copy !== c.path || !isInside(parent, copy)) return null;
    return real === copy || isInside(copy, real) ? real : null;
  }
  /** Stops the dev servers of every project inside a copy (when agents lose the right to run it). */
  async function stopCopy(path: string): Promise<string[]> {
    const stopped: string[] = [];
    for (const p of loadProjects()) {
      const d = devServers.get(p.id);
      if (d && d.status !== 'stopped' && (p.root === path || isInside(path, p.root))) { await d.stop(); stopped.push(p.id); }
    }
    return stopped;
  }
  /** The copy an agent may use that contains this folder, or null (D-033). */
  const agentCopy = (root: string): CopyRecord | null => {
    let parent: string;
    try { parent = canonicalRoot(importer.parent); } catch { return null; }
    if (root === parent || !isInside(parent, root)) return null;
    return loadCopies().find((c) => c.agents !== 'no' && isInside(parent, c.path) && (root === c.path || isInside(c.path, root)) && sameFolder(c.id, c.path)) ?? null;
  };
  const inAgentScope = (root: string): boolean => !!agentCopy(root);
  const agentScopeError = () => new HttpError(403, 'agent_scope', `Agents can only work on copies they made from a link in ${importer.parent}, or copies the owner shared. Open the site from a link first.`);
  const needsOwner = (path: string, why: string) => { security('agent', 'agent-needs-owner', { path }); return new HttpError(403, 'agent_needs_owner', why); };
  const WAITING = 'This copy came from a source that is not on the owner\'s list, so its code cannot run until the owner allows it (Agents, in the owner\'s Studio). Ask the owner.';
  /** Deny by default: the only routes an agent key may use (D-033). Anything else is refused with 403 agent_not_allowed. */
  const ID = '[A-Za-z0-9_-]{1,64}';
  const AGENT_ROUTES: [string, RegExp][] = [
    ['GET', /^\/api\/session$/], ['GET', /^\/api\/projects$/], ['POST', /^\/api\/projects\/(inspect|approve)$/],
    ['GET', /^\/api\/imports\/settings$/], ['POST', /^\/api\/imports\/(resolve|start)$/],
    ['GET', new RegExp(`^/api/imports/${ID}$`)], ['POST', new RegExp(`^/api/imports/${ID}/choose$`)],
    ['GET', new RegExp(`^/api/projects/${ID}/(pages|safety|dev|dev/logs|blocked-requests|changes|insertions)$`)],
    ['POST', new RegExp(`^/api/projects/${ID}/(dev/start|dev/stop|dev/sync|inspect|token-usage|propose|impact|proposals/${ID}/(apply|discard)|changes/${ID}/(verification|revert)|insertions/${ID}/(apply|discard|revert))$`)],
    ['POST', /^\/api\/security-event$/], ['POST', /^\/api\/stop$/],
    // Library (D-034): agents read the owner's requests and answer them with original pieces. Nothing else.
    ['GET', /^\/api\/library\/requests$/], ['GET', new RegExp(`^/api/library/requests/${ID}$`)], ['GET', new RegExp(`^/api/library/requests/${ID}/screenshots/\\d{1,2}$`)], ['POST', new RegExp(`^/api/library/requests/${ID}/fulfil$`)],
  ];
  const agentMay = (method: string, path: string) => AGENT_ROUTES.some(([m, re]) => m === method && re.test(path));
  const linkOpts = { allowFileRepos: !!opts.imports?.allowLocalSources, allowLoopbackSites: !!opts.imports?.allowLocalSources };
  const readLink = (v: unknown) => { try { return parseLink(str(v, 'link', 2000), linkOpts); } catch (e) { throw new HttpError(400, 'bad_link', (e as Error).message); } };

  const project = (id: string): ProjectRecord => {
    const p = loadProjects().find((x) => x.id === id);
    if (!p) throw new HttpError(404, 'unknown_project', 'Unknown or unapproved project');
    // Re-check the approved root still resolves to the same real path (no swapped symlink).
    let real: string;
    try { real = canonicalRoot(p.root); } catch { throw new HttpError(409, 'root_missing', 'The approved project folder no longer exists'); }
    if (real !== p.root) throw new HttpError(409, 'root_changed', 'The approved project folder now resolves somewhere else; re-approve it');
    return p;
  };
  const changesFor = (id: string) => {
    let s = changeStores.get(id);
    if (!s) { s = new ChangeStore(join(dataDir, 'projects', id, 'changes.jsonl')); changeStores.set(id, s); }
    return s;
  };
  const insertionsFor = (id: string) => {
    let s = insertionStores.get(id);
    if (!s) { s = new InsertionStore(join(dataDir, 'projects', id, 'insertions')); insertionStores.set(id, s); }
    return s;
  };
  const devFor = (id: string) => {
    let d = devServers.get(id);
    if (!d) { d = new DevServer(join(dataDir, 'netguard.log')); devServers.set(id, d); }
    return d;
  };

  const security = (source: string, event: string, detail: unknown) => {
    const line = redact(JSON.stringify({ time: new Date().toISOString(), source, event, detail }), secrets);
    appendFileSync(securityLog, line + '\n');
  };
  // An install the owner allowed but Studio stopped during is not finished: the copy keeps waiting, with
  // its packages still to install, so the owner can allow it again.
  {
    const list = loadCopies();
    const interrupted = list.filter((c) => c.installing);
    for (const c of interrupted) {
      c.installing = false;
      c.installError = 'Studio stopped while its packages were being installed. Allow it again to finish.';
      security('service', 'agent-copy-install-interrupted', { path: c.path });
    }
    if (interrupted.length) saveCopies(list);
  }

  const publicProposal = (p: Proposal) => ({ id: p.id, file: p.file, diff: p.diff, linesAdded: p.linesAdded, linesRemoved: p.linesRemoved, summaries: p.summaries, kind: p.kind, revertOf: p.revertOf, baseHash: p.baseHash, newHash: p.newHash, impacts: p.impacts });

  async function readJson(req: IncomingMessage, maxBytes = 1_000_000): Promise<Record<string, unknown>> {
    const type = req.headers['content-type'] ?? '';
    if (!type.startsWith('application/json')) throw new HttpError(415, 'json_required', 'Content-Type must be application/json');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > maxBytes) throw new HttpError(413, 'too_large', `Request body over ${Math.round(maxBytes / 1_000_000)} MB`);
      chunks.push(c as Buffer);
    }
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      return v;
    } catch { throw new HttpError(400, 'bad_json', 'Body must be a JSON object'); }
  }

  const str = (v: unknown, name: string, max = 2000): string => {
    if (typeof v !== 'string' || v.length > max) throw new HttpError(400, 'bad_input', `${name} must be text`);
    return v;
  };

  /** Resolves and verifies an optional active project ID from query or body (enforces approved projects only). */
  const activeProjectId = (raw: unknown): string | null => {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') throw new HttpError(400, 'bad_input', 'projectId must be text');
    return project(raw).id;
  };

  function sourceExcerpt(files: ProjectFiles, rel: string, line: number) {
    const lines = files.read(rel).content.split(/\r?\n/);
    const start = Math.max(1, line - 3);
    return { file: rel, startLine: start, lines: lines.slice(start - 1, Math.min(lines.length, line + 4)) };
  }

  async function screenshot(url: string, viewport: { width: number; height: number }): Promise<{ path: string | null; note: string }> {
    try {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport });
        await page.goto(url, { waitUntil: 'networkidle', timeout: 20_000 });
        mkdirSync(join(dataDir, 'screenshots'), { recursive: true });
        const name = `${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
        const abs = join(dataDir, 'screenshots', name);
        await page.screenshot({ path: abs });
        return { path: relative(resolve(dataDir, '..'), abs).split(sep).join('/'), note: 'captured' };
      } finally { await browser.close(); }
    } catch (e) {
      return { path: null, note: `browser not available: ${(e as Error).message.split('\n')[0].slice(0, 160)}` };
    }
  }

  type Handler = (ctx: { req: IncomingMessage; body: Record<string, unknown>; params: string[]; url: URL; who: 'owner' | 'agent' }) => Promise<unknown> | unknown;
  const routes: { method: string; re: RegExp; handler: Handler }[] = [];
  const route = (method: string, path: string, handler: Handler) => routes.push({ method, re: new RegExp(`^${path.replace(/:\w+/g, '([A-Za-z0-9_-]{1,64})')}$`), handler });

  route('GET', '/api/session', ({ who }) => ({ csrf, version: '0.1.0', node: process.version, platform: process.platform, sandbox: SANDBOX_STATUS, role: who, workFolder: who === 'agent' ? importer.parent : null, agents: !!agentToken, libraryDir: promptLibrary.root, build: who === 'owner' ? (opts.build ?? null) : null }));

  route('GET', '/api/projects', ({ who }) => ({ projects: loadProjects().filter((p) => who === 'owner' || inAgentScope(p.root)).map(({ astroBin: _b, ...p }) => p) }));

  const thumbnailFile = (id: string) => join(dataDir, 'thumbnails', `${id}.png`);
  route('GET', '/api/projects/:id/thumbnail', ({ params }) => {
    const p = project(params[0]);
    const file = thumbnailFile(p.id);
    if (!existsSync(file)) return { dataUrl: null };
    return { dataUrl: `data:image/png;base64,${readFileSync(file).toString('base64')}` };
  });
  route('POST', '/api/projects/:id/thumbnail', async ({ params }) => {
    const p = project(params[0]);
    const d = devServers.get(p.id);
    if (!d || d.status !== 'running') throw new HttpError(409, 'preview_needed', 'Open the site first, then save a thumbnail.');
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(`${d.origin}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      mkdirSync(join(dataDir, 'thumbnails'), { recursive: true });
      await page.screenshot({ path: thumbnailFile(p.id), type: 'png' });
    } catch (e) {
      throw new HttpError(409, 'thumbnail', `Could not save a thumbnail: ${(e as Error).message.split('\n')[0].slice(0, 180)}`);
    } finally { await browser.close(); }
    return { ok: true };
  });
  route('POST', '/api/projects/:id/concept', ({ params }) => {
    const p = project(params[0]);
    const parent = join(importer.parent, 'concepts');
    mkdirSync(parent, { recursive: true });
    const slug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'site';
    const dest = join(parent, `${slug}-${randomBytes(3).toString('hex')}`);
    if (pathsOverlap(p.root, dest) || pathsOverlap(dataDir, dest)) throw new HttpError(400, 'bad_path', 'That concept would overlap the original project or Studio\'s data.');
    cpSync(p.root, dest, { recursive: true, filter: (src) => src === p.root || !conceptSkipped(basename(src)) });
    return { path: dest, note: 'Separate copy in StudioWork. Installed packages were not copied. The original project was not changed.' };
  });

  route('POST', '/api/projects/inspect', ({ body }) => {
    let root: string;
    try { root = canonicalRoot(str(body.path, 'path', 1000)); } catch (e) { throw new HttpError(400, 'bad_path', (e as Error).message); }
    const det = detectAstroProject(root);
    if (!det.ok) return { ok: false, root, reason: det.reason };
    const cmd = commandFor(root, det.astroBin, '<Studio wrapper config, outside your repo>', null);
    return { ok: true, root, name: root.split(sep).pop(), astroVersion: det.astroVersion, configFile: det.configFile, proposedCommand: cmd.display, safety: scanProject(root),
      notes: ['Runs only on 127.0.0.1.', 'Environment is built from scratch: no secrets, no proxy settings, Astro telemetry and update checks off.', 'Network guard blocks non-local connections from the dev server.', 'Nothing Studio-related is written into the project.'] };
  });

  route('POST', '/api/projects/approve', ({ body }) => {
    const rawPath = str(body.path, 'path', 1000);
    const logicalPath = resolve(rawPath);
    let root: string;
    try { root = canonicalRoot(rawPath); } catch (e) { throw new HttpError(400, 'bad_path', (e as Error).message); }
    const det = detectAstroProject(root);
    if (!det.ok) throw new HttpError(400, 'not_supported', det.reason);
    const cmd = commandFor(root, det.astroBin, '<Studio wrapper config, outside your repo>', null);
    if (body.command !== cmd.display) throw new HttpError(400, 'command_mismatch', 'Approve the exact command shown by inspect');
    const safety = scanProject(root);
    if (safety.blocking) throw new HttpError(400, 'unsafe_project', `Not approved: the safety check found ${safety.blocking} problem(s) that must be removed from the copy first: ${safety.findings.filter((f) => f.severity === 'block').map((f) => `${f.file}${f.line ? ':' + f.line : ''} (${f.detail})`).join('; ')}`);
    if (safety.warnings && body.acknowledgedWarnings !== safety.warningsHash) throw new HttpError(400, 'warnings_not_acknowledged', `The safety check found ${safety.warnings} warning(s). Review them and acknowledge this exact list to approve.`);
    if (pathsOverlap(dataDir, root) || pathsOverlap(dataDir, logicalPath)) throw new HttpError(400, 'bad_path', 'Cannot approve a folder that contains, or is inside, Studio\'s data folder');
    if (pathsOverlap(promptLibrary.root, root) || pathsOverlap(promptLibrary.root, logicalPath)) throw new HttpError(400, 'bad_path', 'Cannot approve a folder that overlaps Studio\'s library folder');
    const id = createHash('sha256').update(root).digest('hex').slice(0, 12);
    const all = loadProjects();
    const prev = all.find((p) => p.id === id);
    const list = all.filter((p) => p.id !== id);
    const rec: ProjectRecord = { id, name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : root.split(sep).pop()!, root, framework: 'astro', astroVersion: det.astroVersion, configFile: det.configFile, astroBin: det.astroBin, approvedCommand: cmd.display, approvedAt: new Date().toISOString(), acknowledgedWarningsHash: safety.warnings ? safety.warningsHash : null, ...(prev?.context ? { context: prev.context } : {}) };
    list.push(rec);
    saveProjects(list);
    const { astroBin: _b, ...pub } = rec;
    return { project: pub };
  });

  // Opening a site from a link (D-032): a GitHub repository, or a live website (its repository, or rebuilt).
  route('GET', '/api/imports/settings', () => ({ parent: importer.parent }));
  route('POST', '/api/imports/resolve', ({ body }) => {
    const src = readLink(body.link);
    if (src.kind === 'repo') return { source: { kind: 'repo', label: src.label, branch: src.branch, subdir: src.subdir } };
    return { source: { kind: 'website', url: src.url, host: src.host }, linkedRepo: siteLinks.get(src.host) };
  });
  route('POST', '/api/imports/link', ({ body }) => {
    const site = readLink(body.site);
    if (site.kind !== 'website') throw new HttpError(400, 'bad_link', 'The first link must be a website address');
    if (body.repo === null) { siteLinks.set(site.host, null); return { host: site.host, linkedRepo: null }; }
    const repo = readLink(body.repo);
    if (repo.kind !== 'repo') throw new HttpError(400, 'bad_link', 'Use a GitHub repository link, like https://github.com/you/your-site');
    siteLinks.set(site.host, str(body.repo, 'repo', 2000).trim());
    security('service', 'site-linked', { host: site.host, repo: repo.label });
    return { host: site.host, linkedRepo: str(body.repo, 'repo', 2000).trim() };
  });
  route('POST', '/api/imports/start', ({ body, who }) => {
    const src = readLink(body.link);
    const mode = body.mode === 'rebuild' ? 'rebuild' : 'repo';
    try {
      if (mode === 'rebuild') {
        if (src.kind !== 'website') throw new HttpError(400, 'bad_link', 'Only a website address can be rebuilt');
        if (body.confirmOwnership !== true) throw new HttpError(400, 'not_confirmed', "Confirm you own this site, or have the owner's permission to copy it");
        const maxPages = Number(body.maxPages ?? 10);
        if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 30) throw new HttpError(400, 'bad_input', 'Pages must be a whole number from 1 to 30');
        const job = importer.startWebsite(src, maxPages, who);
        security('service', 'import-started', { kind: 'website', host: src.host, maxPages, folder: job.folder, by: who });
        return { job };
      }
      let repo = src;
      if (src.kind === 'website') {
        const linked = siteLinks.get(src.host);
        if (!linked) throw new HttpError(400, 'no_repo', `Studio doesn't know which repository ${src.host} is built from yet`);
        repo = readLink(linked);
      }
      if (repo.kind !== 'repo') throw new HttpError(400, 'bad_link', 'Not a repository link');
      const job = importer.startRepo(repo, { by: who });
      security('service', 'import-started', { kind: 'repo', repo: repo.label, branch: repo.branch, folder: job.folder, by: who });
      return { job };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, 'import_refused', (e as Error).message);
    }
  });
  // Agents only see and finish their own imports.
  const jobFor = (id: string, who: 'owner' | 'agent') => {
    const job = importer.get(id);
    if (!job || (who === 'agent' && job.by !== 'agent')) throw new HttpError(404, 'unknown_import', 'Unknown import');
    return job;
  };
  route('GET', '/api/imports/:id', ({ params, who }) => ({ job: jobFor(params[0], who) }));
  route('POST', '/api/imports/:id/choose', ({ params, body, who }) => {
    jobFor(params[0], who);
    try { return { job: importer.choose(params[0], str(body.app, 'app', 500)) }; } catch (e) { throw new HttpError(400, 'bad_choice', (e as Error).message); }
  });

  route('GET', '/api/projects/:id/pages', ({ params }) => ({ pages: new ProjectFiles(project(params[0]).root).listPages() }));

  const devState = (id: string) => {
    const d = devServers.get(id);
    return d ? { status: d.status, previewOrigin: d.status === 'running' ? d.origin : null, nonce: d.status === 'running' ? d.nonce : null, command: d.command?.display ?? null, exitCode: d.exitCode } : { status: 'stopped', previewOrigin: null, nonce: null, command: null, exitCode: null };
  };

  route('GET', '/api/projects/:id/safety', ({ params }) => scanProject(project(params[0]).root));

  route('POST', '/api/projects/:id/dev/start', async ({ params }) => {
    const p = project(params[0]);
    const d = devFor(p.id);
    if (d.status === 'running') return devState(p.id);
    // Re-check the copy before anything runs: files may have been added since approval.
    const safety = scanProject(p.root);
    if (safety.blocking) {
      security('service', 'start-refused-unsafe', { project: p.id, blocking: safety.blocking });
      throw new HttpError(409, 'unsafe_project', `Not started: the safety check found ${safety.blocking} problem(s): ${safety.findings.filter((f) => f.severity === 'block').map((f) => `${f.file}${f.line ? ':' + f.line : ''} (${f.detail})`).join('; ')}`);
    }
    if ((safety.warnings ? safety.warningsHash : null) !== (p.acknowledgedWarningsHash ?? null)) {
      throw new HttpError(409, 'safety_changed', 'Not started: the safety warnings changed since you approved this project. Use Add project on the same folder to review and approve them again.');
    }
    await d.start({ root: p.root, astroBin: p.astroBin, configFile: p.configFile, runDir: join(dataDir, 'run', p.id), studioOrigin: origins[0] });
    return devState(p.id);
  });
  route('POST', '/api/projects/:id/dev/stop', async ({ params }) => { await devFor(project(params[0]).id).stop(); return devState(params[0]); });
  route('GET', '/api/projects/:id/dev', ({ params }) => devState(project(params[0]).id));
  // Drops the dev server's cached modules for files Studio just saved, when the preview is shown to
  // lack a change that is on disk (D-028). Writes nothing; paths must be inside the approved root.
  route('POST', '/api/projects/:id/dev/sync', async ({ params, body }) => {
    const p = project(params[0]);
    const d = devServers.get(p.id);
    if (!d || d.status !== 'running') throw new HttpError(409, 'not_running', 'The dev server is not running');
    if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > 20) throw new HttpError(400, 'bad_input', 'files must be a list of 1 to 20 project files');
    const out: { file: string; invalidated: number }[] = [];
    const files = body.files.map((f) => {
      const rel = str(f, 'file', 500);
      try { resolveInside(p.root, rel); } catch (e) { throw new HttpError(400, 'bad_path', (e as Error).message); }
      return rel;
    });
    // Recovery when the preview still lacks a saved change (D-028): the same settle step that runs
    // after every save (wait, let running requests finish, drop cached stylesheets). Writes nothing.
    await d.settle(files, 0);
    return { synced: files.length };
  });
  route('GET', '/api/projects/:id/dev/logs', ({ params, url }) => {
    const d = devServers.get(project(params[0]).id);
    const after = Number(url.searchParams.get('after') ?? 0) || 0;
    const logs = d ? d.logs : [];
    return { total: logs.length, logs: logs.slice(after).map((l) => ({ ...l, text: redact(l.text, secrets) })) };
  });

  // Outside requests the preview's browser refused, as reported by the browser itself.
  route('GET', '/api/projects/:id/blocked-requests', ({ params }) => {
    const d = devServers.get(project(params[0]).id);
    const lines = d?.reportFile && existsSync(d.reportFile) ? readFileSync(d.reportFile, 'utf8').split('\n').filter(Boolean).slice(-500) : [];
    return { blocked: lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) };
  });

  route('POST', '/api/projects/:id/inspect', ({ params, body }) => {
    const p = project(params[0]);
    const files = new ProjectFiles(p.root);
    // observed: the rules the preview browser matched for the selected copy (optional; validated).
    const insp = inspect(files, str(body.id, 'id', 600), validObserved(body.observed));
    return { inspection: insp, excerpt: sourceExcerpt(files, insp.file, insp.line) };
  });

  route('POST', '/api/projects/:id/token-usage', ({ params, body }) => tokenUsage(new ProjectFiles(project(params[0]).root), str(body.token, 'token', 80)));

  route('POST', '/api/projects/:id/propose', ({ params, body }) => {
    const p = project(params[0]);
    if (!Array.isArray(body.edits) || body.edits.length === 0 || body.edits.length > 20) throw new HttpError(400, 'bad_input', 'edits must be a list of 1 to 20 edits');
    const files = new ProjectFiles(p.root);
    // Planned together: declarations added to the same rule in one batch become one rule.
    const ops = planEdits(files, body.edits as EditRequest[]);
    return { proposals: changesFor(p.id).propose(p.id, files, ops).map(publicProposal) };
  });

  // Impact of one edit, before anything is proposed. Refuses (409) when the source is ambiguous.
  route('POST', '/api/projects/:id/impact', ({ params, body }) => {
    // 'impact' mode: no browser confirmation yet. The target says exactly which declaration the
    // edit would change, so the UI can ask the browser to confirm it before the edit is kept.
    const op = planEdit(new ProjectFiles(project(params[0]).root), body.edit as EditRequest, 'impact');
    return { file: op.file, summary: op.summary, impact: op.impact, target: op.target ?? null };
  });

  route('POST', '/api/projects/:id/proposals/:pid/apply', async ({ params }) => {
    const p = project(params[0]);
    const since = Date.now();
    const files = new ProjectFiles(p.root);
    const entry = await changesFor(p.id).apply(params[1], p.id, files);
    // Let the dev server finish with the saved file before the UI reloads the preview to check it.
    await devServers.get(p.id)?.settle([entry.file], since);
    // What the preview must show before the result can be checked (D-028): the saved CSS
    // declarations, and for .astro files the content hash carried by every element's data-ws-id.
    let hash8: string | null = null;
    try { if (entry.file.endsWith('.astro')) hash8 = indexAstro(files.read(entry.file).content).hash8; } catch { hash8 = null; }
    return { change: entry, readiness: { file: entry.file, hash8, css: entry.cssOps ?? [] } };
  });
  route('POST', '/api/projects/:id/proposals/:pid/discard', ({ params }) => ({ discarded: changesFor(project(params[0]).id).discard(params[1]) }));
  route('GET', '/api/projects/:id/changes', ({ params }) => { const p = project(params[0]); return { changes: changesFor(p.id).history(p.id, new ProjectFiles(p.root)) }; });
  route('POST', '/api/projects/:id/changes/:cid/verification', ({ params, body }) => ({
    verification: changesFor(project(params[0]).id).recordVerification(params[0], params[1], body.ok === true, typeof body.detail === 'string' ? body.detail : '', typeof body.outcome === 'string' ? body.outcome as 'verified' | 'mismatch' | 'not-ready' : undefined),
  }));
  route('POST', '/api/projects/:id/changes/:cid/revert', ({ params }) => {
    const p = project(params[0]);
    return { proposal: publicProposal(changesFor(p.id).proposeRevert(p.id, new ProjectFiles(p.root), params[1])) };
  });

  // ------------------------------------------------------------------ component insertion (C3)
  const publicInsertion = (p: InsertionProposal, files: ProjectFiles) => {
    const page = p.steps.find((st) => st.rel === p.page)!;
    const before = files.read(p.page).content;
    const extra = insertPlans.get(p.id);
    return {
      id: p.id, kind: p.kind, revertOf: p.revertOf, summary: p.summary, componentName: p.componentName, usageId: p.usageId, page: p.page,
      pageDiff: createTwoFilesPatch(`a/${p.page}`, `b/${p.page}`, before, page.after ?? '', '', '', { context: 3 }),
      files: p.steps.filter((st) => st.rel !== p.page).map((st) => ({ rel: st.rel, role: st.role, action: st.after === null ? 'delete' : 'create', content: st.after })),
      unchangedFiles: extra ? extra.plan.files.filter((f) => f.exists).map((f) => f.rel) : [],
      packages: extra ? extra.packages : p.restorePackages ? p.packages.map((x) => ({ ...x, reason: 'restored to before the insertion', warning: null })) : [],
      packageAction: p.kind === 'insert' ? (p.packages.length ? 'install' : 'none') : (p.restorePackages ? 'remove' : 'none'),
      existingPackages: extra?.plan.existingPackages ?? [],
      importLine: extra?.plan.importLine ?? null, usage: extra?.plan.usage ?? null,
      hydration: extra?.plan.hydration ?? null, findings: extra?.plan.findings ?? [], notes: extra?.plan.notes ?? [],
      rightsToConfirm: p.rightsToConfirm,
    };
  };

  route('POST', '/api/projects/:id/insert/plan', async ({ params, body }) => {
    const p = project(params[0]);
    const files = new ProjectFiles(p.root);
    const d = devServers.get(p.id);
    if (!d || d.status !== 'running') throw new HttpError(409, 'preview_needed', 'Start the preview first: Studio checks new code with the site\'s own dev server');
    const plan = planInsert(files, {
      code: str(body.code, 'code', 200_000), source: body.source === undefined ? undefined : str(body.source, 'source', 300), licence: body.licence === undefined ? undefined : str(body.licence, 'licence', 300),
      targetId: str(body.targetId, 'targetId', 600), position: str(body.position, 'position', 10) as Position, text: body.text === undefined ? undefined : str(body.text, 'text', 300),
    });
    const toCheck = plan.files.filter((f) => !f.exists).map((f) => ({ name: f.rel.split('/').pop()!, code: f.content }));
    let checks;
    try { checks = await d.checkCode(toCheck); } catch (e) { throw new EditRefused(`Studio could not check the code, so it was not proposed: ${(e as Error).message.slice(0, 300)}`); }
    const bad = checks.filter((c) => !c.ok);
    if (bad.length) throw new EditRefused(`The pasted code has a syntax error, so nothing was proposed. ${bad.map((b) => `${b.name}: ${b.error}`).join(' ')}`.slice(0, 1200));
    let packages: PackageInfo[] = [];
    if (plan.packages.length) {
      try { packages = await packageLookup(p.root, plan.packages); } catch (e) { throw new EditRefused(`Studio could not look up the packages, so nothing was proposed: ${(e as Error).message.slice(0, 400)}`); }
    }
    const proposal = insertionsFor(p.id).proposeInsert(p.id, files, plan, packages.map(({ name, version, licence }) => ({ name, version, licence })));
    insertPlans.set(proposal.id, { plan, packages });
    security('service', 'insert-planned', { project: p.id, component: plan.componentName, files: proposal.steps.map((st) => st.rel), packages: packages.map((x) => `${x.name}@${x.version}`) });
    return { insertion: publicInsertion(proposal, files) };
  });

  // A Studio piece from the library as an Astro component (Stage 3b, D-037): owner only (not in AGENT_ROUTES).
  route('POST', '/api/projects/:id/insert/piece', ({ params, body }) => {
    const p = project(params[0]);
    const files = new ProjectFiles(p.root);
    const d = devServers.get(p.id);
    if (!d || d.status !== 'running') throw new HttpError(409, 'preview_needed', 'Start the preview first: Studio checks the new component in it after it is added');
    const piece = library.piece(str(body.pieceId, 'pieceId', 40));
    if (piece.kind !== 'piece') throw new EditRefused('Only Studio pieces can be added this way');
    if (piece.retired) throw new EditRefused('This piece was removed from the library');
    const version = typeof body.version === 'number' ? body.version : Number.NaN;
    if (!piece.versions.some((v) => v.n === version)) throw new EditRefused('Unknown version');
    let values: Record<string, unknown> = {};
    let variant: string | null = null;
    if (body.variantId !== undefined && body.variantId !== null) {
      const v = piece.variants.find((x) => x.id === body.variantId && x.version === version);
      if (!v) throw new EditRefused('Unknown variant for this version');
      values = { ...v.values }; variant = v.name;
    }
    if (body.values !== undefined) {
      if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) throw new HttpError(400, 'bad_input', 'values must be an object');
      values = { ...values, ...(body.values as Record<string, unknown>) };
    }
    const plan = planPieceInsert(files, {
      name: piece.name, version, variant, licence: piece.licence, content: library.version(piece.id, version) as StudioPieceContent, values,
      targetId: str(body.targetId, 'targetId', 600), position: str(body.position, 'position', 10) as Position,
    });
    const proposal = insertionsFor(p.id).proposeInsert(p.id, files, plan, []);
    insertPlans.set(proposal.id, { plan, packages: [] });
    security('service', 'insert-planned', { project: p.id, component: plan.componentName, files: proposal.steps.map((st) => st.rel), packages: [], piece: piece.id, version, variant });
    return { insertion: publicInsertion(proposal, files) };
  });

  route('POST', '/api/projects/:id/insertions/:pid/apply', async ({ params, body, who }) => {
    const p = project(params[0]);
    const store = insertionsFor(p.id);
    const prop = store.get(params[1]);
    if (!prop || prop.projectId !== p.id) throw new EditRefused('Unknown or expired proposal');
    if (body.approveFiles !== true) throw new HttpError(400, 'approval_needed', 'Approve the files first');
    const touchesPackages = prop.kind === 'insert' ? prop.packages.length > 0 : prop.restorePackages;
    if (touchesPackages && body.approvePackages !== true) throw new HttpError(400, 'approval_needed', 'Approve the package changes separately first');
    // Stage 4 (D-040): an unknown licence or a paid-looking source needs the owner's word that they may use it.
    if (prop.kind === 'insert' && prop.rightsToConfirm.length && body.confirmRights !== true) throw new HttpError(400, 'rights_needed', 'Confirm you have the right to use this code on the site first');
    // A new component or package is new code that runs on this computer: only the owner approves it (D-033).
    if (who === 'agent' && (prop.kind === 'insert' || touchesPackages)) throw needsOwner(`/api/projects/${p.id}/insertions/${prop.id}/apply`, 'Adding a component or packages runs new code on this computer, so only the owner can approve it. Ask the owner to add it.');
    const since = Date.now();
    const entry = await store.apply(prop.id, p.id, new ProjectFiles(p.root), touchesPackages ? packageTool : null);
    insertPlans.delete(prop.id);
    security('service', prop.kind === 'insert' ? 'insert-applied' : 'insert-reverted', { project: p.id, entry: entry.id, files: entry.files.map((f) => f.rel), ...(prop.rightsToConfirm.length ? { rightsConfirmedByOwner: true } : {}) });
    await devServers.get(p.id)?.settle([entry.page], since);
    return { insertion: entry };
  });
  route('POST', '/api/projects/:id/insertions/:pid/discard', ({ params }) => { insertPlans.delete(params[1]); return { discarded: insertionsFor(project(params[0]).id).discard(params[1]) }; });
  route('GET', '/api/projects/:id/insertions', ({ params }) => { const p = project(params[0]); return { insertions: insertionsFor(p.id).history(p.id, new ProjectFiles(p.root)).map(({ pageHunks: _h, ...e }) => e) }; });
  route('POST', '/api/projects/:id/insertions/:iid/revert', ({ params }) => {
    const p = project(params[0]);
    const files = new ProjectFiles(p.root);
    return { insertion: publicInsertion(insertionsFor(p.id).proposeRevert(p.id, files, params[1]), files) };
  });

  route('POST', '/api/projects/:id/handoff', async ({ params, body }) => {
    const p = project(params[0]);
    const files = new ProjectFiles(p.root);
    const routePath = str(body.route ?? '/', 'route', 300);
    if (!routePath.startsWith('/') || routePath.startsWith('//')) throw new HttpError(400, 'bad_input', 'route must start with /');
    const vp = body.viewport as { width?: unknown; height?: unknown } | undefined;
    const viewport = { width: Math.min(4000, Math.max(200, Number(vp?.width) || 1440)), height: Math.min(4000, Math.max(200, Number(vp?.height) || 900)) };
    let inspection = null;
    let excerpt = null;
    if (typeof body.id === 'string') {
      try { inspection = inspect(files, body.id); excerpt = sourceExcerpt(files, inspection.file, inspection.line); } catch { inspection = null; }
    }
    const dom = body.dom && typeof body.dom === 'object' ? body.dom as { tag?: unknown; text?: unknown; count?: unknown; outerHTML?: unknown } : null;
    const domSummary = dom ? { tag: String(dom.tag ?? '').slice(0, 40), text: String(dom.text ?? '').slice(0, 500), count: Number(dom.count) || 1, outerHTML: typeof dom.outerHTML === 'string' ? dom.outerHTML.slice(0, 1500) : undefined } : null;
    const d = devServers.get(p.id);
    const shot = body.screenshot === true && d?.status === 'running' ? await screenshot(d.origin + routePath, viewport) : { path: null, note: body.screenshot ? 'dev server not running' : 'not requested' };
    const markdown = buildHandoff({ projectName: p.name, framework: `Astro ${p.astroVersion}`, route: routePath, viewport, request: str(body.request ?? '', 'request', 5000), screenshot: shot, inspection, domSummary, sourceExcerpt: excerpt });
    return { markdown, screenshot: shot };
  });

  route('POST', '/api/security-event', ({ body, who }) => {
    // Events an agent's page sends are marked as such, so they can't pass for Studio's own.
    security(who === 'agent' ? 'agent-ui' : 'ui', str(body.event, 'event', 100), typeof body.detail === 'string' ? body.detail.slice(0, 1000) : null);
    return { logged: true };
  });
  route('GET', '/api/security-log', () => ({ entries: existsSync(securityLog) ? readFileSync(securityLog, 'utf8').split('\n').filter(Boolean).slice(-200).map((l) => JSON.parse(l)) : [] }));

  route('GET', '/api/adapters', () => ({ adapters: adapters.adapters }));
  route('POST', '/api/adapters/:aid/enable', ({ params, body }) => ({ adapter: adapters.enable(params[0], body.confirmation as { acceptedPrice?: unknown } | undefined) }));

  route('GET', '/api/prompt-library/info', ({ url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    return { ...promptLibrary.getInfo(pid), defaultLibraryDir };
  });

  route('POST', '/api/prompt-library/location', ({ body }) => {
    const rawPath = str(body.path, 'path', 1000).trim();
    if (!rawPath || rawPath.includes('\0')) throw new HttpError(400, 'bad_path', 'Library folder path is required');
    const validated = resolveAndValidateLibraryDir(rawPath);
    const nextLib = new PromptLibrary(validated);
    promptLibrary = nextLib;
    saveSettings({ ...loadSettings(), libraryDir: promptLibrary.root });
    const pid = activeProjectId(body.projectId);
    return { ...promptLibrary.getInfo(pid), defaultLibraryDir };
  });

  route('POST', '/api/prompt-library/backup', () => ({ backup: promptLibrary.createBackup() }));

  route('POST', '/api/prompt-library/restore', async ({ body }) => {
    const mode = typeof body.mode === 'string' ? body.mode as RestoreMode : undefined;
    const onConflict = typeof body.onConflict === 'string' ? body.onConflict as RestoreConflictPolicy : undefined;
    const restored = await promptLibrary.restoreBackup(body.backup ?? body, { mode, onConflict });
    return { restored };
  });

  route('GET', '/api/prompts', ({ url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    const scopeParam = url.searchParams.get('scope');
    const stateParam = url.searchParams.get('state');
    const favParam = url.searchParams.get('favourite');
    const promptsList = promptLibrary.list({
      q: url.searchParams.get('q') ?? undefined,
      category: url.searchParams.get('category') ?? undefined,
      tag: url.searchParams.get('tag') ?? undefined,
      favourite: favParam === 'true' ? true : undefined,
      scope: scopeParam === 'global' || scopeParam === 'project' ? scopeParam : 'all',
      state: stateParam === 'draft' || stateParam === 'approved' ? stateParam : 'all',
      provider: url.searchParams.get('provider') ?? undefined,
      role: url.searchParams.get('role') ?? undefined,
    }, pid);
    return { prompts: promptsList };
  });

  route('POST', '/api/prompts', async ({ body }) => {
    const pid = activeProjectId(body.projectId);
    const created = await promptLibrary.create(body as unknown as CreatePromptInput, pid);
    return { prompt: created };
  });

  route('POST', '/api/prompts/import', async ({ body }) => {
    const pid = activeProjectId(body.projectId);
    const created = await promptLibrary.importMarkdown({
      markdown: typeof body.markdown === 'string' ? body.markdown : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
      body: typeof body.body === 'string' ? body.body : undefined,
      category: typeof body.category === 'string' ? body.category : undefined,
      provenance: typeof body.provenance === 'string' ? body.provenance : undefined,
      scope: body.scope as PromptScope | undefined,
    }, pid);
    return { prompt: created[0], prompts: created, count: created.length };
  });

  route('POST', '/api/prompts/export-collection', ({ body }) => {
    const pid = activeProjectId(body.projectId);
    if (!Array.isArray(body.ids)) throw new HttpError(400, 'bad_input', 'ids must be a list of prompt IDs');
    return promptLibrary.exportCollection(body.ids.map(String), pid);
  });

  route('GET', '/api/prompts/:id', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    return { prompt: promptLibrary.get(params[0], pid) };
  });

  route('POST', '/api/prompts/:id/update', async ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const updated = await promptLibrary.update(params[0], body as unknown as UpdatePromptInput, pid);
    if (body.confirmMakeGlobal === true && updated.scope.kind === 'global') {
      security('library', 'prompt-promoted-global', { promptId: updated.id, revision: updated.currentRevision });
    }
    return { prompt: updated };
  });

  route('POST', '/api/prompts/:id/approve', async ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const rev = body.revision !== undefined ? Number(body.revision) : undefined;
    const expectedHash = typeof body.expectedHash === 'string' ? body.expectedHash : undefined;
    const expectedRevisionHash = typeof body.expectedRevisionHash === 'string' ? body.expectedRevisionHash : undefined;
    return { prompt: await promptLibrary.approveRevision(params[0], rev, pid, expectedHash, expectedRevisionHash) };
  });

  route('POST', '/api/prompts/:id/duplicate', async ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const created = await promptLibrary.duplicate(params[0], {
      name: typeof body.name === 'string' ? body.name : undefined,
      revision: body.revision !== undefined ? Number(body.revision) : undefined,
      scope: body.scope as PromptScope | undefined,
      confirmMakeGlobal: body.confirmMakeGlobal === true,
      expectedBodyHash: typeof body.expectedBodyHash === 'string' ? body.expectedBodyHash : undefined,
    }, pid);
    if (body.confirmMakeGlobal === true && created.scope.kind === 'global') {
      security('library', 'prompt-duplicated-global', { promptId: created.id, sourceId: params[0] });
    }
    return { prompt: created };
  });

  route('GET', '/api/prompts/:id/revisions/:rev', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    return { revision: promptLibrary.getRevision(params[0], Number(params[1]), pid) };
  });

  route('POST', '/api/prompts/:id/revisions/:rev/overwrite', async ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const expectedHash = typeof body.expectedHash === 'string' ? body.expectedHash : undefined;
    const expectedRevisionHash = typeof body.expectedRevisionHash === 'string' ? body.expectedRevisionHash : undefined;
    return { prompt: await promptLibrary.overwriteRevision(params[0], Number(params[1]), str(body.body, 'body', 500_000), pid, expectedHash, expectedRevisionHash) };
  });

  route('GET', '/api/prompts/:id/compare', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    const fromRev = Number(url.searchParams.get('from'));
    const toRev = Number(url.searchParams.get('to'));
    return { comparison: promptLibrary.compareRevisions(params[0], fromRev, toRev, pid) };
  });

  route('GET', '/api/prompts/:id/export', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    const revParam = url.searchParams.get('revision');
    const rev = revParam ? Number(revParam) : undefined;
    return promptLibrary.exportMarkdown(params[0], rev, pid);
  });

  const buildContextFor = (pid: string | null, selectionRaw: unknown) => {
    const selObj = selectionRaw && typeof selectionRaw === 'object' && !Array.isArray(selectionRaw)
      ? selectionRaw as SelectionContextInput
      : null;
    if (!pid) return extractProjectContext({ project: null, selection: selObj });
    const p = project(pid);
    const d = devServers.get(p.id);
    const previewOrigin = d?.status === 'running' ? d.origin : null;
    const recentVerifications = changesFor(p.id)
      .history(p.id, new ProjectFiles(p.root))
      .filter((c) => c.verification)
      .map((c) => c.verification!);
    return extractProjectContext({ project: p, previewOrigin, recentVerifications, selection: selObj });
  };

  const cleanManualValues = (raw: unknown): Record<string, string> => {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'bad_input', 'values must be an object');
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  };

  route('POST', '/api/projects/:id/context', ({ params, body }) => {
    const p = project(params[0]);
    const ctx = validateProjectContextMeta(body.context ?? body, p.root);
    const list = loadProjects().map((x) => (x.id === p.id ? { ...x, context: ctx } : x));
    saveProjects(list);
    const updated = list.find((x) => x.id === p.id)!;
    const { astroBin: _b, ...pub } = updated;
    return { project: pub };
  });

  route('POST', '/api/projects/:id/prompt-context', ({ params, body }) => {
    const pid = activeProjectId(params[0]);
    return { context: buildContextFor(pid, body.selection) };
  });

  route('POST', '/api/prompts/:id/fill', ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const rec = promptLibrary.get(params[0], pid);
    if (rec.revisionIntegrity !== 'ok') {
      throw new RevisionTamperedError(rec.integrityDetail ?? `Prompt ${rec.id} failed approved revision integrity check`);
    }
    const revNum = body.revision !== undefined ? Number(body.revision) : rec.currentRevision;
    const revView = promptLibrary.getRevision(rec.id, revNum, pid);
    if (revView.integrity !== 'ok') {
      throw new RevisionTamperedError(revView.integrityDetail ?? `Revision ${revNum} failed integrity check`);
    }
    const ctx = buildContextFor(pid, body.selection);
    const fill = fillPrompt({
      prompt: rec,
      revision: revView.meta.revision,
      revisionBody: revView.body,
      revisionHash: revView.meta.sha256,
      revisionVariables: revView.meta.variables,
      context: ctx,
      manualValues: cleanManualValues(body.values),
    });
    return { fill };
  });

  route('POST', '/api/prompts/:id/copy-record', ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const rec = promptLibrary.get(params[0], pid);
    if (rec.revisionIntegrity !== 'ok') {
      throw new RevisionTamperedError(rec.integrityDetail ?? `Prompt ${rec.id} failed approved revision integrity check`);
    }
    const revNum = body.revision !== undefined ? Number(body.revision) : rec.currentRevision;
    const revView = promptLibrary.getRevision(rec.id, revNum, pid);
    if (revView.integrity !== 'ok') {
      throw new RevisionTamperedError(revView.integrityDetail ?? `Revision ${revNum} failed integrity check`);
    }
    const ctx = buildContextFor(pid, body.selection);
    const fill = fillPrompt({
      prompt: rec,
      revision: revView.meta.revision,
      revisionBody: revView.body,
      revisionHash: revView.meta.sha256,
      revisionVariables: revView.meta.variables,
      context: ctx,
      manualValues: cleanManualValues(body.values),
    });
    const reviewedExcerptHashes = Array.isArray(body.reviewedExcerptHashes)
      ? body.reviewedExcerptHashes.filter((x): x is string => typeof x === 'string')
      : [];
    const manifest = recordContextManifest({
      libraryRoot: promptLibrary.root,
      fill,
      reviewedOutgoing: body.reviewedOutgoing === true,
      reviewedExcerptHashes,
      expectedOutgoingHash: typeof body.expectedOutgoingHash === 'string' ? body.expectedOutgoingHash : undefined,
    });
    promptLibrary.appendLog({
      action: 'prompt-copied',
      promptId: rec.id,
      revision: revView.meta.revision,
      sha256: revView.meta.sha256,
      scopeKind: rec.scope.kind,
      scopeProjectId: rec.scope.kind === 'project' ? rec.scope.projectId : pid,
      manifestHash: manifest.manifestHash,
    });
    return { manifest, rendered: fill.rendered, outgoingHash: fill.outgoingHash };
  });

  route('GET', '/api/prompts/:id/manifests', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    const rec = promptLibrary.get(params[0], pid);
    return { manifests: listContextManifests(promptLibrary.root, rec.id, pid) };
  });

  // ---------------------------------------------------------------- library (D-034)
  // Nothing in the library runs. Using a component goes through the reviewed drop-in (insert plan).
  const versionNo = (v: string) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new HttpError(400, 'bad_version', 'Unknown version'); return n; };
  route('GET', '/api/library', () => ({ pieces: library.pieces({ includeRetired: true }), requests: library.requests(), history: library.history() }));
  route('GET', '/api/library/pieces/:pid/versions/:n', ({ params }) => ({ content: library.version(params[0], versionNo(params[1])) }));
  route('POST', '/api/library/pieces', ({ body }) => ({ piece: library.add({ name: body.name, kind: body.kind, content: body.content, madeFrom: body.madeFrom, note: body.note, category: body.category, tags: body.tags, licence: body.licence, author: body.author, dependencies: body.dependencies }, 'owner') }));
  route('POST', '/api/library/pieces/:pid/versions', ({ params, body }) => ({ piece: library.addVersion(params[0], body.content, 'owner', body.note) }));
  // Studio's own starter pieces (Stage 3a, D-036): adds the ones not in the library yet. Owner only.
  route('POST', '/api/library/starters', () => ({ added: library.addStarters().map((p) => p.name) }));
  // Stage 3c (D-039): a preview page for a shader piece, which needs Studio's runner script. Owner only.
  // It is served from /piece-frame/<key> with its own CSP (nonce script, no connections, sandboxed),
  // because a srcdoc frame would inherit Studio's CSP. Keys are random, short-lived and few.
  route('POST', '/api/piece-frames', ({ body }) => {
    let html: string;
    const nonce = randomBytes(16).toString('hex');
    try { html = scriptPreviewDocument(checkStudioPiece(body.content), (body.values && typeof body.values === 'object' ? body.values : {}) as Record<string, unknown>, nonce); }
    catch (e) { if (e instanceof PieceRefused) throw new HttpError(400, 'bad_piece', e.message); throw e; }
    const now = Date.now();
    for (const [k, f] of pieceFrames) if (f.expires < now) pieceFrames.delete(k);
    while (pieceFrames.size >= PIECE_FRAME_LIMIT) pieceFrames.delete(pieceFrames.keys().next().value!);
    const key = randomBytes(16).toString('hex');
    pieceFrames.set(key, { html, nonce, expires: now + PIECE_FRAME_MS });
    return { url: `/piece-frame/${key}` };
  });
  // Variants (Stage 2a, D-035): owner only, stored as checked plain values; nothing applies them yet.
  route('POST', '/api/library/pieces/:pid/variants', ({ params, body }) => ({ piece: library.addVariant(params[0], { name: body.name, version: body.version, values: body.values }) }));
  route('POST', '/api/library/pieces/:pid/variants/:vid/remove', ({ params }) => ({ piece: library.removeVariant(params[0], params[1]) }));
  route('POST', '/api/library/pieces/:pid', ({ params, body }) => ({ piece: library.update(params[0], { name: body.name, favourite: body.favourite, retired: body.retired, category: body.category, tags: body.tags, licence: body.licence, madeFrom: body.madeFrom, author: body.author }) }));
  route('POST', '/api/library/requests', ({ body }) => ({ request: library.ask({ kind: body.kind, reference: body.reference, prompt: body.prompt }) }));
  route('GET', '/api/library/requests', ({ who }) => ({ requests: library.requests().filter((r) => who === 'owner' || r.status === 'open') }));
  route('GET', '/api/library/requests/:rid', ({ params }) => ({ request: library.request(params[0]), instructions: library.handoff(params[0]) }));
  // Stage 4 (D-040): screenshots on a request. The owner attaches them (re-encoded by the browser,
  // checked again here); agents that answer requests may read them, as they read the request itself.
  route('POST', '/api/library/requests/:rid/screenshots', ({ params, body }) => {
    let image: Buffer;
    try { image = screenshotFromDataUrl(body.image); } catch (e) { if (e instanceof ScreenshotRefused) throw new HttpError(400, 'bad_input', e.message); throw e; }
    return { request: library.addScreenshot(params[0], image) };
  });
  route('GET', '/api/library/requests/:rid/screenshots/:n', ({ params }) => {
    const { info, image } = library.screenshot(params[0], Number(params[1]));
    return { screenshot: { ...info, dataUrl: `data:${SHOT_MIME[info.type]};base64,${image.toString('base64')}` } };
  });
  route('POST', '/api/library/requests/:rid/screenshots/:n/remove', ({ params }) => ({ request: library.removeScreenshot(params[0], Number(params[1])) }));
  route('POST', '/api/library/requests/:rid/cancel', ({ params }) => ({ request: library.cancel(params[0]) }));
  route('POST', '/api/library/requests/:rid/reopen', ({ params, body }) => ({ request: library.reopen(params[0], body.prompt) }));
  route('POST', '/api/library/requests/:rid/fulfil', ({ params, body, who }) => {
    const out = library.fulfil(params[0], { name: body.name, content: body.content, note: body.note }, who);
    security(who, 'library-fulfil', { request: out.request.id, piece: out.piece.id, version: out.piece.versions.at(-1)!.n });
    return out;
  });

  route('GET', '/api/sandbox', () => SANDBOX_STATUS);
  route('POST', '/api/import/preview', () => { throw new HttpError(503, 'sandbox_unavailable', SANDBOX_STATUS.reason); });

  // Agent access settings (D-033), owner only: these routes are not on the agent list.
  route('GET', '/api/agent-access', () => ({
    on: !!agentToken, workFolder: importer.parent, sources: loadSources(),
    copies: loadCopies().map((c) => ({ path: c.path, by: c.by, kind: c.kind, source: c.source, made: c.made, agents: c.agents, allowedBy: c.allowedBy ?? null, packagesWaiting: !!c.install, installing: !!c.installing, installError: c.installError ?? null, present: sameFolder(c.id, c.path) })),
  }));
  route('POST', '/api/agent-access/sources', async ({ body }) => {
    if (!Array.isArray(body.sources) || body.sources.length > 100) throw new HttpError(400, 'bad_input', 'sources must be a list of up to 100 entries');
    const sources = [...new Set(body.sources.map((v) => {
      const s = str(v, 'source', 200).trim().replace(/^https?:\/\//i, '').replace(/^(www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,38}(\/[a-z0-9._-]{1,100})?$/.test(s)) throw new HttpError(400, 'bad_input', `Not a GitHub account or repository: ${String(v).slice(0, 80)}. Use "account" or "account/repository".`);
      return s;
    }))];
    writeFileSync(sourcesFile, JSON.stringify({ sources }, null, 2));
    security('service', 'agent-sources-changed', { sources });
    // Copies that could run only because their source was listed go back to waiting when it is taken off.
    const list = loadCopies();
    const withdrawn = list.filter((c) => c.agents === 'yes' && c.allowedBy === 'source' && !onList(c.source));
    for (const c of withdrawn) { c.agents = 'waiting'; c.allowedBy = null; }
    if (withdrawn.length) {
      saveCopies(list);
      for (const c of withdrawn) { const stopped = await stopCopy(c.path); security('service', 'agent-copy-withdrawn', { path: c.path, source: c.source, why: 'source removed', stopped }); }
    }
    return { sources, backToWaiting: withdrawn.map((c) => c.path) };
  });
  route('POST', '/api/agent-access/copy', async ({ body }) => {
    const path = str(body.path, 'path', 1000);
    const agents = body.agents === 'yes' ? 'yes' : body.agents === 'no' ? 'no' : null;
    if (!agents) throw new HttpError(400, 'bad_input', 'agents must be "yes" or "no"');
    const list = loadCopies();
    const c = list.find((x) => x.path === path);
    if (!c) throw new HttpError(404, 'unknown_copy', 'Not a copy Studio made');
    if (!sameFolder(c.id, c.path)) throw new HttpError(409, 'copy_changed', 'That folder has been removed or replaced since Studio made it');
    if (c.installing) throw new HttpError(409, 'installing', 'Packages are still being installed for this copy');
    if (agents === 'no') {
      c.agents = c.by === 'owner' ? 'no' : 'waiting';
      c.allowedBy = null;
      saveCopies(list);
      // Withdrawing also stops anything of it that is running.
      const stopped = await stopCopy(c.path);
      security('service', 'agent-copy-withdrawn', { path: c.path, source: c.source, stopped });
      return { copy: { path: c.path, agents: c.agents, installing: false } };
    }
    const install = c.install;
    if (install) {
      // Packages were put off until now: install them (scripts never run), then let agents run it.
      const dir = installDirOf(c, install.dir);
      if (!dir) throw new HttpError(409, 'copy_changed', 'The install folder is not inside the copy, or the copy has been replaced');
      c.installing = true;
      c.installError = null;
      saveCopies(list);
      security('service', 'agent-copy-allowed', { path: c.path, source: c.source, installing: true });
      void importer.installLater(dir, install.command).then(() => {
        const now = loadCopies();
        const x = now.find((y) => y.path === c.path);
        if (!x) return;
        x.installing = false;
        // Checked again before granting: the same folder (by identity) and the install folder still inside it.
        if (x.id !== c.id || installDirOf(x, install.dir) !== dir) {
          x.installError = 'The folder changed while its packages were being installed, so agents were not allowed to run it.';
          saveCopies(now);
          security('service', 'agent-copy-install-failed', { path: c.path, why: 'folder changed' });
          return;
        }
        x.install = null; x.agents = 'yes'; x.allowedBy = 'owner';
        saveCopies(now);
        security('service', 'agent-copy-installed', { path: c.path });
      }, (e: Error) => {
        const now = loadCopies();
        const x = now.find((y) => y.path === c.path);
        if (x) { x.installing = false; x.installError = redact(e.message, secrets).slice(0, 400); saveCopies(now); }
        security('service', 'agent-copy-install-failed', { path: c.path });
      });
      return { copy: { path: c.path, agents: c.agents, installing: true } };
    }
    c.agents = 'yes';
    c.allowedBy = 'owner';
    saveCopies(list);
    security('service', 'agent-copy-allowed', { path: c.path, source: c.source });
    return { copy: { path: c.path, agents: c.agents, installing: false } };
  });

  route('POST', '/api/stop', async ({ who }) => {
    const stopped: string[] = [];
    // An agent's emergency stop only reaches the copies it may use, never the owner's other dev servers.
    const mine = (id: string) => { if (who === 'owner') return true; const p = loadProjects().find((x) => x.id === id); return !!p && inAgentScope(p.root); };
    for (const [id, d] of devServers) { if (d.status !== 'stopped' && mine(id)) { await d.stop(); stopped.push(id); } }
    security('service', 'emergency-stop', { stopped });
    return { stopped };
  });

  function send(res: ServerResponse, status: number, body: unknown) {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(text);
  }

  function servePieceFrame(res: ServerResponse, key: string) {
    const f = pieceFrames.get(key);
    if (!f || f.expires < Date.now()) { res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('This preview has expired. Close and reopen it.'); return; }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': scriptPreviewCsp(f.nonce),
    });
    res.end(f.html);
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
    const uiRoot = resolve(opts.uiDir);
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (rel.includes('..') || rel.includes('\0') || rel.includes('\\')) { res.writeHead(404).end(); return; }
    const abs = resolve(uiRoot, rel);
    if (!abs.startsWith(uiRoot + sep) || !existsSync(abs) || !statSync(abs).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end(existsSync(join(uiRoot, 'index.html')) ? 'Not found' : 'Studio UI is not built. Run: npm run build:ui');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(abs)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    res.end(readFileSync(abs));
  }

  /** Checks the CSRF token, reads the body, applies the agent rules (D-033) and runs the route. */
  async function dispatch(req: IncomingMessage, url: URL, who: 'owner' | 'agent'): Promise<unknown> {
    let body: Record<string, unknown> = {};
    if (req.method === 'POST') {
      const c = req.headers['x-ws-csrf'];
      if (typeof c !== 'string' || !safeEqual(c, csrf)) { security('service', 'bad-csrf', { path: url.pathname }); throw new HttpError(403, 'csrf', 'Missing or wrong CSRF token'); }
      body = await readJson(req, url.pathname === '/api/prompt-library/restore' || url.pathname === '/api/prompts/import' ? 10_000_000 : /^\/api\/library\/requests\/[^/]+\/screenshots$/.test(url.pathname) ? 2_100_000 : 1_000_000);
    } else if (req.method !== 'GET') throw new HttpError(405, 'method', 'Method not allowed');
    if (who === 'agent' && !agentMay(req.method ?? '', url.pathname)) {
      security('agent', 'agent-not-allowed', { method: req.method, path: url.pathname });
      throw new HttpError(403, 'agent_not_allowed', 'Agents cannot use this part of Studio');
    }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      if (who === 'agent') {
        // Agents stay inside their copies: per-project routes, and checking or approving a folder.
        const pm = /^\/api\/projects\/([A-Za-z0-9_-]{1,64})\//.exec(url.pathname);
        if (pm) {
          const copy = agentCopy(project(pm[1]).root);
          if (!copy) { security('agent', 'agent-scope-refused', { path: url.pathname }); throw agentScopeError(); }
          // Starting the dev server runs the copy's own code: only for copies whose code the owner allows.
          if (/\/dev\/start$/.test(url.pathname) && copy.agents !== 'yes') throw needsOwner(url.pathname, WAITING);
        }
        if (url.pathname === '/api/projects/inspect' || url.pathname === '/api/projects/approve') {
          let root = '';
          try { root = canonicalRoot(String(body.path ?? '')); } catch { /* the route reports a bad path */ }
          const copy = root ? agentCopy(root) : null;
          if (root && !copy) { security('agent', 'agent-scope-refused', { path: url.pathname }); throw agentScopeError(); }
          if (url.pathname === '/api/projects/approve' && copy && copy.agents !== 'yes') throw needsOwner(url.pathname, WAITING);
        }
      }
      return await r.handler({ req, body, params: m.slice(1), url, who });
    }
    throw new HttpError(404, 'not_found', 'No such API route');
  }

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://placeholder');
    try {
      // DNS-rebinding defence: only our exact host names are accepted.
      const host = req.headers.host ?? '';
      if (!origins.some((o) => o === `http://${host}`)) { security('service', 'bad-host', { host: host.slice(0, 100), path: url.pathname }); res.writeHead(421).end('Wrong host'); return; }
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
        const pf = /^\/piece-frame\/([a-f0-9]{32})$/.exec(url.pathname);
        if (pf) { servePieceFrame(res, pf[1]); return; }
        serveStatic(req, res, url.pathname);
        return;
      }
      const origin = req.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) { security('service', 'bad-origin', { origin: String(origin).slice(0, 100), path: url.pathname }); throw new HttpError(403, 'bad_origin', 'Origin not allowed'); }
      if (req.headers['sec-fetch-site'] === 'cross-site') { security('service', 'cross-site', { path: url.pathname }); throw new HttpError(403, 'bad_origin', 'Cross-site request refused'); }
      if (req.method === 'OPTIONS') throw new HttpError(403, 'no_cors', 'CORS is not supported');
      // Swapping the launch code is the one call made before the page has the session key. The
      // Host, Origin and cross-site checks above still apply. The code takes the place of the
      // session key and CSRF token, and works once only.
      if (url.pathname === '/api/launch') {
        if (req.method !== 'POST') throw new HttpError(405, 'method', 'Method not allowed');
        const result = launchCodes.redeem((await readJson(req)).code);
        if (result !== 'ok') {
          security('service', `launch-code-${result}`, { path: url.pathname });
          throw new HttpError(result === 'wrong' ? 403 : 410, `launch_${result}`, result === 'wrong' ? 'Wrong launch code' : `Launch code already ${result}`);
        }
        security('service', 'launch-code-accepted', {});
        send(res, 200, { token });
        return;
      }
      const auth = req.headers.authorization ?? '';
      const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const who: 'owner' | 'agent' | null = given && safeEqual(given, token) ? 'owner' : given && agentToken && safeEqual(given, agentToken) ? 'agent' : null;
      if (!who) { security('service', 'bad-token', { path: url.pathname }); throw new HttpError(401, 'unauthorised', 'Missing or wrong session token'); }
      // Every agent POST is logged as soon as the key is checked, before anything else is read, and
      // again with its outcome, under one request number (D-033).
      const rid = who === 'agent' && req.method === 'POST' ? randomBytes(6).toString('hex') : null;
      if (rid) security('agent', 'agent-request', { rid, path: url.pathname });
      let result: unknown;
      try { result = await dispatch(req, url, who); } catch (e) {
        if (rid) security('agent', 'agent-request-failed', { rid, path: url.pathname, code: e instanceof HttpError ? e.code : e instanceof Error ? e.name : 'error' });
        throw e;
      }
      if (rid) security('agent', 'agent-action', { rid, path: url.pathname });
      send(res, 200, result);
    } catch (e) {
      if (e instanceof HttpError) { send(res, e.status, { error: e.message, code: e.code }); return; }
      if (e instanceof SecretValueRefusedError) { security('service', 'prompt-secret-refused', { path: url.pathname, variable: e.variable, detail: e.detail }); send(res, 400, { error: e.message, code: e.code, variable: e.variable }); return; }
      if (e instanceof ReviewRequiredError) { send(res, 400, { error: e.message, code: e.code }); return; }
      if (e instanceof PromptValidationError) { send(res, 400, { error: e.message, code: e.code }); return; }
      if (e instanceof PromptNotFoundError) { send(res, 404, { error: e.message, code: e.code }); return; }
      if (e instanceof PromptScopeError) { security('service', 'prompt-scope-refused', { path: url.pathname }); send(res, 403, { error: e.message, code: e.code }); return; }
      if (e instanceof PromptConflictError) { send(res, 409, { error: e.message, code: e.code }); return; }
      if (e instanceof RestoreConflictError) { send(res, 409, { error: e.message, code: e.code }); return; }
      if (e instanceof ApprovedRevisionImmutableError) { send(res, 409, { error: e.message, code: e.code }); return; }
      if (e instanceof RevisionTamperedError) { security('service', 'revision-tampered', { path: url.pathname }); send(res, 409, { error: e.message, code: e.code }); return; }
      if (e instanceof FormatVersionError) { send(res, 409, { error: e.message, code: e.code }); return; }
      if (e instanceof StaleWrite) { send(res, 409, { error: e.message, code: 'stale_write' }); return; }
      if (e instanceof FileLocked) { send(res, 423, { error: e.message, code: 'file_locked' }); return; }
      if (e instanceof HistoryIncomplete) { security('service', 'history-incomplete', { message: e.message.slice(0, 300) }); send(res, 500, { error: e.message, code: 'history_incomplete' }); return; }
      if (e instanceof EditRefused) { send(res, 409, { error: e.reason, code: 'refused' }); return; }
      if (e instanceof PathRefused) { security('service', 'path-refused', { message: e.message, path: url.pathname }); send(res, 403, { error: e.message, code: 'path_refused' }); return; }
      if (e instanceof GateRefused) { send(res, 403, { error: e.message, code: 'gate' }); return; }
      if (e instanceof LibraryRefused) { send(res, 400, { error: e.message, code: 'library' }); return; }
      const msg = redact(String((e as Error)?.message ?? e), secrets);
      console.error('[studio] internal error:', msg);
      send(res, 500, { error: 'Internal error', detail: msg.slice(0, 300), code: 'internal' });
    }
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => resolveListen());
  });
  const port = (server.address() as { port: number }).port;
  origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  const agentUrl = agentToken ? `${origins[0]}/#token=${agentToken}` : null;
  const agentFile = join(dataDir, 'agent-access.json');
  if (agentUrl) {
    // Readable by the owner's account only (on Windows the data folder sits in the owner's profile). Removed when Studio stops.
    writeFileSync(agentFile, JSON.stringify({ url: agentUrl, workFolder: importer.parent, startedAt: new Date().toISOString(), pid: process.pid, note: `Agent session key for Website Studio. Valid until Studio stops. Agents may only open, edit and approve copies they made from a link inside workFolder (or copies the owner shared). A copy from a source not on the owner's list waits for the owner before its code can run.` }, null, 2), { mode: 0o600 });
    security('service', 'agent-access-on', { workFolder: importer.parent });
  } else if (existsSync(agentFile)) rmSync(agentFile, { force: true });

  // Shutdown must never hang: idle browser connections are closed at once, and any connection
  // still open after 2 seconds is closed forcibly (found as an intermittent hang in testing).
  const close = async () => {
    if (agentUrl) rmSync(agentFile, { force: true });
    for (const d of devServers.values()) await d.stop();
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), 2000).unref();
    });
  };

  return { server, port, origin: origins[0], url: `${origins[0]}/#token=${token}`, launchUrl: `${origins[0]}/#launch=${launchCode}`, launchCode, token, csrf, dataDir, close, devServers, agentUrl, agentFile: agentUrl ? agentFile : null, get libraryDir() { return promptLibrary.root; } };
}
