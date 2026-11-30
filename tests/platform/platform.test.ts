// Platform checks, written to be run on Windows by the owner (and run on Linux here):
// a project folder with spaces and accents, CRLF line endings, an accented page file name,
// simultaneous saves, an outside edit before saving, emergency stop, and persistence across a
// full Studio restart. Synthetic fixture only.
//
//   npm run build:ui && npm run test:platform
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium, type Browser, type Page } from 'playwright';
import { startStudio } from '../../src/service/server.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `platform-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const WORK = join(RUN, 'Studio Test Sites', 'café copy');
const FIX = join(REPO, 'fixtures/astro-basic');
const DATA = join(RUN, 'studio data');
const PAGE = join(WORK, 'src', 'pages', 'index.astro');
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

let studio: Awaited<ReturnType<typeof startStudio>>;
let browser: Browser;
let page: Page;
let csrf = '';
let projectId = '';
const evidence: Record<string, unknown> = {};

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  const r = await fetch(studio.origin + path, { method, headers: { Authorization: `Bearer ${studio.token}`, 'Content-Type': 'application/json', 'X-WS-CSRF': csrf }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
  return { status: r.status, data: await r.json() as any };
}
const h = <T>(fn: (w: { harness: any }, arg: any) => T, arg?: unknown) =>
  page.evaluate(([src, a]) => (0, eval)(`(${src})`)(window, a), [fn.toString(), arg] as [string, unknown]) as Promise<Awaited<T>>;
function idOf(rel: string, tag: string, cls?: string) {
  const src = readFileSync(join(WORK, rel), 'utf8');
  const idx = indexAstro(src);
  const el = idx.elements.find((e) => e.tag === tag && (!cls || e.classes.includes(cls)))!;
  return makeId(rel.split('\\').join('/'), el.offset, idx.hash8);
}
function toCrlf(dir: string) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) toCrlf(p);
    else if (['.astro', '.css', '.json', '.tsx'].includes(extname(n))) writeFileSync(p, readFileSync(p, 'utf8').replace(/\r?\n/g, '\r\n'));
  }
}
const bareLf = (t: string) => /[^\r]\n/.test(t) || t.startsWith('\n');
async function boot() {
  studio = await startStudio({ port: 0, dataDir: DATA, uiDir: join(REPO, 'ui/dist') });
  csrf = (await call('GET', '/api/session')).data.csrf;
}

before(async () => {
  mkdirSync(join(RUN, 'Studio Test Sites'), { recursive: true });
  cpSync(FIX, WORK, { recursive: true, filter: (s) => !/^[\\/](dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  writeFileSync(join(WORK, 'src', 'pages', 'café.astro'), '---\nimport Base from \'../layouts/Base.astro\';\n---\n<Base title="Café">\n  <h1 class="cafe-title">Café page</h1>\n</Base>\n\n<style>\n  .cafe-title {\n    color: #222222;\n  }\n</style>\n');
  toCrlf(join(WORK, 'src'));
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  await boot();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1700, height: 1000 } });
});

after(async () => {
  writeFileSync(join(RUN, 'platform-results.json'), JSON.stringify({
    meta: { commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim() ?? 'git not available', dirtyFiles: spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim().split('\n').filter(Boolean).length ?? 'git not available', node: process.version, platform: `${process.platform} ${process.arch}`, chromium: browser?.version(), viewport: '1700x1000, preview 1440', projectFolder: WORK, command: 'npm run test:platform' },
    evidence,
  }, null, 2));
  await browser?.close();
  await studio?.close();
});

test('a project folder with spaces and accents: approved, started, and an accented page file is selectable', async () => {
  const insp = await call('POST', '/api/projects/inspect', { path: WORK });
  const ok = await call('POST', '/api/projects/approve', { path: WORK, command: insp.data.proposedCommand, acknowledgedWarnings: insp.data.safety.warningsHash });
  projectId = ok.data.project.id;
  const start = await call('POST', `/api/projects/${projectId}/dev/start`);
  assert.equal(start.status, 200, JSON.stringify(start.data));
  await page.goto(`${studio.origin}/harness.html#token=${studio.token}&project=${projectId}`);
  await page.waitForFunction(() => (window as any).harness);
  await h((w) => w.harness.open(encodeURI('/café'), 1440));
  await h((w) => w.harness.setMode('edit'));
  await page.frameLocator('#preview').locator('h1.cafe-title').click();
  await page.waitForFunction(() => (window as any).harness.state.selected?.tag === 'h1');
  const sel = await h((w) => w.harness.state.selected);
  const insp2 = await call('POST', `/api/projects/${projectId}/inspect`, { id: sel.id });
  evidence.spacesAndAccents = { folder: WORK, command: insp.data.proposedCommand, selectedId: sel.id, file: insp2.data.inspection?.file, line: insp2.data.inspection?.line, label: insp2.data.inspection?.label };
  assert.equal(insp2.status, 200, JSON.stringify(insp2.data));
  assert.equal(insp2.data.inspection.file, 'src/pages/café.astro');
  assert.equal(insp2.data.inspection.label, 'editable text');
});

test('CRLF files: edits and inserted blocks keep Windows line endings; diffs stay one line', async () => {
  const id = idOf('src/pages/index.astro', 'a', 'btn');
  const p1 = await call('POST', `/api/projects/${projectId}/propose`, { edits: [{ kind: 'style', id, property: 'padding', value: '1rem 2rem' }] });
  const a1 = await call('POST', `/api/projects/${projectId}/proposals/${p1.data.proposals[0].id}/apply`);
  const p2 = await call('POST', `/api/projects/${projectId}/propose`, { edits: [{ kind: 'style', id: idOf('src/pages/index.astro', 'a', 'btn'), property: 'padding', value: '4px', media: '(max-width: 390px)' }] });
  const a2 = await call('POST', `/api/projects/${projectId}/proposals/${p2.data.proposals[0].id}/apply`);
  const text = readFileSync(PAGE, 'utf8');
  evidence.crlf = { firstDiff: p1.data.proposals[0].diff, linesRemoved: p1.data.proposals[0].linesRemoved, linesAdded: p1.data.proposals[0].linesAdded, applied: [a1.status, a2.status], bareLfInFile: bareLf(text) };
  assert.equal(p1.data.proposals[0].linesRemoved, 1);
  assert.equal(p1.data.proposals[0].linesAdded, 1);
  assert.deepEqual([a1.status, a2.status], [200, 200]);
  assert.equal(bareLf(text), false, 'no bare LF line endings were introduced');
  assert.match(text, /@media \(max-width: 390px\) \{\r\n/);
});

test('simultaneous saves to one file through the service: one saved, one refused, nothing mixed', async () => {
  const id = idOf('src/pages/index.astro', 'p', 'lede');
  const pa = await call('POST', `/api/projects/${projectId}/propose`, { edits: [{ kind: 'text', id, text: 'Lede from save A' }] });
  const pb = await call('POST', `/api/projects/${projectId}/propose`, { edits: [{ kind: 'text', id, text: 'Lede from save B' }] });
  const [ra, rb] = await Promise.all([
    call('POST', `/api/projects/${projectId}/proposals/${pa.data.proposals[0].id}/apply`),
    call('POST', `/api/projects/${projectId}/proposals/${pb.data.proposals[0].id}/apply`),
  ]);
  const text = readFileSync(PAGE, 'utf8');
  evidence.simultaneous = { statuses: [ra.status, rb.status], codes: [ra.data.code, rb.data.code], hasA: text.includes('save A'), hasB: text.includes('save B') };
  assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
  assert.equal(Number(text.includes('save A')) + Number(text.includes('save B')), 1);
});

test('an outside edit between review and approval: refused, outside edit kept', async () => {
  const id = idOf('src/pages/index.astro', 'h1');
  const p = await call('POST', `/api/projects/${projectId}/propose`, { edits: [{ kind: 'text', id, text: 'Studio heading' }] });
  const outside = readFileSync(PAGE, 'utf8').replace('Book a visit', 'Book a visit (edited outside Studio)');
  writeFileSync(PAGE, outside);
  const r = await call('POST', `/api/projects/${projectId}/proposals/${p.data.proposals[0].id}/apply`);
  evidence.outsideEdit = { status: r.status, code: r.data.code };
  assert.equal(r.status, 409);
  assert.equal(readFileSync(PAGE, 'utf8'), outside);
});

test('emergency stop ends the dev server; it can be started again', async () => {
  const dev = await call('GET', `/api/projects/${projectId}/dev`);
  const port = Number(new URL(dev.data.previewOrigin).port);
  const stop = await call('POST', '/api/stop');
  const listening = await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);
  const after = await call('GET', `/api/projects/${projectId}/dev`);
  const again = await call('POST', `/api/projects/${projectId}/dev/start`);
  evidence.emergencyStop = { port, stopped: stop.data.stopped, stillListening: listening, statusAfter: after.data.status, restartStatus: again.status };
  assert.equal(listening, false);
  assert.equal(after.data.status, 'stopped');
  assert.equal(again.status, 200);
  await call('POST', `/api/projects/${projectId}/dev/stop`);
});

test('a full Studio restart keeps projects and the change log; revert still works', async () => {
  const before = (await call('GET', `/api/projects/${projectId}/changes`)).data.changes;
  const firstSaved = before.find((c: any) => c.status === 'saved' && c.kind === 'edit');
  await call('POST', `/api/projects/${projectId}/changes/${firstSaved.id}/verification`, { ok: true, detail: 'recorded before restart' });
  const oldToken = studio.token;
  const t0 = Date.now();
  await studio.close();
  const closeMs = Date.now() - t0;
  await boot();
  const projects = (await call('GET', '/api/projects')).data.projects;
  const after = (await call('GET', `/api/projects/${projectId}/changes`)).data.changes;
  const kept = after.find((c: any) => c.id === firstSaved.id);
  const rev = await call('POST', `/api/projects/${projectId}/changes/${firstSaved.id}/revert`);
  const applied = await call('POST', `/api/projects/${projectId}/proposals/${rev.data.proposal?.id}/apply`);
  const start = await call('POST', `/api/projects/${projectId}/dev/start`);
  await call('POST', `/api/projects/${projectId}/dev/stop`);
  evidence.restart = { closeMs, newSessionKey: studio.token !== oldToken, projectKept: projects.some((p: any) => p.id === projectId), changesBefore: before.length, changesAfter: after.length, keptStatus: kept?.status, keptVerification: kept?.verification?.detail, revertDiff: rev.data.proposal?.diff, revertApplied: applied.status, devStartAfterRestart: start.status, bareLfAfterRevert: bareLf(readFileSync(PAGE, 'utf8')) };
  assert.ok(closeMs < 5000, `Studio shut down in ${closeMs} ms`);
  assert.ok(studio.token !== oldToken);
  assert.ok(projects.some((p: any) => p.id === projectId));
  assert.equal(after.length, before.length);
  assert.equal(kept.status, 'saved');
  assert.equal(kept.verification.detail, 'recorded before restart');
  assert.equal(applied.status, 200);
  assert.match(readFileSync(PAGE, 'utf8'), /padding: 0\.75rem 1\.25rem;\r\n/);
  assert.equal(bareLf(readFileSync(PAGE, 'utf8')), false);
  assert.equal(start.status, 200);
});
