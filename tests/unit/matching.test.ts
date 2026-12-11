// Regression tests for working out which rules apply to an element in a real Astro site:
// P0-2 class lists built in loops, P0-3 rules that depend on the layout or where a component is
// used, P1-4 browser confirmation, P1-5 new rules, P1-6 changing one variant instead of the palette.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { planEdit, inspect, EditRefused, type Observed } from '../../src/core/styles.ts';
import { canonicalRoot } from '../../src/core/paths.ts';

const PAGE = 'src/pages/index.astro';
let root: string;
let files: ProjectFiles;
const rd = (rel: string) => readFileSync(join(root, rel), 'utf8');
const wr = (rel: string, t: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), t); };
function ids(tag: string, cls?: string, rel = PAGE) {
  const idx = indexAstro(rd(rel));
  return idx.elements.filter((e) => e.tag === tag && (!cls || e.classes.includes(cls))).map((el) => makeId(rel, el.offset, idx.hash8));
}
const id = (tag: string, cls?: string, rel = PAGE) => ids(tag, cls, rel)[0];
const style = (elId: string, property: string, value: string, extra: Record<string, unknown> = {}) => planEdit(files, { kind: 'style', id: elId, property, value, media: null, ...extra } as never);
/** Planning only (no browser confirmation yet), as the UI does before asking the browser. */
const planOnly = (elId: string, property: string, value: string, extra: Record<string, unknown> = {}) => planEdit(files, { kind: 'style', id: elId, property, value, media: null, ...extra } as never, 'impact');
const absPath = (rel: string) => `${root.replace(/\\/g, '/')}/${rel}`;
const scoped = (rel: string) => `${absPath(rel)}?astro&type=style&index=0&lang.css`;
const applied = (op: { file: string; splices: { start: number; end: number; text: string }[] }) => {
  let t = rd(op.file);
  for (const sp of [...op.splices].sort((a, b) => b.start - a.start)) t = t.slice(0, sp.start) + sp.text + t.slice(sp.end);
  return t;
};

beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-match-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
});

// ---- P0-2: classes built in a loop with a template literal -------------------------------------
function addLoopButtons() {
  wr(PAGE, rd(PAGE)
    .replace('<p class="tagline">', '{["One", "Two"].map((label, i) => (\n      <a class={`btn${i === 0 ? "" : " btn--ghost"}`} href="/">{label}</a>\n    ))}\n    <p class="tagline">')
    .replace('  .cards {', '  .btn--ghost {\n    background: transparent;\n    color: var(--color-brand);\n  }\n\n  .cards {'));
}
const loopId = () => { const idx = indexAstro(rd(PAGE)); const el = idx.elements.find((e) => e.tag === 'a' && e.classVariants && e.classVariants.length === 2)!; return makeId(PAGE, el.offset, idx.hash8); };

test('loop classes: Studio knows the possible class lists and refuses until it knows which copy', () => {
  addLoopButtons();
  const idx = indexAstro(rd(PAGE));
  const el = idx.elements.find((e) => e.tag === 'a' && e.classVariants && e.classVariants.length === 2)!;
  assert.deepEqual(el.classVariants, [['btn'], ['btn', 'btn--ghost']]);
  assert.deepEqual(el.classes, ['btn']);
  // padding is only set by .btn, which every copy has: editable without knowing the copy.
  assert.equal(inspect(files, loopId()).styles.padding.editable, true);
  // background differs between copies: refused without the browser's answer.
  const r = inspect(files, loopId()).styles['background-color'];
  assert.equal(r.editable, false);
  assert.match(r.reason ?? '', /cannot fully evaluate.*btn--ghost/);
});

test('loop classes: the browser says which copy was selected, and the edit goes to the rule that copy uses', () => {
  addLoopButtons();
  const btnBg = { file: scoped(PAGE), selector: '.btn[data-astro-cid-x]', media: null, prop: 'background', value: 'var(--color-brand)', important: false };
  const ghostBg = { file: scoped(PAGE), selector: '.btn--ghost[data-astro-cid-x]', media: null, prop: 'background', value: 'transparent', important: false };
  const ghost: Observed = { classes: ['btn', 'btn--ghost'], rules: { 'background-color': [btnBg, ghostBg] } };
  const first: Observed = { classes: ['btn'], rules: { 'background-color': [btnBg] } };
  const op = planOnly(loopId(), 'background-color', '#eeeeee', { observed: ghost });
  assert.match(op.summary, /"\.btn--ghost"/);
  assert.ok(op.impact.elements.some((e) => /only copies with class "btn btn--ghost"/.test(e.note ?? '')), JSON.stringify(op.impact.elements));
  // Structured, so the temporary preview only changes the copies the rule reaches.
  assert.deepEqual(op.impact.elements.find((e) => e.onlyCopies)?.onlyCopies, [{ has: ['btn', 'btn--ghost'], not: [] }]);
  const op1 = planOnly(loopId(), 'background-color', '#eeeeee', { observed: first });
  assert.equal(op1.impact.scope, 'token', 'the plain copy uses the brand token');
  assert.throws(() => planOnly(loopId(), 'background-color', '#eeeeee', { observed: { classes: ['other'], rules: { 'background-color': [btnBg] } } }), /did not predict/);
});

// ---- P0-3: layout- and usage-dependent rules ---------------------------------------------------
test('layout: a rule that depends on the layout (main h1) is matched through <slot />', () => {
  wr('src/styles/global.css', `${rd('src/styles/global.css')}\nmain h1 {\n  font-size: 3rem;\n}\n`);
  const r = inspect(files, id('h1')).styles['font-size'];
  assert.equal(r.editable, true, r.reason);
  assert.equal(r.declared?.selector, 'main h1');
  const op = style(id('h1'), 'font-size', '2.75rem', { level: 'rule' });
  assert.match(applied(op), /main h1 \{\n {2}font-size: 2\.75rem;/);
  // Every page places its h1 in the layout's <main>: all are listed.
  assert.deepEqual(op.impact.elements.map((e) => e.file).sort(), ['src/pages/contact.astro', 'src/pages/index.astro', 'src/pages/tailwind.astro']);
});

test('layout: attribute selectors on layout elements are evaluated (a page head rule)', () => {
  wr('src/layouts/Base.astro', rd('src/layouts/Base.astro').replace('<main>', '<main data-area="content">'));
  wr('src/styles/global.css', `${rd('src/styles/global.css')}\n[data-area="content"] .hero h1 {\n  color: #123456;\n}\n[data-area="aside"] h1 {\n  color: #654321;\n}\n`);
  const r = inspect(files, id('h1')).styles.color;
  assert.equal(r.editable, true, r.reason);
  assert.equal(r.declared?.selector, '[data-area="content"] .hero h1');
  assert.equal(r.others.length, 0, 'the aside rule does not apply');
});

test('components: a global rule depending on where a component is used is matched at every usage, and refused if usages differ', () => {
  wr('src/components/Tile.astro', '<h3 class="tile-title"><slot /></h3>\n');
  wr(PAGE, rd(PAGE).replace("import Counter from '../components/Counter.tsx';", "import Counter from '../components/Counter.tsx';\nimport Tile from '../components/Tile.astro';").replace('<section class="cards">', '<section class="cards">\n    <Tile>Tile one</Tile>'));
  wr('src/styles/global.css', `${rd('src/styles/global.css')}\n.cards .tile-title {\n  color: #0a0a0a;\n}\n`);
  const tile = id('h3', 'tile-title', 'src/components/Tile.astro');
  assert.equal(inspect(files, tile).styles.color.declared?.selector, '.cards .tile-title');
  // A second usage outside .cards: the rule now depends on where it's used.
  wr('src/pages/contact.astro', rd('src/pages/contact.astro').replace("import Base from '../layouts/Base.astro';", "import Base from '../layouts/Base.astro';\nimport Tile from '../components/Tile.astro';").replace('<h1>Contact us</h1>', '<h1>Contact us</h1>\n    <Tile>Elsewhere</Tile>'));
  const r = inspect(files, id('h3', 'tile-title', 'src/components/Tile.astro')).styles.color;
  assert.equal(r.editable, false);
});

// ---- P1-4: browser confirmation ---------------------------------------------------------------
test('browser confirmation: agreement allows the edit; a rule only the browser sees, or one only source sees, refuses', () => {
  const abs = (rel: string) => `${root.replace(/\\/g, '/')}/${rel}`;
  const agree: Observed = { classes: ['btn'], rules: { padding: [{ file: `${abs(PAGE)}?astro&type=style&index=0&lang.css`, selector: '.btn[data-astro-cid-j7pv25f6]', media: null, prop: 'padding', value: '0.75rem 1.25rem', important: false }] } };
  assert.equal(inspect(files, id('a', 'btn'), agree).styles.padding.editable, true);
  assert.equal(planOnly(id('a', 'btn'), 'padding', '1rem', { observed: agree }).file, PAGE);
  const extra: Observed = { classes: ['btn'], rules: { padding: [...agree.rules.padding, { file: abs('src/styles/other.css'), selector: 'a.btn', media: null, prop: 'padding', value: '0', important: false }] } };
  const r = inspect(files, id('a', 'btn'), extra).styles.padding;
  assert.equal(r.editable, false);
  assert.match(r.reason ?? '', /browser applies a rule Studio's source analysis did not find \("a\.btn"/);
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: extra }), EditRefused);
  const missing: Observed = { classes: ['btn'], rules: { padding: [] } };
  assert.match(inspect(files, id('a', 'btn'), missing).styles.padding.reason ?? '', /expected "\.btn" .* but the browser doesn't/);
  const inline: Observed = { classes: ['btn'], rules: { padding: [...agree.rules.padding, { file: null, selector: 'style attribute', media: null, prop: 'padding', value: '0', important: false }] } };
  assert.equal(inspect(files, id('a', 'btn'), inline).styles.padding.editable, false);
});

test('browser confirmation: an observation that does not cover the property is incomplete, and refused', () => {
  const partial: Observed = { classes: ['btn'], rules: { color: [] } };
  const r = inspect(files, id('a', 'btn'), partial).styles.padding;
  assert.equal(r.editable, false);
  assert.match(r.reason ?? '', /report doesn't cover padding/);
  assert.throws(() => planOnly(id('a', 'btn'), 'padding', '1rem', { observed: partial }), /doesn't cover padding/);
});

test('winning declaration: a browser-backed edit needs the browser to confirm exactly the planned declaration', () => {
  const agree: Observed = { classes: ['btn'], rules: { padding: [{ file: scoped(PAGE), selector: '.btn[data-astro-cid-x]', media: null, prop: 'padding', value: '0.75rem 1.25rem', important: false }] } };
  const planned = planOnly(id('a', 'btn'), 'padding', '1rem', { observed: agree });
  assert.ok(planned.target, 'the plan names the declaration to confirm');
  assert.deepEqual({ action: planned.target!.action, selector: planned.target!.selector, prop: planned.target!.prop, expected: planned.target!.expected, property: planned.target!.property }, { action: 'set', selector: '.btn', prop: 'padding', expected: '0.75rem 1.25rem', property: 'padding' });
  // Missing confirmation (e.g. the browser never answered): refused.
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: agree }), /has not confirmed/);
  // The browser found a different declaration wins (specificity, order or !important changed): refused.
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: agree, confirm: { key: planned.target!.key, result: 'loses', detail: 'another declaration wins' } }), /could not confirm.*loses/);
  // The browser's CSS no longer matches the file (stale): refused.
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: agree, confirm: { key: planned.target!.key, result: 'stale' } }), /could not confirm.*stale/);
  // A confirmation for some other declaration: refused.
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: agree, confirm: { key: 'x'.repeat(64), result: 'wins' } }), /different declaration/);
  // Confirmed: accepted.
  assert.equal(style(id('a', 'btn'), 'padding', '1rem', { observed: agree, confirm: { key: planned.target!.key, result: 'wins' } }).file, PAGE);
  // The stylesheet changed after the browser confirmed it: the old confirmation no longer counts.
  wr(PAGE, rd(PAGE).replace('border-radius: 6px;\n    text-decoration: none;', 'border-radius: 6px;\n    text-decoration: underline;'));
  const again = { ...agree };
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: again, confirm: { key: planned.target!.key, result: 'wins' } }), /different declaration, or the stylesheet changed/);
});

test('browser confirmation: malformed observations are rejected', () => {
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: { classes: 'btn', rules: {} } }), /Malformed browser observation/);
  assert.throws(() => style(id('a', 'btn'), 'padding', '1rem', { observed: { classes: [], rules: { 'Bad Prop': [] } } }), /Malformed browser observation/);
});

// ---- P1-5: new rules --------------------------------------------------------------------------
test('new rule: when nothing sets the property, a rule for the element\'s class is created in its style block (never inline)', () => {
  const r = inspect(files, id('p', 'tagline')).styles['border-radius'];
  assert.equal(r.editable, true, r.reason);
  assert.equal(r.levels[0].key, 'new-rule');
  const op = style(id('p', 'tagline'), 'border-radius', '4px');
  assert.equal(op.file, PAGE);
  const after = applied(op);
  assert.match(after, /\.tagline \{\n\s*border-radius: 4px;\n\s*\}\n?\s*<\/style>/);
  assert.doesNotMatch(after, /style="/);
  assert.match(op.impact.summary, /\.tagline/);
});

test('new rule: an element with no class uses its nearest classed parent in the same file', () => {
  const r = inspect(files, id('p', undefined, 'src/pages/contact.astro')).styles['border-radius'];
  assert.equal(r.levels[0].selector, '.contact p');
  const op = style(id('p', undefined, 'src/pages/contact.astro'), 'border-radius', '2px');
  assert.match(applied(op), /\.contact p \{\n\s*border-radius: 2px;/);
});

test('new rule: added to an existing rule for the element when there is one', () => {
  const op = style(id('section', 'hero'), 'border-radius', '8px');
  assert.match(applied(op), /\.hero \{\n {4}padding: 2rem 1\.5rem;\n {4}border-radius: 8px;\n {2}\}/);
});

// ---- P1-6: one variant instead of the palette --------------------------------------------------
test('variant level: change one button variant\'s colour without changing the brand palette token', () => {
  wr(PAGE, rd(PAGE).replace('    background: var(--color-brand);\n    color: var(--color-brand-ink);', '    --btn-bg: var(--color-brand);\n    background: var(--btn-bg);\n    color: var(--color-brand-ink);'));
  const r = inspect(files, id('a', 'btn')).styles['background-color'];
  assert.deepEqual(r.levels.map((l) => l.key), ['token', 'variant', 'rule']);
  assert.equal(r.defaultLevel, 'token', 'token first by default');
  const token = style(id('a', 'btn'), 'background-color', '#6b8f71');
  assert.equal(token.file, 'src/styles/tokens.css');
  const variant = style(id('a', 'btn'), 'background-color', '#6b8f71', { level: 'variant' });
  assert.equal(variant.file, PAGE);
  assert.match(applied(variant), /--btn-bg: #6b8f71;/);
  assert.match(applied(variant), /background: var\(--btn-bg\);/, 'the rule still uses the variable');
  assert.equal(variant.impact.scope, 'rule');
  assert.match(variant.impact.summary, /global palette is not changed/);
  assert.equal(readFileSync(join(root, 'src/styles/tokens.css'), 'utf8').includes('--color-brand: #1d4ed8'), true);
  assert.throws(() => style(id('section', 'hero'), 'padding', '1rem', { level: 'variant' }), /isn't available/);
});

test('browser confirmation: rules matching only because of hover or focus are compared like the source does (as states), not as base rules', () => {
  const base = { file: scoped(PAGE), selector: '.btn[data-astro-cid-x]', media: null, prop: 'padding', value: '0.75rem 1.25rem', important: false };
  const hover: Observed = { classes: ['btn'], rules: { padding: [base, { file: absPath('src/styles/global.css'), selector: 'a.btn:hover', media: null, prop: 'padding', value: '2px', important: false, state: true }] } };
  assert.equal(inspect(files, id('a', 'btn'), hover).styles.padding.editable, true, 'the hover rule is left to the winning-declaration check');
  const unflagged: Observed = { classes: ['btn'], rules: { padding: [base, { ...hover.rules.padding[1], state: false }] } };
  assert.equal(inspect(files, id('a', 'btn'), unflagged).styles.padding.editable, false);
});

// ---- Stage 5: shadows ---------------------------------------------------------------------------
test('box-shadow (D-041): inspected and editable like any other property; added to the card\'s own rule', () => {
  const r = inspect(files, id('article', 'card')).styles['box-shadow'];
  assert.equal(r.editable, true, r.reason);
  const op = style(id('article', 'card'), 'box-shadow', '0 4px 12px rgba(15, 23, 42, 0.15)');
  assert.equal(op.file, PAGE);
  assert.match(applied(op), /\.card \{\n {4}background: #ffffff;\n {4}padding: 1rem;\n {4}border-radius: 6px;\n {4}box-shadow: 0 4px 12px rgba\(15, 23, 42, 0\.15\);\n {2}\}/);
  assert.throws(() => style(id('article', 'card'), 'box-shadow', '0 0 4px url(x.png)'), /will not write/);
});
