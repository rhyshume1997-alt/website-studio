// Unit tests for the dev-only "settle after save" endpoint (src/integration/settle.ts), against a
// stand-in for Vite's dev server. The e2e suite covers it against a real Astro dev server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { settlePlugin, SETTLE_PATH, STYLE_MODULE, type SettleServer } from '../../src/integration/settle.ts';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-settle-')));
mkdirSync(join(root, 'src', 'pages'), { recursive: true });
writeFileSync(join(root, 'src', 'pages', 'index.astro'), '<h1>Hi</h1>\n');
const pageAbs = join(root, 'src', 'pages', 'index.astro').replace(/\\/g, '/');
const NONCE = ['n', 'o', 'n', 'c', 'e'].join('') + '-for-tests';

interface Mod { id: string | null; file: string | null }

function fakeServer() {
  const mods: Mod[] = [
    { id: '/x/src/styles/tailwind.css', file: '/x/src/styles/tailwind.css' },
    { id: `${pageAbs}?astro&type=style&index=0&lang.css`, file: pageAbs },
    { id: pageAbs, file: pageAbs },
    { id: '/x/src/scripts/app.ts', file: '/x/src/scripts/app.ts' },
  ];
  const invalidated: string[] = [];
  const pending = new Map<string, { request: Promise<unknown> }>();
  const env = {
    _pendingRequests: pending,
    moduleGraph: {
      idToModuleMap: new Map(mods.map((m) => [m.id!, m])),
      getModulesByFile: (f: string) => new Set(mods.filter((m) => m.file === f)),
      invalidateModule: (m: Mod) => { invalidated.push(m.id!); },
    },
  };
  let handler: ((req: unknown, res: unknown, next: () => void) => void) | null = null;
  const server = { middlewares: { use: (fn: typeof handler) => { handler = fn; } }, environments: { client: env } } as unknown as SettleServer;
  return { server, invalidated, pending, call: (body: unknown, method = 'POST', url = SETTLE_PATH) => new Promise<{ status: number; body: Record<string, unknown> | null; next: boolean }>((resolve) => {
    const req = Object.assign(new EventEmitter(), { method, url });
    const res = { statusCode: 0, setHeader() {}, end(b?: string) { resolve({ status: this.statusCode, body: b ? JSON.parse(b) : null, next: false }); } };
    handler!(req, res, () => resolve({ status: 0, body: null, next: true }));
    setImmediate(() => { req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))); req.emit('end'); });
  }) };
}

function setup(limits = { hmrWaitMs: 400, drainWaitMs: 400 }) {
  const plugin = settlePlugin(root, NONCE, limits);
  const f = fakeServer();
  plugin.configureServer(f.server);
  return { plugin, ...f };
}

test('settle: recognises stylesheet modules and nothing else', () => {
  for (const id of ['/a/b.css', '/a/b.scss?direct', '/p/index.astro?astro&type=style&index=0&lang.css', '/c/X.vue?vue&type=style&index=0&lang.css']) assert.ok(STYLE_MODULE.test(id), id);
  for (const id of ['/a/b.ts', '/p/index.astro', '/p/index.astro?astro&type=script&index=0&lang.ts', '/a/cssish.js']) assert.ok(!STYLE_MODULE.test(id), id);
});

test('settle: passes other requests on and refuses bad ones', async () => {
  const s = setup();
  assert.equal((await s.call({}, 'GET', '/')).next, true);
  assert.equal((await s.call({}, 'GET')).status, 405);
  assert.equal((await s.call('{not json')).status, 400);
  assert.equal((await s.call({ nonce: 'wrong', files: ['src/pages/index.astro'], since: 1 })).status, 403);
  assert.equal((await s.call({ files: ['src/pages/index.astro'], since: 1 })).status, 403);
  assert.equal((await s.call({ nonce: NONCE, files: [], since: 1 })).status, 400);
  assert.equal((await s.call({ nonce: NONCE, files: ['src/pages/index.astro'] })).status, 400);
  assert.equal((await s.call({ nonce: NONCE, files: ['../outside.astro'], since: 1 })).status, 400);
  assert.equal((await s.call({ nonce: NONCE, files: [join(root, 'src/pages/index.astro')], since: 1 })).status, 400);
  assert.equal((await s.call({ nonce: NONCE, files: new Array(51).fill('src/pages/index.astro'), since: 1 })).status, 400);
  assert.deepEqual(s.invalidated, [], 'nothing is invalidated for a refused request');
});

test('settle: waits for the dev server to process the save, then drops stylesheets and the saved file', async () => {
  const s = setup({ hmrWaitMs: 3000, drainWaitMs: 3000 });
  const since = Date.now();
  const started = Date.now();
  // Vite reports the update a little later, as it would after the watcher event.
  setTimeout(() => s.plugin.hotUpdate.handler({ file: pageAbs }), 150);
  const r = await s.call({ nonce: NONCE, files: ['src/pages/index.astro'], since });
  assert.equal(r.status, 200);
  assert.ok(Date.now() - started >= 140, 'waited for the update');
  assert.deepEqual(r.body?.unprocessed, []);
  assert.equal(r.body?.busy, false);
  assert.ok(s.invalidated.includes('/x/src/styles/tailwind.css'));
  assert.ok(s.invalidated.includes(`${pageAbs}?astro&type=style&index=0&lang.css`));
  assert.ok(s.invalidated.includes(pageAbs), 'the saved file itself');
  assert.ok(!s.invalidated.includes('/x/src/scripts/app.ts'), 'unrelated scripts are kept');
});

test('settle: an update seen before this save does not count', async () => {
  const s = setup();
  s.plugin.hotUpdate.handler({ file: pageAbs });
  await new Promise((r) => setTimeout(r, 5));
  const r = await s.call({ nonce: NONCE, files: ['src/pages/index.astro'], since: Date.now() });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body?.unprocessed, ['src/pages/index.astro'], 'reported, and caches are still dropped');
  assert.ok(s.invalidated.length > 0);
});

test('settle: lets in-flight requests finish before dropping caches', async () => {
  const s = setup({ hmrWaitMs: 400, drainWaitMs: 3000 });
  let finished = 0;
  s.pending.set('/src/styles/tailwind.css', { request: new Promise((r) => setTimeout(() => { finished = Date.now(); s.pending.delete('/src/styles/tailwind.css'); r(null); }, 200)) });
  // On Windows and macOS, Vite's path may differ in letter case from Studio's.
  s.plugin.hotUpdate.handler({ file: process.platform === 'linux' ? pageAbs : pageAbs.toUpperCase() });
  const r = await s.call({ nonce: NONCE, files: ['src/pages/index.astro'], since: 0 });
  assert.equal(r.status, 200);
  assert.ok(finished > 0, 'the in-flight request finished first');
  assert.equal(r.body?.busy, false);
  assert.deepEqual(r.body?.unprocessed, []);
});

test('settle: gives up waiting on a request that never ends, and says so', async () => {
  const s = setup({ hmrWaitMs: 100, drainWaitMs: 150 });
  s.pending.set('/stuck.css', { request: new Promise(() => undefined) });
  const r = await s.call({ nonce: NONCE, files: ['src/pages/index.astro'], since: Date.now() + 60_000 });
  assert.equal(r.status, 200);
  assert.equal(r.body?.busy, true);
  assert.ok(s.invalidated.length > 0, 'caches are dropped anyway');
});
