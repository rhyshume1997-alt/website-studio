// Stage 5 (PRODUCT-PLAN §5): the owner's whole workflow through the real Studio interface, on
// disposable copies of the synthetic fixture. One Studio, one browser window, one recorded video.
//
//   1. launch with a one-time code (the desktop window's way in)
//   2. import a local folder and a repository link
//   3. restyle a card: radius, background and shadow, through the inspector
//   4. insert a button from the library
//   5. customise a navigation piece in the workshop, then insert it
//   6. import a Markdown prompt
//   7. ask for an original from a reference; a scripted agent answers; it goes into the page
//   8. preview and customise an animation: duration, distance and easing
//   9. preview and customise a shader: speed, size and colours, checked by reading canvas pixels
//  10. save a reusable variant
//  11. restart Studio: library, variants, prompts, change log and project are all still there
//  12. `astro build` of the edited copy succeeds
//  13. revert every change: files match the original byte-for-byte, and an edit made outside
//      Studio meanwhile is kept
// Rendered output is checked at 1440 and 390 wide. Screenshots and a video are kept for the run.
//
// Test seams, as in import.test.ts: local sources are allowed, copies go under test-artifacts/, and
// "npm install" for a copy copies the fixture's node_modules (no registry access).
//
//   npm run build:ui && npm run test:workflow
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { cp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Frame, type Locator, type Page } from 'playwright';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `workflow-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const FIX = join(REPO, 'fixtures/astro-basic');
const WORK = join(RUN, 'my-site');
const SOURCE = join(RUN, 'source-repo');
const COPIES = join(RUN, 'StudioWork');
const DATA = join(RUN, 'studio-data');
// The prompt library must live outside Studio's repository (a private user folder).
const PROMPTS = mkdtempSync(join(tmpdir(), 'ws-workflow-prompts-'));
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

type Studio = Awaited<ReturnType<typeof startStudio>>;
let studio: Studio;
let port = 0;
let browser: Browser;
let context: BrowserContext;
let page: Page;
const evidence: Record<string, unknown> = {};
const consoleProblems: string[] = [];
const previewConsole: string[] = [];
/** Every request the browser could not complete, with the frame that made it, for diagnosis. */
const failedRequests: string[] = [];
const installs: string[] = [];
/** What the copy's files held before Studio touched them. */
let original: Map<string, string>;

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const tree = (root: string) => new Map(readdirSync(join(root, 'src'), { recursive: true }).map(String).filter((f) => !f.endsWith('/') && existsSync(join(root, 'src', f)))
  .flatMap((f) => { try { return [[f.replace(/\\/g, '/'), sha(readFileSync(join(root, 'src', f)))] as [string, string]]; } catch { return []; } }));
const shot = (name: string) => page.screenshot({ path: join(RUN, name) });
const owner = () => ({ Authorization: `Bearer ${studio.token}` });
const getJson = async <T>(path: string, headers: Record<string, string> = owner()) => (await (await fetch(`${studio.origin}${path}`, { headers })).json()) as T;

function git(args: string[], cwd: string) {
  const r = spawnSync('git', ['-c', 'user.name=Studio test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const startOurStudio = () => startStudio({
  port, dataDir: DATA, libraryDir: PROMPTS, uiDir: join(REPO, 'ui/dist'), agents: true,
  imports: {
    allowLocalSources: true,
    parent: COPIES,
    tools: { async install(folder, command) { installs.push(`${command} ${folder}`); await cp(join(FIX, 'node_modules'), join(folder, 'node_modules'), { recursive: true }); } },
  },
});

before(async () => {
  mkdirSync(RUN, { recursive: true });
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  cpSync(FIX, WORK, { recursive: true, filter: (s) => !/^[\\/](dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  original = tree(WORK);
  // The "GitHub" repository: the fixture without packages, as a git repository.
  cpSync(FIX, SOURCE, { recursive: true, filter: (s) => !/^[\\/](node_modules|dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  git(['init', '-q', '-b', 'main'], SOURCE);
  git(['add', '-A'], SOURCE);
  git(['commit', '-q', '-m', 'fixture'], SOURCE);
  studio = await startOurStudio();
  port = Number(new URL(studio.origin).port);
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: join(RUN, 'video'), size: { width: 1440, height: 900 } } });
  page = await context.newPage();
  // Studio's own page must log no errors. Messages from the site's dev server inside the preview
  // frame (another origin) are recorded separately and reported, not hidden.
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const from = m.location().url;
    if (from && !from.startsWith(studio.origin)) previewConsole.push(`${m.text()} (${from.replace(/\?.*$/, '')})`);
    else consoleProblems.push(m.text());
  });
  page.on('pageerror', (e) => consoleProblems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => {
    let frame = '';
    try { frame = r.frame().url().replace(/[?#].*$/, ''); } catch { /* not from a frame */ }
    failedRequests.push(`${r.failure()?.errorText ?? 'failed'} ${r.url().replace(/[?#].*$/, '')} (frame ${frame || 'none'})`);
  });
});

after(async () => {
  writeFileSync(join(RUN, 'workflow-results.json'), JSON.stringify({
    meta: {
      commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout?.trim(),
      node: process.version, platform: `${process.platform} ${process.arch}`, chromium: browser?.version(),
      viewport: 'Studio window 1440x900; preview checked at 1440 and 390', command: 'npm run test:workflow',
    },
    evidence, consoleProblems, previewConsole, failedRequests,
  }, null, 2));
  await context?.close();
  await browser?.close();
  await studio?.close();
  console.log(`Evidence: ${RUN}`);
});

const preview = () => page.frameLocator('iframe[title="Live site preview"]');
const lib = () => page.locator('.library-panel');
const wk = () => page.locator('.workshop');
const waitPending = (n: number) => page.waitForFunction((k) => Array.from(document.querySelectorAll('[role="tab"]')).some((t) => (t.textContent ?? '').includes(k ? `(${k} pending)` : 'Diff') && (k > 0 || !/pending/.test(t.textContent ?? ''))), n, { timeout: 20_000 });

/** Clicks an element in the preview until the inspector shows it (a click during a reload is lost). */
async function pick(target: Locator, tag: string) {
  for (let i = 0; i < 6; i++) {
    await target.click();
    try { await page.waitForFunction((t) => document.querySelector('.insp-head .tag')?.textContent === t, tag, { timeout: 6_000 }); return; } catch { /* reloading */ }
  }
  throw new Error(`The inspector never showed ${tag}`);
}

async function approveFolder() {
  await page.waitForSelector('.approve pre');
  const ack = page.getByLabel('I have reviewed these warnings for this isolated copy.');
  if (await ack.count()) await ack.check();
  await page.getByRole('button', { name: 'Approve this folder and command' }).click();
}

async function startDev() {
  await page.getByRole('button', { name: 'Start dev server' }).first().click();
  await page.waitForSelector('.status-running', { timeout: 90_000 });
  await preview().locator('a.btn').waitFor({ timeout: 60_000 });
}

/** Opens a Studio piece in the workshop from the Library window. */
async function openPiece(name: string) {
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib().getByRole('button', { name: 'Studio pieces' }).click();
  await lib().getByRole('article', { name }).getByRole('button', { name: 'Open in workshop' }).click();
  await wk().waitFor();
}
const closeWorkshop = async () => { await wk().getByRole('button', { name: 'Close' }).click(); await lib().getByRole('button', { name: 'Close' }).click(); };
const desktopFrame = async (name: string): Promise<Frame> => (await (await wk().getByTitle(`${name} at desktop width`).elementHandle())!.contentFrame())!;

/** From "Add to my page" (or "See it in my page") to the saved, verified component. */
async function addBelowAndApprove(heading: RegExp | string, name: string) {
  await page.getByRole('heading', { name: heading }).waitFor();
  await page.getByRole('radio', { name: 'Below' }).check();
  await page.getByRole('button', { name: 'Check' }).click();
  await page.waitForSelector('.insert-review', { timeout: 30_000 });
  await page.getByLabel(/I have read every new file/).check();
  await page.getByRole('button', { name: 'Approve and add' }).click();
  await page.waitForFunction((n) => new RegExp(`${n} was added and Studio found it in the preview`).test(document.body.textContent ?? ''), name, { timeout: 60_000 });
}

test('1. launch: the one-time code signs the window in and leaves the address bar', async () => {
  await page.goto(studio.launchUrl);
  await page.waitForFunction(() => !location.hash.includes('launch='));
  await page.getByLabel('Project folder (full path)').waitFor({ timeout: 20_000 });
  assert.ok(!page.url().includes('launch=') && !page.url().includes('token='), page.url());
  evidence.launch = 'signed in with the launch code; no code or key left in the address bar';
  await shot('01-launched.png');
});

test('2. import: a repository link is copied and opens; a local folder is added and opens', async () => {
  // The repository link first: copied without its remote, packages installed, approved, started.
  await page.getByRole('tab', { name: 'A link (GitHub or website)' }).click();
  await page.getByLabel('Link', { exact: true }).fill(pathToFileURL(SOURCE).href);
  await page.getByRole('button', { name: 'Check link' }).click();
  await page.getByRole('button', { name: 'Copy and set up' }).click();
  await page.waitForSelector('.import-job .ok-text', { timeout: 240_000 });
  const steps = await page.locator('.import-job .steps li').allTextContents();
  assert.ok(steps.length > 0 && steps.every((s) => s.startsWith('✓')), steps.join('\n'));
  const copy = join(COPIES, 'source-repo');
  assert.equal(git(['remote'], copy).trim(), '', 'no remote in the copy');
  await approveFolder();
  await startDev();
  await shot('02-repo-opened.png');
  await page.getByRole('button', { name: 'Stop dev server' }).click();
  await page.waitForSelector('.status-stopped', { timeout: 15_000 });
  evidence.repoImport = { steps, copy, installs: [...installs] };

  // Then the local folder this workflow edits.
  await page.getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('tab', { name: 'A folder on this computer' }).click();
  await page.getByLabel('Project folder (full path)').fill(WORK);
  await page.getByRole('button', { name: 'Check folder' }).click();
  await approveFolder();
  await startDev();
  await page.waitForSelector('.tree li');
  assert.deepEqual(tree(WORK), original, 'opening changes nothing');
  await shot('02-folder-opened.png');
});

test('3. restyle a card: radius, background and shadow through the inspector, approved and verified', async () => {
  const card = preview().locator('article.card').first();
  await pick(card, '<article>');
  const set = async (prop: string, value: string, n: number) => {
    await page.getByLabel(prop, { exact: true }).fill(value);
    await page.getByLabel(prop, { exact: true }).press('Enter');
    await waitPending(n);
  };
  await set('border-radius', '14px', 1);
  await set('background-color', '#fef3c7', 2);
  await set('box-shadow', '0 4px 12px rgba(15, 23, 42, 0.15)', 3);
  const temp = await card.evaluate((e) => { const c = getComputedStyle(e); return { radius: c.borderTopLeftRadius, bg: c.backgroundColor, shadow: c.boxShadow }; });
  assert.deepEqual(temp, { radius: '14px', bg: 'rgb(254, 243, 199)', shadow: 'rgba(15, 23, 42, 0.15) 0px 4px 12px 0px' });
  assert.deepEqual(tree(WORK), original, 'temporary edits write nothing');
  await page.getByRole('button', { name: 'Review diff' }).click();
  await page.waitForSelector('.diff-file');
  const diff = (await page.locator('.diff-file').allTextContents()).join('\n');
  evidence.cardDiff = diff;
  assert.match(diff, /\+\s*border-radius: 14px;/);
  assert.match(diff, /\+\s*box-shadow: 0 4px 12px rgba\(15, 23, 42, 0\.15\);/);
  await shot('03-card-diff.png');
  await page.getByRole('button', { name: 'Approve and write' }).click();
  await page.waitForSelector('.notice-ok', { timeout: 60_000 });
  const checks = await page.locator('.verify li').allTextContents();
  evidence.cardVerified = checks;
  assert.equal(checks.length, 3);
  assert.ok(checks.every((c) => c.startsWith('Verified')), checks.join('\n'));
  const saved = await preview().locator('article.card').first().evaluate((e) => { const c = getComputedStyle(e); return { radius: c.borderTopLeftRadius, bg: c.backgroundColor, shadow: c.boxShadow }; });
  assert.deepEqual(saved, temp, 'the saved file renders the same after reload');
  const css = readFileSync(join(WORK, 'src/pages/index.astro'), 'utf8');
  assert.match(css, /\.card \{[^}]*border-radius: 14px;[^}]*box-shadow: 0 4px 12px rgba\(15, 23, 42, 0\.15\);/);
  assert.doesNotMatch(css, /style="/, 'never an inline style');
  await shot('03-card-verified.png');
});

test('4. insert a button from the library', async () => {
  await pick(preview().locator('a.btn'), '<a>');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib().getByRole('button', { name: 'Add Studio starter pieces' }).click();
  await lib().getByText(/^Added \d+ Studio pieces: Soft card, Pill button/).waitFor();
  await lib().getByRole('button', { name: 'Close' }).click();
  await openPiece('Pill button');
  await wk().getByRole('button', { name: 'Add to my page' }).click();
  await addBelowAndApprove('Add Pill button to the page', 'PillButton');
  await preview().locator('a.ws-pill', { hasText: 'Get started' }).waitFor();
  const file = readFileSync(join(WORK, 'src/components/PillButton.astro'), 'utf8');
  assert.doesNotMatch(file, /<script|data-ws|studio-/i, 'no script and no Studio attributes');
  evidence.buttonInserted = 'src/components/PillButton.astro';
  await shot('04-button-inserted.png');
});

test('5. customise a navigation piece in the workshop, then insert it', async () => {
  await pick(preview().locator('a.btn'), '<a>');
  await openPiece('Simple nav bar');
  await wk().locator('#wk-radius').fill('20px');
  await wk().locator('#wk-accent').fill('#be123c');
  const frame = await desktopFrame('Simple nav bar');
  await frame.waitForFunction(() => getComputedStyle(document.querySelector('.ws-nav')!).borderTopLeftRadius === '20px');
  await shot('05-nav-workshop.png');
  await wk().getByRole('button', { name: 'Add to my page' }).click();
  await addBelowAndApprove('Add Simple nav bar to the page', 'SimpleNavBar');
  const nav = preview().locator('nav.ws-nav');
  await nav.waitFor();
  const look = await nav.evaluate((e) => ({ radius: getComputedStyle(e).borderTopLeftRadius, cta: getComputedStyle(e.querySelector('.ws-nav__cta')!).backgroundColor }));
  assert.deepEqual(look, { radius: '20px', cta: 'rgb(190, 18, 60)' });
  const file = readFileSync(join(WORK, 'src/components/SimpleNavBar.astro'), 'utf8');
  assert.match(file, /--radius: 20px;/);
  assert.match(file, /--accent: #be123c;/);
  evidence.navInserted = look;
  await shot('05-nav-inserted.png');
});

test('6. import a Markdown prompt', async () => {
  await page.getByRole('button', { name: 'Prompts', exact: true }).click();
  await page.waitForSelector('.prompt-workspace');
  await page.getByRole('complementary', { name: 'Prompt list and filters' }).getByRole('button', { name: 'Import Markdown' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Markdown content').fill('# Launch checklist\n\nCheck the hero, the nav and the footer at 390 px and 1440 px.\n');
  await dialog.getByRole('button', { name: 'Import as inert text' }).click();
  await page.waitForFunction(() => document.querySelector('.prompt-head h3')?.textContent === 'Launch checklist');
  const prompts = await getJson<{ prompts: { name: string }[] }>('/api/prompts');
  assert.ok(prompts.prompts.some((p) => p.name === 'Launch checklist'), JSON.stringify(prompts.prompts.map((p) => p.name)));
  await shot('06-prompt-imported.png');
  await page.getByRole('button', { name: 'Editor', exact: true }).click();
  await preview().locator('a.btn').waitFor();
});

test('7. an original from a reference: the owner asks, a scripted agent answers, it goes into the page', async () => {
  // The owner asks, with a screenshot of what they saw (here, a screenshot of the preview).
  const ref = join(RUN, 'reference.png');
  await page.screenshot({ path: ref });
  await pick(preview().locator('a.btn'), '<a>');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib().getByRole('button', { name: 'Make me one like this' }).click();
  await lib().getByRole('group', { name: 'What kind' }).getByRole('button', { name: 'component' }).click();
  await lib().getByLabel('What you saw').fill('https://example.com/our-story: a short note with a coloured left border under the main button');
  await lib().getByLabel('What you want').fill('Same idea, in my colours');
  await lib().getByLabel('Screenshots').setInputFiles([ref]);
  await lib().getByRole('button', { name: 'Ask for it' }).click();
  await lib().getByText(/^Asked with 1 of 1 screenshot\./).waitFor({ timeout: 30_000 });

  // The scripted agent: its own key, from the file Studio writes for agents.
  const access = JSON.parse(readFileSync(join(DATA, 'agent-access.json'), 'utf8')) as { url: string };
  const agentKey = /#token=([^&]+)/.exec(access.url)![1];
  const agent = { Authorization: `Bearer ${agentKey}` };
  const session = await getJson<{ csrf: string; role: string }>('/api/session', agent);
  assert.equal(session.role, 'agent');
  const open = await getJson<{ requests: { id: string; screenshots?: unknown[] }[] }>('/api/library/requests', agent);
  assert.equal(open.requests.length, 1);
  const rid = open.requests[0].id;
  const detail = await getJson<{ request: unknown; instructions: string }>(`/api/library/requests/${rid}`, agent);
  assert.match(JSON.stringify(detail), /screenshot/i);
  const seen = await getJson<{ screenshot: { dataUrl: string } }>(`/api/library/requests/${rid}/screenshots/1`, agent);
  assert.match(seen.screenshot.dataUrl, /^data:image\/webp;base64,/);
  const code = 'export default function NoteBar({ text = \'Orders close at noon on Fridays.\' }: { text?: string }) {\n  return <p className="note-bar">{text}</p>;\n}\n';
  const res = await fetch(`${studio.origin}/api/library/requests/${rid}/fulfil`, { method: 'POST', headers: { ...agent, 'X-WS-CSRF': session.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Note bar', content: { code } }) });
  assert.equal(res.status, 200, await res.text());

  // The owner sees it, and adds it to the page through the usual review.
  await lib().getByText(/Made: Note bar/).waitFor({ timeout: 15_000 });
  await lib().getByRole('button', { name: 'Components' }).click();
  await lib().getByRole('article', { name: 'Note bar' }).getByRole('button', { name: 'See it in my page' }).click();
  assert.equal(await page.getByLabel('Component code').inputValue(), code);
  await addBelowAndApprove(/Add a component/i, 'NoteBar');
  await preview().locator('p.note-bar', { hasText: 'Orders close at noon' }).waitFor();
  evidence.agentAnswered = { request: rid, component: 'NoteBar' };
  await shot('07-agent-original.png');
});

test('8 and 10. preview and customise an animation (duration, distance, easing), then save a variant', async () => {
  await openPiece('Fade-up lines');
  await wk().locator('#wk-duration').fill('600ms');
  await wk().locator('#wk-distance').fill('40px');
  await wk().locator('#wk-easing').selectOption('ease-out');
  const frame = await desktopFrame('Fade-up lines');
  await frame.waitForFunction(() => {
    const line = document.querySelector('.ws-reveal__line');
    const root = document.querySelector('.ws-reveal');
    if (!line || !root) return false;
    const c = getComputedStyle(line);
    return c.animationDuration === '0.6s' && c.animationTimingFunction === 'ease-out' && getComputedStyle(root).getPropertyValue('--distance').trim() === '40px';
  }, null, { timeout: 10_000 });
  // The motion itself: part-way through, the second line has not risen yet (it waits its stagger).
  const motion = await frame.evaluate(() => {
    const [a] = document.querySelectorAll('.ws-reveal__line')[0].getAnimations();
    // A CSS animation's timing function applies per keyframe, so it is read from the keyframes.
    return { name: (a as CSSAnimation).animationName, duration: a.effect?.getTiming().duration, easing: (a.effect as KeyframeEffect).getKeyframes()[0]?.easing };
  });
  evidence.animation = motion;
  assert.deepEqual(motion, { name: 'ws-reveal-up', duration: 600, easing: 'ease-out' });
  await wk().getByLabel('Variant name').fill('Quick rise');
  await wk().getByRole('button', { name: 'Save as variant' }).click();
  await wk().getByText('Saved the variant "Quick rise".').waitFor();
  await shot('08-animation.png');
  await closeWorkshop();
});

test('9. preview and customise a shader: speed, size and colours, checked by reading canvas pixels', async () => {
  await openPiece('Glow and grain');
  /** Draws the still frame at a fixed time and reads three pixels from the canvas. */
  const sample = async () => {
    await wk().getByTitle('Glow and grain at desktop width').waitFor();
    const frame = await desktopFrame('Glow and grain');
    await frame.waitForFunction(() => (window as unknown as { wsShaderStill?: unknown[] }).wsShaderStill?.length, null, { timeout: 15_000 });
    return frame.evaluate(() => {
      const draws = (window as unknown as { wsShaderStill: ((t: number) => void)[] }).wsShaderStill;
      draws[draws.length - 1](0.7);
      const c = document.querySelector('canvas')!;
      const gl = c.getContext('webgl2')!;
      const px = (x: number, y: number) => { const b = new Uint8Array(4); gl.readPixels(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return [...b.slice(0, 3)]; };
      return { url: location.pathname, centre: px(0.5, 0.5), edge: px(0.9, 0.5), corner: px(0.05, 0.05) };
    });
  };
  const changeTo = async (sel: string, value: string, previous: string) => {
    await wk().locator(sel).fill(value);
    for (let i = 0; i < 60; i++) { const s = await sample().catch(() => null); if (s && s.url !== previous) return s; await page.waitForTimeout(100); }
    throw new Error(`The shader preview did not reload after ${sel} = ${value}`);
  };
  const base = await sample();
  const glow = await changeTo('#wk-glow', '#22c55e', base.url);
  const size = await changeTo('#wk-size', '0.9', glow.url);
  const speed = await changeTo('#wk-speed', '2', size.url);
  const back = await changeTo('#wk-base', '#ffffff', speed.url);
  evidence.shaderPixels = { base, glow, size, speed, background: back };
  const same = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
  assert.ok(!same(base.centre, glow.centre), `glow colour changes the centre: ${base.centre} -> ${glow.centre}`);
  assert.ok(glow.centre[1] > glow.centre[0], `the centre turns green: ${glow.centre}`);
  assert.ok(!same(glow.edge, size.edge), `a bigger glow reaches the edge: ${glow.edge} -> ${size.edge}`);
  assert.ok(!same(size.centre, speed.centre) || !same(size.edge, speed.edge), 'speed moves the frame drawn at the same time');
  // The big green glow still reaches the corner, so it is not pure white: every channel gets clearly lighter.
  assert.ok(back.corner.every((v, i) => v > speed.corner[i] + 40), `a white background lightens the corner: ${speed.corner} -> ${back.corner}`);
  await shot('09-shader.png');
  await closeWorkshop();
});

test('rendered output at 1440 and 390: the page holds its new pieces without sideways scrolling', async () => {
  const sizes: Record<string, unknown> = {};
  for (const w of [1440, 390]) {
    await page.getByRole('button', { name: String(w), exact: true }).click();
    await page.waitForFunction((x) => (document.querySelector('iframe[title="Live site preview"]') as HTMLIFrameElement | null)?.clientWidth === x, w);
    const frame = (await (await page.$('iframe[title="Live site preview"]'))!.contentFrame())!;
    await frame.waitForSelector('nav.ws-nav');
    sizes[w] = await frame.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      shown: ['nav.ws-nav', 'a.ws-pill', 'p.note-bar', 'article.card'].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return `${s}:${r && r.width > 0 && r.height > 0 ? 'shown' : 'missing'}`; }),
    }));
    const s = sizes[w] as { width: number; scrollWidth: number; shown: string[] };
    assert.equal(s.width, w);
    assert.ok(s.scrollWidth <= s.width, `no sideways scrolling at ${w}: ${s.scrollWidth}`);
    assert.ok(s.shown.every((x) => x.endsWith(':shown')), s.shown.join(', '));
    await shot(`10-rendered-${w}.png`);
  }
  evidence.rendered = sizes;
});

test('11. restart Studio: library, variants, prompts, change log and project are all still there', async () => {
  await page.getByRole('button', { name: 'Stop dev server' }).click();
  await page.waitForSelector('.status-stopped', { timeout: 15_000 });
  // Leave Studio's page first, as closing the window would: an open page would keep checking in
  // while Studio is down, and the browser logs each refused connection as an error.
  await page.goto('about:blank');
  await studio.close();
  studio = await startOurStudio();
  assert.equal(Number(new URL(studio.origin).port), port, 'same address');
  // As the desktop app does after a restart: a fresh load with the new launch code.
  await page.goto(studio.launchUrl);
  await page.waitForFunction(() => !location.hash.includes('launch='));
  // The project is remembered, and its change log and added components with it.
  const select = page.getByLabel('Project', { exact: true });
  await select.waitFor({ timeout: 20_000 });
  const projects = await select.locator('option').allTextContents();
  assert.equal(projects.length, 2, projects.join(', '));
  if (!(await select.inputValue()) || !(await select.locator('option:checked').textContent())?.includes('my-site')) {
    await select.selectOption({ label: projects.find((p) => p.includes('my-site'))! });
  }
  await startDev();
  await page.getByRole('tab', { name: 'Change log' }).click();
  const rows = await page.locator('table.log tbody tr').allTextContents();
  // The three card edits were in one file, so they were approved and saved as one change.
  assert.equal(rows.length, 1, rows.join('\n'));
  assert.ok(['border-radius', 'background-color', 'box-shadow'].every((p) => rows[0].includes(p)) && rows[0].includes('verified'), rows[0]);
  await page.getByRole('tab', { name: /Added components/ }).click();
  const added = await page.locator('table.log tbody tr, .added tbody tr').allTextContents();
  assert.ok(['PillButton', 'SimpleNavBar', 'NoteBar'].every((n) => added.some((r) => r.includes(n))), added.join('\n'));
  // The library: Studio pieces, the agent's original, and the saved variant.
  const library = await getJson<{ pieces: { name: string; variants: { name: string }[] }[] }>('/api/library');
  const names = library.pieces.map((p) => p.name);
  assert.ok(names.includes('Note bar') && names.includes('Simple nav bar'), names.join(', '));
  assert.deepEqual(library.pieces.find((p) => p.name === 'Fade-up lines')!.variants.map((v) => v.name), ['Quick rise']);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await lib().getByRole('button', { name: 'Studio pieces' }).click();
  await lib().getByRole('article', { name: 'Fade-up lines' }).getByText('1 variant: Quick rise').waitFor();
  await lib().getByRole('button', { name: 'Close' }).click();
  // The prompt.
  const prompts = await getJson<{ prompts: { name: string }[] }>('/api/prompts');
  assert.ok(prompts.prompts.some((p) => p.name === 'Launch checklist'));
  evidence.afterRestart = { projects, changeLog: rows.length, added: added.length, library: names.length, prompts: prompts.prompts.length };
  await shot('11-after-restart.png');
});

test('12. astro build of the edited copy succeeds', async () => {
  const r = await new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, ['--import', new URL('../../src/service/netguard.mjs', import.meta.url).href, 'node_modules/astro/bin/astro.mjs', 'build'], { cwd: WORK, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { out += d; });
    const timer = setTimeout(() => child.kill(), 180_000);
    child.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
  });
  writeFileSync(join(RUN, 'astro-build.log'), r.out);
  assert.equal(r.code, 0, r.out.slice(-2000));
  const html = readFileSync(join(WORK, 'dist/index.html'), 'utf8');
  for (const needle of ['ws-nav', 'ws-pill', 'note-bar']) assert.ok(html.includes(needle), `${needle} in the built page`);
  evidence.build = { exit: r.code, page: 'dist/index.html' };
});

test('13. revert everything: the files match the original byte-for-byte, and an edit made outside Studio is kept', async () => {
  // An edit made outside Studio, in the same page Studio changed, while Studio is running.
  const pageFile = join(WORK, 'src/pages/index.astro');
  const outside = (s: string) => s.replace('Places for September are filling up.', 'Places for October are filling up.');
  writeFileSync(pageFile, outside(readFileSync(pageFile, 'utf8')));
  await preview().locator('p.notice', { hasText: 'October' }).waitFor({ timeout: 30_000 });

  // Added components, newest first.
  await page.getByRole('tab', { name: /Added components/ }).click();
  for (const name of ['NoteBar', 'SimpleNavBar', 'PillButton']) {
    await page.locator('tr', { hasText: name }).getByRole('button', { name: 'Revert' }).click();
    await page.waitForSelector('.insert-review');
    await page.getByLabel(/I have read every file change/).check();
    await page.getByRole('button', { name: 'Approve revert' }).click();
    await page.waitForFunction((n) => new RegExp(`Revert saved: ${n} was removed`).test(document.body.textContent ?? ''), name, { timeout: 60_000 });
    await page.getByRole('tab', { name: /Added components/ }).click();
  }
  // The card's style change (one saved change for its three edits).
  for (let i = 0; i < 1; i++) {
    await page.getByRole('tab', { name: 'Change log' }).click();
    await page.locator('table.log tbody tr').filter({ has: page.getByRole('button', { name: 'Revert' }) }).last().getByRole('button', { name: 'Revert' }).click();
    await page.waitForSelector('.diff-file');
    await page.getByRole('button', { name: 'Approve and write' }).click();
    await page.getByText('Revert saved; the preview shows the restored files.').waitFor({ timeout: 60_000 });
  }
  const now = tree(WORK);
  const expected = new Map(original);
  expected.set('pages/index.astro', sha(outside(readFileSync(join(FIX, 'src/pages/index.astro'), 'utf8'))));
  const differences = [...new Set([...now.keys(), ...expected.keys()])].filter((f) => now.get(f) !== expected.get(f));
  assert.deepEqual(differences, [], 'every file is back to the original, plus the outside edit');
  assert.equal(readFileSync(pageFile, 'utf8'), outside(readFileSync(join(FIX, 'src/pages/index.astro'), 'utf8')));
  const card = await preview().locator('article.card').first().evaluate((e) => { const c = getComputedStyle(e); return { radius: c.borderTopLeftRadius, shadow: c.boxShadow }; });
  assert.deepEqual(card, { radius: '6px', shadow: 'none' });
  evidence.reverted = { files: now.size, outsideEditKept: true };
  await shot('13-reverted.png');
  // Studio's own records: nothing it wrote is left in the project.
  assert.equal(readdirSync(join(WORK, 'src/components')).sort().join(','), [...original.keys()].filter((f) => f.startsWith('components/')).map((f) => f.slice(11)).sort().join(','));
  assert.deepEqual(consoleProblems.filter((p) => !/allow-scripts and allow-same-origin/.test(p)), [], `no console errors on Studio's page (failed requests: ${failedRequests.join(' | ') || 'none'})`);
  // The site's dev server may say it could not hot-reload a component file the revert deleted; the
  // preview must still end up clean, with no error overlay.
  const overlay = preview().locator('vite-error-overlay');
  if (await overlay.count()) {
    const text = (await overlay.first().evaluate((e) => (e.shadowRoot ?? e).textContent ?? '').catch((x: Error) => x.message)).replace(/\s+/g, ' ').slice(0, 800);
    assert.fail(`no dev server error overlay, but the preview shows: ${text} | preview console: ${previewConsole.join(' | ')}`);
  }
  evidence.previewConsole = previewConsole;
});
