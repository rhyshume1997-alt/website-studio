// Merge condition 2: the browser must confirm that the declaration Studio plans to change is the one
// that actually decides the element's value. Each case makes the real browser disagree with the
// source in one specific way and checks that Studio refuses the edit and writes nothing:
// a changed value, changed priority (!important, specificity, order), a breakpoint rule winning at
// the preview width, a missing browser observation, and a stylesheet changed after confirmation.
//
//   npm run build:ui && npm run test:e2e
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium, type Browser, type Page, type FrameLocator } from 'playwright';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `confirm-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const WORK = join(RUN, 'astro-basic');
const FIX = join(REPO, 'fixtures/astro-basic');
const PAGE = join(WORK, 'src/pages/index.astro');
const GLOBAL = join(WORK, 'src/styles/global.css');
const TOKENS = join(WORK, 'src/styles/tokens.css');
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

let studio: Awaited<ReturnType<typeof startStudio>>;
let browser: Browser;
let page: Page;
let frame: FrameLocator;
const evidence: Record<string, unknown> = {};
const snapshot = () => [PAGE, GLOBAL, TOKENS].map((f) => readFileSync(f, 'utf8')).join('\u0000');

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
  await frame.locator('a.btn').waitFor();
});

after(async () => {
  writeFileSync(join(RUN, 'confirm-results.json'), JSON.stringify({
    meta: {
      commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim() ?? 'git not available',
      dirtyFiles: spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim().split('\n').filter(Boolean).length ?? 'git not available',
      node: process.version, platform: `${process.platform} ${process.arch}`, chromium: browser?.version(), viewport: '1600x1000, preview 1440 (390 where stated)', command: 'npm run test:e2e',
    },
    evidence,
  }, null, 2));
  await browser?.close();
  await studio?.close();
  console.log(`Evidence: ${RUN}`);
});

/** Reloads the preview (dropping any in-page changes) and clears temporary edits. */
async function fresh(width = 1440) {
  await page.getByRole('button', { name: String(width), exact: true }).click();
  const discard = page.getByRole('button', { name: 'Discard all' });
  if (await discard.isEnabled().catch(() => false)) await discard.click();
  await page.getByRole('button', { name: 'Reload' }).click();
  await frame.locator('a.btn').waitFor();
  await page.waitForTimeout(800);
}
async function select(selector: string, tag: string) {
  const answered = page.waitForResponse((r) => r.url().endsWith('/inspect') && r.request().method() === 'POST' && r.url().includes('/projects/'));
  await frame.locator(selector).first().click({ position: { x: 3, y: 3 } });
  await answered;
  await page.waitForFunction((t) => document.querySelector('.insp-head .tag')?.textContent === `<${t}>`, tag);
  await page.waitForTimeout(300);
}
/** Types a value and returns Studio's notice once the edit was accepted or refused. */
async function tryEdit(prop: string, value: string): Promise<string> {
  // Close any earlier notice through the interface, so the next one is new.
  const dismiss = page.getByRole('button', { name: 'Dismiss' });
  if (await dismiss.count()) await dismiss.first().click();
  await page.waitForFunction(() => !document.querySelector('.notice'));
  await page.getByLabel(prop, { exact: true }).fill(value);
  await page.getByLabel(prop, { exact: true }).press('Enter');
  try {
    await page.waitForFunction(() => /Not changed|Temporary change shown/.test(document.querySelector('.notice')?.textContent ?? ''), null, { timeout: 15_000 });
  } catch (e) {
    await page.screenshot({ path: join(RUN, `stuck-${prop}-${Date.now()}.png`) });
    const block = await page.locator('.prop-block', { has: page.locator('.prop', { hasText: new RegExp(`^${prop}$`) }) }).first().textContent().catch(() => '');
    throw new Error(`no outcome for ${prop}. notice: ${await page.locator('.notice').textContent().catch(() => '')} | block: ${block}`);
  }
  return (await page.locator('.notice').textContent()) ?? '';
}
/** Waits until the dev server has delivered a stylesheet change to the preview. */
async function waitForCss(fn: string) {
  await frame.locator('body').evaluate(async (_b, src) => {
    const check = new Function(`return (${src})()`) as () => boolean;
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 100));
  }, fn);
}
const findRule = `(sel) => { for (const sh of document.styleSheets) { let l; try { l = sh.cssRules; } catch { continue; } for (const r of l) if (r.selectorText && r.selectorText.replace(/\\[data-astro-cid-[\\w-]+\\]/g, '') === sel) return r; } return null; }`;

test('baseline: the planned declaration is confirmed and the temporary edit is kept', async () => {
  await fresh();
  await select('a.btn', 'a');
  const n = await tryEdit('padding', '1rem 2rem');
  evidence.baseline = n;
  assert.match(n, /Temporary change shown/);
});

test('changed value: the browser has a different value than the file, so Studio refuses', async () => {
  await fresh();
  const files = snapshot();
  await frame.locator('body').evaluate((_b, f) => { const r = (new Function(`return (${f})`)())('.btn'); r.style.setProperty('padding', '9px'); }, findRule);
  await select('a.btn', 'a');
  const n = await tryEdit('padding', '1rem 2rem');
  evidence.changedValue = n;
  assert.match(n, /Not changed: .*stale: the browser has a different value for padding/);
  assert.equal(snapshot(), files);
});

test('changed priority: !important on a losing rule, or lower specificity, makes another rule win; Studio refuses', async () => {
  appendFileSync(GLOBAL, '\na.btn {\n  padding: 3px;\n}\n');
  await fresh();
  await waitForCss(`() => !!(${findRule})('a.btn')`);
  const files = snapshot();
  // Source says the component's .btn rule wins (more specific). Make the global rule !important.
  await frame.locator('body').evaluate((_b, f) => { const r = (new Function(`return (${f})`)())('a.btn'); r.style.setProperty('padding', '3px', 'important'); }, findRule);
  await select('a.btn', 'a');
  const imp = await tryEdit('padding', '1rem 2rem');
  evidence.important = imp;
  assert.match(imp, /Not changed: .*loses: at this preview width another declaration decides padding/);
  // Specificity: drop the component scope from .btn, so the global a.btn is now more specific.
  await fresh();
  await frame.locator('body').evaluate(() => {
    for (const sh of document.styleSheets) { let l; try { l = sh.cssRules; } catch { continue; } for (const r of l) if (r instanceof CSSStyleRule && /^\.btn\[data-astro-cid-/.test(r.selectorText)) r.selectorText = '.btn'; }
  });
  await select('a.btn', 'a');
  const spec = await tryEdit('padding', '1rem 2rem');
  evidence.specificity = spec;
  assert.match(spec, /Not changed: .*loses/);
  assert.equal(snapshot(), files);
});

test('changed order: two equal rules swap places in the browser; Studio refuses', async () => {
  appendFileSync(GLOBAL, '\n.tagline {\n  color: #aa0000;\n}\n\n.tagline {\n  color: #0000aa;\n}\n');
  await fresh();
  await waitForCss(`() => { let n = 0; for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) if (r.selectorText === '.tagline') n++; } catch {} } return n === 2; }`);
  const files = snapshot();
  await frame.locator('body').evaluate(() => {
    for (const sh of document.styleSheets) {
      let l; try { l = sh.cssRules; } catch { continue; }
      const idx = Array.from(l).map((r, i) => ((r as CSSStyleRule).selectorText === '.tagline' ? i : -1)).filter((i) => i >= 0);
      if (idx.length === 2) { const text = l[idx[1]].cssText; sh.deleteRule(idx[1]); sh.insertRule(text, idx[0]); }
    }
  });
  await select('p.tagline', 'p');
  const n = await tryEdit('color', '#00aa00');
  evidence.order = n;
  assert.match(n, /Not changed: .*(stale|loses)/);
  assert.equal(snapshot(), files);
});

test('responsive: where a breakpoint rule wins at this width, both the base edit and a too-weak mobile edit are refused', async () => {
  appendFileSync(GLOBAL, '\n@media (max-width: 500px) {\n  a.btn.btn {\n    padding: 1px;\n  }\n}\n');
  await fresh(1440);
  await waitForCss(`() => { for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) if (r.media && r.cssRules[0] && r.cssRules[0].selectorText === 'a.btn.btn') return true; } catch {} } return false; }`);
  const files = snapshot();
  await select('a.btn', 'a');
  const wide = await tryEdit('padding', '1rem 2rem');
  evidence.responsiveWide = wide;
  assert.match(wide, /Temporary change shown/, 'at 1440 the base rule decides, so the edit is confirmed');
  await fresh(390);
  await select('a.btn', 'a');
  const narrowBase = await tryEdit('padding', '1rem 2rem');
  evidence.responsiveNarrowBase = narrowBase;
  assert.match(narrowBase, /Not changed: .*loses/);
  await page.getByLabel('Which screen sizes the style change applies to').selectOption('(max-width: 390px)');
  const narrowMobile = await tryEdit('padding', '0.5rem');
  evidence.responsiveNarrowMobile = narrowMobile;
  assert.match(narrowMobile, /Not changed: .*loses/, 'the new mobile rule would still lose to the more specific breakpoint rule');
  assert.equal(snapshot(), files);
});

test('missing observation: if the preview does not answer, style edits are not offered', async () => {
  await fresh();
  // The page can no longer list its stylesheets, so the preview can't report which rules apply.
  await frame.locator('body').evaluate(() => { Object.defineProperty(document, 'styleSheets', { get() { throw new Error('unavailable'); } }); });
  await frame.locator('a.btn').click({ position: { x: 3, y: 3 } });
  await page.waitForFunction(() => /did not confirm which styles apply/.test(document.querySelector('.inspector')?.textContent ?? ''), null, { timeout: 30_000 });
  assert.equal(await page.getByLabel('padding', { exact: true }).count(), 0);
  evidence.missingObservation = 'style inputs withheld';
});

test('stale confirmation: a stylesheet changed after the browser confirmed the edit, so the proposal is refused', async () => {
  await fresh();
  const tokensBefore = readFileSync(TOKENS, 'utf8');
  await select('section.hero h1', 'h1');
  const n = await tryEdit('font-size', '3rem');
  assert.match(n, /Temporary change shown/);
  // Another program edits the token file after the check, before Review diff.
  writeFileSync(TOKENS, tokensBefore.replace('--space-3: 0.75rem;', '--space-3: 0.8rem;'));
  const changed = snapshot();
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForFunction(() => /changed since it was checked|changed since the preview/.test(document.querySelector('.notice')?.textContent ?? ''), null, { timeout: 15_000 });
  evidence.staleConfirmation = await page.locator('.notice').textContent();
  assert.equal(await page.locator('.diff-file').count(), 0, 'no diff offered');
  assert.equal(snapshot(), changed, 'Studio wrote nothing');
});

test('looped variants in the interface: the plain copy has no narrow home, so the shared rule must be chosen explicitly', async () => {
  await fresh();
  await select('span.chip', 'span');
  const block = page.locator('.prop-block', { has: page.locator('.prop', { hasText: /^border-radius$/ }) }).first();
  await block.locator('select').waitFor();
  assert.equal(await page.getByLabel('border-radius', { exact: true }).count(), 0, 'no value box until a place is chosen');
  const options = await block.locator('select option').allTextContents();
  evidence.plainChipOptions = options;
  assert.ok(options.some((o) => /^Shared: add to "\.chip", which also changes the other copies/.test(o)), options.join(' | '));
  await block.locator('select').selectOption({ label: options.find((o) => /^Shared:/.test(o))! });
  const n = await tryEdit('border-radius', '7px');
  assert.match(n, /Temporary change shown/);
  // The other kind of copy gets its own narrow rule by default.
  await fresh();
  await frame.locator('span.chip').nth(1).click({ position: { x: 3, y: 3 } });
  await page.waitForFunction(() => /Add border-radius to "\.chip--alt"/.test(document.querySelector('.inspector')?.textContent ?? ''), null, { timeout: 15_000 });
  evidence.altChipDefault = 'Add border-radius to ".chip--alt"';
});

test('hover state: while the pointer rests on the element its hover rule decides, so Studio refuses and says why; moving away fixes it', async () => {
  appendFileSync(GLOBAL, '\na.btn:hover {\n  color: #ff00ff;\n}\n');
  await fresh();
  await waitForCss(`() => !!(${findRule})('a.btn:hover')`);
  await select('a.btn', 'a'); // the pointer stays on the button
  const hovered = await tryEdit('color', '#fefefe');
  evidence.hovered = hovered;
  assert.match(hovered, /Not changed: .*pointer or keyboard focus is on this element/);
  await page.mouse.move(2, 2);
  // Retry in the same box (no Dismiss click: leaving the box would re-commit the old value).
  await page.getByLabel('color', { exact: true }).fill('#fdfdfd');
  await page.getByLabel('color', { exact: true }).press('Enter');
  await page.waitForFunction(() => /Temporary change shown/.test(document.querySelector('.notice')?.textContent ?? ''), null, { timeout: 15_000 });
});
