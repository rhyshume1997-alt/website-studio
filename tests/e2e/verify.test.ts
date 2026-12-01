// D-028: saving and checking are separate. After a save, Studio waits (bounded) for evidence that the
// preview shows the saved change, and only then compares the rendered value, once. These tests make
// the preview stale on purpose: they serve the component's previous style module to the browser,
// which is exactly what the Windows dev server was seen to do. Every test also watches the source
// file while it runs, to prove nothing is written during the check.
//
//   npm run build:ui && npm run test:e2e
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium, type Browser, type Page, type FrameLocator, type Route } from 'playwright';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `verify-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const WORK = join(RUN, 'astro-basic');
const FIX = join(REPO, 'fixtures/astro-basic');
const PAGE = join(WORK, 'src/pages/index.astro');
const STYLE_MODULE = /\/src\/pages\/index\.astro\?astro&type=style&index=0&lang\.css/;
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

let studio: Awaited<ReturnType<typeof startStudio>>;
let browser: Browser;
let page: Page;
let frame: FrameLocator;
let previewOrigin = '';
const evidence: Record<string, unknown> = {};
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

before(async () => {
  mkdirSync(RUN, { recursive: true });
  cpSync(FIX, WORK, { recursive: true, filter: (s) => !/^[\\/](dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  studio = await startStudio({ port: 0, dataDir: join(RUN, 'studio-data'), uiDir: join(REPO, 'ui/dist') });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.goto(`${studio.origin}/#token=${studio.token}`);
  await page.getByLabel('Project folder (full path)').fill(WORK);
  await page.getByRole('button', { name: 'Check folder' }).click();
  await page.getByLabel('I have reviewed these warnings for this isolated copy.').check();
  await page.getByRole('button', { name: 'Approve this folder and command' }).click();
  await page.getByRole('button', { name: 'Start dev server' }).first().click();
  await page.waitForSelector('.status-running', { timeout: 60_000 });
  frame = page.frameLocator('iframe[title="Live site preview"]');
  await frame.locator('span.chip').first().waitFor();
  previewOrigin = new URL(page.frames().find((f) => f !== page.mainFrame())!.url()).origin;
});

after(async () => {
  writeFileSync(join(RUN, 'verify-results.json'), JSON.stringify({
    meta: {
      commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim() ?? 'git not available',
      dirtyFiles: spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim().split('\n').filter(Boolean).length ?? 'git not available',
      node: process.version, platform: `${process.platform} ${process.arch}`, chromium: browser?.version(), viewport: '1600x1000, preview 1440', command: 'npm run test:e2e',
    },
    evidence,
  }, null, 2));
  await browser?.close();
  await studio?.close();
  console.log(`Evidence: ${RUN}`);
});

/** Records every distinct content of the page file while fn runs (polled every 25 ms). */
async function watchSource<T>(fn: () => Promise<T>): Promise<{ result: T; versions: string[] }> {
  const versions = [sha(readFileSync(PAGE, 'utf8'))];
  let on = true;
  const poll = (async () => { while (on) { const h = sha(readFileSync(PAGE, 'utf8')); if (h !== versions[versions.length - 1]) versions.push(h); await new Promise((r) => setTimeout(r, 25)); } })();
  try { return { result: await fn(), versions }; } finally { on = false; await poll; }
}

/** Serves the component's previous style module to the preview while `stale()` is true. */
async function staleStyleModule(stale: () => boolean): Promise<() => Promise<void>> {
  const url = `${previewOrigin}/src/pages/index.astro?astro&type=style&index=0&lang.css`;
  const old = await (await fetch(url)).text();
  let served = 0;
  const handler = async (route: Route) => { if (stale()) { served++; await route.fulfill({ status: 200, contentType: 'text/javascript', body: old }); } else await route.continue(); };
  await page.route(STYLE_MODULE, handler);
  return async () => { await page.unroute(STYLE_MODULE, handler); evidence.lastStaleResponsesServed = served; };
}

async function reload() {
  const discard = page.getByRole('button', { name: 'Discard all' });
  if (await discard.isEnabled().catch(() => false)) await discard.click();
  await page.getByRole('button', { name: 'Reload' }).click();
  await frame.locator('span.chip').first().waitFor();
  await page.waitForTimeout(500);
}

/** Selects the second chip (`chip chip--alt` from the loop) and sets its own --chip-bg variant. */
async function editAltChip(colour: string) {
  await frame.locator('span.chip').nth(1).click({ position: { x: 3, y: 3 } });
  await page.mouse.move(2, 2);
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<span>');
  const block = page.locator('.prop-block', { has: page.getByLabel('background-color', { exact: true }) });
  await block.locator('select').waitFor({ timeout: 15_000 });
  const label = (await block.locator('select option').allTextContents()).find((o) => /^Only the --chip-bg value set by "\.chip--alt"/.test(o));
  assert.ok(label, 'the alt copy offers its own variant');
  await block.locator('select').selectOption({ label });
  await page.getByLabel('background-color', { exact: true }).fill(colour);
  await page.getByLabel('background-color', { exact: true }).press('Enter');
  await page.waitForFunction(() => /Temporary change shown/.test(document.querySelector('.notice')?.textContent ?? ''), null, { timeout: 15_000 });
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
}

/** Approves and waits for Studio's final word on the save (verified, mismatch or not verified). */
async function approveAndWait(timeout = 45_000) {
  const start = Date.now();
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForFunction(() => /verified in the browser|shows a different value|not verified/.test(document.querySelector('.notice')?.textContent ?? ''), null, { timeout });
  return { notice: (await page.locator('.notice').textContent()) ?? '', ms: Date.now() - start };
}
const newestLogRow = async () => {
  await page.getByRole('tab', { name: 'Change log' }).click();
  await page.waitForSelector('table.log tbody tr', { timeout: 5000 }).catch(async () => { await page.screenshot({ path: join(RUN, `no-log-${Date.now()}.png`) }); });
  const row = page.locator('table.log tbody tr').first(); // newest first
  const status = (await row.locator('td').nth(-1).textContent().catch(() => '')) ?? '';
  const detail = (await row.locator('[title]').last().getAttribute('title').catch(() => '')) ?? '';
  const text = (await row.textContent()) ?? '';
  await page.getByRole('tab', { name: 'Diff' }).click();
  return { text, status, detail };
};
const bg = (i: number) => frame.locator('span.chip').nth(i).evaluate((el) => getComputedStyle(el).backgroundColor);

test('delayed preview update: Studio waits for the saved change, then verifies the clicked loop copy once', async () => {
  await reload();
  const firstBefore = await bg(0);
  const before = readFileSync(PAGE, 'utf8');
  await editAltChip('#a7f3d0');
  let staleUntil = Number.POSITIVE_INFINITY;
  const stop = await staleStyleModule(() => Date.now() < staleUntil);
  const { result, versions } = await watchSource(async () => {
    // The dev server "catches up" 3 seconds after the save.
    setTimeout(() => { staleUntil = Date.now() + 3000; }, 0);
    return approveAndWait();
  });
  await stop();
  evidence.delayed = { notice: result.notice, ms: result.ms, versions: versions.length };
  assert.match(result.notice, /Saved to source and verified in the browser after reload/);
  assert.ok(result.ms >= 3000, `Studio waited for the update (${result.ms} ms)`);
  assert.equal(await bg(1), 'rgb(167, 243, 208)', 'the clicked copy shows the saved colour');
  assert.equal(await bg(0), firstBefore, 'the other copy is unchanged');
  const log = await newestLogRow();
  evidence.delayedLog = log;
  assert.match(log.detail, /preview showed the saved change after \d+ ms \(after refreshing the dev server's cache \d+ time\(s\)\)/);
  assert.equal(versions.length, 2, 'the file changed exactly once (the save); nothing was written while checking');
  assert.equal(readFileSync(PAGE, 'utf8'), before.replace('--chip-bg: #fde68a;', '--chip-bg: #a7f3d0;'));
});

test('genuine wrong value: the preview has the saved change but renders something else, so Studio reports a mismatch', async () => {
  await reload();
  const before = readFileSync(PAGE, 'utf8');
  await editAltChip('#bfdbfe');
  // After the save, the page applies a stronger rule than the saved one (as a broken site script might).
  await page.context().addInitScript(() => {
    if (location.port && sessionStorage.getItem('ws-test-force')) addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = 'span.chip.chip--alt { background-color: rgb(1, 2, 3) !important; }'; document.head.appendChild(st); });
  });
  await frame.locator('body').evaluate(() => sessionStorage.setItem('ws-test-force', '1'));
  const { result, versions } = await watchSource(() => approveAndWait());
  await frame.locator('body').evaluate(() => sessionStorage.removeItem('ws-test-force'));
  evidence.mismatch = { notice: result.notice };
  assert.match(result.notice, /Saved to source, but the browser shows a different value/);
  const log = await newestLogRow();
  assert.match(log.text, /mismatch/);
  assert.match(log.detail, /preview showed the saved change/, 'the preview was ready: this is a real mismatch, not a stale preview');
  assert.match(log.detail, /MISMATCH/);
  assert.equal(versions.length, 2, 'nothing was written while checking');
  assert.equal(readFileSync(PAGE, 'utf8'), before.replace('--chip-bg: #a7f3d0;', '--chip-bg: #bfdbfe;'));
});

test('update never arrives: Studio says the save is not verified (not a mismatch), after a bounded wait, and keeps the save', async () => {
  await reload();
  const before = readFileSync(PAGE, 'utf8');
  await editAltChip('#fecaca');
  const stop = await staleStyleModule(() => true);
  const { result, versions } = await watchSource(() => approveAndWait(60_000));
  await stop();
  evidence.neverArrives = { notice: result.notice, ms: result.ms };
  assert.match(result.notice, /Saved to source, but not verified: the preview did not show the saved change within 15 seconds/);
  assert.doesNotMatch(result.notice, /different value/);
  assert.ok(result.ms >= 15_000 && result.ms < 45_000, `bounded wait (${result.ms} ms)`);
  const log = await newestLogRow();
  assert.match(log.text, /not verified/);
  assert.match(log.detail, /NOT VERIFIED: the preview did not show the saved change within 15 s/);
  assert.equal(versions.length, 2, 'the save happened once and was not rolled back; nothing else was written');
  assert.equal(readFileSync(PAGE, 'utf8'), before.replace('--chip-bg: #bfdbfe;', '--chip-bg: #fecaca;'));
});
