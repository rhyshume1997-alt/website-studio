// Stage 2a (D-035): categories, tags, licence, variants and search in the design library.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, LibraryRefused, CATEGORIES, FORMAT_VERSION, categoryOf, defaultCategory, parameterValue, searchPieces, tagsOf } from '../../src/core/library.ts';

const fresh = () => new Library(mkdtempSync(join(tmpdir(), 'studio-library-2a-')));
const CARD = 'export default function SoftCard({ title = "Hello" }) { return <article className="soft-card">{title}</article>; }';

test('twelve categories; kinds get a sensible default; unknown categories are refused', () => {
  assert.equal(CATEGORIES.length, 12);
  assert.deepEqual(CATEGORIES.map((c) => c.id), ['cards', 'buttons', 'nav', 'menus', 'heroes', 'footers', 'forms', 'react', 'carousels', 'typography', 'animations', 'shaders']);
  assert.equal(defaultCategory('font'), 'typography');
  assert.equal(defaultCategory('header'), 'typography');
  assert.equal(defaultCategory('animation'), 'animations');
  assert.equal(defaultCategory('shader'), 'shaders');
  assert.equal(defaultCategory('component'), null);
  assert.equal(defaultCategory('colour'), null);
  assert.equal(categoryOf('buttons'), 'buttons');
  assert.equal(categoryOf(null), null);
  assert.equal(categoryOf(''), null);
  for (const bad of ['Buttons', 'widgets', 3, '../x']) assert.throws(() => categoryOf(bad), LibraryRefused, String(bad));
});

test('tags are short plain words; duplicates dropped; anything else is refused', () => {
  assert.deepEqual(tagsOf(['Soft', 'soft ', 'call to action', 'v2']), ['soft', 'call to action', 'v2']);
  assert.deepEqual(tagsOf('glass, dark , '), ['glass', 'dark']);
  assert.deepEqual(tagsOf(undefined), []);
  for (const bad of [['<b>'], ['a;b'], ['x'.repeat(31)], ['-lead'], [3], 'x'.repeat(5) + ',' + Array.from({ length: 12 }, (_, i) => `t${i}`).join(',')]) assert.throws(() => tagsOf(bad), LibraryRefused, JSON.stringify(bad));
});

test('a new piece gets a category, tags and a licence; the owner can change them; secrets are refused', () => {
  const lib = fresh();
  const p = lib.add({ name: 'Soft card', kind: 'component', content: { code: CARD }, category: 'cards', tags: ['soft', 'rounded'] }, 'owner');
  assert.equal(p.formatVersion, FORMAT_VERSION);
  assert.equal(p.category, 'cards');
  assert.deepEqual(p.tags, ['soft', 'rounded']);
  assert.equal(p.licence, 'Your own work');
  assert.deepEqual(p.variants, []);
  const a = lib.add({ name: 'Heading', kind: 'header', content: { styles: { 'font-size': '3rem' } } }, 'agent');
  assert.equal(a.category, 'typography');
  assert.equal(a.licence, 'Original, made for you by an agent');
  const u = lib.update(p.id, { category: 'buttons', tags: 'glass', licence: 'MIT', madeFrom: 'My pricing page' });
  assert.equal(u.category, 'buttons');
  assert.deepEqual(u.tags, ['glass']);
  assert.equal(u.licence, 'MIT');
  assert.equal(u.madeFrom, 'My pricing page');
  assert.equal(lib.update(p.id, { licence: '' }).licence, 'Your own work', 'an empty licence goes back to the default');
  assert.equal(lib.update(p.id, { category: null }).category, null);
  assert.throws(() => lib.update(p.id, { category: 'widgets' }), LibraryRefused);
  const key = ['sk', 'live', 'a1b2c3d4e5f6g7h8i9'].join('_');
  assert.throws(() => lib.update(p.id, { licence: key }), /holds a secret/);
  assert.throws(() => lib.add({ name: 'x', kind: 'colour', content: { value: '#000' }, licence: key }, 'owner'), /holds a secret/);
  assert.equal(lib.piece(p.id).licence, 'Your own work', 'a refused change writes nothing');
});

test('format 1 pieces are read with defaults and rewritten as format 2 only when they change; versions keep their hashes', () => {
  const lib = fresh();
  const p = lib.add({ name: 'Old heading', kind: 'header', content: { styles: { 'font-size': '2rem' } } }, 'owner');
  // Write it back as Studio 0.1 (format 1) would have saved it.
  const file = join(lib.dir, 'pieces', p.id, 'piece.json');
  const v1 = JSON.parse(readFileSync(file, 'utf8'));
  for (const k of ['category', 'tags', 'licence', 'variants']) delete v1[k];
  v1.formatVersion = 1;
  writeFileSync(file, JSON.stringify(v1, null, 2) + '\n');
  const read = lib.piece(p.id);
  assert.equal(read.category, 'typography');
  assert.deepEqual(read.tags, []);
  assert.equal(read.licence, 'Your own work');
  assert.deepEqual(read.variants, []);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).formatVersion, 1, 'reading does not rewrite the file');
  assert.equal(lib.version(p.id, 1).kind, 'header', 'the version hash still checks');
  lib.update(p.id, { favourite: true });
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(after.formatVersion, 2);
  assert.equal(after.category, 'typography');
  assert.equal(after.favourite, true);
  // A newer format is still refused, never overwritten.
  writeFileSync(file, JSON.stringify({ ...after, formatVersion: FORMAT_VERSION + 1 }));
  assert.throws(() => lib.piece(p.id), /newer Studio/);
});

test('variants: named, checked plain values for one version; duplicates and unsafe values refused; removable', () => {
  const lib = fresh();
  const p = lib.add({ name: 'Soft card', kind: 'component', content: { code: CARD }, category: 'cards' }, 'owner');
  const v = lib.addVariant(p.id, { name: 'Pillowy', version: 1, values: { '--radius': '24px', '--bg': '#fef3c7', '--easing': 'cubic-bezier(0.2, 0.8, 0.2, 1)' } });
  assert.equal(v.variants.length, 1);
  assert.match(v.variants[0].id, /^v-[0-9a-f]{8}$/);
  assert.deepEqual(v.variants[0].values, { '--radius': '24px', '--bg': '#fef3c7', '--easing': 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  assert.throws(() => lib.addVariant(p.id, { name: 'pillowy', version: 1, values: { '--radius': '2px' } }), /already a variant/);
  assert.throws(() => lib.addVariant(p.id, { name: 'X', version: 2, values: { '--radius': '2px' } }), /Unknown version/);
  assert.throws(() => lib.addVariant(p.id, { name: 'X', version: 1, values: {} }), /at least one value/);
  for (const [k, val] of [['radius', '2px'], ['--Radius', '2px'], ['--r', '2px; color: red'], ['--r', 'url(x)'], ['--r', 'var(--x)'], ['--r', '1px}'], ['--r', '/* x */']]) {
    assert.throws(() => lib.addVariant(p.id, { name: 'Y', version: 1, values: { [k]: val } }), LibraryRefused, `${k}: ${val}`);
  }
  assert.equal(parameterValue('--duration', '240ms'), '240ms');
  const key = ['sk', 'live', 'a1b2c3d4e5f6g7h8i9'].join('_');
  assert.throws(() => lib.addVariant(p.id, { name: key, version: 1, values: { '--r': '1px' } }), /holds a secret/);
  // A second version can have its own variant with the same name.
  lib.addVersion(p.id, { code: CARD.replace('Hello', 'Hi') }, 'owner');
  assert.equal(lib.addVariant(p.id, { name: 'Pillowy', version: 2, values: { '--radius': '28px' } }).variants.length, 2);
  const gone = lib.removeVariant(p.id, v.variants[0].id);
  assert.deepEqual(gone.variants.map((x) => x.version), [2]);
  assert.throws(() => lib.removeVariant(p.id, v.variants[0].id), /Unknown variant/);
  assert.throws(() => lib.removeVariant(p.id, '../x'), /Unknown variant/);
  assert.deepEqual(lib.history().slice(0, 2).map((e) => e.action), ['variant-remove', 'variant']);
  lib.update(p.id, { retired: true });
  assert.throws(() => lib.addVariant(p.id, { name: 'Z', version: 1, values: { '--r': '1px' } }), /removed/);
});

test('search: every word must match name, kind, category, tags, source or licence; filters for category and favourites', () => {
  const lib = fresh();
  const card = lib.add({ name: 'Soft card', kind: 'component', content: { code: CARD }, category: 'cards', tags: ['rounded'], madeFrom: 'My pricing page' }, 'owner');
  const btn = lib.add({ name: 'Glow button', kind: 'component', content: { code: CARD }, category: 'buttons', tags: ['glow', 'dark'], licence: 'MIT' }, 'owner');
  const blue = lib.add({ name: 'Brand blue', kind: 'colour', content: { value: '#0a4dff' } }, 'owner');
  lib.update(btn.id, { favourite: true });
  const all = lib.pieces();
  const names = (q: string, f = {}) => searchPieces(all, q, f).map((p) => p.name).sort();
  assert.deepEqual(names(''), ['Brand blue', 'Glow button', 'Soft card']);
  assert.deepEqual(names('soft'), ['Soft card']);
  assert.deepEqual(names('Cards and boxes'), ['Soft card'], 'by category label');
  assert.deepEqual(names('pricing'), ['Soft card'], 'by source');
  assert.deepEqual(names('mit'), ['Glow button'], 'by licence');
  assert.deepEqual(names('dark glow'), ['Glow button'], 'every word must match, in any order');
  assert.deepEqual(names('dark soft'), []);
  assert.deepEqual(names('colour'), ['Brand blue'], 'by kind');
  assert.deepEqual(names('', { category: 'buttons' }), ['Glow button']);
  assert.deepEqual(names('', { category: 'none' }), ['Brand blue']);
  assert.deepEqual(names('', { favourites: true }), ['Glow button']);
  assert.deepEqual(names('card', { favourites: true }), []);
  assert.ok(card && blue);
});
