// Opening a site from a link (D-032), through the real Studio interface:
//   1. a git repository (a local copy of the fixture standing in for GitHub): copied without its
//      push link or .env file, checked, approved, started and shown in the preview;
//   2. a live website (served on 127.0.0.1 by this test): rebuilt as an Astro project, approved,
//      started, shown with its stylesheet, image and literal braces, then a text edit is approved
//      and verified;
//   3. an AI agent with its own key (D-033) copies a repository not on the owner's list; it waits
//      until the owner allows it, then the agent edits it and approves the change itself.
// Test seams: local sources are allowed, copies go under test-artifacts/, and "npm install" copies
// the fixture's node_modules (no registry access). git and Chromium run for real.
//
//   npm run build:ui && npm run test:e2e
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser, type Page } from 'playwright';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `import-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const FIX = join(REPO, 'fixtures/astro-basic');
const SOURCE = join(RUN, 'source-repo');
const WORK = join(RUN, 'StudioWork');
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

let studio: Awaited<ReturnType<typeof startStudio>>;
let browser: Browser;
let page: Page;
let site: Server;
let siteUrl = '';
const posts: string[] = [];
const installs: string[] = [];
const evidence: Record<string, unknown> = {};
const consoleProblems: string[] = [];

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const shell = (title: string, main: string) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<meta name="description" content="A bakery {test}">
<link rel="stylesheet" href="/css/site.css"><link rel="icon" href="/img/icon.png" type="image/png">
<style>.lede{font-size:18px}</style>
<script>navigator.sendBeacon && navigator.sendBeacon('/track', 'visit'); fetch('/track', { method: 'POST', body: 'x' }).catch(() => {});</script>
</head><body class="site">
<header class="top"><a href="/">Home</a> <a href="/about">About</a></header>
${main}
<footer class="foot">Made with flour</footer>
<script>document.body.dataset.js = 'ran';</script>
</body></html>`;

function git(args: string[], cwd: string) {
  const r = spawnSync('git', ['-c', 'user.name=Studio test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

before(async () => {
  mkdirSync(RUN, { recursive: true });
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  // The "GitHub" repository: the fixture without node_modules, plus an .env file that must not be copied.
  cpSync(FIX, SOURCE, { recursive: true, filter: (s) => !/^[\\/](node_modules|dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  writeFileSync(join(SOURCE, '.env'), 'PRIVATE_THING=not-for-copies\n');
  git(['init', '-q', '-b', 'main'], SOURCE);
  git(['add', '-A'], SOURCE);
  git(['add', '-f', '.env'], SOURCE);
  git(['commit', '-q', '-m', 'fixture'], SOURCE);

  site = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { posts.push(`${req.method} ${req.url}`); res.writeHead(204).end(); return; }
    const url = req.url ?? '/';
    if (url === '/') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(shell('Fixture bakery', '<main><section class="hero"><h1>Fixture bakery {open daily}</h1><p class="lede">Bread baked each morning.</p><img class="loaf" src="/img/loaf.png" alt="A loaf" onclick="alert(1)"></section></main>'));
    if (url === '/about') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(shell('About the bakery', '<main><h1>About us</h1><p>Family run since 1990.</p></main>'));
    if (url === '/css/site.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end(':root { --brand: #7c2d12; }\nh1 { color: var(--brand); }\n.hero { background: url(../img/bg.png) repeat; padding: 24px; }\n');
    if (url.startsWith('/img/')) return void res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    res.writeHead(404).end('not found');
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  siteUrl = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;

  studio = await startStudio({
    port: 0, dataDir: join(RUN, 'studio-data'), uiDir: join(REPO, 'ui/dist'), agents: true,
    imports: {
      allowLocalSources: true,
      parent: WORK,
      tools: { async install(folder, command) { installs.push(`${command} ${folder}`); await cp(join(FIX, 'node_modules'), join(folder, 'node_modules'), { recursive: true }); } },
    },
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('console', (m) => { if (m.type() === 'error') consoleProblems.push(m.text()); });
  page.on('pageerror', (e) => consoleProblems.push(`pageerror: ${e.message}`));
  await page.goto(`${studio.origin}/#token=${studio.token}`);
  await page.waitForFunction(() => !location.hash.includes('token='));
});

after(async () => {
  writeFileSync(join(RUN, 'import-results.json'), JSON.stringify({
    meta: { commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim(), node: process.version, platform: `${process.platform} ${process.arch}`, chromium: browser?.version(), viewport: '1600x1000', command: 'npm run test:e2e' },
    evidence, consoleProblems,
  }, null, 2));
  await browser?.close();
  await studio?.close();
  await new Promise<void>((r) => (site ? site.close(() => r()) : r()));
  console.log(`Evidence: ${RUN}`);
});

async function approveAndStart() {
  await page.waitForSelector('.approve pre');
  const ack = page.getByLabel('I have reviewed these warnings for this isolated copy.');
  if (await ack.count()) await ack.check();
  await page.getByRole('button', { name: 'Approve this folder and command' }).click();
  await page.getByRole('button', { name: 'Start dev server' }).first().click();
  await page.waitForSelector('.status-running', { timeout: 90_000 });
}

test('a repository link: copied without its push link or .env, approved, started and shown in the preview', async () => {
  const sourceHead = git(['rev-parse', 'HEAD'], SOURCE).trim();
  await page.getByRole('tab', { name: 'A link (GitHub or website)' }).click();
  await page.getByLabel('Link', { exact: true }).fill(pathToFileURL(SOURCE).href);
  await page.getByRole('button', { name: 'Check link' }).click();
  await page.getByRole('button', { name: 'Copy and set up' }).click();
  await page.waitForSelector('.import-job .ok-text', { timeout: 240_000 });
  const steps = await page.locator('.import-job .steps li').allTextContents();
  evidence.repoSteps = steps;
  assert.equal(steps.length, 5);
  assert.ok(steps.every((s) => s.startsWith('✓')), steps.join('\n'));

  const copy = join(WORK, 'source-repo');
  assert.equal(existsSync(join(copy, '.env')), false, '.env left out');
  assert.equal(existsSync(join(copy, 'src/pages/index.astro')), true);
  assert.equal(git(['remote'], copy).trim(), '', 'no remote in the copy');
  assert.equal(git(['rev-list', '--count', 'HEAD'], copy).trim(), '1', 'latest version only');
  assert.equal(git(['rev-parse', 'HEAD'], SOURCE).trim(), sourceHead, 'the original is untouched');
  assert.equal(existsSync(join(SOURCE, '.env')), true);
  assert.deepEqual(installs, [`ci ${copy}`]);

  const command = await page.locator('.approve pre').textContent();
  evidence.repoCommand = command;
  assert.ok((command ?? '').includes(copy), command ?? '');
  await approveAndStart();
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  await frame.locator('a.btn').waitFor();
  await page.waitForSelector('.tree li');
  await page.screenshot({ path: join(RUN, '01-repo-opened.png') });
  await page.getByRole('button', { name: 'Stop dev server' }).click();
  await page.waitForSelector('.status-stopped', { timeout: 15_000 });
});

test('a website link: rebuilt as an Astro project, approved, previewed, then a text edit is approved and verified', async () => {
  await page.getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('tab', { name: 'A link (GitHub or website)' }).click();
  await page.getByLabel('Link', { exact: true }).fill(siteUrl);
  await page.getByRole('button', { name: 'Check link' }).click();
  await page.getByText('Is it built from a GitHub repository?').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Rebuild as an Astro project' }).isDisabled(), true, 'needs the ownership tick');
  await page.getByLabel('Pages to rebuild').fill('5');
  await page.getByLabel(/I own this site/).check();
  await page.getByRole('button', { name: 'Rebuild as an Astro project' }).click();
  await page.waitForSelector('.import-job .ok-text, .import-job .error-text', { timeout: 120_000 });
  const steps = await page.locator('.import-job .steps li').allTextContents();
  const notes = await page.locator('.import-job .hint').allTextContents();
  evidence.rebuildSteps = steps;
  evidence.rebuildNotes = notes;
  assert.ok(steps.every((s) => s.startsWith('✓')), `${steps.join('\n')}\n${await page.locator('.import-job').textContent()}`);
  assert.deepEqual(posts, [], 'the browser never posted to the live site');

  const copy = join(WORK, '127.0.0.1-rebuilt');
  const files = (dir: string, rel = ''): string[] => readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((d) => (d.name === 'node_modules' ? [] : d.isDirectory() ? files(dir, rel ? `${rel}/${d.name}` : d.name) : [rel ? `${rel}/${d.name}` : d.name]));
  const list = files(copy).sort();
  evidence.rebuiltFiles = list;
  for (const f of ['src/pages/index.astro', 'src/pages/about.astro', 'src/layouts/Site.astro', 'src/components/SiteHeader.astro', 'src/components/SiteFooter.astro', 'package.json', 'astro.config.mjs']) assert.ok(list.includes(f), f);
  assert.ok(list.some((f) => /^src\/styles\/site\/site-[0-9a-f]{8}\.css$/.test(f)), 'stylesheet');
  assert.ok(list.filter((f) => f.startsWith('public/site-assets/')).length >= 2, 'images');
  const index = readFileSync(join(copy, 'src/pages/index.astro'), 'utf8');
  assert.ok(!/<script(?![^>]*ld\+json)/.test(index) && !/onclick/.test(index), 'scripts and handlers removed');

  await approveAndStart();
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  await frame.locator('p.lede').waitFor();
  const shown = await frame.locator('body').evaluate((b) => ({
    h1: b.querySelector('h1')?.textContent,
    h1Colour: getComputedStyle(b.querySelector('h1')!).color,
    imageLoaded: (b.querySelector('img.loaf') as HTMLImageElement).naturalWidth > 0,
    imageSrc: b.querySelector('img.loaf')?.getAttribute('src'),
    background: getComputedStyle(b.querySelector('.hero')!).backgroundImage,
    scriptRan: b.dataset.js ?? null,
    header: b.querySelector('header.top')?.textContent?.trim(),
  }));
  evidence.rebuiltShown = shown;
  assert.equal(shown.h1, 'Fixture bakery {open daily}');
  assert.equal(shown.h1Colour, 'rgb(124, 45, 18)');
  assert.equal(shown.imageLoaded, true);
  assert.match(shown.imageSrc ?? '', /^\/site-assets\/[0-9a-f]{8}-loaf\.png$/);
  assert.match(shown.background, /\/site-assets\/[0-9a-f]{8}-bg\.png/);
  assert.equal(shown.scriptRan, null);
  assert.equal(shown.header, 'Home About');
  await page.screenshot({ path: join(RUN, '02-rebuilt-opened.png') });

  // Edit the rebuilt site like any other.
  const before = readFileSync(join(copy, 'src/pages/index.astro'), 'utf8');
  await frame.locator('p.lede').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<p>');
  await page.getByLabel('Text', { exact: true }).fill('Bread and buns baked each morning.');
  await page.getByLabel('Text', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
  const ack = page.getByLabel(/I have read what Studio could not determine/);
  if (await ack.count()) await ack.check();
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.verify li', { timeout: 60_000 });
  const checks = await page.locator('.verify li').allTextContents();
  evidence.rebuiltEditChecks = checks;
  assert.ok(checks.length > 0 && checks.every((c) => c.startsWith('Verified')), checks.join('\n'));
  assert.equal(readFileSync(join(copy, 'src/pages/index.astro'), 'utf8'), before.replace('Bread baked each morning.', 'Bread and buns baked each morning.'));
  await page.screenshot({ path: join(RUN, '03-rebuilt-edited.png') });
  await page.getByRole('button', { name: 'Stop dev server' }).click();
  await page.waitForSelector('.status-stopped', { timeout: 15_000 });
});

test('a website can be linked to its repository once, and Studio remembers it', async () => {
  const call = async (path: string, body: unknown) => {
    const r = await fetch(`${studio.origin}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${studio.token}`, 'X-WS-CSRF': studio.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Record<string, unknown> };
  };
  const repo = pathToFileURL(SOURCE).href;
  assert.equal((await call('/api/imports/resolve', { link: siteUrl })).data.linkedRepo, null);
  assert.equal((await call('/api/imports/link', { site: siteUrl, repo: 'https://example.com/not-a-repo' })).status, 400);
  assert.equal((await call('/api/imports/link', { site: siteUrl, repo })).status, 200);
  assert.equal((await call('/api/imports/resolve', { link: siteUrl })).data.linkedRepo, repo);
  const refused = await call('/api/imports/start', { link: siteUrl, mode: 'rebuild', maxPages: 2 });
  assert.equal(refused.status, 400, 'rebuild needs the ownership confirmation');
  evidence.linkRemembered = true;
  assert.deepEqual(consoleProblems.filter((p) => !/Content Security Policy|ERR_BLOCKED|favicon/i.test(p)), []);
});

test('an agent copies a repository not on the owner\'s list; it waits until the owner allows it, then the agent edits and approves', async () => {
  const access = JSON.parse(readFileSync(join(studio.dataDir, 'agent-access.json'), 'utf8')) as { url: string; workFolder: string };
  assert.equal(access.workFolder, WORK);
  const agent = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  agent.on('console', (m) => { if (m.type() === 'error') consoleProblems.push(`agent: ${m.text()}`); });
  try {
    await agent.goto(access.url);
    await agent.waitForFunction(() => !location.hash.includes('token='));
    const banner = await agent.locator('.agent-banner').textContent();
    evidence.agentBanner = banner;
    assert.match(banner ?? '', /Agent session: works only on copies in/);
    // The owner's copies are not the agent's: it starts with none and the Add project dialog open.
    assert.equal(await agent.getByRole('button', { name: 'Agents' }).count(), 0, 'agents do not get the Agents settings');

    // The website is linked to the test repository (previous test), which is not on the owner's list.
    await agent.getByRole('tab', { name: 'A link (GitHub or website)' }).click();
    await agent.getByLabel('Link', { exact: true }).fill(siteUrl);
    await agent.getByRole('button', { name: 'Check link' }).click();
    await agent.getByRole('button', { name: 'Copy this repository and set up' }).click();
    await agent.waitForSelector('.import-job .ok-text, .import-job .error-text', { timeout: 120_000 });
    const notes = (await agent.locator('.import-job .hint').allTextContents()).join(' ');
    evidence.agentImportNotes = notes;
    assert.match(notes, /is not on the owner's list of sources/);
    const copy = (await agent.locator('.import-job code').first().textContent())!.trim();
    assert.ok(copy.startsWith(WORK) && copy !== join(WORK, 'source-repo'), `a new copy, not the owner's: ${copy}`);
    assert.equal(git(['remote'], copy).trim(), '', 'no remote');
    // Its packages are not installed until the owner allows it, so it cannot be approved yet.
    assert.equal(existsSync(join(copy, 'node_modules')), false, 'no packages installed before the owner allows it');
    const refused = await agent.locator('.modal .error-text[role="alert"]').textContent();
    evidence.agentRefused = refused;
    assert.match(refused ?? '', /^Not supported/);
    assert.match(refused ?? '', /ask them to allow it under Agents/, 'the agent is told what to do');

    // The owner allows it in the Agents panel.
    await page.getByRole('button', { name: 'Agents' }).click();
    await page.getByRole('dialog', { name: 'Agents' }).waitFor();
    const row = page.locator('.agent-copy', { hasText: copy });
    assert.match((await row.textContent()) ?? '', /Waiting for you/);
    await page.screenshot({ path: join(RUN, '04-owner-agents-panel.png') });
    await row.getByRole('button', { name: 'Allow its code to run' }).click();
    await row.getByText('Agents can use and run it').waitFor({ timeout: 180_000 });
    assert.equal(existsSync(join(copy, 'node_modules')), true, 'packages installed once allowed');
    assert.equal(installs.at(-1), `ci ${copy}`);
    await page.getByRole('button', { name: 'Close' }).click();

    // Now the agent checks again, approves, starts the preview, edits and approves its own change.
    await agent.getByRole('button', { name: 'Check again' }).click();
    await agent.waitForSelector('.approve pre');
    await agent.getByRole('button', { name: 'Approve this folder and command' }).click();
    await agent.getByRole('button', { name: 'Start dev server' }).first().click();
    await agent.waitForSelector('.status-running', { timeout: 90_000 });
    const frame = agent.frameLocator('iframe[title="Live site preview"]');
    await frame.locator('h1').waitFor();
    const before = readFileSync(join(copy, 'src/pages/index.astro'), 'utf8');
    // Right after a first start the dev server can reload the page once while it prepares packages, and
    // a click that lands mid-reload is lost (seen once on Windows CI, run 4 of 5 on b5ea39b). Click again.
    for (let i = 0; ; i++) {
      await frame.locator('h1').click();
      const shown = await agent.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<h1>', null, { timeout: 6_000 }).then(() => true, () => false);
      if (shown) break;
      if (i === 4) throw new Error('The inspector never showed <h1>');
    }
    await agent.getByLabel('Text', { exact: true }).fill('Welcome, from an agent');
    await agent.getByLabel('Text', { exact: true }).press('Enter');
    await agent.getByRole('button', { name: 'Review diff' }).click();
    await agent.waitForSelector('.diff-file');
    const ack = agent.getByLabel(/I have read what Studio could not determine/);
    if (await ack.count()) await ack.check();
    await agent.getByRole('button', { name: 'Approve and write' }).click();
    await agent.waitForSelector('.verify li', { timeout: 60_000 });
    const checks = await agent.locator('.verify li').allTextContents();
    evidence.agentEditChecks = checks;
    assert.ok(checks.length > 0 && checks.every((c) => c.startsWith('Verified')), checks.join(' | '));
    assert.equal(readFileSync(join(copy, 'src/pages/index.astro'), 'utf8'), before.replace('Welcome to the fixture café', 'Welcome, from an agent'));
    const id = ((await (await fetch(`${studio.origin}/api/projects`, { headers: { Authorization: `Bearer ${studio.token}` } })).json()) as { projects: { id: string; root: string }[] }).projects.find((p) => p.root === copy)!.id;
    const log = readFileSync(join(studio.dataDir, 'security.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { event: string; detail: { path?: string; rid?: string } | null });
    const applied = log.filter((e) => e.event === 'agent-action' && e.detail?.path?.startsWith(`/api/projects/${id}/proposals/`) && e.detail.path.endsWith('/apply'));
    assert.equal(applied.length, 1, 'the agent\'s approval is in the security log');
    assert.ok(log.some((e) => e.event === 'agent-request' && e.detail?.rid === applied[0].detail?.rid), 'logged before it ran, under the same number');
    assert.ok(log.some((e) => e.event === 'copy-recorded' && (e.detail as { agents?: string; packagesWaiting?: boolean } | null)?.agents === 'waiting' && (e.detail as { packagesWaiting?: boolean }).packagesWaiting === true), 'recorded as waiting, packages not installed');
    assert.ok(log.some((e) => e.event === 'agent-copy-installed'), 'packages installed once the owner allowed it');
    assert.ok(log.some((e) => e.event === 'agent-copy-allowed'), 'and the owner allowing it');
    await agent.screenshot({ path: join(RUN, '05-agent-edited.png') });
    await agent.getByRole('button', { name: 'Stop dev server' }).click();
    await agent.waitForSelector('.status-stopped', { timeout: 15_000 });

    // A site an agent rebuilds from its live pages is Studio's own code, so it may run straight away.
    const call = async (key: string, method: string, path: string, body?: unknown) => (await fetch(`${studio.origin}${path}`, { method, headers: { Authorization: `Bearer ${key}`, 'X-WS-CSRF': studio.csrf, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<Record<string, unknown>>;
    const agentKey = access.url.split('#token=')[1];

    // Library (D-034): an agent reads open requests and answers them; it cannot read or change the library itself.
    const status = async (key: string, method: string, path: string, body?: unknown) => (await fetch(`${studio.origin}${path}`, { method, headers: { Authorization: `Bearer ${key}`, 'X-WS-CSRF': studio.csrf, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).status;
    const asked = (await call(studio.token, 'POST', '/api/library/requests', { kind: 'animation', reference: 'A slow fade-up on scroll I saw somewhere', prompt: 'Subtle' })).request as { id: string };
    const open = (await call(agentKey, 'GET', '/api/library/requests')).requests as { id: string }[];
    assert.deepEqual(open.map((r) => r.id), [asked.id]);
    assert.match(String((await call(agentKey, 'GET', `/api/library/requests/${asked.id}`)).instructions), /ORIGINAL animation/);
    const made = await call(agentKey, 'POST', `/api/library/requests/${asked.id}/fulfil`, { name: 'Fade up', content: { code: 'export default function FadeUp({ children }: { children?: unknown }) { return <div className="fade-up">{children as never}</div>; }\n' } });
    assert.equal((made.piece as { by: string }).by, 'agent');
    assert.deepEqual((await call(agentKey, 'GET', '/api/library/requests')).requests, [], 'answered requests are no longer listed for agents');
    assert.equal(await status(agentKey, 'GET', '/api/library'), 403);
    assert.equal(await status(agentKey, 'POST', '/api/library/pieces', { kind: 'colour', name: 'x', content: { value: '#000' } }), 403);
    assert.equal(await status(agentKey, 'POST', `/api/library/requests/${asked.id}/cancel`), 403);
    assert.equal(await status(agentKey, 'GET', `/api/library/pieces/${(made.piece as { id: string }).id}/versions/1`), 403);
    const job = (await call(agentKey, 'POST', '/api/imports/start', { link: siteUrl, mode: 'rebuild', maxPages: 1, confirmOwnership: true })).job as { id: string; folder: string };
    for (let i = 0; i < 600; i++) { const j = (await call(agentKey, 'GET', `/api/imports/${job.id}`)).job as { status: string; error: string | null }; if (j.status !== 'running') { assert.equal(j.status, 'done', j.error ?? ''); break; } await new Promise((r) => setTimeout(r, 200)); }
    const copies = (await call(studio.token, 'GET', '/api/agent-access')).copies as { path: string; by: string; kind: string; agents: string }[];
    evidence.agentCopies = copies;
    assert.deepEqual(copies.filter((c) => c.by === 'agent').map((c) => [c.path, c.kind, c.agents]), [[copy, 'repo', 'yes'], [job.folder, 'website', 'yes']]);
    assert.ok(copies.filter((c) => c.by === 'owner').every((c) => c.agents === 'no'), 'the owner\'s imports stay the owner\'s');
  } finally {
    await agent.close();
  }
});
