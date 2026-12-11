// Stage 3b (D-037): a Studio piece added to a page as an ordinary Astro component, through the
// same reviewed insertion path as pasted components (C3).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { EditRefused } from '../../src/core/styles.ts';
import { canonicalRoot } from '../../src/core/paths.ts';
import { InsertionStore } from '../../src/core/insertions.ts';
import { componentNameFor, pieceComponentSource, planPieceInsert, rootClassOf, type PieceInsertRequest } from '../../src/core/piece-insert.ts';
import { STARTER_PIECES } from '../../src/core/starter-pieces.ts';
import { checkStudioPiece } from '../../src/core/studio-piece.ts';

const PAGE = 'src/pages/index.astro';
let root: string;
let files: ProjectFiles;
let store: InsertionStore;

beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-3b-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'site', private: true }) + '\n');
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
  store = new InsertionStore(mkdtempSync(join(tmpdir(), 'ws-3b-data-')));
});

function idOf(pred: (e: ReturnType<typeof indexAstro>['elements'][number]) => boolean, rel = PAGE): string {
  const idx = indexAstro(readFileSync(join(root, rel), 'utf8'));
  const el = idx.elements.find(pred);
  assert.ok(el, 'element exists');
  return makeId(rel, el.offset, idx.hash8);
}
function snapshot(dir = root, base = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${name.name}` : name.name;
    if (name.isDirectory()) { out[rel + '/'] = ''; Object.assign(out, snapshot(join(dir, name.name), rel)); }
    else out[rel] = readFileSync(join(dir, name.name), 'utf8');
  }
  return out;
}
const starter = (name: string) => { const s = STARTER_PIECES.find((x) => x.name === name)!; return checkStudioPiece({ html: s.html, css: s.css, params: s.params, ...(s.shader ? { shader: s.shader } : {}) }); };
const req = (over: Partial<PieceInsertRequest> = {}): PieceInsertRequest => ({
  name: 'Soft card', version: 1, variant: null, licence: 'Studio original (written for Website Studio)', content: starter('Soft card'), values: {},
  targetId: idOf((e) => e.tag === 'h1'), position: 'after', date: '2026-12-10', ...over,
});

test('component names, outer class and the generated file', () => {
  assert.equal(componentNameFor('Soft card', null), 'SoftCard');
  assert.equal(componentNameFor('Soft card', 'Warm & round'), 'SoftCardWarmRound');
  assert.equal(componentNameFor('3 column grid', null), 'Piece3ColumnGrid');
  assert.equal(rootClassOf(starter('Pill button').html), 'ws-pill');
  assert.throws(() => rootClassOf('<p class="a">x</p><p class="b">y</p>'), /exactly one outer element; this one has 2/);
  assert.throws(() => rootClassOf('<p>x</p>'), /needs a plain class name/);

  const src = pieceComponentSource({ ...req(), variant: 'Warm', values: { '--radius': '30px', '--bg': '#fde68a' } });
  const idx = indexAstro(src);
  assert.ok(idx.elements.some((e) => e.classes.includes('ws-soft-card')));
  assert.match(src, /^---\n\/\/ Soft card v1, variant "Warm"\. Licence: Studio original \(written for Website Studio\)\. Added 2026-12-10\.\n---\n<article class="ws-soft-card">/);
  assert.match(src, /<style>\n  \.ws-soft-card \{\n    --radius: 30px;\n/);
  assert.match(src, /    --bg: #fde68a;/);
  assert.match(src, /    --padding: 24px;/, 'values not given take the defaults');
  assert.match(src, /href="#book"/, 'the inserted markup keeps its links (only previews drop them)');
  // Nothing of Studio's: no script, no data- attributes, no :root, no inline styles.
  assert.doesNotMatch(src, /<script|data-ws|data-studio|:root|style="/i);
  // Every starter becomes a component that parses.
  for (const s of STARTER_PIECES) indexAstro(pieceComponentSource({ ...req(), name: s.name, content: starter(s.name) }));
});

test('checked before anything is proposed: values, markup Astro would read as code, and existing files', () => {
  assert.throws(() => planPieceInsert(files, req({ values: { '--radius': '999px' } })), EditRefused);
  assert.throws(() => planPieceInsert(files, req({ values: { '--radius': '1px; } body { display: none' } })), EditRefused);
  assert.throws(() => planPieceInsert(files, req({ values: { '--nope': '1px' } })), /not one of this piece's parameters/);
  const braces = { ...starter('Soft card'), html: '<article class="ws-soft-card">{secret}</article>' };
  assert.throws(() => planPieceInsert(files, req({ content: braces })), /which Astro would read as code/);
  assert.throws(() => planPieceInsert(files, req({ position: 'sideways' as never })), /above, below or inside/);
  // A different file with the same name is never overwritten.
  writeFileSync(join(root, 'src/components/SoftCard.astro'), '<p>mine</p>\n');
  assert.throws(() => planPieceInsert(files, req()), /already exists with different content/);
});

test('apply then revert, through the same insertion store as pasted components: byte-for-byte', async () => {
  const before = snapshot();
  const plan = planPieceInsert(files, req({ variant: 'Warm', values: { '--radius': '30px' } }));
  assert.equal(plan.componentName, 'SoftCardWarm');
  assert.deepEqual(plan.files.map((f) => f.rel), ['src/components/SoftCardWarm.astro']);
  assert.equal(plan.importLine, "import SoftCardWarm from '../components/SoftCardWarm.astro';");
  assert.equal(plan.usage, '<SoftCardWarm />');
  assert.deepEqual(plan.packages, []);
  assert.equal(plan.hydration.directive, null);
  // The check after reload looks for the piece's outer element, in the new component's own file.
  const comp = indexAstro(plan.files[0].content);
  const outer = comp.elements.find((e) => e.classes.includes('ws-soft-card'))!;
  assert.equal(plan.usageId, makeId('src/components/SoftCardWarm.astro', outer.offset, comp.hash8));
  // The usage sits right after the <h1>, and the page still parses.
  const after = indexAstro(plan.page.newContent);
  const h1 = after.elements.find((e) => e.tag === 'h1')!;
  const usage = after.elements.find((e) => e.tag === 'SoftCardWarm')!;
  assert.ok(usage.offset > h1.end && plan.page.newContent.slice(h1.end, usage.offset).trim() === '');

  const prop = store.proposeInsert('p1', files, plan, []);
  const entry = await store.apply(prop.id, 'p1', files, null);
  assert.equal(entry.status, 'saved');
  assert.equal(readFileSync(join(root, 'src/components/SoftCardWarm.astro'), 'utf8'), plan.files[0].content);
  assert.equal(readFileSync(join(root, PAGE), 'utf8'), plan.page.newContent);
  // The same piece again: the identical file is reused, not rewritten.
  const again = planPieceInsert(files, req({ variant: 'Warm', values: { '--radius': '30px' }, targetId: idOf((e) => e.tag === 'section' && e.classes.includes('cards')), position: 'before' }));
  assert.equal(again.files[0].exists, true);
  assert.equal(again.importLine, null, 'the page already imports it');

  const rev = store.proposeRevert('p1', files, entry.id);
  await store.apply(rev.id, 'p1', files, null);
  assert.deepEqual(snapshot(), before, 'the project is exactly as before');
  assert.equal(existsSync(join(root, 'src/components/SoftCardWarm.astro')), false);
});
