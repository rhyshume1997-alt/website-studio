// Unit tests for slice C2: Tailwind detection, the known-utility list and class-string edits.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { inspect, planEdit, EditRefused } from '../../src/core/styles.ts';
import { ChangeStore } from '../../src/core/changes.ts';
import { canonicalRoot } from '../../src/core/paths.ts';
import { detectTailwind, isKnownUtility } from '../../src/core/tailwind.ts';

const FIX = new URL('../../fixtures/astro-basic/', import.meta.url);
const TW = 'src/pages/tailwind.astro';
let root: string;
let files: ProjectFiles;
let store: ChangeStore;

function makeProject(pkg: object): { root: string; files: ProjectFiles } {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-c2-'));
  cpSync(new URL('src', FIX), join(tmp, 'src'), { recursive: true });
  writeFileSync(join(tmp, 'package.json'), JSON.stringify(pkg));
  mkdirSync(join(tmp, 'node_modules', 'tailwindcss'), { recursive: true });
  writeFileSync(join(tmp, 'node_modules', 'tailwindcss', 'package.json'), JSON.stringify({ name: 'tailwindcss', version: '4.3.5' }));
  const r = canonicalRoot(tmp);
  return { root: r, files: new ProjectFiles(r) };
}

function idOf(rel: string, pick: (tag: string, classes: string[]) => boolean): string {
  const src = readFileSync(join(root, rel), 'utf8');
  const idx = indexAstro(src);
  const el = idx.elements.find((e) => pick(e.tag, e.classes));
  assert.ok(el, 'element exists');
  return makeId(rel, el.offset, idx.hash8);
}
const link = () => idOf(TW, (t) => t === 'a');
const badge = () => idOf(TW, (t) => t === 'Badge');

before(() => {
  ({ root, files } = makeProject({ dependencies: { tailwindcss: '4.3.5', astro: '7.4.13' } }));
  store = new ChangeStore(join(root, '..', `ws-c2-log-${Date.now()}.jsonl`));
});

test('Tailwind is detected only with the package listed and a CSS file importing it', () => {
  assert.deepEqual(detectTailwind(files), { version: '4.3.5', cssFile: 'src/styles/tailwind.css' });
  const noPkg = makeProject({ dependencies: { astro: '7.4.13' } });
  assert.equal(detectTailwind(noPkg.files), null);
  const noImport = makeProject({ devDependencies: { tailwindcss: '4.3.5' } });
  writeFileSync(join(noImport.root, 'src/styles/tailwind.css'), '/* no import */\n');
  assert.equal(detectTailwind(noImport.files), null);
});

test('known utilities: spacing, sizing, radius, colour, type, with variants and safe arbitrary values', () => {
  for (const c of ['px-6', 'py-2.5', '-mt-4', 'w-64', 'max-w-prose', 'w-1/2', 'rounded-none', 'rounded-t-lg', 'bg-sky-700', 'text-white', 'bg-black/50', 'text-2xl', 'font-semibold',
    'border-2', 'shadow-lg', 'md:px-8', 'hover:bg-sky-800', 'bg-[#1d3557]', 'p-[12px]', 'rounded-[10px]', 'w-[20rem]', 'flex', 'items-center', 'justify-between']) assert.equal(isKnownUtility(c), true, c);
  for (const c of ['evil', 'btn', 'bg-[url(x)]', 'bg-[var(--x)]', 'p-[calc(1px+2px)]', 'text-[#zzz]', 'bg-sky-750', 'w-[1px;color:red]', 'hover:', 'x'.repeat(101), 'animate-[spin_1s]', 'content-["x"]']) assert.equal(isKnownUtility(c), false, c);
});

test('inspection offers the class string on Tailwind elements and component usages, not elsewhere', () => {
  const a = inspect(files, link());
  assert.deepEqual(a.tailwind, { version: '4.3.5', attr: 'class', value: 'inline-block rounded-md bg-sky-700 px-4 py-2 text-white', editable: true, reason: a.tailwind!.reason });
  const b = inspect(files, badge());
  assert.equal(b.tailwind?.attr, 'className');
  assert.equal(b.tailwind?.editable, true);
  // Plain site classes with no utility yet: not offered.
  const btn = inspect(files, idOf('src/pages/index.astro', (t, c) => t === 'a' && c.includes('btn')));
  assert.equal(btn.tailwind?.editable, false);
  assert.match(btn.tailwind!.reason, /No Tailwind utilities/);
  // The island's className stays a prop.
  const isl = inspect(files, idOf('src/pages/index.astro', (t) => t === 'Counter'));
  assert.equal(isl.tailwind, null, 'Counter has no class attribute');
});

test('class edits are one-line whole-word swaps', () => {
  const op = planEdit(files, { kind: 'classes', id: link(), value: 'inline-block rounded-none bg-[#1d3557] px-6 py-2 text-white' });
  assert.equal(op.kind, 'classes');
  assert.match(op.impact.summary, /removes rounded-md bg-sky-700 px-4, adds rounded-none bg-\[#1d3557\] px-6/);
  const [p] = store.propose('t', files, [op]);
  assert.equal(p.linesRemoved, 1, p.diff);
  assert.equal(p.linesAdded, 1, p.diff);
  assert.match(p.diff, /\+\s+<a class="inline-block rounded-none bg-\[#1d3557\] px-6 py-2 text-white" href="\/contact">Order ahead<\/a>/);
  store.discard(p.id);
  const [q] = store.propose('t', files, [planEdit(files, { kind: 'classes', id: badge(), value: 'rounded-md px-3' })]);
  assert.match(q.diff, /\+\s+<Badge tone="#0f766e" className="rounded-md px-3">Vegan options<\/Badge>/);
  store.discard(q.id);
});

test('class edit refusals: unknown classes, unsafe text, empty, not Tailwind', () => {
  const id = link();
  const refused = (value: string, re: RegExp) => assert.throws(() => planEdit(files, { kind: 'classes', id, value }), (e: unknown) => e instanceof EditRefused && re.test(e.reason), value);
  refused('inline-block evil-class', /Not a Tailwind utility Studio knows: evil-class/);
  refused('px-4" onclick="x', /cannot contain quotes/);
  refused('px-4 {x}', /cannot contain/);
  refused('px-4 <b>', /cannot contain/);
  refused('   ', /Removing every class/);
  refused('inline-block rounded-md bg-sky-700 px-4 py-2 text-white', /No change/);
  // Removing classes is allowed without the list.
  assert.equal(planEdit(files, { kind: 'classes', id, value: 'inline-block px-4' }).kind, 'classes');
  const plain = makeProject({ dependencies: { astro: '7.4.13' } });
  const src = readFileSync(join(plain.root, TW), 'utf8');
  const idx = indexAstro(src);
  const el = idx.elements.find((e) => e.tag === 'a')!;
  assert.throws(() => planEdit(plain.files, { kind: 'classes', id: makeId(TW, el.offset, idx.hash8), value: 'px-6' }), /only for Tailwind projects/);
});

test('an approved class edit keeps the file parseable', async () => {
  const [p] = store.propose('t', files, [planEdit(files, { kind: 'classes', id: link(), value: 'inline-block rounded-lg bg-sky-700 px-6 py-3 text-white' })]);
  await store.apply(p.id, 't', files);
  const after = readFileSync(join(root, TW), 'utf8');
  assert.match(after, /class="inline-block rounded-lg bg-sky-700 px-6 py-3 text-white"/);
  indexAstro(after);
});
