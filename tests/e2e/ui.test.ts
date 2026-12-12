// Phase 1 end-to-end test through the real Studio interface (ui/index.html), on a fresh copy of
// the fixture: add project -> start dev server -> click the button -> change colour and padding
// -> review diff -> approve -> verified after reload -> log survives a Studio page reload.
//
//   npm run build:ui && npm run test:e2e
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `e2e-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const WORK = join(RUN, 'astro-basic');
const FIX = join(REPO, 'fixtures/astro-basic');
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

let studio: Awaited<ReturnType<typeof startStudio>>;
let browser: Browser;
let page: Page;
const consoleProblems: string[] = [];
const evidence: Record<string, unknown> = {};

/**
 * Clicks an element in the preview until the inspector shows it. Right after a save or a revert the
 * preview reloads, and a click that lands mid-reload is lost (as it would be for a person, who would
 * click again). Seen once on Windows CI, run 5 of 5 on 50d4477.
 */
async function pickInPreview(target: Locator, tag: string) {
  for (let i = 0; i < 5; i++) {
    await target.click();
    try {
      await page.waitForFunction((t) => document.querySelector('.insp-head .tag')?.textContent === t, tag, { timeout: 6_000 });
      return;
    } catch { /* the preview was reloading: click again */ }
  }
  throw new Error(`The inspector never showed ${tag}`);
}

/**
 * When a style check fails, says where the CSS went stale: the sheets in the preview, the
 * server-rendered page, and each sheet's module as the dev server serves it now.
 */
async function cssDiagnosis(needle: string): Promise<string> {
  try {
    const frame = await (await page.locator('iframe[title="Live site preview"]').elementHandle())?.contentFrame();
    if (!frame) return 'no preview frame';
    const url = new URL(frame.url());
    const sheets = await frame.evaluate((n) => [...document.querySelectorAll('style')].map((s) => ({ id: (s.getAttribute('data-vite-dev-id') ?? '').replace(/^.*\/src\//, 'src/'), has: (s.textContent ?? '').includes(n) })), needle);
    const html = await (await fetch(url.origin + url.pathname)).text();
    const modules: Record<string, boolean> = {};
    for (const m of html.matchAll(/(?:src|href)="([^"]*(?:\.css|type=style)[^"]*)"/g)) {
      const u = m[1].replace(/&amp;/g, '&');
      modules[u.replace(/^.*\/src\//, 'src/')] = (await (await fetch(url.origin + u)).text()).includes(needle);
    }
    const devLog = [...studio.devServers.values()].flatMap((d) => d.logs).slice(-40).map((l) => `${l.time.slice(11, 23)} ${l.text.replace(/^.*[\\/]astro-basic/, '').slice(0, 160)}`);
    return JSON.stringify({ needle, page: url.pathname, sheetsInPreview: sheets, serverHtmlHas: html.includes(needle), modulesNow: modules, devLog }, null, 1);
  } catch (e) { return `diagnosis failed: ${(e as Error).message}`; }
}

before(async () => {
  mkdirSync(RUN, { recursive: true });
  cpSync(FIX, WORK, { recursive: true, filter: (s) => !/^[\\/](dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  studio = await startStudio({ port: 0, dataDir: join(RUN, 'studio-data'), uiDir: join(REPO, 'ui/dist') });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleProblems.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => consoleProblems.push(`pageerror: ${e.message}`));
});

after(async () => {
  writeFileSync(join(RUN, 'e2e-results.json'), JSON.stringify({
    meta: {
      commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim() ?? 'git not available',
      dirtyFiles: spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim().split('\n').filter(Boolean).length ?? 'git not available',
      node: process.version, platform: `${process.platform} ${process.arch}`, chromium: browser?.version(), viewport: '1600x1000 @2x, preview 1440 wide', command: 'npm run test:e2e',
    },
    evidence,
  }, null, 2));
  await browser?.close();
  await studio?.close();
  console.log(`Evidence: ${RUN}`);
});

/** Waits until the Diff tab shows exactly n pending temporary edits. */
const waitPending = (n: number) => page.waitForFunction((k) => Array.from(document.querySelectorAll('[role="tab"]')).some((t) => (t.textContent ?? '').includes(`(${k} pending)`)), n, { timeout: 20_000 });

test('vertical slice: open fixture, click the button, change colour and padding, approve, verified after reload', async () => {
  const tokens = join(WORK, 'src/styles/tokens.css');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const tokensBefore = readFileSync(tokens, 'utf8');
  const pageBefore = readFileSync(pageFile, 'utf8');

  await page.goto(`${studio.origin}/#token=${studio.token}`);
  // The session key is removed from the address bar straight away.
  await page.waitForFunction(() => !location.hash.includes('token='));
  evidence.tokenStrippedFromUrl = !page.url().includes('token=');

  // 1. Add the project: Studio shows the exact command before anything runs.
  await page.getByLabel('Project folder (full path)').fill(WORK);
  await page.getByRole('button', { name: 'Check folder' }).click();
  const command = await page.locator('.approve pre').textContent();
  evidence.commandShownBeforeApproval = command;
  assert.match(command ?? '', /astro\.mjs dev --config .* --host 127\.0\.0\.1/);
  // Safety check: the test copy is inside the Studio repository (git remote) and nothing else.
  const safetyText = await page.locator('.safety').textContent();
  evidence.safetyCheckShown = safetyText;
  assert.match(safetyText ?? '', /nothing blocking.*1 warning/);
  assert.equal(await page.getByRole('button', { name: 'Approve this folder and command' }).isDisabled(), true, 'approval waits for the warnings tick');
  await page.getByLabel('I have reviewed these warnings for this isolated copy.').check();
  await page.getByRole('button', { name: 'Approve this folder and command' }).click();

  // 2. Start the approved dev server.
  await page.getByRole('button', { name: 'Start dev server' }).first().click();
  await page.waitForSelector('.status-running', { timeout: 60_000 });
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  await frame.locator('a.btn').waitFor();
  await page.waitForSelector('.tree li');
  await page.screenshot({ path: join(RUN, '01-opened.png') });

  // 3. Edit mode is on: click the real button in the real page.
  await frame.locator('a.btn').click();
  await page.waitForSelector('.insp-head .tag');
  assert.equal(await page.locator('.insp-head .tag').textContent(), '<a>');
  const where = await page.locator('.where code').textContent();
  evidence.selectedSource = where;
  assert.equal(where, 'src/pages/index.astro:19');
  const bgSource = await page.locator('.prop-block', { has: page.getByLabel('background-color', { exact: true }) }).locator('.src').textContent();
  evidence.colourSource = bgSource;
  assert.match(bgSource ?? '', /token --color-brand = #1d4ed8 · src\/styles\/tokens\.css:9/);

  // 4. Change colour and padding: temporary only.
  // Each edit is kept only after Studio's impact check and the browser's confirmation, so wait for
  // the pending count rather than reading the preview straight after Enter.
  await page.getByLabel('background-color', { exact: true }).fill('#0f766e');
  await page.getByLabel('background-color', { exact: true }).press('Enter');
  await waitPending(1);
  await page.getByLabel('padding', { exact: true }).fill('1rem 2rem');
  await page.getByLabel('padding', { exact: true }).press('Enter');
  await waitPending(2);
  const preview = await frame.locator('a.btn').evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, padding: getComputedStyle(el).padding }));
  evidence.temporaryPreview = preview;
  assert.deepEqual(preview, { bg: 'rgb(15, 118, 110)', padding: '16px 32px' });
  assert.equal(readFileSync(tokens, 'utf8'), tokensBefore, 'files untouched by temporary edits');
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore);
  await page.screenshot({ path: join(RUN, '02-temporary.png') });

  // Before/after toggle shows the saved source without the temporary edits.
  await page.getByRole('button', { name: 'Showing: after' }).click();
  await page.waitForFunction(() => true);
  await page.waitForTimeout(200);
  const beforeView = await frame.locator('a.btn').evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.getByRole('button', { name: 'Showing: before' }).click();
  await page.waitForTimeout(200);
  evidence.beforeAfterToggle = { before: beforeView };
  assert.equal(beforeView, 'rgb(29, 78, 216)');

  // 5. Review the exact diff.
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
  const diffs = await page.locator('.diff-file').allTextContents();
  evidence.diffs = diffs;
  assert.equal(diffs.length, 2);
  assert.ok(diffs.some((d) => d.includes('src/styles/tokens.css') && d.includes('-  --color-brand: #1d4ed8;') && d.includes('+  --color-brand: #0f766e;')));
  assert.ok(diffs.some((d) => d.includes('src/pages/index.astro') && d.includes('-    padding: 0.75rem 1.25rem;') && d.includes('+    padding: 1rem 2rem;')));
  const impacts = await page.locator('.impact').allTextContents();
  evidence.impactsShown = impacts;
  assert.ok(impacts.some((t) => /Global design token --color-brand/.test(t) && /<a\.btn> src\/pages\/index\.astro:19/.test(t)), impacts.join('\n'));
  assert.ok(impacts.some((t) => /Shared CSS rule "\.btn".*One known element uses this rule/.test(t)), impacts.join('\n'));
  await page.screenshot({ path: join(RUN, '03-diff.png') });

  // 6. Approve: written, reloaded, verified in the browser.
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.notice-ok', { timeout: 60_000 });
  evidence.notice = await page.locator('.notice').textContent();
  assert.match(String(evidence.notice), /verified in the browser after reload/);
  const checks = await page.locator('.verify li').allTextContents();
  evidence.checks = checks;
  assert.equal(checks.length, 2);
  assert.ok(checks.every((c) => c.startsWith('Verified')));
  const after = await frame.locator('a.btn').evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, padding: getComputedStyle(el).padding }));
  assert.deepEqual(after, { bg: 'rgb(15, 118, 110)', padding: '16px 32px' });
  // The inspector shows the new source values after the reload (regression: stale inputs).
  await page.waitForFunction(() => (document.querySelector('input[aria-label="background-color"]') as HTMLInputElement | null)?.value === '#0f766e');
  assert.equal(await page.getByLabel('padding', { exact: true }).inputValue(), '1rem 2rem');
  const treeTexts = await page.locator('.tree li').allTextContents();
  evidence.elementTreeSample = treeTexts.slice(0, 12);
  assert.ok(!treeTexts.some((t) => t.includes('astro-island,')), 'no injected style text in the element list');
  await page.screenshot({ path: join(RUN, '04-verified.png') });

  // Exactly the intended lines changed on disk.
  const tokensAfter = readFileSync(tokens, 'utf8');
  const pageAfter = readFileSync(pageFile, 'utf8');
  assert.equal(tokensAfter, tokensBefore.replace('--color-brand: #1d4ed8;', '--color-brand: #0f766e;'));
  assert.equal(pageAfter, pageBefore.replace('padding: 0.75rem 1.25rem;', 'padding: 1rem 2rem;'));
  evidence.fileHashes = { tokens: sha(tokens), page: sha(pageFile) };

  // 7. Change log survives a reload of Studio itself.
  await page.reload();
  await page.getByRole('tab', { name: 'Change log' }).click();
  const rows = await page.locator('table.log tbody tr').allTextContents();
  evidence.changeLogAfterStudioReload = rows;
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.includes('verified')));
  await page.screenshot({ path: join(RUN, '05-log.png') });
});

test('device presets, breakpoint option, E key, dark theme and no console errors', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  await page.getByRole('button', { name: '390', exact: true }).click();
  const iframeWidth = await page.locator('iframe[title="Live site preview"]').evaluate((el) => (el as HTMLIFrameElement).clientWidth);
  await frame.locator('a.btn').click();
  await page.waitForSelector('.insp-head .tag');
  const options = await page.getByLabel('Which screen sizes the style change applies to').locator('option').allTextContents();
  await page.keyboard.press('e');
  const browsePressed = await page.getByRole('button', { name: 'Browse' }).getAttribute('aria-pressed');
  await page.keyboard.press('e');
  await page.getByRole('button', { name: 'Switch light or dark theme' }).click();
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.screenshot({ path: join(RUN, '06-mobile-dark.png') });
  // Documented exception (DECISIONS D-019): Chrome warns about any frame sandboxed with both
  // allow-scripts and allow-same-origin, because a SAME-origin frame could remove its sandbox. The
  // preview is a different origin (another port), so it cannot reach Studio's page; proven here.
  const SANDBOX_ADVISORY = 'warning: An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing.';
  const previewFrame = (await (await page.$('iframe[title="Live site preview"]'))!.contentFrame())!;
  const reachStudio = await previewFrame.evaluate(() => { try { return `reached: ${window.parent.document.title}`; } catch (e) { return `refused: ${(e as Error).name}`; } });
  const removeSandbox = await previewFrame.evaluate(() => { try { window.frameElement?.removeAttribute('sandbox'); return window.frameElement ? 'frameElement visible' : 'frameElement hidden'; } catch (e) { return `refused: ${(e as Error).name}`; } });
  const otherProblems = consoleProblems.filter((p) => p !== SANDBOX_ADVISORY);
  evidence.responsive = { iframeWidth, options, browsePressedAfterE: browsePressed, theme, consoleProblems, documentedException: SANDBOX_ADVISORY, previewReachingStudioPage: reachStudio, previewRemovingItsSandbox: removeSandbox };
  assert.equal(iframeWidth, 390);
  assert.deepEqual(options, ['All screen sizes', 'Only up to 390px wide']);
  assert.equal(browsePressed, 'true');
  assert.ok(theme === 'dark' || theme === 'light');
  assert.match(reachStudio, /^refused: SecurityError/);
  assert.equal(removeSandbox, 'frameElement hidden', 'a cross-origin frame cannot see its own frame element, so cannot remove the sandbox');
  assert.deepEqual(otherProblems, [], 'no other console errors or warnings');
});

test('impact is shown before approval; partly unknown impact needs an explicit tick before Approve', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  await page.getByRole('button', { name: '1440', exact: true }).click();
  await frame.locator('h1').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<h1>');
  await page.getByLabel('font-size', { exact: true }).fill('3rem');
  await page.getByLabel('font-size', { exact: true }).press('Enter');
  await waitPending(1);
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.impact');
  const impactText = await page.locator('.impact').first().textContent();
  const approveDisabledBefore = await page.getByRole('button', { name: 'Approve and write' }).isDisabled();
  await page.screenshot({ path: join(RUN, '07-impact-partial.png') });
  await page.getByLabel(/I have read what Studio could not determine/).check();
  const approveDisabledAfter = await page.getByRole('button', { name: 'Approve and write' }).isDisabled();
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.notice-ok', { timeout: 60_000 });
  evidence.partialImpact = { impactText, approveDisabledBefore, approveDisabledAfter, notice: await page.locator('.notice').textContent() };
  assert.match(impactText ?? '', /Global design token --size-h1/);
  assert.match(impactText ?? '', /Known affected elements:.*<h1> src\/pages\/contact\.astro.*<h1> src\/pages\/index\.astro|Known affected elements:.*<h1> src\/pages\/index\.astro.*<h1> src\/pages\/contact\.astro/);
  assert.match(impactText ?? '', /Studio cannot determine the full impact:.*Counter\.tsx/);
  assert.equal(approveDisabledBefore, true);
  assert.equal(approveDisabledAfter, false);
});

test('browser confirmation: the real browser\'s matched rules are sent, and a rule only the browser sees makes Studio refuse', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const sent: Record<string, unknown>[] = [];
  const onReq = (r: import('playwright').Request) => { if (r.url().endsWith('/inspect') && r.method() === 'POST') { try { sent.push(JSON.parse(r.postData() ?? '{}')); } catch { /* ignore */ } } };
  page.on('request', onReq);
  const answered = page.waitForResponse((r) => r.url().endsWith('/inspect') && r.request().method() === 'POST' && r.url().includes('/projects/'));
  await frame.locator('section.hero h1').click();
  await answered;
  await page.waitForFunction(() => document.querySelector('.where code')?.textContent?.endsWith(':17'));
  const observed = sent.at(-1)?.observed as { classes: string[]; rules: Record<string, { file: string; selector: string }[]> } | undefined;
  evidence.observedForHeading = observed;
  if (!observed) {
    await page.getByRole('tab', { name: 'Browser errors' }).click().catch(() => {});
    const errs = await page.locator('.bottom').textContent().catch(() => '');
    assert.fail(`no observation. inspect bodies: ${JSON.stringify(sent.map((x) => ({ id: x.id, observed: !!x.observed })))}; errors panel: ${errs?.slice(0, 1500)}`);
  }
  assert.ok(observed.rules['font-size'].some((r) => r.selector === 'h1' && /src\/styles\/global\.css$/.test(r.file)), JSON.stringify(observed.rules['font-size']));
  assert.equal(await page.getByLabel('font-size', { exact: true }).count(), 1, 'agreement: font-size is editable');
  // A script adds a style rule the source files don't contain (as CSS-in-JS would).
  await frame.locator('body').evaluate(() => { const st = document.createElement('style'); st.textContent = 'section.hero h1 { font-size: 10px; }'; document.head.appendChild(st); });
  await frame.locator('section.hero p.lede').click();
  await frame.locator('section.hero h1').click();
  await page.waitForFunction(() => /browser applies a rule/.test(document.querySelector('.inspector')?.textContent ?? ''));
  const reason = await page.locator('.prop-block', { hasText: 'font-size' }).locator('.hint').first().textContent();
  evidence.refusalWhenBrowserDisagrees = reason;
  assert.match(reason ?? '', /browser applies a rule Studio's source analysis did not find \("section\.hero h1"/);
  assert.equal(await page.getByLabel('font-size', { exact: true }).count(), 0, 'not editable while source and browser disagree');
  page.off('request', onReq);
  await page.screenshot({ path: join(RUN, '06-browser-disagrees.png') });
});

test('loop copies: a variant edit is previewed and verified on the copy that was clicked, not every copy', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const bg = (i: number) => frame.locator('span.chip').nth(i).evaluate((el) => getComputedStyle(el).backgroundColor);
  const firstBefore = await bg(0);
  await frame.locator('span.chip').nth(1).click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<span>');
  const block = page.locator('.prop-block', { has: page.getByLabel('background-color', { exact: true }) });
  await block.locator('select').waitFor({ timeout: 15_000 });
  const options = await block.locator('select').locator('option').allTextContents();
  evidence.loopVariantLevels = options;
  assert.ok(options.some((o) => /^Only the --chip-bg value set by "\.chip--alt"/.test(o)), options.join(' | '));
  await block.locator('select').selectOption({ label: options.find((o) => /^Only the --chip-bg value/.test(o))! });
  await page.getByLabel('background-color', { exact: true }).fill('#a7f3d0');
  await page.getByLabel('background-color', { exact: true }).press('Enter');
  await waitPending(1);
  const preview = { first: await bg(0), second: await bg(1) };
  evidence.loopPreview = preview;
  assert.deepEqual(preview, { first: firstBefore, second: 'rgb(167, 243, 208)' }, 'only the clicked kind of copy changes in the preview');
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
  const diff = (await page.locator('.diff-file').allTextContents()).join('\n');
  assert.ok(diff.includes('-    --chip-bg: #fde68a;') && diff.includes('+    --chip-bg: #a7f3d0;'), diff);
  const ack = page.getByLabel(/I have read what Studio could not determine/);
  if (await ack.count()) await ack.check();
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.verify li', { timeout: 60_000 });
  const checks = await page.locator('.verify li').allTextContents();
  evidence.loopChecks = checks;
  if (!(checks.length > 0 && checks.every((c) => c.startsWith('Verified')))) assert.fail(`${checks.join('\n')}\n${await cssDiagnosis('#a7f3d0')}`);
  assert.equal(await bg(0), firstBefore, 'the other copy keeps its colour');
  assert.equal(await bg(1), 'rgb(167, 243, 208)');
  assert.ok(readFileSync(pageFile, 'utf8').includes('--chip-bg: #a7f3d0;'));
  await page.screenshot({ path: join(RUN, '07-loop-variant.png') });
});

test('component usage (C1): click a server-rendered component, change a prop and its text, approve, verified after reload', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const pageBefore = readFileSync(pageFile, 'utf8');
  const usageBefore = '<Badge tone="#0f766e" className="badge--hero">Fresh bread daily</Badge>';
  const usageAfter = '<Badge tone="#1d3557" className="badge--hero">Fresh bread every day</Badge>';
  assert.ok(pageBefore.includes(usageBefore));
  // Clicking what the component rendered selects the usage, not the section around it.
  await frame.locator('span.badge').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<Badge>');
  const head = await page.locator('.insp-head').textContent();
  const where = await page.locator('.where code').textContent();
  const propsHeading = await page.locator('.group h3', { hasText: 'Component props' }).textContent();
  evidence.componentSelected = { head, where, propsHeading };
  assert.match(head ?? '', /component/);
  assert.equal(where, 'src/pages/index.astro:20');
  assert.match(propsHeading ?? '', /Badge, rendered on the server/);
  assert.equal(await page.getByLabel('background-color', { exact: true }).count(), 0, 'no CSS editing on a component usage');

  await page.getByLabel('Prop tone', { exact: true }).fill('#1d3557');
  await page.getByLabel('Prop tone', { exact: true }).press('Enter');
  await page.getByLabel('Text', { exact: true }).fill('Fresh bread every day');
  await page.getByLabel('Text', { exact: true }).press('Enter');
  // Nothing is written, and the component's rendered output is left alone until approval.
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore);
  assert.match(await frame.locator('span.badge').textContent() ?? '', /Fresh bread daily/);
  assert.equal(await frame.locator('span.badge .badge-dot').count(), 1);

  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
  const diff = (await page.locator('.diff-file').allTextContents()).join('\n');
  evidence.componentDiff = diff;
  assert.ok(diff.includes(`-    ${usageBefore}`) && diff.includes(`+    ${usageAfter}`), diff);
  const ack = page.getByLabel(/I have read what Studio could not determine/);
  if (await ack.count()) await ack.check();
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.verify li', { timeout: 60_000 });
  const checks = await page.locator('.verify li').allTextContents();
  evidence.componentChecks = checks;
  assert.equal(checks.length, 2, checks.join('\n'));
  assert.ok(checks.every((c) => c.startsWith('Verified')), checks.join('\n'));
  const rendered = await frame.locator('span.badge').evaluate((el) => ({ border: getComputedStyle(el).borderTopColor, text: el.textContent }));
  evidence.componentAfterReload = rendered;
  assert.deepEqual(rendered, { border: 'rgb(29, 53, 87)', text: 'Fresh bread every day' });
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore.replace(usageBefore, usageAfter), 'only the usage line changed');
  await page.screenshot({ path: join(RUN, '08-component-usage.png') });
});

test('drag handles: drag the bottom edge for padding and the right edge for width, approve, verified after reload', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const pageBefore = readFileSync(pageFile, 'utf8');
  await frame.locator('a.btn').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<a>');
  await page.getByLabel('padding', { exact: true }).waitFor();
  const start = await frame.locator('a.btn').evaluate((el) => ({ padding: getComputedStyle(el).padding, width: el.getBoundingClientRect().width }));
  evidence.dragStart = start;
  assert.equal(start.padding, '16px 32px', 'padding from the first test');

  // The handles live in Studio's closed overlay inside the preview, so they are driven by position:
  // the padding handle is centred on the bottom edge, the width handle on the right edge.
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) await page.mouse.move(x + (dx * i) / 4, y + (dy * i) / 4);
    await page.mouse.up();
  };
  let box = (await frame.locator('a.btn').boundingBox())!;
  const hit = await frame.locator('a.btn').evaluate((el) => { const r = el.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.bottom); return h ? h.tagName : 'none'; });
  evidence.dragHit = hit;
  await drag(box.x + box.width / 2, box.y + box.height, 0, 16);
  try {
    await page.waitForFunction(() => /padding on <a>/.test(document.querySelector('.bottom')?.textContent ?? ''), null, { timeout: 15_000 });
  } catch (e) {
    assert.fail(`no padding edit. hit=${hit} notice=${await page.locator('.notice').textContent().catch(() => '')} bottom=${(await page.locator('.bottom').textContent())?.slice(0, 600)}`);
  }
  const afterPad = await frame.locator('a.btn').evaluate((el) => getComputedStyle(el).padding);
  evidence.dragPaddingPreview = afterPad;
  assert.equal(afterPad, '24px 32px', 'the bottom-edge drag of 16px adds 8px top and bottom');

  box = (await frame.locator('a.btn').boundingBox())!;
  await drag(box.x + box.width, box.y + box.height / 2, 40, 0);
  await page.waitForFunction(() => /width on <a>/.test(document.querySelector('.bottom')?.textContent ?? ''), null, { timeout: 15_000 });
  const afterWidth = await frame.locator('a.btn').evaluate((el) => el.getBoundingClientRect().width);
  evidence.dragWidthPreview = { before: box.width, after: afterWidth };
  assert.ok(Math.abs(afterWidth - (box.width + 40)) <= 1, `width grew by 40px (was ${box.width}, now ${afterWidth})`);
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'dragging writes nothing');

  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
  const diff = (await page.locator('.diff-file').allTextContents()).join('\n');
  evidence.dragDiff = diff;
  assert.ok(diff.includes('-    padding: 1rem 2rem;') && diff.includes('+    padding: 24px 32px;'), diff);
  assert.match(diff, /\+\s+width: \d+(\.\d+)?px;/);
  const ack = page.getByLabel(/I have read what Studio could not determine/);
  if (await ack.count()) await ack.check();
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.verify li', { timeout: 60_000 });
  const checks = await page.locator('.verify li').allTextContents();
  evidence.dragChecks = checks;
  if (!(checks.length >= 2 && checks.every((c) => c.startsWith('Verified')))) assert.fail(`${checks.join('\n')}\n${await cssDiagnosis('24px 32px')}`);
  const final = await frame.locator('a.btn').evaluate((el) => ({ padding: getComputedStyle(el).padding, width: el.getBoundingClientRect().width }));
  assert.equal(final.padding, '24px 32px');
  assert.ok(Math.abs(final.width - afterWidth) <= 1);
  await page.screenshot({ path: join(RUN, '09-drag-handles.png') });
});

test('Tailwind classes (C2): swap utilities on an element and on a component usage, approve, verified after reload', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const twFile = join(WORK, 'src/pages/tailwind.astro');
  const before = readFileSync(twFile, 'utf8');
  await page.getByRole('button', { name: /^\/tailwind/ }).click();
  await frame.locator('section.tw a').waitFor();
  // The element list is rebuilt only after the new page's bridge says it is ready (and edit mode is
  // re-sent), so wait for it; clicking earlier can follow the link instead of selecting it.
  await page.locator('.tree li', { hasText: 'Order ahead' }).first().waitFor();
  const startLink = await frame.locator('section.tw a').evaluate((el) => ({ radius: getComputedStyle(el).borderTopLeftRadius, padLeft: getComputedStyle(el).paddingLeft }));
  evidence.tailwindStart = startLink;
  assert.deepEqual(startLink, { radius: '6px', padLeft: '16px' }, 'Tailwind CSS is loaded on this page (rounded-md, px-4)');

  // Element: square corners and wider padding, as whole-word swaps.
  await frame.locator('section.tw a').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<a>');
  const heading = await page.locator('.group h3', { hasText: 'Tailwind classes' }).textContent();
  evidence.tailwindHeading = heading;
  assert.match(heading ?? '', /class, Tailwind 4\.3\.5/);
  // Wait until the inspector shows this element's classes, so its refresh cannot overwrite what is typed.
  await page.waitForFunction(() => (document.querySelector('[aria-label="Tailwind classes"]') as HTMLInputElement | null)?.value.includes('rounded-md'));
  await page.getByLabel('Tailwind classes', { exact: true }).fill('inline-block rounded-none bg-sky-700 px-8 py-2 text-white');
  await page.getByLabel('Tailwind classes', { exact: true }).press('Enter');
  await waitPending(1);

  // Component usage: the className passed to Badge.
  await frame.locator('section.tw span.badge').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<Badge>');
  assert.equal(await page.getByLabel('Prop className', { exact: true }).count(), 0, 'className is edited in the Tailwind field, not twice');
  await page.waitForFunction(() => (document.querySelector('[aria-label="Tailwind classes"]') as HTMLInputElement | null)?.value.includes('rounded-full'));
  await page.getByLabel('Tailwind classes', { exact: true }).fill('rounded-md px-3');
  await page.getByLabel('Tailwind classes', { exact: true }).press('Enter');
  await waitPending(2);
  assert.equal(readFileSync(twFile, 'utf8'), before, 'nothing written before approval');

  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
  const diff = (await page.locator('.diff-file').allTextContents()).join('\n');
  evidence.tailwindDiff = diff;
  assert.ok(diff.includes('+    <a class="inline-block rounded-none bg-sky-700 px-8 py-2 text-white" href="/contact">Order ahead</a>'), diff);
  assert.ok(diff.includes('+    <Badge tone="#0f766e" className="rounded-md px-3">Vegan options</Badge>'), diff);
  const ack = page.getByLabel(/I have read what Studio could not determine/);
  if (await ack.count()) await ack.check();
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.verify li', { timeout: 60_000 });
  const checks = await page.locator('.verify li').allTextContents();
  evidence.tailwindChecks = checks;
  assert.equal(checks.length, 2, checks.join('\n'));
  assert.ok(checks.every((c) => c.startsWith('Verified')), checks.join('\n'));
  // Tailwind generated the new utilities from the saved file. The "classes" check confirms the
  // class string; Tailwind's rebuilt CSS can arrive a moment later (seen on GitHub's Linux runner),
  // so poll for it rather than reading once.
  const readStyles = async () => ({
    link: await frame.locator('section.tw a').evaluate((el) => ({ radius: getComputedStyle(el).borderTopLeftRadius, padLeft: getComputedStyle(el).paddingLeft })),
    badgePadLeft: await frame.locator('section.tw span.badge').evaluate((el) => getComputedStyle(el).paddingLeft),
  });
  let after = await readStyles();
  for (let i = 0; i < 30 && !(after.link.padLeft === '32px' && after.badgePadLeft === '12px'); i++) {
    await new Promise((r) => setTimeout(r, 500));
    after = await readStyles();
  }
  evidence.tailwindAfterReload = after;
  if (after.link.padLeft !== '32px') assert.fail(`px-8 not styled: ${JSON.stringify(after)}\n${await cssDiagnosis('.px-8')}`);
  assert.deepEqual(after.link, { radius: '0px', padLeft: '32px' });
  assert.equal(after.badgePadLeft, '12px');
  await page.screenshot({ path: join(RUN, '10-tailwind.png') });

  // A class Studio does not know is refused before anything is proposed.
  await frame.locator('section.tw a').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<a>');
  await page.waitForFunction(() => (document.querySelector('[aria-label="Tailwind classes"]') as HTMLInputElement | null)?.value.includes('px-8'));
  await page.getByLabel('Tailwind classes', { exact: true }).fill('inline-block evil-class');
  await page.getByLabel('Tailwind classes', { exact: true }).press('Enter');
  // The class is noted first. The unknown utility is refused when the diff is prepared, and the file stays as it was.
  await waitPending(1);
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.getByText(/Not a Tailwind utility Studio knows: evil-class/).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: /Discard all/ }).click();
  assert.ok(readFileSync(twFile, 'utf8').includes('px-8'), 'the refused edit wrote nothing');
});

test('add a component (C3): paste, check, review, approve, found in the preview, then revert byte-for-byte', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const compFile = join(WORK, 'src/components/LikeButton.tsx');
  const pageBefore = readFileSync(pageFile, 'utf8');
  const pkgBefore = sha(join(WORK, 'package.json'));
  await page.getByRole('button', { name: /^\/ src\/pages\/index\.astro/ }).click();
  await frame.locator('a.btn').waitFor();
  await page.locator('.tree li', { hasText: 'Book a visit' }).first().waitFor();
  await frame.locator('a.btn').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<a>');
  await page.getByRole('button', { name: 'Add a component here' }).click();

  // Interactive (useState and onClick), so it needs client:load. No new packages.
  const code = `"use client";
import { useState } from 'react';

export default function LikeButton({ label = 'Like' }: { label?: string }) {
  const [n, setN] = useState(0);
  return <button type="button" className="like-btn" onClick={() => setN(n + 1)}>{label}: {n} – it's fine</button>;
}
`;
  await page.getByLabel('Component code').fill(code);
  await page.getByLabel('Licence').fill('MIT');
  await page.getByRole('radio', { name: 'Below' }).check();
  await page.getByRole('button', { name: 'Check' }).click();
  await page.waitForSelector('.insert-review', { timeout: 30_000 });
  const review = await page.locator('.insert-review').textContent();
  evidence.insertReview = review;
  assert.ok(review?.includes('src/components/LikeButton.tsx'), review ?? '');
  assert.ok(review?.includes('Adds client:load because src/components/LikeButton.tsx starts with "use client"'), review ?? '');
  assert.ok(review?.includes("+import LikeButton from '../components/LikeButton.tsx';"), review ?? '');
  assert.ok(review?.includes('+    <LikeButton client:load />'), review ?? '');
  assert.ok(review?.includes('Uses packages the project already has: react'), review ?? '');
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'nothing written before approval');
  assert.equal(await page.getByRole('button', { name: 'Approve and add' }).isDisabled(), true, 'approval waits for the tick');
  await page.getByLabel(/I have read every new file/).check();
  await page.getByRole('button', { name: 'Approve and add' }).click();
  await page.waitForFunction(() => /was added and Studio found it in the preview|was saved, but Studio did not find it/.test(document.querySelector('.notice')?.textContent ?? document.body.textContent ?? ''), null, { timeout: 60_000 });
  const added = await page.locator('.added [role=status]').textContent();
  evidence.insertResult = added;
  assert.match(added ?? '', /LikeButton was added and Studio found it in the preview after reload/);
  assert.ok(readFileSync(compFile, 'utf8').startsWith('// Added on '), 'provenance comment');
  // It works in the browser: the island hydrated, so clicking counts (in Browse mode; Edit mode
  // catches clicks to select).
  await page.getByRole('button', { name: 'Browse' }).click();
  await frame.locator('button.like-btn').click();
  await frame.locator('button.like-btn', { hasText: 'Like: 1' }).waitFor({ timeout: 15_000 });
  await page.screenshot({ path: join(RUN, '11-component-added.png') });
  await page.getByRole('button', { name: /^Edit E$/ }).click();

  // Revert: the page and the new file go back exactly as before.
  await page.getByRole('button', { name: 'Revert' }).first().click();
  await page.waitForSelector('.insert-review');
  const rev = await page.locator('.insert-review').textContent();
  evidence.insertRevertReview = rev;
  assert.ok(rev?.includes('src/components/LikeButton.tsx') && rev.includes('deleted'), rev ?? '');
  await page.getByLabel(/I have read every file change/).check();
  await page.getByRole('button', { name: 'Approve revert' }).click();
  await page.waitForFunction(() => /Revert saved: LikeButton was removed/.test(document.body.textContent ?? ''), null, { timeout: 60_000 });
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'page byte-for-byte as before');
  assert.equal(existsSync(compFile), false, 'new file removed');
  assert.equal(sha(join(WORK, 'package.json')), pkgBefore, 'package.json untouched');
  await frame.locator('a.btn').waitFor();
  assert.equal(await frame.locator('button.like-btn').count(), 0);

  // Broken code is refused before anything is proposed, by the site's own parser.
  await frame.locator('a.btn').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<a>');
  await page.getByRole('button', { name: 'Add a component here' }).click();
  await page.getByLabel('Component code').fill('export default function Broken() { return <p>oops</div>; }\n');
  await page.getByRole('button', { name: 'Check' }).click();
  await page.waitForFunction(() => /syntax error, so nothing was proposed/.test(document.querySelector('.modal [role=alert]')?.textContent ?? ''), null, { timeout: 30_000 });
  evidence.insertBrokenRefused = await page.locator('.modal [role=alert]').textContent();
  await page.getByRole('button', { name: 'Close' }).click();
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore);
});

test('library (D-034): save from the page, ask for one like it, the answer drops into the page through the review, and colours become ordinary edits', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const pageBefore = readFileSync(pageFile, 'utf8');
  const libDir = join(studio.dataDir, 'library');
  await frame.locator('a.btn').click();
  await page.waitForFunction(() => document.querySelector('.insp-head .tag')?.textContent === '<a>');

  // Save from my site: one click each, kept in Studio's data folder, never in the project.
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  const lib = page.locator('.library-panel');
  await lib.getByRole('button', { name: /Text colour/ }).click();
  await lib.locator('.lib-card').first().waitFor();
  await lib.getByRole('button', { name: 'Heading style' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 2);
  assert.match(await lib.locator('.lib-card').first().textContent() ?? '', /yours · from: My site: <a>/);

  // Make me one like this: a link or description, and what the owner wants.
  await lib.getByRole('button', { name: 'Make me one like this' }).click();
  await lib.getByRole('group', { name: 'What kind' }).getByRole('button', { name: 'component' }).click();
  await lib.getByLabel('What you saw').fill('A pill-shaped button with a soft glow I saw on a portfolio site');
  await lib.getByLabel('What you want').fill('Same feel, in my colours');
  await lib.getByRole('button', { name: 'Ask for it' }).click();
  await lib.getByText('Waiting for an agent').waitFor();
  const requests = (await (await fetch(`${studio.origin}/api/library/requests`, { headers: { Authorization: `Bearer ${studio.token}` } })).json()) as { requests: { id: string }[] };
  assert.equal(requests.requests.length, 1);

  // An agent answers with an original (the agent key's own access is tested in import.test.ts).
  const code = 'export default function GlowPill({ label = \'Get started\' }: { label?: string }) {\n  return <a className="glow-pill" href="#start">{label}</a>;\n}\n';
  const res = await fetch(`${studio.origin}/api/library/requests/${requests.requests[0].id}/fulfil`, { method: 'POST', headers: { Authorization: `Bearer ${studio.token}`, 'X-WS-CSRF': studio.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Glow pill', content: { code } }) });
  assert.equal(res.status, 200);
  await lib.getByText(/Made: Glow pill/).waitFor({ timeout: 15_000 });
  await lib.getByRole('button', { name: 'Components' }).click();
  await lib.getByRole('article', { name: 'Glow pill' }).waitFor();
  await page.screenshot({ path: join(RUN, '12-library.png') });

  // See it in my page: the reviewed drop-in, prefilled, and nothing written before approval.
  await lib.getByRole('article', { name: 'Glow pill' }).getByRole('button', { name: 'See it in my page' }).click();
  assert.equal(await page.getByLabel('Component code').inputValue(), code);
  assert.equal(await page.getByLabel('Where it came from').inputValue(), 'Library: Glow pill v1');
  assert.equal(await page.getByLabel('Licence').inputValue(), 'Original (yours)');
  await page.getByRole('radio', { name: 'Below' }).check();
  await page.getByRole('button', { name: 'Check' }).click();
  await page.waitForSelector('.insert-review', { timeout: 30_000 });
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'nothing written before approval');
  await page.getByLabel(/I have read every new file/).check();
  await page.getByRole('button', { name: 'Approve and add' }).click();
  await page.waitForFunction(() => /GlowPill was added and Studio found it in the preview/.test(document.body.textContent ?? ''), null, { timeout: 60_000 });
  await frame.locator('a.glow-pill', { hasText: 'Get started' }).waitFor();
  evidence.libraryAdded = await page.locator('.added [role=status]').textContent();
  await page.getByRole('button', { name: 'Revert' }).first().click();
  await page.waitForSelector('.insert-review');
  await page.getByLabel(/I have read every file change/).check();
  await page.getByRole('button', { name: 'Approve revert' }).click();
  await page.waitForFunction(() => /Revert saved: GlowPill was removed/.test(document.body.textContent ?? ''), null, { timeout: 60_000 });
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'page byte-for-byte as before');

  // A saved colour used on the selected element is an ordinary pending edit, discarded here.
  await pickInPreview(frame.locator('a.btn'), '<a>');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib.getByRole('button', { name: 'Colours' }).click();
  await lib.locator('.lib-card').first().getByRole('button', { name: 'Use as background' }).click();
  await lib.getByText(/Showing .* as background on <a> \(background-color\)|Not changed: background-color/).waitFor();
  evidence.libraryUseColour = await lib.locator('[role=status]').first().textContent();
  await lib.getByRole('button', { name: 'Close' }).click();
  if (await page.getByRole('button', { name: /Discard all/ }).count()) await page.getByRole('button', { name: /Discard all/ }).click();
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'nothing written by using a colour until approved');

  // History lists what happened, and the files hold no project path; the log holds no content.
  const log = readFileSync(join(libDir, 'log.jsonl'), 'utf8');
  assert.deepEqual(log.split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { action: string }).action), ['add', 'add', 'ask', 'add', 'fulfil']);
  assert.ok(!log.includes('pill-shaped') && !log.includes('GlowPill'), 'no content in the log');
});

test('library (Stage 2a, D-035): search, categories, details, favourites and variants, at desktop and 390 px', async () => {
  const lib = page.locator('.library-panel');
  const count = () => lib.locator('.lib-filters .hint').textContent();
  const api = async (path: string, body?: unknown) => {
    const r = await fetch(`${studio.origin}${path}`, body === undefined
      ? { headers: { Authorization: `Bearer ${studio.token}` } }
      : { method: 'POST', headers: { Authorization: `Bearer ${studio.token}`, 'X-WS-CSRF': studio.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, data: (await r.json()) as Record<string, unknown> };
  };
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib.getByRole('button', { name: 'All', exact: true }).click();
  // The previous test saved a text colour, a heading style and the agent's Glow pill.
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 3);
  assert.equal(await count(), '3 pieces');

  // Search: every word must match.
  await lib.getByLabel('Search the library').fill('glow');
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 1);
  assert.equal(await count(), '1 piece');
  await lib.getByLabel('Search the library').fill('glow nothing-like-this');
  await lib.getByText('Nothing matches. Try fewer words, or clear the filters.').waitFor();
  await lib.getByLabel('Search the library').fill('glow');

  // Details: category, tags, licence and source, saved to the library and shown on the card.
  const pill = lib.getByRole('article', { name: 'Glow pill' });
  assert.match(await pill.locator('.lib-meta').textContent() ?? '', /No category · Licence: Your own work/, 'fulfilled with the owner key in the previous test, so it is the owner piece');
  await pill.getByRole('button', { name: 'Edit details' }).click();
  await pill.getByLabel('Category').selectOption({ label: 'Buttons' });
  await pill.getByLabel('Tags').fill('Glow, pill, glow');
  await pill.getByLabel('Source').fill('A portfolio site I liked (described, not copied)');
  await pill.getByRole('button', { name: 'Save details' }).click();
  await lib.getByText('Saved the details of Glow pill.').waitFor();
  await pill.locator('.lib-tag', { hasText: 'pill' }).waitFor();
  assert.match(await pill.locator('.lib-meta').textContent() ?? '', /^Buttons · Licence: Your own work/);
  assert.deepEqual(await pill.locator('.lib-tag').allTextContents(), ['glow', 'pill'], 'tags are lower-cased and de-duplicated');
  // A tag Studio does not keep is refused with a message, and nothing changes.
  await pill.getByRole('button', { name: 'Edit details' }).click();
  await pill.getByLabel('Tags').fill('glow, <script>');
  await pill.getByRole('button', { name: 'Save details' }).click();
  await lib.getByText(/is not a tag Studio keeps/).waitFor();
  await pill.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(await pill.locator('.lib-tag').allTextContents(), ['glow', 'pill']);

  // Category filter, then search by tag and by source.
  await lib.getByLabel('Search the library').fill('');
  await lib.getByLabel('Category filter').selectOption({ label: 'Buttons' });
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 1);
  await lib.getByLabel('Category filter').selectOption({ label: 'Typography' });
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 1);
  assert.match(await lib.locator('.lib-card .lib-meta').first().textContent() ?? '', /^Typography/, 'a heading style is filed under Typography by default');
  await lib.getByLabel('Category filter').selectOption({ label: 'No category' });
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 1);
  assert.match(await lib.locator('.lib-card').first().textContent() ?? '', /colour/);
  await lib.getByRole('button', { name: 'Clear' }).click();
  await lib.getByLabel('Search the library').fill('portfolio pill');
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 1);

  // Favourites, combined with search.
  await pill.getByRole('button', { name: 'Add to favourites' }).click();
  await pill.getByRole('button', { name: 'Remove from favourites' }).waitFor();
  await lib.getByLabel('Search the library').fill('');
  await lib.getByRole('button', { name: '★ Favourites' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 1);
  await lib.getByLabel('Search the library').fill('heading');
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 0);
  await lib.getByLabel('Search the library').fill('');
  await lib.getByRole('button', { name: 'All', exact: true }).click();

  // What was saved is in the library files, in format 2.
  const listed = (await api('/api/library')).data.pieces as { name: string; formatVersion: number; category: string | null; tags: string[]; favourite: boolean; madeFrom: string; id: string; versions: { n: number }[] }[];
  const saved = listed.find((p) => p.name === 'Glow pill')!;
  assert.deepEqual({ v: saved.formatVersion, c: saved.category, t: saved.tags, f: saved.favourite, m: saved.madeFrom }, { v: 2, c: 'buttons', t: ['glow', 'pill'], f: true, m: 'A portfolio site I liked (described, not copied)' });

  // Variants are stored, checked values (applied by the Stage 3 workshop); unsafe values are refused.
  const ok = await api(`/api/library/pieces/${saved.id}/variants`, { name: 'Soft', version: 1, values: { '--radius': '999px', '--glow': '#a7f3d0' } });
  assert.equal(ok.status, 200);
  const bad = await api(`/api/library/pieces/${saved.id}/variants`, { name: 'Bad', version: 1, values: { '--radius': '1px; background: url(x)' } });
  assert.equal(bad.status, 400);
  await lib.getByRole('button', { name: 'History' }).click();
  await lib.getByText(/You saved a variant of component Glow pill \(v1\)/).waitFor();
  await lib.getByRole('button', { name: 'All', exact: true }).click();

  // 390 px: one column, nothing wider than the screen, and the filters still usable.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(RUN, '13-library-390.png') });
  const fit = await page.evaluate(() => {
    const panel = document.querySelector('.library-panel') as HTMLElement;
    const cards = [...document.querySelectorAll('.library-panel .lib-card')].map((c) => (c as HTMLElement).getBoundingClientRect());
    return { overflow: panel.scrollWidth - panel.clientWidth, columns: new Set(cards.map((r) => Math.round(r.left))).size, widest: Math.max(...cards.map((r) => r.right)) };
  });
  assert.equal(fit.overflow, 0, 'no sideways scrolling in the Library at 390 px');
  assert.equal(fit.columns, 1, 'one column of cards at 390 px');
  assert.ok(fit.widest <= 390, `cards fit the screen (${fit.widest})`);
  await lib.getByLabel('Search the library').fill('pill');
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 1);
  evidence.library2a = { fit390: fit };
  await page.setViewportSize({ width: 1600, height: 1000 });
  await lib.getByLabel('Search the library').fill('');
  await page.screenshot({ path: join(RUN, '13-library-desktop.png') });

  // One Library window: its Prompts button opens the prompt library.
  await lib.getByRole('button', { name: 'Prompts', exact: true }).click();
  await page.waitForSelector('.app.app-prompts');
  assert.equal(await lib.count(), 0, 'the Library window closed');
  await page.getByRole('button', { name: 'Editor', exact: true }).click();
  await page.waitForSelector('.app:not(.app-prompts)');
});

test('workshop (Stage 3a, D-036): Studio starter pieces, every control changes the preview, variants save and reload, at desktop and 390 px', async () => {
  const lib = page.locator('.library-panel');
  const wk = page.locator('.workshop');
  const srcHash = () => readdirSync(join(WORK, 'src'), { recursive: true }).map(String).sort().map((f) => { const p = join(WORK, 'src', f); try { return `${f}:${sha(p)}`; } catch { return f; } }).join('\n');
  const before = srcHash();
  await page.getByRole('button', { name: 'Library', exact: true }).click();

  // Studio's own starter pieces: added once, as Studio originals, shown in script-free previews.
  await lib.getByRole('button', { name: 'Add Studio starter pieces' }).click();
  await lib.getByText(/^Added 33 Studio pieces: Soft card, Pill button, Simple nav bar, Pulse badge, Feature card, .*, Colour drift, Wave lines, Glow and grain\./).waitFor({ timeout: 15_000 })
    .catch(async (e: Error) => assert.fail(`${e.message.split('\n')[0]}; the Library window says: ${(await lib.locator('[role=status], .error-text').allTextContents()).join(' | ').slice(0, 600)}`));
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 33);
  // Stage 2b (D-038) and 3c (D-039): three or more in every category; React pieces are deferred (D-039).
  const perCategory: Record<string, number> = {};
  for (const label of ['Cards and boxes', 'Buttons', 'Navigation bars', 'Menus', 'Headers and heroes', 'Footers', 'Forms', 'Carousels', 'Typography', 'Animations', 'React components', 'Shaders and backgrounds']) {
    await lib.getByLabel('Category filter').selectOption({ label });
    await page.waitForTimeout(100);
    perCategory[label] = await lib.locator('.lib-card').count();
    if (!/React/.test(label)) assert.ok(perCategory[label] >= 3, `${label}: ${perCategory[label]} pieces`);
    // Shader cards fetch their preview page from Studio first, so wait for every frame.
    if (perCategory[label]) await page.waitForFunction((n) => document.querySelectorAll('.library-panel .lib-card iframe.piece-frame').length === n, perCategory[label], { timeout: 10_000 })
      .catch(() => assert.fail(`${label}: every card has a live preview`));
  }
  evidence.piecesPerCategory = perCategory;
  await lib.getByLabel('Category filter').selectOption({ label: 'Cards and boxes' });
  await page.screenshot({ path: join(RUN, '17-collection-cards.png') });
  await lib.getByLabel('Category filter').selectOption({ index: 0 });
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-card').length === 33);
  await lib.getByRole('button', { name: 'Add Studio starter pieces' }).click();
  await lib.getByText('You already have all the Studio starter pieces.').waitFor();
  const card = lib.getByRole('article', { name: 'Soft card' });
  assert.match(await card.locator('.lib-meta').textContent() ?? '', /^Cards and boxes · Licence: Studio original \(written for Website Studio\)/);
  const thumb = card.locator('iframe.piece-frame');
  assert.equal(await thumb.getAttribute('sandbox'), '', 'thumbnail is sandboxed with no permissions');
  assert.match(await thumb.getAttribute('srcdoc') ?? '', /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"/);
  const thumbFrame = (await (await thumb.elementHandle())!.contentFrame())!;
  await thumbFrame.waitForSelector('.ws-soft-card');
  assert.equal(await thumbFrame.evaluate(() => document.scripts.length), 0);

  // The plan's alternative value for a control: always valid, always different from the default.
  type P = { name: string; label: string; type: string; default: string; min?: number; max?: number; options?: string[] };
  const other = (p: P): string => {
    const unit = /[a-z%]+$/i.exec(p.default)?.[0] ?? '';
    const num = (x: number) => String(Number(x.toFixed(4)));
    switch (p.type) {
      case 'length': return `${num(Number.parseFloat(p.default) === p.max ? p.min! : p.max!)}${unit}`;
      case 'number': return num(Number(p.default) === p.max ? p.min! : p.max!);
      case 'time': return `${Number.parseFloat(p.default) === p.max ? p.min : p.max}ms`;
      case 'colour': return p.default.toLowerCase() === '#ff00aa' ? '#00aaff' : '#ff00aa';
      case 'easing': return p.default === 'linear' ? 'ease-in' : 'linear';
      case 'select': return p.options!.find((o) => o !== p.default)!;
      default: return p.default === 'none' ? '0 0 0 6px rgb(255 0 0)' : 'none';
    }
  };
  // The other end of a numeric range. A width or maximum width set wider than the preview frame
  // changes nothing there, so a control whose first value changed nothing is tried at its other end too.
  const otherEnd = (p: P, tried: string): string | null => {
    if (!['length', 'number', 'time'].includes(p.type) || p.min === undefined) return null;
    const unit = /[a-z%]+$/i.exec(p.default)?.[0] ?? (p.type === 'time' ? 'ms' : '');
    const end = Number.parseFloat(tried) === p.max ? p.min : p.max!;
    const v = `${Number(end.toFixed(4))}${unit}`;
    return v === p.default || v === tried ? null : v;
  };
  // What the browser paints from: every computed property of every element and ::before/::after,
  // at rest, hovered, pressed and with keyboard focus. Animations are paused at 700 ms and
  // transitions finished first, so the same values always give the same answer.
  const look = async (frame: import('playwright').Frame, target: import('playwright').Locator) => {
    const snap = () => frame.evaluate(() => {
      for (const a of document.getAnimations()) { if (a instanceof CSSTransition) a.finish(); else { a.pause(); a.currentTime = 700; } }
      // Custom properties (--name) are left out: Chrome lists them in computed styles and every element
      // inherits them, so counting them would make every control look as if it changed something.
      const styles = [...document.body.querySelectorAll('*')].flatMap((el) => [null, '::before', '::after'].map((ps) => { const s = getComputedStyle(el, ps); return [...s].filter((k) => !k.startsWith('--')).map((k) => `${k}=${s.getPropertyValue(k)}`).join(';'); }));
      // Stage 3c (D-039): a shader piece's controls also count when they change the drawn pixels (the
      // runner's still frame at 0.7 s, kept in the drawing buffer for this check).
      const pixels = [...document.querySelectorAll('canvas')].map((c) => { const d = c.toDataURL(); let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d.charCodeAt(i)) | 0; return `canvas=${c.width}x${c.height}:${h}`; });
      return [...styles, ...pixels].join('\n');
    });
    await page.mouse.move(1, 1);
    const rest = await snap();
    await target.hover();
    const hover = await snap();
    await page.mouse.down();
    const press = await snap();
    await page.mouse.up();
    await page.mouse.move(1, 1);
    await target.press('Shift', { timeout: 5_000 }).catch(async (e: Error) => {
      throw new Error(`${e.message.split('\n')[0]} | frame ${frame.url()} detached=${frame.isDetached()} | ${(await frame.content().catch((x: Error) => x.message)).slice(-400)}`);
    });
    const focus = await snap();
    await frame.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    return { rest, hover, press, focus };
  };
  const set = async (p: P, v: string) => {
    if (p.type === 'select') await wk.locator(`#wk-${p.name.slice(2)}`).selectOption(v);
    else if (p.type === 'easing') await wk.getByLabel(`${p.label} curve`).fill(v);
    else await wk.locator(`#wk-${p.name.slice(2)}`).fill(v);
  };
  const desktopFrame = async (name: string) => (await (await wk.getByTitle(`${name} at desktop width`).elementHandle())!.contentFrame())!;
  // Each change rebuilds the preview page; a read that lands while the old page goes away counts as "not yet".
  // A shader page also has to have finished loading, so its runner has drawn the still frame.
  const rootValue = (frame: import('playwright').Frame, name: string) => frame.evaluate((n) => document.readyState === 'complete' ? getComputedStyle(document.documentElement).getPropertyValue(n).trim() : '', name).catch(() => '');

  const pieces = (await (await fetch(`${studio.origin}/api/library`, { headers: { Authorization: `Bearer ${studio.token}` } })).json()).pieces as { id: string; name: string; kind: string }[];
  const proof: Record<string, Record<string, string[]>> = {};
  const decorative: string[] = [];
  const studioPieces = pieces.filter((x) => x.kind === 'piece').map((x) => x.name);
  assert.equal(studioPieces.length, 33, 'every Studio starter piece is checked');
  const shaderDrawn: Record<string, string> = {};
  for (const name of studioPieces) {
    const id = pieces.find((x) => x.name === name)!.id;
    const content = (await (await fetch(`${studio.origin}/api/library/pieces/${id}/versions/1`, { headers: { Authorization: `Bearer ${studio.token}` } })).json()).content as { params: P[]; shader?: { fragment: string } };
    await lib.getByRole('article', { name }).getByRole('button', { name: 'Open in workshop' }).click();
    await wk.waitFor();
    // One control per declared parameter, in the plan's groups.
    assert.equal(await wk.locator('.wk-control').count(), content.params.length, `${name}: one control per parameter`);
    if (content.shader) await wk.locator(`iframe[title="${name} at desktop width"]`).waitFor();
    const frame = await desktopFrame(name);
    await frame.waitForSelector('body > *');
    if (content.shader) {
      // The shader compiled and drew: WebGL2 is there, the canvas is not hidden and the still frame exists.
      await frame.waitForFunction(() => document.readyState === 'complete');
      shaderDrawn[name] = await frame.evaluate(() => { const c = document.querySelector('canvas')!; const w = window as unknown as { wsShaderStill?: unknown[] }; return `${c.hidden ? 'hidden' : 'shown'}, ${w.wsShaderStill?.length ?? 0} drawn, ${c.width}x${c.height}`; });
      assert.match(shaderDrawn[name], /^shown, [1-9]\d* drawn, [1-9]\d*x[1-9]\d*$/, `${name}: the shader runs`);
      assert.match(frame.url(), /\/piece-frame\/[0-9a-f]{32}$/, `${name}: served by Studio's preview route`);
      // The page's own headers: one nonce script, no connections, sandboxed, never cached or sniffed.
      const res = await fetch(`${studio.origin}${new URL(frame.url()).pathname}`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-security-policy') ?? '', /^default-src 'none'; script-src 'nonce-[0-9a-f]{32}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts$/);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal((await fetch(`${studio.origin}/piece-frame/${'0'.repeat(32)}`)).status, 404, 'an unknown preview key is not found');
      const anon = (await fetch(`${studio.origin}/api/piece-frames`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status;
      assert.ok(anon === 401 || anon === 403, `making a preview page needs the session key (${anon})`);
    }
    // Hover, press and focus the first link or button (the part with states), or else the piece itself.
    const inFrame = wk.frameLocator(`iframe[title="${name} at desktop width"]`);
    const target = (await inFrame.locator('a, button').count()) ? inFrame.locator('a, button').first() : inFrame.locator('body > *').first();
    const base = await look(frame, target);
    assert.deepEqual(await look(frame, target), base, `${name}: the check is repeatable`);
    if (!content.shader) assert.equal(frame.url(), 'about:srcdoc', `${name}: hovering, pressing and focusing never navigates the preview`);
    else assert.match(frame.url(), /\/piece-frame\/[0-9a-f]{32}$/, `${name}: hovering, pressing and focusing never navigates the preview`);
    proof[name] = {};
    for (const p of content.params) {
      const tryValue = async (v: string) => {
        await set(p, v);
        for (let i = 0; i < 50 && (await rootValue(frame, p.name)) !== v; i++) await page.waitForTimeout(50);
        assert.equal(await rootValue(frame, p.name), v, `${name} ${p.name}: the preview got ${v}`);
        const now = await look(frame, target);
        return (['rest', 'hover', 'press', 'focus'] as const).filter((k) => now[k] !== base[k]) as string[];
      };
      const v = other(p);
      let changed = await tryValue(v);
      const end = changed.length ? null : otherEnd(p, v);
      if (end) changed = (await tryValue(end)).map((k) => `${k} (at ${end})`);
      if (!changed.length) decorative.push(`${name}: "${p.label}" (${p.name} = ${v}${end ? ` or ${end}` : ''})`);
      proof[name][p.name] = changed;
      await set(p, p.default);
      for (let i = 0; i < 50 && (await rootValue(frame, p.name)) !== p.default; i++) await page.waitForTimeout(50);
    }
    await wk.getByRole('button', { name: 'Close' }).click();
    await lib.waitFor();
  }
  evidence.workshopControls = proof;
  evidence.shaderDrawn = shaderDrawn;
  assert.deepEqual(decorative, [], `controls that changed nothing painted in the preview (custom properties not counted):\n${decorative.join('\n')}`);

  // Sliders and colour pickers drive the same values as the boxes.
  await lib.getByRole('article', { name: 'Soft card' }).getByRole('button', { name: 'Open in workshop' }).click();
  const frame = await desktopFrame('Soft card');
  await wk.getByLabel('Corner radius slider').fill('30');
  assert.equal(await wk.locator('#wk-radius').inputValue(), '30px');
  await wk.getByLabel('Background picker').fill('#fde68a');
  assert.equal(await wk.locator('#wk-bg').inputValue(), '#fde68a');
  for (let i = 0; i < 50 && (await rootValue(frame, '--bg')) !== '#fde68a'; i++) await page.waitForTimeout(50);
  assert.equal(await frame.evaluate(() => getComputedStyle(document.querySelector('.ws-soft-card')!).borderTopLeftRadius), '30px');
  assert.equal(await frame.evaluate(() => getComputedStyle(document.querySelector('.ws-soft-card')!).backgroundColor), 'rgb(253, 230, 138)');
  // The phone preview really is 390 px wide.
  const phone = (await (await wk.getByTitle('Soft card at 390 px').elementHandle())!.contentFrame())!;
  assert.equal(await phone.evaluate(() => window.innerWidth), 390);

  // A value Studio does not accept is marked, cannot be saved, and the previews keep the last good one.
  await wk.locator('#wk-radius').fill('999px');
  await wk.getByText('Corner radius: 999px is outside 0 to 48').waitFor();
  assert.equal(await wk.locator('#wk-radius').getAttribute('aria-invalid'), 'true');
  await wk.getByLabel('Variant name').fill('Warm');
  assert.equal(await wk.getByRole('button', { name: 'Save as variant' }).isDisabled(), true);
  assert.equal(await rootValue(frame, '--radius'), '30px');
  await wk.locator('#wk-radius').fill('30px');

  // Save a variant; reset; load it back.
  await wk.getByRole('button', { name: 'Save as variant' }).click();
  await wk.getByText('Saved the variant "Warm".').waitFor();
  await page.screenshot({ path: join(RUN, '14-workshop-desktop.png') });
  await wk.getByRole('button', { name: 'Reset to defaults' }).click();
  for (let i = 0; i < 50 && (await rootValue(frame, '--radius')) !== '16px'; i++) await page.waitForTimeout(50);
  assert.equal(await frame.evaluate(() => getComputedStyle(document.querySelector('.ws-soft-card')!).borderTopLeftRadius), '16px');
  await wk.getByRole('button', { name: 'Load Warm' }).click();
  for (let i = 0; i < 50 && (await rootValue(frame, '--radius')) !== '30px'; i++) await page.waitForTimeout(50);
  assert.equal(await frame.evaluate(() => getComputedStyle(document.querySelector('.ws-soft-card')!).backgroundColor), 'rgb(253, 230, 138)');
  const stored = ((await (await fetch(`${studio.origin}/api/library`, { headers: { Authorization: `Bearer ${studio.token}` } })).json()).pieces as { name: string; variants: { name: string; values: Record<string, string> }[] }[]).find((x) => x.name === 'Soft card')!.variants;
  assert.deepEqual(stored.map((v) => [v.name, v.values]), [['Warm', { '--radius': '30px', '--bg': '#fde68a' }]], 'only the changed values are stored');

  // Close everything; the variant is still there after the Library window reopens.
  await wk.getByRole('button', { name: 'Close' }).click();
  await lib.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib.getByRole('button', { name: 'Studio pieces' }).click();
  await lib.getByRole('article', { name: 'Soft card' }).getByText('1 variant: Warm').waitFor();
  await lib.getByRole('article', { name: 'Soft card' }).getByRole('button', { name: 'Open in workshop' }).click();
  await wk.getByRole('button', { name: 'Load Warm' }).click();
  const again = await desktopFrame('Soft card');
  for (let i = 0; i < 50 && (await rootValue(again, '--radius')) !== '30px'; i++) await page.waitForTimeout(50);
  assert.equal(await rootValue(again, '--bg'), '#fde68a');

  // 390 px: the workshop fits the screen; the phone preview keeps its real width in its own box.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(RUN, '14-workshop-390.png') });
  // Measured on the workshop window, like the Library window (Stage 2a): the editor behind it is wider at 390 px today.
  const fit = await page.evaluate(() => {
    const w = document.querySelector('.workshop') as HTMLElement;
    const edge = w.getBoundingClientRect().right;
    const wide = [...w.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > edge + 0.5 && !e.closest('.wk-phone')).slice(0, 6).map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}:${Math.round(e.getBoundingClientRect().right)}`);
    return { overflow: w.scrollWidth - w.clientWidth, body: w.getBoundingClientRect().right, wide };
  });
  assert.equal(fit.overflow, 0, `no sideways scrolling in the workshop at 390 px; too wide: ${fit.wide.join(', ')}`);
  assert.ok(fit.body <= 390, `the workshop fits (${fit.body})`);
  evidence.workshop390 = fit;
  await page.setViewportSize({ width: 1600, height: 1000 });

  // Remove the variant: logged, and gone.
  await wk.getByRole('button', { name: 'Remove Warm' }).click();
  await wk.getByText('Removed the variant "Warm".').waitFor();
  await wk.getByRole('button', { name: 'Close' }).click();
  await lib.getByRole('button', { name: 'History' }).click();
  await lib.getByText(/You removed a variant of Studio piece Soft card/).waitFor();
  await lib.getByRole('button', { name: 'Close' }).click();

  // Nothing here touched the project.
  assert.equal(srcHash(), before, 'the project files are unchanged');
});

test('add a Studio piece (Stage 3b, D-037): from the workshop into the page through the review, found after reload, reverted byte-for-byte', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const lib = page.locator('.library-panel');
  const wk = page.locator('.workshop');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const pageBefore = readFileSync(pageFile, 'utf8');
  const compDir = join(WORK, 'src/components');
  const compsBefore = readdirSync(compDir).sort();
  const insertPiece = async (opts: { radius?: string; variant?: string }) => {
    // The overlay keeps its text in a shadow root; read all of it rather than wait for one part.
    if (await frame.locator('vite-error-overlay').count()) assert.fail(`Vite error overlay in the preview: ${(await frame.locator('vite-error-overlay').evaluate((e) => (e.shadowRoot ?? e).textContent ?? '').catch((x: Error) => x.message)).replace(/\s+/g, ' ').slice(0, 800)}`);
    await pickInPreview(frame.locator('a.btn'), '<a>');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await lib.getByRole('button', { name: 'Studio pieces' }).click();
    await lib.getByRole('article', { name: 'Soft card' }).getByRole('button', { name: 'Open in workshop' }).click();
    if (opts.radius) await wk.locator('#wk-radius').fill(opts.radius);
    if (opts.variant) await wk.getByRole('button', { name: `Load ${opts.variant}` }).click();
    await wk.getByRole('button', { name: 'Add to my page' }).click();
    await page.getByRole('heading', { name: 'Add Soft card to the page' }).waitFor();
    await page.getByRole('radio', { name: 'Below' }).check();
    await page.getByRole('button', { name: 'Check' }).click();
    await page.waitForSelector('.insert-review', { timeout: 30_000 });
    assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'nothing written before approval');
    assert.deepEqual(readdirSync(compDir).sort(), compsBefore, 'no component file before approval');
  };
  const approveAndCheck = async (name: string) => {
    await page.getByLabel(/I have read every new file/).check();
    await page.getByRole('button', { name: 'Approve and add' }).click();
    await page.waitForFunction((n) => new RegExp(`${n} was added and Studio found it in the preview`).test(document.body.textContent ?? ''), name, { timeout: 60_000 });
    await frame.locator('article.ws-soft-card', { hasText: 'Morning sessions' }).waitFor();
    const file = readFileSync(join(compDir, `${name}.astro`), 'utf8');
    assert.ok(!/<script|data-ws|studio-/i.test(file), 'no script and no Studio attributes in the new component');
    assert.match(file, /^---\n\/\/ Soft card v1/, 'provenance comment in the frontmatter');
    assert.match(readFileSync(pageFile, 'utf8'), new RegExp(`import ${name} from '../components/${name}.astro';`));
    return file;
  };
  const revert = async (name: string) => {
    await page.getByRole('button', { name: 'Revert' }).first().click();
    await page.waitForSelector('.insert-review');
    await page.getByLabel(/I have read every file change/).check();
    await page.getByRole('button', { name: 'Approve revert' }).click();
    await page.waitForFunction((n) => new RegExp(`Revert saved: ${n} was removed`).test(document.body.textContent ?? ''), name, { timeout: 60_000 });
    assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'page byte-for-byte as before');
    assert.deepEqual(readdirSync(compDir).sort(), compsBefore, 'the new component file is gone');
  };

  // Changed values: the review shows the new component and the page change; the values go into its scoped style.
  await insertPiece({ radius: '30px' });
  const review = await page.locator('.insert-review').textContent() ?? '';
  assert.match(review, /src\/components\/SoftCard\.astro/);
  const file = await approveAndCheck('SoftCard');
  assert.match(file, /--radius: 30px;/);
  const radius = await frame.locator('article.ws-soft-card').evaluate((e) => getComputedStyle(e).borderTopLeftRadius);
  assert.equal(radius, '30px', 'the chosen value shows in the real page');
  await page.screenshot({ path: join(RUN, '15-piece-added-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(RUN, '15-piece-added-390.png') });
  await page.setViewportSize({ width: 1600, height: 1000 });
  evidence.pieceAdded = { component: 'SoftCard', radius, lines: file.split('\n').length };
  await revert('SoftCard');

  // A saved variant: its name goes into the component name, and its values into the style.
  await pickInPreview(frame.locator('a.btn'), '<a>');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib.getByRole('button', { name: 'Studio pieces' }).click();
  await lib.getByRole('article', { name: 'Soft card' }).getByRole('button', { name: 'Open in workshop' }).click();
  await wk.locator('#wk-bg').fill('#fde68a');
  await wk.getByLabel('Variant name').fill('Sunny');
  await wk.getByRole('button', { name: 'Save as variant' }).click();
  await wk.getByText('Saved the variant "Sunny".').waitFor();
  await wk.getByRole('button', { name: 'Close' }).click();
  await lib.getByRole('button', { name: 'Close' }).click();
  await insertPiece({ variant: 'Sunny' });
  const variantFile = await approveAndCheck('SoftCardSunny');
  assert.match(variantFile, /variant "Sunny"/);
  assert.match(variantFile, /--bg: #fde68a;/);
  assert.equal(await frame.locator('article.ws-soft-card').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(253, 230, 138)');
  evidence.pieceVariantAdded = 'SoftCardSunny';
  await revert('SoftCardSunny');
});

test('use a Studio piece\'s look (Stage 3b, D-037): its outer styles become ordinary pending edits on the selected element; the rest is listed', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const lib = page.locator('.library-panel');
  const wk = page.locator('.workshop');
  const srcHash = () => readdirSync(join(WORK, 'src'), { recursive: true }).map(String).sort().map((f) => { const p = join(WORK, 'src', f); try { return `${f}:${sha(p)}`; } catch { return f; } }).join('\n');
  const before = srcHash();
  await pickInPreview(frame.locator('a.btn'), '<a>');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib.getByRole('button', { name: 'Studio pieces' }).click();
  await lib.getByRole('article', { name: 'Pill button' }).getByRole('button', { name: 'Open in workshop' }).click();
  await wk.locator('#wk-radius').fill('6px');
  await wk.getByRole('button', { name: 'Use its look on the selected element' }).click();
  const status = wk.getByRole('status');
  await status.getByText(/Showing the look of Pill button on <a> \(/).waitFor({ timeout: 30_000 });
  const said = await status.textContent() ?? '';
  evidence.pieceLook = said;
  const used = /\(([^)]*)\)/.exec(said)![1].split(', ');
  assert.ok(used.includes('border-radius') && used.includes('color') && used.includes('box-shadow'), `radius, colour and shadow used: ${used.join(', ')}`);
  const unused = said.split('Not used from the piece:')[1] ?? '';
  for (const n of ['border', 'hover and press effects']) assert.ok(unused.includes(n), `${n} listed as not used: ${unused}`);
  assert.ok(!unused.includes('box-shadow'), `shadow is applied, not listed as unused: ${unused}`);
  await wk.getByRole('button', { name: 'Close' }).click();
  await lib.getByRole('button', { name: 'Close' }).click();
  // The preview shows them as temporary edits, listed like any other, and nothing is written.
  await waitPending(used.length);
  const shown = await frame.locator('a.btn').evaluate((e) => { const c = getComputedStyle(e); return { radius: c.borderTopLeftRadius, colour: c.color }; });
  assert.deepEqual(shown, { radius: '6px', colour: 'rgb(255, 255, 255)' });
  assert.equal(srcHash(), before, 'nothing written before approval');
  await page.screenshot({ path: join(RUN, '16-piece-look.png') });
  await page.getByRole('button', { name: /Discard all/ }).click();
  await waitPending(0).catch(() => {});
  assert.equal(srcHash(), before, 'the project files are unchanged');
});

test('add a shader piece (Stage 3c, D-039): the review flags its one script, it draws in the real page, reverted byte-for-byte', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const lib = page.locator('.library-panel');
  const wk = page.locator('.workshop');
  const pageFile = join(WORK, 'src/pages/index.astro');
  const pageBefore = readFileSync(pageFile, 'utf8');
  const compDir = join(WORK, 'src/components');
  const compsBefore = readdirSync(compDir).sort();
  if (await frame.locator('vite-error-overlay').count()) assert.fail(`Vite error overlay in the preview: ${(await frame.locator('vite-error-overlay').evaluate((e) => (e.shadowRoot ?? e).textContent ?? '').catch((x: Error) => x.message)).replace(/\s+/g, ' ').slice(0, 800)}`);
  await pickInPreview(frame.locator('a.btn'), '<a>');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib.getByRole('button', { name: 'Studio pieces' }).click();
  await lib.getByRole('article', { name: 'Wave lines' }).getByRole('button', { name: 'Open in workshop' }).click();
  await wk.locator('#wk-amplitude').fill('0.5');
  await wk.getByRole('button', { name: 'Add to my page' }).click();
  await page.getByRole('heading', { name: 'Add Wave lines to the page' }).waitFor();
  await page.getByRole('radio', { name: 'Below' }).check();
  await page.getByRole('button', { name: 'Check' }).click();
  await page.waitForSelector('.insert-review', { timeout: 30_000 });
  // The review says plainly that this piece runs a script in visitors' browsers.
  const warn = await page.locator('.insert-review .warn-box').textContent() ?? '';
  assert.match(warn, /src\/components\/WaveLines\.astro:\d+ runs a small script in visitors' browsers: Studio's WebGL2 shader runner/);
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'nothing written before approval');
  assert.deepEqual(readdirSync(compDir).sort(), compsBefore, 'no component file before approval');
  await page.getByLabel(/I have read every new file/).check();
  await page.getByRole('button', { name: 'Approve and add' }).click();
  await page.waitForFunction(() => /WaveLines was added and Studio found it in the preview/.test(document.body.textContent ?? ''), null, { timeout: 60_000 });
  const file = readFileSync(join(compDir, 'WaveLines.astro'), 'utf8');
  assert.equal(file.match(/<script\b/g)?.length, 1, 'one script');
  assert.match(file, /<script is:inline>\n\(function \(rootSelector/);
  assert.match(file, /--amplitude: 0\.5;/);
  assert.doesNotMatch(file, /wsShaderStill|data-ws|studio-/i, 'no Studio preview hook or attributes');
  // The runner ran in the real page: it set up the canvas, sized it and WebGL2 linked the shader (not hidden).
  const canvas = frame.locator('section.ws-waves canvas');
  await canvas.waitFor();
  const drawn = await canvas.evaluate(async (c: HTMLCanvasElement) => {
    for (let i = 0; i < 50 && !(c as unknown as Record<symbol, unknown>)[Symbol.for('shader-runner')]; i++) await new Promise((r) => setTimeout(r, 100));
    return { setUp: (c as unknown as Record<symbol, unknown>)[Symbol.for('shader-runner')] === true, hidden: c.hidden, size: [c.width, c.height], box: [c.clientWidth, c.clientHeight], dpr: window.devicePixelRatio || 1 };
  });
  assert.deepEqual({ setUp: drawn.setUp, hidden: drawn.hidden }, { setUp: true, hidden: false }, JSON.stringify(drawn));
  assert.ok(drawn.size[0] > 0 && drawn.size[0] === Math.round(drawn.box[0] * drawn.dpr), `the runner sized the canvas for the screen's pixel ratio: ${JSON.stringify(drawn)}`);
  await canvas.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(RUN, '18-shader-added.png') });
  evidence.shaderAdded = { component: 'WaveLines', ...drawn, lines: file.split('\n').length };
  // Revert: the page first, then the component; byte-for-byte as before.
  await page.getByRole('button', { name: 'Revert' }).first().click();
  await page.waitForSelector('.insert-review');
  await page.getByLabel(/I have read every file change/).check();
  await page.getByRole('button', { name: 'Approve revert' }).click();
  await page.waitForFunction(() => /Revert saved: WaveLines was removed/.test(document.body.textContent ?? ''), null, { timeout: 60_000 });
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'page byte-for-byte as before');
  assert.deepEqual(readdirSync(compDir).sort(), compsBefore, 'the new component file is gone');
  await page.waitForTimeout(1500);
  const overlay = frame.locator('vite-error-overlay');
  if (await overlay.count()) assert.fail(`no dev-server error after the revert, but the preview shows: ${(await overlay.evaluate((e) => (e.shadowRoot ?? e).textContent ?? '').catch((x: Error) => x.message)).replace(/\s+/g, ' ').slice(0, 800)}`);
  // Studio's own message says the files were put back with no error left in the preview.
  assert.match(await page.locator('.notice-ok').first().textContent() ?? '', /^Revert saved: WaveLines was removed\.×?$/);
});

test('references and imports (Stage 4, D-040): screenshots on a request, a licence that forbids sharing is refused, an unknown one needs the owner, and the import is kept with its details', async () => {
  const frame = page.frameLocator('iframe[title="Live site preview"]');
  const lib = page.locator('.library-panel');
  const libDir = join(studio.dataDir, 'library');
  const auth = { headers: { Authorization: `Bearer ${studio.token}` } };
  // Two real screenshots, as an owner would have them: a PNG and a JPEG of the preview.
  const shotPng = join(RUN, 'ref-a.png');
  const shotJpg = join(RUN, 'ref-b.jpg');
  await page.screenshot({ path: shotPng });
  await page.screenshot({ path: shotJpg, type: 'jpeg', quality: 90 });

  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib.getByRole('button', { name: 'Make me one like this' }).click();
  await lib.getByLabel('What you saw').fill('The stacked testimonial cards on a site I like');
  await lib.getByLabel('Screenshots').setInputFiles([shotPng, shotJpg]);
  await lib.getByRole('button', { name: 'Ask for it' }).click();
  await lib.getByText(/^Asked with 2 of 2 screenshots\./).waitFor({ timeout: 30_000 });
  const reqs = (await (await fetch(`${studio.origin}/api/library/requests`, auth)).json()) as { requests: { id: string; reference: string; screenshots?: { n: number; type: string; width: number; height: number; bytes: number }[] }[] };
  const req = reqs.requests.find((r) => r.reference.startsWith('The stacked testimonial'))!;
  // Re-encoded by the browser (WebP), shrunk to at most 1600 px, stored in the data folder only.
  assert.deepEqual(req.screenshots!.map((x) => x.type), ['webp', 'webp']);
  assert.ok(req.screenshots!.every((x) => Math.max(x.width, x.height) <= 1600 && x.bytes <= 1_400_000), JSON.stringify(req.screenshots));
  assert.deepEqual(readdirSync(join(libDir, 'request-shots', req.id)).sort(), ['1.webp', '2.webp']);
  const stored = readFileSync(join(libDir, 'request-shots', req.id, '1.webp'));
  assert.equal(stored.toString('ascii', 0, 4) + stored.toString('ascii', 8, 12), 'RIFFWEBP');
  assert.equal(stored.includes(Buffer.from('EXIF')), false, 'no metadata chunk');
  // Shown on the request, from data: URLs; one can be removed.
  const shots = lib.getByRole('group', { name: 'Screenshots' }).first();
  await shots.locator('img').nth(1).waitFor();
  assert.ok(((await shots.locator('img').first().getAttribute('src')) ?? '').startsWith('data:image/webp;base64,'));
  const one = (await (await fetch(`${studio.origin}/api/library/requests/${req.id}/screenshots/1`, auth)).json()) as { screenshot: { dataUrl: string } };
  assert.match(one.screenshot.dataUrl, /^data:image\/webp;base64,/);
  const handoff = (await (await fetch(`${studio.origin}/api/library/requests/${req.id}`, auth)).json()) as { instructions: string };
  assert.match(handoff.instructions, /Screenshots: 2 \(\d+x\d+, \d+x\d+\)/);
  await page.screenshot({ path: join(RUN, '19-request-screenshots.png') });
  await shots.getByRole('button', { name: 'Remove' }).nth(1).click();
  await page.waitForFunction(() => document.querySelectorAll('.library-panel .lib-shot img').length === 1);
  assert.deepEqual(readdirSync(join(libDir, 'request-shots', req.id)), ['1.webp']);
  // Not an image: refused by the service even if a page sends it.
  const bad = await fetch(`${studio.origin}/api/library/requests/${req.id}/screenshots`, { method: 'POST', headers: { ...auth.headers, 'X-WS-CSRF': studio.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ image: 'data:image/png;base64,PHN2Zz48L3N2Zz4=' }) });
  assert.equal(bad.status, 400);
  await lib.getByRole('button', { name: 'Close' }).click();

  // Pasted code: a licence that forbids passing it on is refused before anything is proposed.
  const pageFile = join(WORK, 'src/pages/index.astro');
  const pageBefore = readFileSync(pageFile, 'utf8');
  const code = 'export default function QuietNote() {\n  return <p className="quiet-note">A quiet note</p>;\n}\n';
  await pickInPreview(frame.locator('a.btn'), '<a>');
  await page.getByRole('button', { name: 'Add a component here' }).click();
  await page.getByLabel('Component code').fill(code);
  await page.getByLabel('Licence').fill('Personal use only. All rights reserved.');
  await page.getByRole('radio', { name: 'Below' }).check();
  await page.getByRole('button', { name: 'Check' }).click();
  await page.waitForFunction(() => /does not allow passing the code on/.test(document.querySelector('.modal [role=alert]')?.textContent ?? ''), null, { timeout: 30_000 });
  evidence.importRefused = await page.locator('.modal [role=alert]').textContent();

  // No licence and a paid-looking source: shown, and the owner must confirm their right to use it.
  await page.getByLabel('Licence').fill('');
  await page.getByLabel('Where it came from').fill('https://ui.example.com/pro/notes');
  await page.getByLabel('Author').fill('Jo Example');
  await page.getByLabel(/Also keep it in my library/).check();
  await page.getByRole('button', { name: 'Check' }).click();
  await page.waitForSelector('.insert-review', { timeout: 30_000 });
  const warn = await page.locator('.insert-review .warn-box').textContent() ?? '';
  assert.match(warn, /No licence was given/);
  assert.match(warn, /looks like a paid or members-only area/);
  await page.getByLabel(/I have read every new file/).check();
  assert.equal(await page.getByRole('button', { name: 'Approve and add' }).isDisabled(), true, 'waits for the rights tick');
  // The service refuses it too without the owner's word, whatever the page does.
  const post = (path: string, body: unknown) => fetch(`${studio.origin}${path}`, { method: 'POST', headers: { ...auth.headers, 'X-WS-CSRF': studio.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const projectId = ((await (await fetch(`${studio.origin}/api/projects`, auth)).json()) as { projects: { id: string }[] }).projects[0].id;
  const targetId = await frame.locator('a.btn').getAttribute('data-ws-id');
  const direct = (await (await post(`/api/projects/${projectId}/insert/plan`, { code: code.replace('QuietNote', 'QuietNoteApi'), targetId, position: 'after' })).json()) as { insertion: { id: string; rightsToConfirm: string[] } };
  assert.match(direct.insertion.rightsToConfirm.join(' '), /No licence was given/);
  const refused = await post(`/api/projects/${projectId}/insertions/${direct.insertion.id}/apply`, { approveFiles: true });
  assert.equal(refused.status, 400);
  assert.equal(((await refused.json()) as { code: string }).code, 'rights_needed');
  await post(`/api/projects/${projectId}/insertions/${direct.insertion.id}/discard`, {});
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'nothing written');
  await page.getByLabel(/I have the right to use this code on this site/).check();
  await page.getByRole('button', { name: 'Approve and add' }).click();
  await page.waitForFunction(() => /QuietNote was added and Studio found it in the preview/.test(document.body.textContent ?? ''), null, { timeout: 60_000 });
  await frame.locator('p.quiet-note').waitFor();
  // Kept in the library with where it came from, its author and licence.
  const pieces = ((await (await fetch(`${studio.origin}/api/library`, auth)).json()) as { pieces: { name: string; kind: string; madeFrom: string | null; author?: string; licence: string; dependencies?: string[] }[] }).pieces;
  const kept = pieces.find((x) => x.name === 'QuietNote')!;
  assert.deepEqual({ kind: kept.kind, madeFrom: kept.madeFrom, author: kept.author }, { kind: 'component', madeFrom: 'https://ui.example.com/pro/notes', author: 'Jo Example' });
  evidence.importKept = kept;
  // Revert: byte-for-byte.
  await page.getByRole('button', { name: 'Revert' }).first().click();
  await page.waitForSelector('.insert-review');
  await page.getByLabel(/I have read every file change/).check();
  await page.getByRole('button', { name: 'Approve revert' }).click();
  await page.waitForFunction(() => /Revert saved: QuietNote was removed/.test(document.body.textContent ?? ''), null, { timeout: 60_000 });
  assert.equal(readFileSync(pageFile, 'utf8'), pageBefore, 'page byte-for-byte as before');
});

test('emergency stop stops the dev server', async () => {
  const devPort = Number(new URL((await page.locator('iframe[title="Live site preview"]').getAttribute('src'))!).port);
  await page.getByRole('button', { name: 'Emergency stop' }).click();
  await page.waitForSelector('.status-stopped', { timeout: 15_000 });
  const stillListening = await fetch(`http://127.0.0.1:${devPort}/`).then(() => true).catch(() => false);
  evidence.emergencyStop = { devPort, statusText: await page.locator('.status').textContent(), stillListening };
  assert.equal(stillListening, false);
});
