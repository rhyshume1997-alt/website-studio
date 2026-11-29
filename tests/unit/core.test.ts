// Unit tests for the source engine, run against a temporary copy of the fixture's source files.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId, tagAstroSource } from '../../src/core/astro-source.ts';
import { inspect, planEdit, tokenUsage, EditRefused } from '../../src/core/styles.ts';
import { ChangeStore, StaleWrite } from '../../src/core/changes.ts';
import { canonicalRoot, resolveInside, PathRefused } from '../../src/core/paths.ts';
import { validateCssValue } from '../../src/core/css.ts';

let root: string;
let files: ProjectFiles;
let store: ChangeStore;
const PAGE = 'src/pages/index.astro';

function idOf(tag: string, cls?: string): string {
  const src = readFileSync(join(root, PAGE), 'utf8');
  const idx = indexAstro(src);
  const el = idx.elements.find((e) => e.tag === tag && (!cls || e.classes.includes(cls)));
  assert.ok(el, `${tag}.${cls} exists`);
  return makeId(PAGE, el.offset, idx.hash8);
}

before(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-unit-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  writeFileSync(join(tmp, 'package.json'), '{}');
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
  store = new ChangeStore(join(tmp, '..', `ws-unit-log-${Date.now()}.jsonl`));
});

test('every tagged element ID points at the exact "<tag" in the original source', () => {
  for (const rel of files.listAstro()) {
    const src = readFileSync(join(root, rel), 'utf8');
    const { index } = tagAstroSource(src, rel);
    for (const el of index.elements) assert.equal(src.slice(el.offset, el.offset + 1 + el.tag.length), `<${el.tag}`);
  }
});

test('heading is editable text, loop card is shared, JSON text is read only, island has props', () => {
  assert.equal(inspect(files, idOf('h1')).label, 'editable text');
  assert.equal(inspect(files, idOf('article', 'card')).label, 'shared');
  assert.equal(inspect(files, idOf('p', 'tagline')).label, 'read only');
  const isl = inspect(files, idOf('Counter'));
  assert.equal(isl.label, 'island');
  assert.deepEqual(isl.island?.props.find((p) => p.name === 'label'), { name: 'label', kind: 'string', value: 'Clicks', editable: true });
});

test('button background resolves to the --color-brand token; padding to the .btn rule', () => {
  const insp = inspect(files, idOf('a', 'btn'));
  assert.equal(insp.styles['background-color'].token?.name, '--color-brand');
  assert.equal(insp.styles['background-color'].token?.file, 'src/styles/tokens.css');
  assert.equal(insp.styles.padding.declared?.selector, '.btn');
  assert.equal(insp.styles.padding.declared?.kind, 'scoped');
});

test('h1 font-size resolves through global.css to the --size-h1 token', () => {
  const insp = inspect(files, idOf('h1'));
  assert.equal(insp.styles['font-size'].declared?.file, 'src/styles/global.css');
  assert.equal(insp.styles['font-size'].token?.name, '--size-h1');
});

test('one-line diffs for text, token, padding and prop; breakpoint adds one media block', () => {
  const cases = [
    { req: { kind: 'text', id: idOf('h1'), text: 'Hello there' }, file: PAGE },
    { req: { kind: 'style', id: idOf('a', 'btn'), property: 'background-color', value: '#0f766e' }, file: 'src/styles/tokens.css' },
    { req: { kind: 'style', id: idOf('a', 'btn'), property: 'padding', value: '1rem 2rem' }, file: PAGE },
    { req: { kind: 'prop', id: idOf('Counter'), prop: 'label', value: 'Taps' }, file: PAGE },
  ] as const;
  for (const c of cases) {
    const [p] = store.propose('t', files, [planEdit(files, c.req as never)]);
    assert.equal(p.file, c.file);
    assert.equal(p.linesRemoved, 1, `${c.req.kind} removes one line\n${p.diff}`);
    assert.equal(p.linesAdded, 1, `${c.req.kind} adds one line\n${p.diff}`);
    store.discard(p.id);
  }
  const [m] = store.propose('t', files, [planEdit(files, { kind: 'style', id: idOf('a', 'btn'), property: 'padding', value: '0.5rem 1rem', media: '(max-width: 390px)' })]);
  assert.equal(m.linesRemoved, 0, m.diff);
  assert.match(m.diff, /\+\s+@media \(max-width: 390px\) \{/);
  assert.match(m.diff, /\+\s+padding: 0\.5rem 1rem;/);
});

test('apply writes, stale write is refused, revert removes only Studio change', async () => {
  const [p] = store.propose('t', files, [planEdit(files, { kind: 'text', id: idOf('h1'), text: 'Changed by Studio' })]);
  const entry = await store.apply(p.id, 't', files);
  let content = readFileSync(join(root, PAGE), 'utf8');
  assert.match(content, /Changed by Studio/);
  // Outside edit elsewhere in the same file.
  content = content.replace('A synthetic page', 'An outside edit to a synthetic page');
  writeFileSync(join(root, PAGE), content);
  // Stale: proposal made, then the file changes underneath.
  const [q] = store.propose('t', files, [planEdit(files, { kind: 'text', id: idOf('h1'), text: 'Second change' })]);
  writeFileSync(join(root, PAGE), content.replace('Book a visit', 'Book a visit today'));
  await assert.rejects(store.apply(q.id, 't', files), StaleWrite);
  assert.match(readFileSync(join(root, PAGE), 'utf8'), /Book a visit today/);
  // Revert only the Studio change.
  const r = store.proposeRevert('t', files, entry.id);
  await store.apply(r.id, 't', files);
  const after = readFileSync(join(root, PAGE), 'utf8');
  assert.match(after, /Welcome to the fixture café/);
  assert.match(after, /An outside edit/);
  assert.match(after, /Book a visit today/);
});

test('refusals: unsupported text, bad values, outside paths, symlink escape', () => {
  assert.throws(() => planEdit(files, { kind: 'text', id: idOf('p', 'tagline'), text: 'x' }), EditRefused);
  assert.throws(() => planEdit(files, { kind: 'text', id: idOf('article', 'card'), text: 'x' }), EditRefused);
  assert.throws(() => validateCssValue('red; } body { display:none'));
  assert.throws(() => validateCssValue('url(http://evil)'));
  assert.throws(() => resolveInside(root, '../outside.txt'), PathRefused);
  assert.throws(() => resolveInside(root, '/etc/passwd'), PathRefused);
  mkdirSync(join(root, 'src', 'linkdir'), { recursive: true });
  symlinkSync(tmpdir(), join(root, 'src', 'linkdir', 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => resolveInside(root, 'src/linkdir/escape/x.astro'), PathRefused);
  assert.throws(() => inspect(files, 'src/../../etc/x.astro:1:abcdef12'));
});

test('token usage lists every rule using --color-brand', () => {
  const u = tokenUsage(files, '--color-brand');
  assert.ok(u.locations.some((l) => l.selector === '.btn' && l.prop === 'background'));
});

test('Windows line endings (CRLF) are preserved by edits, inserted blocks and revert', async () => {
  const rel = 'src/pages/crlf.astro';
  const original = readFileSync(join(root, PAGE), 'utf8').replace(/\r?\n/g, '\r\n');
  writeFileSync(join(root, rel), original);
  const idx = indexAstro(original);
  const btn = idx.elements.find((e) => e.classes.includes('btn'))!;
  const id = makeId(rel, btn.offset, idx.hash8);
  const [p] = store.propose('t', files, [planEdit(files, { kind: 'style', id, property: 'padding', value: '2px', media: '(max-width: 390px)' })]);
  const entry = await store.apply(p.id, 't', files);
  const written = readFileSync(join(root, rel), 'utf8');
  assert.ok(!/[^\r]\n/.test(written), 'no bare LF line endings introduced');
  assert.match(written, /@media \(max-width: 390px\) \{\r\n/);
  const r = store.proposeRevert('t', files, entry.id);
  await store.apply(r.id, 't', files);
  assert.equal(readFileSync(join(root, rel), 'utf8'), original);
});
