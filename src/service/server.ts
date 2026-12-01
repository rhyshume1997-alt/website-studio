// Website Studio service. The only part of Studio that reads project files, writes them, or starts
// processes. Binds to 127.0.0.1 only. Every API call needs the per-start session token; writes also
// need the CSRF token. Host and Origin are checked; there are no CORS headers, so other websites
// in your browser cannot read responses or make authenticated calls.
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, statSync } from 'node:fs';
import { join, extname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalRoot, defaultUserLibraryDir, pathsOverlap, validateLibraryDir, PathRefused } from '../core/paths.ts';
import { ProjectFiles, detectAstroProject } from '../core/project.ts';
import { inspect, planEdit, planEdits, tokenUsage, validObserved, EditRefused, type EditRequest } from '../core/styles.ts';
import { ChangeStore, StaleWrite, FileLocked, HistoryIncomplete, type Proposal } from '../core/changes.ts';
import { buildHandoff } from '../core/handoff.ts';
import { AdapterRegistry, GateRefused, SANDBOX_STATUS } from '../core/gates.ts';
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

export interface StudioOptions { port: number; dataDir: string; libraryDir?: string; repoRoot?: string; uiDir: string; testAdapters?: boolean }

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

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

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
  mkdirSync(opts.dataDir, { recursive: true });
  const dataDir = canonicalRoot(opts.dataDir);
  process.env.WS_NETGUARD_LOG ??= join(dataDir, 'netguard.log');
  const projectsFile = join(dataDir, 'projects.json');
  const settingsFile = join(dataDir, 'settings.json');
  const securityLog = join(dataDir, 'security.jsonl');
  const studioRepoRoot = resolve(opts.repoRoot ?? fileURLToPath(new URL('../..', import.meta.url)));
  const defaultLibraryDir = defaultUserLibraryDir();
  const loadProjects = (): ProjectRecord[] => (existsSync(projectsFile) ? JSON.parse(readFileSync(projectsFile, 'utf8')).projects : []);
  const saveProjects = (list: ProjectRecord[]) => writeFileSync(projectsFile, JSON.stringify({ projects: list }, null, 2));
  const loadSettings = (): { libraryDir?: string } => {
    if (!existsSync(settingsFile)) return {};
    try { return JSON.parse(readFileSync(settingsFile, 'utf8')) as { libraryDir?: string }; } catch { return {}; }
  };
  const saveSettings = (s: { libraryDir?: string }) => writeFileSync(settingsFile, JSON.stringify(s, null, 2) + '\n');
  const resolveAndValidateLibraryDir = (candidate: string): string =>
    validateLibraryDir(candidate, {
      repoRoot: studioRepoRoot,
      projectRoots: loadProjects().map((p) => ({ name: p.name, root: p.root })),
    });
  const envLibraryDir = process.env.WS_LIBRARY_DIR && process.env.WS_LIBRARY_DIR.trim()
    ? process.env.WS_LIBRARY_DIR.trim()
    : undefined;
  const savedLibraryDir = loadSettings().libraryDir;
  const rawInitialLibDir = opts.libraryDir ?? envLibraryDir ?? savedLibraryDir ?? defaultLibraryDir;
  const initialLibDir = resolveAndValidateLibraryDir(rawInitialLibDir);
  let library = new PromptLibrary(initialLibDir);
  const adapters = new AdapterRegistry(!!opts.testAdapters);
  const devServers = new Map<string, DevServer>();
  const changeStores = new Map<string, ChangeStore>();
  let origins: string[] = [];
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
  const devFor = (id: string) => {
    let d = devServers.get(id);
    if (!d) { d = new DevServer(join(dataDir, 'netguard.log')); devServers.set(id, d); }
    return d;
  };

  const security = (source: string, event: string, detail: unknown) => {
    const line = redact(JSON.stringify({ time: new Date().toISOString(), source, event, detail }), [token, csrf]);
    appendFileSync(securityLog, line + '\n');
  };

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

  type Handler = (ctx: { req: IncomingMessage; body: Record<string, unknown>; params: string[]; url: URL }) => Promise<unknown> | unknown;
  const routes: { method: string; re: RegExp; handler: Handler }[] = [];
  const route = (method: string, path: string, handler: Handler) => routes.push({ method, re: new RegExp(`^${path.replace(/:\w+/g, '([A-Za-z0-9_-]{1,64})')}$`), handler });

  route('GET', '/api/session', () => ({ csrf, version: '0.1.0', node: process.version, platform: process.platform, sandbox: SANDBOX_STATUS, libraryDir: library.root }));

  route('GET', '/api/projects', () => ({ projects: loadProjects().map(({ astroBin: _b, ...p }) => p) }));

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
    if (pathsOverlap(library.root, root) || pathsOverlap(library.root, logicalPath)) throw new HttpError(400, 'bad_path', 'Cannot approve a folder that overlaps Studio\'s library folder');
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
  route('GET', '/api/projects/:id/dev/logs', ({ params, url }) => {
    const d = devServers.get(project(params[0]).id);
    const after = Number(url.searchParams.get('after') ?? 0) || 0;
    const logs = d ? d.logs : [];
    return { total: logs.length, logs: logs.slice(after).map((l) => ({ ...l, text: redact(l.text, [token, csrf]) })) };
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
    const entry = await changesFor(p.id).apply(params[1], p.id, new ProjectFiles(p.root));
    return { change: entry };
  });
  route('POST', '/api/projects/:id/proposals/:pid/discard', ({ params }) => ({ discarded: changesFor(project(params[0]).id).discard(params[1]) }));
  route('GET', '/api/projects/:id/changes', ({ params }) => { const p = project(params[0]); return { changes: changesFor(p.id).history(p.id, new ProjectFiles(p.root)) }; });
  route('POST', '/api/projects/:id/changes/:cid/verification', ({ params, body }) => ({
    verification: changesFor(project(params[0]).id).recordVerification(params[0], params[1], body.ok === true, typeof body.detail === 'string' ? body.detail : ''),
  }));
  route('POST', '/api/projects/:id/changes/:cid/revert', ({ params }) => {
    const p = project(params[0]);
    return { proposal: publicProposal(changesFor(p.id).proposeRevert(p.id, new ProjectFiles(p.root), params[1])) };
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

  route('POST', '/api/security-event', ({ body }) => {
    security('ui', str(body.event, 'event', 100), typeof body.detail === 'string' ? body.detail.slice(0, 1000) : null);
    return { logged: true };
  });
  route('GET', '/api/security-log', () => ({ entries: existsSync(securityLog) ? readFileSync(securityLog, 'utf8').split('\n').filter(Boolean).slice(-200).map((l) => JSON.parse(l)) : [] }));

  route('GET', '/api/adapters', () => ({ adapters: adapters.adapters }));
  route('POST', '/api/adapters/:aid/enable', ({ params, body }) => ({ adapter: adapters.enable(params[0], body.confirmation as { acceptedPrice?: unknown } | undefined) }));

  route('GET', '/api/library/info', ({ url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    return { ...library.getInfo(pid), defaultLibraryDir };
  });

  route('POST', '/api/library/location', ({ body }) => {
    const rawPath = str(body.path, 'path', 1000).trim();
    if (!rawPath || rawPath.includes('\0')) throw new HttpError(400, 'bad_path', 'Library folder path is required');
    const validated = resolveAndValidateLibraryDir(rawPath);
    const nextLib = new PromptLibrary(validated);
    library = nextLib;
    saveSettings({ ...loadSettings(), libraryDir: library.root });
    const pid = activeProjectId(body.projectId);
    return { ...library.getInfo(pid), defaultLibraryDir };
  });

  route('POST', '/api/library/backup', () => ({ backup: library.createBackup() }));

  route('POST', '/api/library/restore', async ({ body }) => {
    const mode = typeof body.mode === 'string' ? body.mode as RestoreMode : undefined;
    const onConflict = typeof body.onConflict === 'string' ? body.onConflict as RestoreConflictPolicy : undefined;
    const restored = await library.restoreBackup(body.backup ?? body, { mode, onConflict });
    return { restored };
  });

  route('GET', '/api/prompts', ({ url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    const scopeParam = url.searchParams.get('scope');
    const stateParam = url.searchParams.get('state');
    const favParam = url.searchParams.get('favourite');
    const promptsList = library.list({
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
    const created = await library.create(body as unknown as CreatePromptInput, pid);
    return { prompt: created };
  });

  route('POST', '/api/prompts/import', async ({ body }) => {
    const pid = activeProjectId(body.projectId);
    const created = await library.importMarkdown({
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
    return library.exportCollection(body.ids.map(String), pid);
  });

  route('GET', '/api/prompts/:id', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    return { prompt: library.get(params[0], pid) };
  });

  route('POST', '/api/prompts/:id/update', async ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const updated = await library.update(params[0], body as unknown as UpdatePromptInput, pid);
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
    return { prompt: await library.approveRevision(params[0], rev, pid, expectedHash, expectedRevisionHash) };
  });

  route('POST', '/api/prompts/:id/duplicate', async ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const created = await library.duplicate(params[0], {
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
    return { revision: library.getRevision(params[0], Number(params[1]), pid) };
  });

  route('POST', '/api/prompts/:id/revisions/:rev/overwrite', async ({ params, body }) => {
    const pid = activeProjectId(body.projectId);
    const expectedHash = typeof body.expectedHash === 'string' ? body.expectedHash : undefined;
    const expectedRevisionHash = typeof body.expectedRevisionHash === 'string' ? body.expectedRevisionHash : undefined;
    return { prompt: await library.overwriteRevision(params[0], Number(params[1]), str(body.body, 'body', 500_000), pid, expectedHash, expectedRevisionHash) };
  });

  route('GET', '/api/prompts/:id/compare', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    const fromRev = Number(url.searchParams.get('from'));
    const toRev = Number(url.searchParams.get('to'));
    return { comparison: library.compareRevisions(params[0], fromRev, toRev, pid) };
  });

  route('GET', '/api/prompts/:id/export', ({ params, url }) => {
    const pid = activeProjectId(url.searchParams.get('projectId'));
    const revParam = url.searchParams.get('revision');
    const rev = revParam ? Number(revParam) : undefined;
    return library.exportMarkdown(params[0], rev, pid);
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
    const rec = library.get(params[0], pid);
    if (rec.revisionIntegrity !== 'ok') {
      throw new RevisionTamperedError(rec.integrityDetail ?? `Prompt ${rec.id} failed approved revision integrity check`);
    }
    const revNum = body.revision !== undefined ? Number(body.revision) : rec.currentRevision;
    const revView = library.getRevision(rec.id, revNum, pid);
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
    const rec = library.get(params[0], pid);
    if (rec.revisionIntegrity !== 'ok') {
      throw new RevisionTamperedError(rec.integrityDetail ?? `Prompt ${rec.id} failed approved revision integrity check`);
    }
    const revNum = body.revision !== undefined ? Number(body.revision) : rec.currentRevision;
    const revView = library.getRevision(rec.id, revNum, pid);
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
      libraryRoot: library.root,
      fill,
      reviewedOutgoing: body.reviewedOutgoing === true,
      reviewedExcerptHashes,
      expectedOutgoingHash: typeof body.expectedOutgoingHash === 'string' ? body.expectedOutgoingHash : undefined,
    });
    library.appendLog({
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
    const rec = library.get(params[0], pid);
    return { manifests: listContextManifests(library.root, rec.id, pid) };
  });

  route('GET', '/api/sandbox', () => SANDBOX_STATUS);
  route('POST', '/api/import/preview', () => { throw new HttpError(503, 'sandbox_unavailable', SANDBOX_STATUS.reason); });

  route('POST', '/api/stop', async () => {
    const stopped: string[] = [];
    for (const [id, d] of devServers) { if (d.status !== 'stopped') { await d.stop(); stopped.push(id); } }
    security('service', 'emergency-stop', { stopped });
    return { stopped };
  });

  function send(res: ServerResponse, status: number, body: unknown) {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(text);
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

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://placeholder');
    try {
      // DNS-rebinding defence: only our exact host names are accepted.
      const host = req.headers.host ?? '';
      if (!origins.some((o) => o === `http://${host}`)) { security('service', 'bad-host', { host: host.slice(0, 100), path: url.pathname }); res.writeHead(421).end('Wrong host'); return; }
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
        serveStatic(req, res, url.pathname);
        return;
      }
      const origin = req.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) { security('service', 'bad-origin', { origin: String(origin).slice(0, 100), path: url.pathname }); throw new HttpError(403, 'bad_origin', 'Origin not allowed'); }
      if (req.headers['sec-fetch-site'] === 'cross-site') { security('service', 'cross-site', { path: url.pathname }); throw new HttpError(403, 'bad_origin', 'Cross-site request refused'); }
      if (req.method === 'OPTIONS') throw new HttpError(403, 'no_cors', 'CORS is not supported');
      const auth = req.headers.authorization ?? '';
      if (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), token)) { security('service', 'bad-token', { path: url.pathname }); throw new HttpError(401, 'unauthorised', 'Missing or wrong session token'); }
      let body: Record<string, unknown> = {};
      if (req.method === 'POST') {
        const c = req.headers['x-ws-csrf'];
        if (typeof c !== 'string' || !safeEqual(c, csrf)) { security('service', 'bad-csrf', { path: url.pathname }); throw new HttpError(403, 'csrf', 'Missing or wrong CSRF token'); }
        const maxBody = url.pathname === '/api/library/restore' || url.pathname === '/api/prompts/import' ? 10_000_000 : 1_000_000;
        body = await readJson(req, maxBody);
      } else if (req.method !== 'GET') throw new HttpError(405, 'method', 'Method not allowed');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (m) { send(res, 200, await r.handler({ req, body, params: m.slice(1), url })); return; }
      }
      throw new HttpError(404, 'not_found', 'No such API route');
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
      const msg = redact(String((e as Error)?.message ?? e), [token, csrf]);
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

  // Shutdown must never hang: idle browser connections are closed at once, and any connection
  // still open after 2 seconds is closed forcibly (found as an intermittent hang in testing).
  const close = async () => {
    for (const d of devServers.values()) await d.stop();
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), 2000).unref();
    });
  };

  return { server, port, origin: origins[0], url: `${origins[0]}/#token=${token}`, token, csrf, dataDir, get libraryDir() { return library.root; }, close, devServers };
}
