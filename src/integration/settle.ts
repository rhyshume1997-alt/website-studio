// Dev-only: lets Studio wait until the dev server has finished with a saved file before the
// preview reloads, and drops cached stylesheets so the reload is built from the files on disk.
//
// Why: a browser request that is in flight while Vite and Astro process a save can be cached
// with CSS built from the old file, and every later reload is then served that stale copy until
// the file changes again. Two cases were seen (docs/TESTING.md, "Stale CSS after save"):
//  - Tailwind's stylesheet was still being built when the save landed, before Tailwind had told
//    Vite which files it depends on, so Vite did not invalidate it and cached the old build.
//  - A component's <style> was requested a few milliseconds after the save. Its rebuild read
//    Astro's compile cache before Astro cleared it, and finished after Vite's update step. That
//    step marks modules with a separate HMR timestamp, which does not stop a rebuild that is
//    already running from being cached.
//
// This only clears caches inside the dev server process. It writes nothing to the project.
import { realpathSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { resolveInside } from '../core/paths.ts';

export const SETTLE_PATH = '/__website_studio/settle';

/** Stylesheet modules: plain and preprocessed CSS files, and Astro/Vue/Svelte style blocks. */
export const STYLE_MODULE = /\.(css|scss|sass|less|styl|stylus|pcss|postcss|sss)(\?|$)|[?&]type=style(&|$)/;

interface ModuleLike { id: string | null }
interface ModuleGraphLike {
  idToModuleMap: Map<string, ModuleLike>;
  getModulesByFile(file: string): Set<ModuleLike> | undefined;
  invalidateModule(mod: ModuleLike, seen?: Set<ModuleLike>): void;
}
interface EnvironmentLike {
  moduleGraph: ModuleGraphLike;
  /** Vite's in-flight transforms. Internal to Vite, so it is used only if present. */
  _pendingRequests?: Map<string, { request: Promise<unknown> }>;
}
interface Req { method?: string; url?: string; on(ev: 'data', cb: (c: Buffer) => void): void; on(ev: 'end', cb: () => void): void }
interface Res { setHeader(n: string, v: string): void; statusCode: number; end(body?: string): void }
export interface SettleServer {
  middlewares: { use(fn: (req: Req, res: Res, next: () => void) => void): void };
  environments: Record<string, EnvironmentLike>;
}
export interface SettleResult { settled: true; waitedMs: number; invalidated: number; unprocessed: string[]; busy: boolean }

const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
const fileKey = (p: string) => { const s = p.replace(/\\/g, '/'); return caseInsensitive ? s.toLowerCase() : s; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function nonceMatches(given: unknown, nonce: string): boolean {
  if (typeof given !== 'string' || !nonce) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(nonce);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function settlePlugin(projectRoot: string, nonce: string, limits = { hmrWaitMs: 3000, drainWaitMs: 5000 }) {
  const root = realpathSync.native(projectRoot);
  /** When the dev server last finished its update handling for each file (Date.now()). */
  const processed = new Map<string, number>();
  let server: SettleServer | null = null;

  async function settle(files: string[], since: number): Promise<SettleResult> {
    const start = Date.now();
    const saved = files.map((rel) => { const abs = resolveInside(root, rel).replace(/\\/g, '/'); return { rel, abs, key: fileKey(abs) }; });
    // 1. Wait until the dev server has handled each saved file. Vite runs every plugin's update
    // hook in turn, the browser environment first, so by the time ours runs, Astro has already
    // cleared its compile cache for the file.
    const unprocessed = () => saved.filter((f) => (processed.get(f.key) ?? 0) < since);
    while (unprocessed().length && Date.now() - start < limits.hmrWaitMs) await sleep(20);
    const missing = unprocessed();
    // 2. Let requests that started before or during the save finish, so none of them is
    // cached after step 3.
    const envs = Object.values(server?.environments ?? {});
    const drainBy = Date.now() + limits.drainWaitMs;
    for (const env of envs) {
      while (env._pendingRequests?.size && Date.now() < drainBy) {
        await Promise.race([Promise.allSettled([...env._pendingRequests.values()].map((p) => p.request)), sleep(Math.max(0, drainBy - Date.now()))]);
      }
    }
    const busy = envs.some((env) => (env._pendingRequests?.size ?? 0) > 0);
    // 3. Drop every cached stylesheet, and the saved files' own modules, in every environment.
    // The next request rebuilds them from the files on disk.
    let invalidated = 0;
    for (const env of envs) {
      const graph = env.moduleGraph;
      const seen = new Set<ModuleLike>();
      const targets: ModuleLike[] = [];
      for (const mod of graph.idToModuleMap.values()) if (mod.id && STYLE_MODULE.test(mod.id)) targets.push(mod);
      for (const f of saved) for (const mod of graph.getModulesByFile(f.abs) ?? []) targets.push(mod);
      for (const mod of targets) { graph.invalidateModule(mod, seen); invalidated++; }
    }
    return { settled: true, waitedMs: Date.now() - start, invalidated, unprocessed: missing.map((f) => f.rel), busy };
  }

  return {
    name: 'website-studio:settle',
    apply: 'serve' as const,
    enforce: 'post' as const,
    hotUpdate: {
      order: 'post' as const,
      handler(opts: { file: string }) { processed.set(fileKey(opts.file), Date.now()); },
    },
    configureServer(s: SettleServer) {
      server = s;
      s.middlewares.use((req, res, next) => {
        if (req.url !== SETTLE_PATH) { next(); return; }
        const reply = (status: number, body: unknown) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
        if (req.method !== 'POST') { reply(405, { error: 'POST only' }); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (c) => { size += c.length; if (size <= 16_000) chunks.push(c); });
        req.on('end', () => {
          let body: { nonce?: unknown; files?: unknown; since?: unknown };
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { reply(400, { error: 'Bad JSON' }); return; }
          if (size > 16_000 || !body || typeof body !== 'object') { reply(400, { error: 'Bad request' }); return; }
          if (!nonceMatches(body.nonce, nonce)) { reply(403, { error: 'Refused' }); return; }
          const files = body.files;
          const since = body.since;
          if (!Array.isArray(files) || files.length === 0 || files.length > 50 || !files.every((f) => typeof f === 'string') || typeof since !== 'number' || !Number.isFinite(since)) { reply(400, { error: 'Bad request' }); return; }
          settle(files as string[], since).then((r) => reply(200, r), (e: Error) => reply(400, { error: e.message.slice(0, 300) }));
        });
      });
    },
  };
}
