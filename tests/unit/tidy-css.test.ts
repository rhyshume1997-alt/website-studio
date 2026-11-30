// Merge condition 1: Studio must not leave messy CSS. Repeated edits reuse what is there, several new
// declarations for one element go into one rule, breakpoints are reused, revert removes Studio's own
// declarations and the empty rules it created, a looped variant's new declaration doesn't reach the
// other variant, unclear insertion targets are refused, existing tokens are preferred, and unrelated
// CSS is never rewritten. Every save goes through the real change store.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { planEdit, planEdits, inspect, EditRefused, type Observed, type EditRequest } from '../../src/core/styles.ts';
import { ChangeStore } from '../../src/core/changes.ts';
import { canonicalRoot } from '../../src/core/paths.ts';

const PAGE = 'src/pages/index.astro';
let root: string;
let files: ProjectFiles;
let store: ChangeStore;
const rd = (rel: string) => readFileSync(join(root, rel), 'utf8');
const wr = (rel: string, t: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), t); };
function ids(tag: string, cls?: string, rel = PAGE) {
  const idx = indexAstro(rd(rel));
  return idx.elements.filter((e) => e.tag === tag && (!cls || e.classes.includes(cls))).map((el) => makeId(rel, el.offset, idx.hash8));
}
const id = (tag: string, cls?: string, rel = PAGE) => ids(tag, cls, rel)[0];
const req = (elId: string, property: string, value: string, extra: Record<string, unknown> = {}) => ({ kind: 'style', id: elId, property, value, media: null, ...extra }) as EditRequest;
async function save(reqs: EditRequest[]) {
  const ps = store.propose('t', files, planEdits(files, reqs));
  const out = [];
  for (const p of ps) out.push(await store.apply(p.id, 't', files));
  return out;
}
async function revert(changeId: string) {
  const p = store.proposeRevert('t', files, changeId);
  return store.apply(p.id, 't', files);
}
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
/** The page's <style> block, rewritten with one rule per line (as many real sites write CSS). */
function oneLineStyles() {
  const t = rd(PAGE);
  const start = t.indexOf('<style>') + '<style>'.length;
  const end = t.indexOf('</style>');
  const css = t.slice(start, end).replace(/\{\s*([^}]*?)\s*\}/g, (_m, body: string) => `{ ${body.split('\n').map((l) => l.trim()).filter(Boolean).join(' ')} }`).replace(/\n\n/g, '\n');
  wr(PAGE, t.slice(0, start) + css + t.slice(end));
}

beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-tidy-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
  store = new ChangeStore(join(tmp, '..', `ws-tidy-log-${randomUUID()}`, 'changes.jsonl'));
});

test('ten saves of the same radius leave one declaration, not ten', async () => {
  const before = rd(PAGE);
  for (let i = 1; i <= 10; i++) await save([req(id('p', 'tagline'), 'border-radius', `${i}px`)]);
  const after = rd(PAGE);
  assert.equal(count(after, /\.tagline \{/g), 1, 'one rule for the element');
  assert.equal(count(after, /border-radius: 10px;/g), 1);
  assert.equal(count(after, /border-radius:/g), count(before, /border-radius:/g) + 1, 'exactly one new border-radius declaration');
  // An existing declaration is edited in place every time.
  for (let i = 1; i <= 10; i++) await save([req(id('a', 'btn'), 'border-radius', `${i + 20}px`)]);
  assert.equal(count(rd(PAGE), /border-radius: 30px;/g), 1);
  assert.equal(count(rd(PAGE), /border-radius:/g), count(before, /border-radius:/g) + 1);
});

test('padding, radius and colour for an element with none: one rule with three declarations', async () => {
  const before = rd(PAGE);
  const tag = id('p', 'tagline');
  await save([req(tag, 'padding', '0.5rem'), req(tag, 'border-radius', '4px'), req(tag, 'color', '#333333')]);
  const after = rd(PAGE);
  assert.equal(count(after, /\.tagline \{/g), 1);
  assert.match(after, /\.tagline \{\n {4}padding: 0\.5rem;\n {4}border-radius: 4px;\n {4}color: #333333;\n {2}\}/);
  assert.equal(after.replace(/\n\n {2}\.tagline \{[^}]*\}/, ''), before, 'nothing else in the file changed');
});

test('an existing rule that already targets the element is reused instead of a new one', async () => {
  const before = rd(PAGE);
  const hero = id('section', 'hero');
  await save([req(hero, 'border-radius', '8px'), req(hero, 'color', '#222222')]);
  const after = rd(PAGE);
  assert.match(after, /\.hero \{\n {4}padding: 2rem 1\.5rem;\n {4}border-radius: 8px;\n {4}color: #222222;\n {2}\}/);
  assert.equal(count(after, /\.hero \{/g), count(before, /\.hero \{/g), 'no second .hero rule');
});

test('repeating a mobile edit reuses the same breakpoint and selector', async () => {
  const h1 = () => id('h1');
  await save([req(h1(), 'font-size', '2rem', { media: '(max-width: 390px)' })]);
  await save([req(h1(), 'font-size', '1.8rem', { media: '(max-width: 390px)' })]);
  await save([req(h1(), 'line-height', '1.1', { media: '(max-width: 390px)' })]);
  const css = rd('src/styles/global.css');
  assert.equal(count(css, /@media \(max-width: 390px\)/g), 1, 'one breakpoint block');
  assert.equal(count(css, /\n {2}h1 \{/g), 1, 'one h1 rule inside it');
  assert.match(css, /@media \(max-width: 390px\) \{\n {2}h1 \{\n {4}font-size: 1\.8rem;\n {4}line-height: 1\.1;\n {2}\}\n\}/);
});

test('revert removes the rule Studio created and restores the file exactly', async () => {
  const before = rd(PAGE);
  const [c] = await save([req(id('p', 'tagline'), 'border-radius', '4px')]);
  await revert(c.id);
  assert.equal(rd(PAGE), before);
});

test('reverting out of order removes only Studio\'s declaration; the last revert removes the now-empty rule', async () => {
  const before = rd(PAGE);
  const [a] = await save([req(id('p', 'tagline'), 'border-radius', '4px')]);
  const [b] = await save([req(id('p', 'tagline'), 'color', '#444444')]);
  // Revert the first change while the second is still there.
  const ra = store.proposeRevert('t', files, a.id);
  assert.match(ra.impacts[0].summary, /declaration by declaration/);
  await store.apply(ra.id, 't', files);
  assert.match(rd(PAGE), /\.tagline \{\n {4}color: #444444;\n {2}\}/);
  assert.doesNotMatch(rd(PAGE), /border-radius: 4px/);
  // Reverting the second leaves the rule Studio created empty, so it goes too.
  const rb = store.proposeRevert('t', files, b.id);
  assert.match(rb.impacts[0].summary, /now-empty rule\(s\) Studio had created: \.tagline/);
  await store.apply(rb.id, 't', files);
  assert.equal(rd(PAGE), before, 'the file is exactly as it was');
});

test('one-line CSS stays one-line; out-of-order revert on the same line restores only Studio\'s value', async () => {
  oneLineStyles();
  const before = rd(PAGE);
  assert.match(before, /\.btn \{ display: inline-block; padding: 0\.75rem 1\.25rem;/);
  const [p] = await save([req(id('a', 'btn'), 'padding', '1rem 2rem')]);
  const [r] = await save([req(id('a', 'btn'), 'border-radius', '12px')]);
  const [n] = await save([req(id('p', 'tagline'), 'border-radius', '3px')]);
  assert.match(rd(PAGE), /\n {2}\.tagline \{ border-radius: 3px; \}/, 'new rule written on one line');
  await save([req(id('section', 'hero'), 'color', '#111111')]);
  assert.match(rd(PAGE), /\.hero \{ padding: 2rem 1\.5rem; color: #111111; \}/, 'added inside the one-line rule');
  // The padding change shares its line with the later radius change: undo just the padding.
  await revert(p.id);
  assert.match(rd(PAGE), /\.btn \{ display: inline-block; padding: 0\.75rem 1\.25rem;[^}]*border-radius: 12px;/);
  await revert(r.id);
  await revert(n.id);
  assert.doesNotMatch(rd(PAGE), /\.tagline \{/);
  assert.equal(rd(PAGE).replace(' color: #111111;', ''), before, 'everything else is exactly as it was');
});

// The fixture's chip list: `chip` and `chip chip--alt` from one loop.
const chipId = () => { const idx = indexAstro(rd(PAGE)); const el = idx.elements.find((e) => e.tag === 'span' && e.classVariants?.length === 2)!; return makeId(PAGE, el.offset, idx.hash8); };
const chipSeen = (classes: string[]): Observed => ({ classes, rules: { 'border-radius': [] } });

test('looped variants: a new declaration for one variant goes to its own rule; the shared rule is a separate, explicit choice', () => {
  const alt = inspect(files, chipId(), chipSeen(['chip', 'chip--alt'])).styles['border-radius'];
  assert.equal(alt.defaultLevel, 'rule');
  assert.equal(alt.levels.find((l) => l.key === 'rule')?.selector, '.chip--alt');
  assert.match(alt.levels.find((l) => l.key === 'shared')?.label ?? '', /Shared: add to "\.chip", which also changes the other copies/);
  const op = planEdit(files, req(chipId(), 'border-radius', '9px', { observed: chipSeen(['chip', 'chip--alt']) }), 'impact');
  assert.match(op.summary, /"\.chip--alt"/);
  assert.ok(op.impact.elements.every((e) => !e.onlyCopies || e.onlyCopies.every((c) => c.has.includes('chip--alt'))), 'only the alt copies are affected');
  // The plain copy has no class of its own: nothing narrow exists, so there is no default.
  const plain = inspect(files, chipId(), chipSeen(['chip'])).styles['border-radius'];
  assert.equal(plain.defaultLevel, null);
  assert.deepEqual(plain.levels.map((l) => l.key), ['shared']);
  assert.throws(() => planEdit(files, req(chipId(), 'border-radius', '9px', { observed: chipSeen(['chip']) }), 'impact'), /Choose where the change goes/);
  const shared = planEdit(files, req(chipId(), 'border-radius', '9px', { observed: chipSeen(['chip']), level: 'shared' }), 'impact');
  assert.ok(shared.impact.notes.some((n) => /also changes the other copies/.test(n)));
  // Without knowing which copy was clicked, only the shared option exists, and it is not the default.
  assert.equal(inspect(files, chipId()).styles['border-radius'].defaultLevel, null);
});

test('unclear insertion targets are refused instead of guessed', () => {
  // Two existing rules fit equally well.
  wr(PAGE, rd(PAGE).replace('  .cards {', '  .hero .tagline {\n    margin: 0;\n  }\n\n  .hero > .tagline {\n    margin: 0;\n  }\n\n  .cards {'));
  const r = inspect(files, id('p', 'tagline')).styles['border-radius'];
  assert.equal(r.editable, false);
  assert.match(r.reason ?? '', /Two existing rules fit equally well/);
  // A component shown on pages that load different stylesheets: no stylesheet is certain to apply.
  wr('src/components/Note.astro', '<p class="note-text"><slot /></p>\n');
  wr('src/pages/bare.astro', "---\nimport Note from '../components/Note.astro';\n---\n<html><body><Note>Bare page</Note></body></html>\n");
  wr(PAGE, rd(PAGE).replace("import Counter from '../components/Counter.tsx';", "import Counter from '../components/Counter.tsx';\nimport Note from '../components/Note.astro';").replace('<section class="cards">', '<Note>Hello</Note>\n  <section class="cards">'));
  const n = inspect(files, id('p', 'note-text', 'src/components/Note.astro')).styles['border-radius'];
  assert.equal(n.editable, false);
  assert.match(n.reason ?? '', /No stylesheet is loaded on every page that shows this element/);
});

test('existing design tokens are preferred over repeating their values', () => {
  const tag = id('p', 'tagline');
  const c = planEdit(files, req(tag, 'color', '#1D4ED8'));
  assert.ok(c.splices[0].text.includes('color: var(--color-brand);'), c.splices[0].text);
  assert.ok(c.impact.notes.some((n) => /existing token --color-brand/.test(n)));
  const p = planEdit(files, req(tag, 'padding', '0.75rem'));
  assert.ok(p.splices[0].text.includes('padding: var(--space-3);'), p.splices[0].text);
  // A value no token has is written as given.
  assert.ok(planEdit(files, req(tag, 'color', '#123456')).splices[0].text.includes('color: #123456;'));
  // Token values are never rewritten into references to other tokens.
  const t = planEdit(files, req(id('a', 'btn'), 'background-color', '#ffffff'));
  assert.equal(t.kind, 'token');
  assert.equal(t.splices[0].text, '#ffffff');
});

test('refused edits change nothing', async () => {
  const before = rd(PAGE);
  assert.throws(() => planEdit(files, req(chipId(), 'border-radius', '9px')), EditRefused);
  assert.equal(rd(PAGE), before);
});
