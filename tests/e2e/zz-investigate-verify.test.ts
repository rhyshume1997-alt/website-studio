// TEMPORARY INVESTIGATION (Step 3), not a regression test, and removed before review.
// Measures, after Studio's real save (temp file + rename), how long the running Astro dev server
// takes to serve the new content: the page markup (which carries the file's content hash in
// data-ws-id) and the CSS served for that file. Results are reported in the test names, because the
// CI log shows only test result lines. No Studio behaviour is changed by this file.
import '../../src/service/netguard.mjs';
import { test, before, after } from 'node:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../../src/service/server.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { chromium, type Browser, type Page } from 'playwright';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUN = join(REPO, 'test-artifacts', `investigate-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const WORK = join(RUN, 'astro-basic');
const FIX = join(REPO, 'fixtures/astro-basic');
const PAGE = 'src/pages/index.astro';
process.env.WS_NETGUARD_LOG = join(RUN, 'netguard-service.log');

let studio: Awaited<ReturnType<typeof startStudio>>;
let headers: Record<string, string>;
let pid = '';
let origin = '';
let browser: Browser;
let page: Page;
const results: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(studio.origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j).slice(0, 300)}`);
  return j;
};

before(async () => {
  mkdirSync(RUN, { recursive: true });
  cpSync(FIX, WORK, { recursive: true, filter: (s) => !/^[\\/](dist|\.astro)([\\/]|$)/.test(s.slice(FIX.length)) });
  writeFileSync(join(RUN, 'netguard-service.log'), '');
  studio = await startStudio({ port: 0, dataDir: join(RUN, 'studio-data'), uiDir: join(REPO, 'ui/dist') });
  headers = { Authorization: `Bearer ${studio.token}`, 'Content-Type': 'application/json' };
  headers['x-ws-csrf'] = (await api('GET', '/api/session')).csrf;
  const insp = await api('POST', '/api/projects/inspect', { path: WORK });
  pid = (await api('POST', '/api/projects/approve', { path: WORK, command: insp.proposedCommand, name: 'investigate', acknowledgedWarnings: insp.safety?.warnings ? insp.safety.warningsHash : undefined })).project.id;
  origin = (await api('POST', `/api/projects/${pid}/dev/start`)).previewOrigin;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(origin + '/')).ok) break; } catch { /* starting */ } await sleep(300); }
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.goto(origin + '/');
});

after(async () => { await browser?.close(); await studio?.close(); });

const hashOf = (rel: string) => indexAstro(readFileSync(join(WORK, rel), 'utf8')).hash8;
const btnId = () => { const idx = indexAstro(readFileSync(join(WORK, PAGE), 'utf8')); const el = idx.elements.find((e) => e.tag === 'a' && e.classes.includes('btn'))!; return makeId(PAGE, el.offset, idx.hash8); };

/** Saves through Studio, then polls the dev server's HTML every 100 ms for up to 20 s. */
async function measure(label: string, edit: Record<string, unknown>, cssProbe: RegExp, markupFile: string | null, browserCheck: { selector: string; prop: string; px: string }): Promise<string> {
  const logsBefore = (await api('GET', `/api/projects/${pid}/dev/logs?after=0`)).total;
  const [p] = (await api('POST', `/api/projects/${pid}/propose`, { edits: [edit] })).proposals;
  await api('POST', `/api/projects/${pid}/proposals/${p.id}/apply`, {});
  const t0 = Date.now();
  const newHash = markupFile ? hashOf(markupFile) : null;
  let tMarkup: number | null = markupFile ? null : -1;
  let tCss: number | null = null;
  let firstSeen = '';
  // In parallel: a real browser reloads the page and reads the computed value, as Studio's check does.
  const browserLoop = (async () => {
    for (let i = 0; i < 80; i++) {
      await page.goto(origin + '/', { waitUntil: 'load' }).catch(() => undefined);
      const v = await page.locator(browserCheck.selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), browserCheck.prop).catch(() => '');
      if (v === browserCheck.px) return Date.now() - t0;
      await sleep(150);
    }
    return null;
  })();
  for (let i = 0; i < 200 && (tMarkup === null || tCss === null); i++) {
    const html = await (await fetch(origin + '/', { headers: { Accept: 'text/html' } })).text();
    const ms = Date.now() - t0;
    if (tMarkup === null && newHash && html.includes(`:${newHash}"`)) tMarkup = ms;
    if (tCss === null && cssProbe.test(html)) tCss = ms;
    if (!firstSeen && (tMarkup !== null && tMarkup >= 0) !== (tCss !== null)) firstSeen = tCss !== null ? 'css first' : 'markup first';
    await sleep(100);
  }
  const tBrowser = await browserLoop;
  const logs = (await api('GET', `/api/projects/${pid}/dev/logs?after=${logsBefore}`)).logs as { time: string; text: string }[];
  const firstLog = logs.find((l) => /watch|update|reload|change/i.test(l.text));
  const logMs = firstLog ? Date.parse(firstLog.time) - t0 : null;
  const fmt = (v: number | null) => (v === null ? 'NEVER(20s)' : v < 0 ? 'n/a' : `${v}ms`);
  const line = `${label}: markup ${fmt(tMarkup)}, css ${fmt(tCss)}, browser ${fmt(tBrowser)}${firstSeen ? ` (${firstSeen})` : ''}, first dev-server log ${logMs === null ? 'none' : `${logMs}ms "${firstLog!.text.replace(/\s+/g, ' ').slice(0, 60)}"`}`;
  results.push(line);
  return line;
}

// Values of 1 or more: Astro minifies served CSS and drops leading zeros (0.3rem -> .3rem).
const colours = Array.from({ length: 12 }, (_, i) => `${1 + i / 10}rem ${2 + i / 10}rem`);

test('investigation: component style block (index.astro), 12 saves', async (t) => {
  for (let i = 0; i < colours.length; i++) {
    const v = colours[i];
    const re = new RegExp(`padding:\\s*${v.replace(/\./g, '\\.').replace(' ', '\\s+')}`);
    const [a, b] = v.split(' ').map((x) => `${Math.round(parseFloat(x) * 16 * 100) / 100}px`);
    const line = await measure(`astro#${i + 1}`, { kind: 'style', id: btnId(), property: 'padding', value: v, media: null }, re, PAGE, { selector: 'a.btn', prop: 'padding', px: `${a} ${b}` });
    await t.test(line, () => {});
  }
});

test('investigation: how the component CSS is served after saves', async (t) => {
  const html = await (await fetch(origin + '/', { headers: { Accept: 'text/html' } })).text();
  const disk = /\.btn \{[^}]*?padding: ([^;]+);/.exec(readFileSync(join(WORK, PAGE), 'utf8'))?.[1];
  const tags = [...html.matchAll(/<(style|link|script)\b[^>]*index\.astro[^>]*>/g)].map((m) => m[0].replace(/data-astro-cid-[\w-]+/g, '').slice(0, 110));
  const inline = [...html.matchAll(/<style[^>]*data-vite-dev-id="[^"]*index\.astro[^"]*"[^>]*>([\s\S]*?)<\/style>/g)].map((m) => /\.btn[^{]*\{[^}]*?padding:\s*([^;}]+)/.exec(m[1])?.[1] ?? '(no .btn padding)');
  const mod = await (await fetch(origin + '/src/pages/index.astro?astro&type=style&index=0&lang.css')).text();
  const modPad = /\.btn[^{]*\{[^}]*?padding:\s*([^;}\\]+)/.exec(mod)?.[1] ?? '(none)';
  await t.test(`disk .btn padding = ${disk}`, () => {});
  await t.test(`served HTML inline style .btn padding = ${JSON.stringify(inline)}`, () => {});
  await t.test(`style module (?astro&type=style) .btn padding = ${modPad}`, () => {});
  for (const tag of tags) await t.test(`tag: ${tag}`, () => {});
});

test('investigation: global CSS file (tokens.css), 4 saves', async (t) => {
  for (let i = 0; i < 4; i++) {
    const v = `${1.1 + i / 10}rem`;
    const line = await measure(`css#${i + 1}`, { kind: 'token', file: 'src/styles/tokens.css', name: '--space-3', value: v }, new RegExp(`--space-3:\\s*${v.replace(/\./g, '\\.')}`), null, { selector: 'section.cards', prop: 'row-gap', px: `${Math.round(parseFloat(v) * 16 * 100) / 100}px` });
    await t.test(line, () => {});
  }
});

// The CI log shows only top-level result lines, so the measurements are reported as the reason of
// a skipped test (one line each), not as a failure.
for (let i = 0; i < 20; i++) {
  test(`investigation report line ${i + 1}`, (t) => { if (results[i]) t.skip(results[i]); else t.skip('-'); });
}
