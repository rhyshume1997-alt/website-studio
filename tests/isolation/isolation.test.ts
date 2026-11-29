// Client isolation: the safety scan blocks or warns before a site starts, and outside requests
// from the preview (browser) and dev server (Node) are blocked and reported. Uses a deliberately
// risky copy of the synthetic fixture. No real client site is involved.
//
//   npm run build:ui && npm run test:isolation
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium, type Browser, type Page } from 'playwright';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `isolation-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const WORK = join(RUN, 'risky site copy');
const FIX = join(REPO, 'fixtures/astro-basic');
const DATA = join(RUN, 'studio-data');
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

let studio: Awaited<ReturnType<typeof startStudio>>;
let browser: Browser;
let page: Page;
let csrf = '';
const requests: string[] = [];
const outcome = new Map<string, string>();
const navigations: string[] = [];
const consoleNotes: string[] = [];
const evidence: Record<string, unknown> = {};

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  const r = await fetch(studio.origin + path, { method, headers: { Authorization: `Bearer ${studio.token}`, 'Content-Type': 'application/json', 'X-WS-CSRF': csrf }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
  return { status: r.status, data: await r.json() as any };
}
const h = <T>(fn: (w: { harness: any }, arg: any) => T, arg?: unknown) =>
  page.evaluate(([src, a]) => (0, eval)(`(${src})`)(window, a), [fn.toString(), arg] as [string, unknown]) as Promise<Awaited<T>>;

before(async () => {
  mkdirSync(RUN, { recursive: true });
  cpSync(FIX, WORK, { recursive: true, filter: (s) => !/^[\\/](dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  // Make the copy risky in the ways a real site copy might be.
  const pageFile = join(WORK, 'src/pages/index.astro');
  let src = readFileSync(pageFile, 'utf8');
  src = src.replace("const showNotice = true;", "const showNotice = true;\nlet remote = 'not tried';\ntry { await fetch('https://example.com/data.json'); remote = 'fetched'; } catch { remote = 'blocked'; }");
  src = src.replace('<section class="island">', `<p class="remote">{remote}</p>
  <script is:inline src="https://example.com/analytics.js"></script>
  <img class="pixel" src="https://example.com/pixel.png" alt="" width="1" height="1" />
  <form class="enquiry" action="https://formspree.io/f/test" method="post"><button type="submit">Send</button></form>
  <a class="external" href="https://example.com/">Outside link</a>
  <section class="island">`);
  writeFileSync(pageFile, src);
  writeFileSync(join(WORK, '.env'), 'SECRET_API_KEY=not-a-real-key-but-treated-as-one\n');
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  studio = await startStudio({ port: 0, dataDir: DATA, uiDir: join(REPO, 'ui/dist') });
  writeFileSync(join(DATA, 'netguard.log'), '');
  csrf = (await call('GET', '/api/session')).data.csrf;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1700, height: 1000 } });
  page.on('request', (r) => requests.push(r.url()));
  // An attempted request is not the same as one that left the browser: record how each ended.
  page.on('requestfailed', (r) => outcome.set(r.url(), `failed: ${r.failure()?.errorText}`));
  page.on('requestfinished', (r) => outcome.set(r.url(), 'finished'));
  page.on('framenavigated', (f) => { if (f !== page.mainFrame()) navigations.push(`${new Date().toISOString().slice(11, 23)} ${f.url()}`); });
  page.on('console', (m) => { if (/violates|Blocked|navigat/i.test(m.text())) consoleNotes.push(m.text().slice(0, 200)); });
});

after(async () => {
  writeFileSync(join(RUN, 'isolation-results.json'), JSON.stringify({
    meta: { commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim() ?? 'git not available', dirtyFiles: spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim() ?? 'git not available'.split('\n').filter(Boolean).length, node: process.version, platform: `${process.platform} ${process.arch}`, chromium: browser?.version(), viewport: '1700x1000, preview 1440', command: 'npm run test:isolation' },
    evidence,
  }, null, 2));
  await browser?.close();
  await studio?.close();
});

let projectId = '';

test('a copy with an .env file cannot be approved; the safety scan explains why', async () => {
  const insp = await call('POST', '/api/projects/inspect', { path: WORK });
  const approve = await call('POST', '/api/projects/approve', { path: WORK, command: insp.data.proposedCommand, acknowledgedWarnings: insp.data.safety.warningsHash });
  evidence.withEnvFile = { blocking: insp.data.safety.blocking, findings: insp.data.safety.findings, approveStatus: approve.status, approveError: approve.data.error };
  assert.ok(insp.data.safety.findings.some((f: any) => f.severity === 'block' && f.file === '.env'));
  assert.equal(approve.status, 400);
  assert.equal(approve.data.code, 'unsafe_project');
});

test('without the .env file: warnings must be acknowledged as an exact list before approval', async () => {
  rmSync(join(WORK, '.env'));
  const insp = await call('POST', '/api/projects/inspect', { path: WORK });
  const kinds = insp.data.safety.findings.map((f: any) => f.kind).sort();
  const noAck = await call('POST', '/api/projects/approve', { path: WORK, command: insp.data.proposedCommand });
  const wrongAck = await call('POST', '/api/projects/approve', { path: WORK, command: insp.data.proposedCommand, acknowledgedWarnings: 'not-the-list' });
  const ok = await call('POST', '/api/projects/approve', { path: WORK, command: insp.data.proposedCommand, acknowledgedWarnings: insp.data.safety.warningsHash });
  projectId = ok.data.project?.id;
  evidence.warnings = { kinds, findings: insp.data.safety.findings, noAck: noAck.status, wrongAck: wrongAck.status, withAck: ok.status };
  for (const k of ['git-remote', 'live-form', 'remote-request', 'remote-script']) assert.ok(kinds.includes(k), `expected a ${k} warning, got ${kinds.join(', ')}`);
  assert.equal(insp.data.safety.blocking, 0);
  assert.equal(noAck.status, 400);
  assert.equal(wrongAck.status, 400);
  assert.equal(ok.status, 200);
});

test('outside requests from the preview are blocked by the browser and reported; server-side fetch blocked by the network guard', async () => {
  const start = await call('POST', `/api/projects/${projectId}/dev/start`);
  assert.equal(start.status, 200, JSON.stringify(start.data));
  await page.goto(`${studio.origin}/harness.html#token=${studio.token}&project=${projectId}`);
  await page.waitForFunction(() => (window as any).harness);
  await h((w) => w.harness.open('/', 1440));
  // On a brand-new copy Vite pre-bundles dependencies on first load and then reloads the page once.
  // Wait until no new page load has happened for 2 seconds.
  for (let last = -1, now = await h((w) => w.harness.state.readyCount); now !== last; ) {
    last = now;
    await page.waitForTimeout(2000);
    now = await h((w) => w.harness.state.readyCount);
  }
  evidence.previewLoads = await h((w) => w.harness.state.readyCount);
  const frame = (await (await page.$('#preview'))!.contentFrame())!;
  // Things the page tries itself (script, image) plus things code or a visitor might do.
  navigations.push('--- probing starts');
  const fetchResult = await frame.evaluate(() => fetch('https://example.com/api').then(() => 'reached', (e) => `refused: ${e.message}`));
  await h((w) => w.harness.setMode('browse'));
  await page.waitForTimeout(300);
  navigations.push('--- popup');
  const popup = await frame.evaluate(() => { const w = window.open('https://example.com/popup'); return w === null ? 'blocked' : 'opened'; });
  navigations.push('--- outside link');
  await frame.locator('a.external').click();
  navigations.push('--- form');
  await frame.evaluate(() => (document.querySelector('form.enquiry') as HTMLFormElement).requestSubmit());
  await page.waitForTimeout(2000);
  const fromBridge = await h((w) => w.harness.state.blocked.map((b: any) => ({ url: b.url, directive: b.directive })));
  const fromBrowserReports = (await call('GET', `/api/projects/${projectId}/blocked-requests`)).data.blocked;
  const blocked = [...fromBridge, ...fromBrowserReports];
  const remoteText = await page.frameLocator('#preview').locator('p.remote').textContent().catch(() => '(navigated away)');
  const outside = requests.filter((u) => /example\.com|formspree\.io/.test(u)).map((u) => ({ url: u, outcome: outcome.get(u) ?? 'no outcome recorded' }));
  const devNet = readFileSync(join(DATA, 'netguard.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const pagesOpen = browser.contexts()[0].pages().length;
  await page.screenshot({ path: join(RUN, 'isolation-blocked.png') });
  evidence.blocking = { navigations, consoleNotes, fromBridge, fromBrowserReports, fetchResult, popup, blockedReported: blocked, serverSideFetchResult: remoteText, browserRequestsToOutside: outside, devServerNetguard: devNet, pagesOpen };
  assert.match(fetchResult, /^refused/);
  assert.equal(popup, 'blocked');
  const directives = blocked.map((b: any) => `${b.directive} ${b.url}`).join('\n');
  assert.ok(!navigations.some((n) => n.includes('chrome-error')), 'the preview stayed on the page');
  assert.match(directives, /script-src-elem https:\/\/example\.com\/analytics\.js/);
  assert.match(directives, /img-src https:\/\/example\.com\/pixel\.png/);
  assert.match(directives, /connect-src https:\/\/example\.com\/api/);
  assert.match(directives, /form-action https:\/\/formspree\.io\/f\/test/);
  assert.match(directives, /navigation https:\/\/example\.com\//);
  // Requests the browser attempted were all refused by the policy before leaving it.
  // Playwright reports a policy block as "csp" (Chrome's ERR_BLOCKED_BY_CSP); none finished.
  assert.ok(outside.every((o) => o.outcome === 'failed: csp' || o.outcome === 'failed: net::ERR_BLOCKED_BY_CSP'), JSON.stringify(outside));
  assert.equal(remoteText, 'blocked', 'the server-side fetch in the page frontmatter was refused');
  assert.ok(devNet.some((e: any) => e.host === 'example.com' && e.action === 'BLOCKED'), 'the dev server network guard logged it');
  assert.equal(pagesOpen, 1);
});

test('re-checked before every start: a new .env file blocks start; new warnings need re-approval', async () => {
  await call('POST', `/api/projects/${projectId}/dev/stop`);
  writeFileSync(join(WORK, '.env.local'), 'TOKEN=added-after-approval\n');
  const blockedStart = await call('POST', `/api/projects/${projectId}/dev/start`);
  rmSync(join(WORK, '.env.local'));
  writeFileSync(join(WORK, 'customers.csv'), 'name,email\nSynthetic Person,synthetic@example.invalid\n');
  const changedStart = await call('POST', `/api/projects/${projectId}/dev/start`);
  rmSync(join(WORK, 'customers.csv'));
  const okStart = await call('POST', `/api/projects/${projectId}/dev/start`);
  await call('POST', `/api/projects/${projectId}/dev/stop`);
  evidence.recheck = { newEnvFile: [blockedStart.status, blockedStart.data.code, blockedStart.data.error], newWarning: [changedStart.status, changedStart.data.code], afterRemoval: okStart.status };
  assert.equal(blockedStart.status, 409);
  assert.equal(blockedStart.data.code, 'unsafe_project');
  assert.equal(changedStart.status, 409);
  assert.equal(changedStart.data.code, 'safety_changed');
  assert.equal(okStart.status, 200);
});
