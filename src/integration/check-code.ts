// Dev-only: parses code files with the project's own Vite (the same parser that will compile them)
// so Studio can refuse a pasted component with a syntax error before anything is written.
// It only parses and transforms text in memory: nothing is run, nothing is written, and nothing
// is added to the module graph.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';

export const CHECK_PATH = '/__website_studio/check-code';

type Transform = (code: string, filename: string, options?: Record<string, unknown>) => Promise<unknown>;

interface Req { method?: string; url?: string; on(ev: 'data', cb: (c: Buffer) => void): void; on(ev: 'end', cb: () => void): void }
interface Res { setHeader(n: string, v: string): void; statusCode: number; end(body?: string): void }

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(tsx|ts|jsx|js|css)$/;

function nonceMatches(given: unknown, nonce: string): boolean {
  if (typeof given !== 'string' || !nonce) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(nonce);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The project's own Vite, or Studio's if the project's cannot be found. */
async function loadTransform(projectRoot: string): Promise<Transform> {
  let mod: { transformWithOxc?: Transform; transformWithEsbuild?: Transform };
  try {
    const req = createRequire(join(projectRoot, 'package.json'));
    mod = await import(pathToFileURL(req.resolve('vite')).href);
  } catch {
    mod = await import('vite');
  }
  const t = mod.transformWithOxc ?? mod.transformWithEsbuild;
  if (!t) throw new Error('This version of Vite has no code transform Studio can use');
  return t;
}

export async function checkFiles(transform: Transform, files: { name: string; code: string }[]): Promise<{ name: string; ok: boolean; error: string | null }[]> {
  const out = [];
  for (const f of files) {
    if (f.name.endsWith('.css')) { out.push({ name: f.name, ok: true, error: null }); continue; }
    const lang = f.name.split('.').pop();
    try {
      await transform(f.code, f.name, { lang, jsx: { runtime: 'automatic' }, sourcemap: false });
      out.push({ name: f.name, ok: true, error: null });
    } catch (e) {
      out.push({ name: f.name, ok: false, error: String((e as Error).message ?? e).replace(/\x1b\[[0-9;]*m/g, '').slice(0, 600) });
    }
  }
  return out;
}

export function checkCodePlugin(projectRoot: string, nonce: string) {
  let transform: Promise<Transform> | null = null;
  return {
    name: 'website-studio:check-code',
    apply: 'serve' as const,
    configureServer(s: { middlewares: { use(fn: (req: Req, res: Res, next: () => void) => void): void } }) {
      s.middlewares.use((req, res, next) => {
        if (req.url !== CHECK_PATH) { next(); return; }
        const reply = (status: number, body: unknown) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
        if (req.method !== 'POST') { reply(405, { error: 'POST only' }); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (c) => { size += c.length; if (size <= 450_000) chunks.push(c); });
        req.on('end', () => {
          let body: { nonce?: unknown; files?: unknown };
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { reply(400, { error: 'Bad JSON' }); return; }
          if (size > 450_000 || !body || typeof body !== 'object') { reply(400, { error: 'Bad request' }); return; }
          if (!nonceMatches(body.nonce, nonce)) { reply(403, { error: 'Refused' }); return; }
          const files = body.files;
          if (!Array.isArray(files) || files.length === 0 || files.length > 20 || !files.every((f) => f && typeof f.name === 'string' && NAME.test(f.name) && typeof f.code === 'string' && f.code.length <= 200_000)) { reply(400, { error: 'Bad request' }); return; }
          transform ??= loadTransform(projectRoot);
          transform.then((t) => checkFiles(t, files as { name: string; code: string }[])).then((results) => reply(200, { results }), (e: Error) => { transform = null; reply(500, { error: e.message.slice(0, 300) }); });
        });
      });
    },
  };
}
