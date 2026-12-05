// Edit impact and ambiguity: what an edit affects is shown before approval, and ambiguous sources
// are refused rather than guessed.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { planEdit, inspect, EditRefused } from '../../src/core/styles.ts';
import { ChangeStore } from '../../src/core/changes.ts';
import { canonicalRoot } from '../../src/core/paths.ts';

const PAGE = 'src/pages/index.astro';
let root: string;
let files: ProjectFiles;
const rd = (rel: string) => readFileSync(join(root, rel), 'utf8');
const wr = (rel: string, t: string) => writeFileSync(join(root, rel), t);
function id(tag: string, cls?: string, rel = PAGE) {
  const idx = indexAstro(rd(rel));
  const el = idx.elements.find((e) => e.tag === tag && (!cls || e.classes.includes(cls)))!;
  return makeId(rel, el.offset, idx.hash8);
}
const style = (elId: string, property: string, value: string, media: string | null = null) => planEdit(files, { kind: 'style', id: elId, property, value, media });

beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-impact-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
});

test('global design token: scope, every rule using it, the known elements', () => {
  const op = style(id('a', 'btn'), 'background-color', '#0f766e');
  assert.equal(op.impact.scope, 'token');
  assert.match(op.impact.summary, /^Global design token --color-brand/);
  assert.deepEqual(op.impact.rules.map((r) => `${r.selector} ${r.file}`), ['.btn src/pages/index.astro']);
  assert.deepEqual(op.impact.elements.map((e) => `${e.tag}.${e.classes[0]} ${e.file}:${e.line}`), ['a.btn src/pages/index.astro:19']);
  assert.equal(op.impact.certainty, 'known');
});

test('token used by a global rule: all matching elements across files, and the React component stated as unknown', () => {
  const op = style(id('h1'), 'font-size', '3rem');
  assert.equal(op.impact.scope, 'token');
  assert.deepEqual(op.impact.elements.map((e) => e.file).sort(), ['src/pages/contact.astro', 'src/pages/index.astro', 'src/pages/tailwind.astro']);
  assert.equal(op.impact.certainty, 'partial');
  assert.ok(op.impact.unknowns.some((u) => /component file\(s\) Studio does not analyse: .*src\/components\/Counter\.tsx/.test(u)), op.impact.unknowns.join('\n'));
});

test('shared CSS rule: lists every element using it, not just the selected one', () => {
  wr(PAGE, rd(PAGE).replace('<a class="btn" href="/contact">Book a visit</a>', '<a class="btn" href="/contact">Book a visit</a>\n    <a class="btn" href="/">Second button</a>'));
  const op = style(id('a', 'btn'), 'padding', '1rem');
  assert.equal(op.impact.scope, 'rule');
  assert.equal(op.impact.elements.length, 2);
  assert.match(op.impact.summary, /Shared CSS rule "\.btn".*2 known elements use this rule/);
});

test('duplicate token definitions: the definition that applies here is edited, the others are listed and unchanged', () => {
  const tokens = rd('src/styles/tokens.css');
  wr('src/styles/tokens.css', `${tokens}\n[data-theme="dark"] {\n  --color-brand: #93c5fd;\n}\n`);
  // Nothing has data-theme, so the :root value applies to the button.
  const op = style(id('a', 'btn'), 'background-color', '#000000');
  assert.equal(op.impact.scope, 'token');
  assert.equal(op.file, 'src/styles/tokens.css');
  assert.match(rd('src/styles/tokens.css').slice(op.splices[0].start - 16, op.splices[0].end), /--color-brand: #1d4ed8/);
  assert.ok(op.impact.notes.some((n) => /also set by "\[data-theme="dark"\]" \(src\/styles\/tokens\.css:\d+\); those values are not changed/.test(n)), op.impact.notes.join('\n'));
  // Editing a token by name (no element) is still refused when it has more than one definition.
  assert.throws(() => planEdit(files, { kind: 'token', file: 'src/styles/tokens.css', name: '--color-brand', value: '#000' }), /defined in 2 places/);
  // With data-theme on <html>, the themed definition applies, and is offered as a variant, not the palette token.
  wr('src/layouts/Base.astro', rd('src/layouts/Base.astro').replace('<html lang="en-GB">', '<html lang="en-GB" data-theme="dark">'));
  const r = inspect(files, id('a', 'btn')).styles['background-color'];
  assert.equal(r.editable, true, r.reason);
  assert.equal(r.levels[0].key, 'variant');
  assert.match(r.levels[0].selector, /data-theme/);
  // Inside @media: the base value is edited and the breakpoint value is named as not changed.
  wr('src/layouts/Base.astro', rd('src/layouts/Base.astro').replace(' data-theme="dark"', ''));
  wr('src/styles/tokens.css', `${tokens}\n@media (max-width: 600px) {\n  :root {\n    --color-brand: #000000;\n  }\n}\n`);
  const op2 = style(id('a', 'btn'), 'background-color', '#111111');
  assert.ok(op2.impact.notes.some((n) => /also set by ":root" @media \(max-width: 600px\)/.test(n)), op2.impact.notes.join('\n'));
});

test('overlapping selectors with a clear winner: allowed, and the losing rule is not edited', () => {
  wr('src/styles/global.css', `${rd('src/styles/global.css')}\n.btn {\n  padding: 0;\n}\n`);
  const r = inspect(files, id('a', 'btn')).styles.padding;
  assert.equal(r.declared?.kind, 'scoped', 'the scoped .btn rule wins (higher specificity)');
  assert.ok(r.others.some((o) => o.file === 'src/styles/global.css'));
  const op = style(id('a', 'btn'), 'padding', '2px');
  assert.equal(op.file, PAGE);
});

test('overlapping selectors with equal priority in different stylesheets: refused', () => {
  wr('src/styles/tokens.css', `${rd('src/styles/tokens.css')}\n.notice {\n  color: blue;\n}\n`);
  wr('src/styles/global.css', `${rd('src/styles/global.css')}\n.notice {\n  color: red;\n}\n`);
  assert.throws(() => style(id('p', 'notice'), 'color', 'green'), /equal priority.*depends on load order/);
});

test('a rule Studio cannot evaluate that might win: refused', () => {
  wr('src/styles/global.css', `${rd('src/styles/global.css')}\n.btn:nth-child(3) {\n  padding: 1px;\n}\n`);
  assert.throws(() => style(id('a', 'btn'), 'padding', '2px'), /cannot fully evaluate may also set padding: "\.btn:nth-child\(3\)"/);
});

test('inherited style: says where it is inherited from and that only the class rule changes', () => {
  const r = inspect(files, id('p', 'lede')).styles.color;
  assert.equal(r.inherited, true);
  assert.match(r.inheritedFrom ?? '', /inherited from <body> via "body" \(src\/styles\/global\.css:\d+\)/);
  const op = style(id('p', 'lede'), 'color', '#333333');
  assert.equal(op.impact.scope, 'rule');
  assert.deepEqual(op.impact.elements.map((e) => e.classes[0]), ['lede']);
  assert.ok(op.impact.notes.some((n) => /Currently inherited from <body> via "body"/.test(n)));
});

test('breakpoint overrides: a base edit says where it is overridden; a breakpoint edit says it only applies there', async () => {
  const store = new ChangeStore(join(root, '..', `ws-impact-log-${randomUUID()}`, 'changes.jsonl'));
  const media = style(id('a', 'btn'), 'padding', '4px', '(max-width: 390px)');
  assert.ok(media.impact.notes.some((n) => /outside \(max-width: 390px\) are not affected/.test(n)));
  const [p] = store.propose('t', files, [media]);
  await store.apply(p.id, 't', files);
  const base = style(id('a', 'btn'), 'padding', '3rem');
  assert.equal(base.impact.overriddenAt.length, 1);
  assert.equal(base.impact.overriddenAt[0].media, '(max-width: 390px)');
  assert.ok(base.impact.notes.some((n) => /overridden at some screen widths/.test(n)));
});

test('computed classes: style edits refused when the class comes from a variable', () => {
  wr(PAGE, rd(PAGE).replace('const showNotice = true;', 'const showNotice = true;\nconst ledeClass = "lede";').replace('<p class="lede">', '<p class={ledeClass}>'));
  const idx = indexAstro(rd(PAGE));
  const el = idx.elements.find((e) => e.tag === 'p' && e.attrs.some((a) => a.name === 'class' && a.kind === 'expression'))!;
  assert.throws(() => style(makeId(PAGE, el.offset, idx.hash8), 'color', 'red'), /computed by code/);
});

test('class written as a literal expression is followed (class={"lede"})', () => {
  wr(PAGE, rd(PAGE).replace('<p class="lede">', '<p class={"lede"}>'));
  const idx = indexAstro(rd(PAGE));
  const el = idx.elements.find((e) => e.tag === 'p' && e.attrs.some((a) => a.name === 'class' && a.kind === 'expression'))!;
  assert.deepEqual(el.classes, ['lede']);
  const op = style(makeId(PAGE, el.offset, idx.hash8), 'color', 'red');
  assert.equal(op.impact.scope, 'rule');
});

test('text and prop edits are scoped to one element', () => {
  assert.equal(planEdit(files, { kind: 'text', id: id('h1'), text: 'Hi' }).impact.scope, 'element');
  assert.equal(planEdit(files, { kind: 'prop', id: id('Counter'), prop: 'label', value: 'Taps' }).impact.scope, 'element');
});
