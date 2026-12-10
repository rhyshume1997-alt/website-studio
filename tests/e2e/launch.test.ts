// Desktop app window (D-029), through the real interface: a one-time launch code signs the window
// in, leaves the address bar at once, and cannot be used again or from another website. Also checks
// that `main.ts --app` gives the browser a launch code and never the session key.
//
//   npm run build:ui && npm run test:e2e
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium, type Browser } from 'playwright';
import { startStudio } from '../../src/service/server.ts';
import { LAUNCH_FAILED_MESSAGE, SESSION_LOST_MESSAGE } from '../../ui/src/launch-message.ts';


const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `launch-${new Date().toISOString().replace(/[:.]/g, '-')}`);
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

let studio: Awaited<ReturnType<typeof startStudio>>;
let browser: Browser;
let other: Server;
let otherOrigin = '';

const securityEvents = () => readFileSync(join(studio.dataDir, 'security.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; detail: { path?: string } });

before(async () => {
  mkdirSync(RUN, { recursive: true });
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  studio = await startStudio({ port: 0, dataDir: join(RUN, 'studio-data'), uiDir: join(REPO, 'ui/dist') });
  browser = await chromium.launch();
  // Another website on this computer (a different origin) that tries to use the launch code.
  other = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>other site</title>'); });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()));
  otherOrigin = `http://127.0.0.1:${(other.address() as { port: number }).port}`;
});

after(async () => {
  await browser?.close();
  await studio?.close();
  await new Promise<void>((r) => (other ? other.close(() => r()) : r()));
  console.log(`Evidence: ${RUN}`);
});

test('another website cannot use the launch code', async () => {
  const page = await browser.newPage();
  await page.goto(otherOrigin);
  const attempts = await page.evaluate(async ({ studioOrigin, code }) => {
    const out: string[] = [];
    // A JSON request needs a preflight, which Studio refuses.
    try { await fetch(`${studioOrigin}/api/launch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }); out.push('json: response readable'); } catch { out.push('json: blocked'); }
    // A "simple" request is sent without a preflight, with this site's Origin header.
    try { await fetch(`${studioOrigin}/api/launch`, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ code }) }); out.push('simple: sent, opaque'); } catch { out.push('simple: blocked'); }
    return out;
  }, { studioOrigin: studio.origin, code: studio.launchCode });
  await page.close();
  assert.deepEqual(attempts, ['json: blocked', 'simple: sent, opaque']);
  const refused = securityEvents().filter((e) => e.event === 'bad-origin' && e.detail.path === '/api/launch');
  assert.ok(refused.length >= 1, 'the attempt was refused on Origin and logged');
  assert.ok(!securityEvents().some((e) => e.event === 'launch-code-accepted'), 'the code was not used up');
});

test('opening /#launch=<code> loads Studio signed in, and the code leaves the address bar', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(studio.launchUrl);
  await page.waitForFunction(() => !location.hash.includes('launch='));
  assert.ok(!page.url().includes('launch='), page.url());
  // Signed in: the empty data folder shows the Add project form, which needs authenticated calls.
  await page.getByLabel('Project folder (full path)').waitFor({ timeout: 20_000 });
  assert.equal(await page.evaluate(() => sessionStorage.getItem('ws-token')), studio.token);
  assert.ok(securityEvents().some((e) => e.event === 'launch-code-accepted'));
  // The manifest and icon are served for the app window.
  const manifest = await page.evaluate(async () => { const r = await fetch('/manifest.webmanifest'); return { type: r.headers.get('content-type'), body: await r.json() }; });
  assert.equal(manifest.type, 'application/manifest+json');
  assert.equal(manifest.body.name, 'Website Studio');
  assert.equal(manifest.body.display, 'standalone');
  await page.close();
});

test('reusing the launch code shows the plain message', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(studio.launchUrl);
  await page.getByText(LAUNCH_FAILED_MESSAGE).waitFor({ timeout: 20_000 });
  assert.ok(!page.url().includes('launch='), 'the used code is removed from the address bar too');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('ws-token')), null);
  assert.ok(securityEvents().some((e) => e.event === 'launch-code-used'), 'reuse is logged as a security event');
  await context.close();
});

test('a window left open while Studio restarts says so plainly', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(studio.url);
  await page.getByLabel('Project folder (full path)').waitFor({ timeout: 20_000 });
  // Studio restarts on the same address: the window's key is no longer valid.
  const port = Number(new URL(studio.origin).port);
  await studio.close();
  studio = await startStudio({ port, dataDir: join(RUN, 'studio-data'), uiDir: join(REPO, 'ui/dist') });
  await page.getByLabel('Project folder (full path)').fill(join(RUN, 'anything'));
  await page.getByRole('button', { name: 'Check folder' }).click();
  await page.getByText(SESSION_LOST_MESSAGE).waitFor({ timeout: 20_000 });
  assert.ok(securityEvents().some((e) => e.event === 'bad-token'), 'the old key is refused and logged');
  await page.close();
});

const fakeBrowserSkip = process.platform === 'win32'
  ? 'Windows cannot run a script as a fake browser without a shell, and Studio never uses a shell to start the browser. The finder and launcher are unit-tested for Windows.'
  : false;

test('main.ts --app gives the browser a launch code, never the session key', { skip: fakeBrowserSkip }, async () => {
  const dir = join(RUN, 'fake-browser');
  mkdirSync(dir, { recursive: true });
  const argsFile = join(dir, 'args.txt');
  const fake = join(dir, 'fake browser');
  writeFileSync(fake, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${argsFile.replace(/'/g, `'\\''`)}'\n`);
  chmodSync(fake, 0o755);

  let child: ChildProcess | undefined;
  try {
    child = spawn(process.execPath, ['--import', './src/service/netguard.mjs', 'src/service/main.ts', '--app', '--port', '0', '--data-dir', join(RUN, 'main-data')], {
      cwd: REPO, shell: false, env: { ...process.env, WS_BROWSER: fake }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout!.on('data', (d) => { out += String(d); });
    child.stderr!.on('data', (d) => { out += String(d); });
    const deadline = Date.now() + 30_000;
    while (!(existsSync(argsFile) && /#token=/.test(out)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    const token = /#token=([A-Za-z0-9_-]+)/.exec(out)?.[1];
    assert.ok(token, `Studio printed its address:\n${out}`);
    assert.ok(existsSync(argsFile), 'the fake browser was started');
    const argv = readFileSync(argsFile, 'utf8').split('\n').filter(Boolean);
    assert.equal(argv.length, 1, argv.join(' '));
    const m = /^--app=(http:\/\/127\.0\.0\.1:\d+)\/#launch=([A-Za-z0-9_-]{43})$/.exec(argv[0]);
    assert.ok(m, argv[0]);
    assert.ok(!argv[0].includes(token!) && !argv[0].includes('token='), 'the session key is not on the browser command line');
    assert.match(out, /Opened Studio in its own window/);
    // The code the browser received swaps for this run's session key.
    const r = await fetch(`${m[1]}/api/launch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: m[2] }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).token, token);
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((r) => child!.once('exit', r));
    }
  }
});
