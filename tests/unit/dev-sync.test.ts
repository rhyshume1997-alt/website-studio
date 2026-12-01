// D-028: the dev-only sync endpoint drops the dev server's cached modules for one project file. It
// must need the service's secret, stay inside the project, and never change any file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { handleSync } from '../../src/integration/index.ts';
import { ChangeStore } from '../../src/core/changes.ts';
import { ProjectFiles } from '../../src/core/project.ts';
import { planEdit } from '../../src/core/styles.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';

const TOKEN = randomUUID() + randomUUID();
function project() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-sync-')));
  mkdirSync(join(root, 'src/pages'), { recursive: true });
  writeFileSync(join(root, 'src/pages/index.astro'), '<h1 class="t">Hi</h1>\n<style>\n  .t {\n    color: red;\n  }\n</style>\n');
  writeFileSync(join(root, '..', `outside-${randomUUID()}.astro`), 'x');
  return root;
}
function fakeServer() {
  const invalidated: string[] = [];
  const graph = (env: string) => ({
    getModulesByFile: (file: string) => (file.endsWith('/src/pages/index.astro') ? new Set([`${env}:a`, `${env}:b`]) : undefined),
    invalidateModule: (m: unknown) => { invalidated.push(String(m)); },
  });
  return { server: { middlewares: { use() {} }, environments: { client: { moduleGraph: graph('client') }, ssr: { moduleGraph: graph('ssr') } } }, invalidated };
}
function call(server: unknown, root: string, token: string | undefined, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve) => {
    const req = Object.assign(new EventEmitter(), { method: 'POST', url: '/__website_studio/sync', headers: token === undefined ? {} : { 'x-ws-sync': token } });
    const res = { statusCode: 0, setHeader() {}, end(b?: string) { resolve({ status: res.statusCode, body: JSON.parse(b ?? '{}') }); } };
    handleSync(server as never, req as never, res as never, { projectRoot: root, token: TOKEN });
    req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  });
}

test('sync: drops the cached modules for one project file in every environment, and changes no file', async () => {
  const root = project();
  const before = readFileSync(join(root, 'src/pages/index.astro'), 'utf8');
  const { server, invalidated } = fakeServer();
  const r = await call(server, root, TOKEN, { file: 'src/pages/index.astro' });
  assert.equal(r.status, 200);
  assert.equal(r.body.invalidated, 4);
  assert.deepEqual(invalidated.sort(), ['client:a', 'client:b', 'ssr:a', 'ssr:b']);
  assert.equal(readFileSync(join(root, 'src/pages/index.astro'), 'utf8'), before);
});

test('sync: refused without the secret, with a wrong secret, or for paths outside the project', async () => {
  const root = project();
  const { server, invalidated } = fakeServer();
  assert.equal((await call(server, root, undefined, { file: 'src/pages/index.astro' })).status, 403);
  assert.equal((await call(server, root, 'x'.repeat(TOKEN.length), { file: 'src/pages/index.astro' })).status, 403);
  assert.equal((await call(server, root, TOKEN.slice(1), { file: 'src/pages/index.astro' })).status, 403);
  const outside = (await call(server, root, TOKEN, { file: '../' + 'outside.astro' })).status;
  assert.ok(outside === 400 || outside === 404, `outside path refused (${outside})`);
  assert.equal((await call(server, root, TOKEN, { file: join(root, 'src/pages/index.astro') })).status, 400, 'absolute paths are refused');
  assert.equal((await call(server, root, TOKEN, { file: 'src/pages/missing.astro' })).status, 404);
  assert.equal(invalidated.length, 0, 'nothing invalidated by a refused call');
});

test('verification outcomes: verified, mismatch and not-ready are recorded distinctly and must agree with ok', async () => {
  const root = project();
  const files = new ProjectFiles(root);
  const store = new ChangeStore(join(root, '..', `log-${randomUUID()}`, 'changes.jsonl'));
  const idx = indexAstro(readFileSync(join(root, 'src/pages/index.astro'), 'utf8'));
  const el = idx.elements.find((e) => e.tag === 'h1')!;
  const op = planEdit(files, { kind: 'style', id: makeId('src/pages/index.astro', el.offset, idx.hash8), property: 'color', value: 'blue', media: null });
  const [p] = store.propose('t', files, [op]);
  const c = await store.apply(p.id, 't', files);
  assert.equal(store.recordVerification('t', c.id, false, 'preview never updated', 'not-ready').outcome, 'not-ready');
  assert.equal(store.history('t').find((x) => x.id === c.id)!.verification!.outcome, 'not-ready');
  assert.throws(() => store.recordVerification('t', c.id, true, 'x', 'mismatch'), /disagree/);
  assert.throws(() => store.recordVerification('t', c.id, false, 'x', 'verified'), /disagree/);
  assert.throws(() => store.recordVerification('t', c.id, false, 'x', 'bogus' as never), /Unknown verification outcome/);
  assert.equal(store.recordVerification('t', c.id, false, 'red shown', 'mismatch').outcome, 'mismatch');
  assert.equal(store.recordVerification('t', c.id, true, 'ok').outcome, undefined, 'older callers still work');
});
