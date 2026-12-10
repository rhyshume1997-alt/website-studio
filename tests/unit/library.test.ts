import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, LibraryRefused, cssColour, cssValue, checkContent } from '../../src/core/library.ts';

const fresh = () => new Library(mkdtempSync(join(tmpdir(), 'studio-library-')));
const BUTTON = 'export default function Glow({ label = "Book a call" }) { return <button className="glow">{label}</button>; }';

test('colours and plain values are checked; anything that could carry CSS or a script is refused', () => {
  for (const ok of ['#1a2b3c', '#fff', 'rgb(26 43 60)', 'rgba(0, 0, 0, 0.5)', 'oklch(70% 0.1 200)', 'hsl(200deg 50% 40%)', 'rebeccapurple']) assert.equal(cssColour(ok), ok);
  for (const bad of ['red; background:url(x)', 'expression(alert(1))', 'rgb(1,2,3);}', '#12', 'url(https://x)', '<b>', 'var(--x)']) assert.throws(() => cssColour(bad), LibraryRefused, bad);
  assert.equal(cssValue('font-family', '"Inter", system-ui, sans-serif'), '"Inter", system-ui, sans-serif');
  assert.equal(cssValue('font-size', 'clamp(2rem, 5vw, 4rem)'), 'clamp(2rem, 5vw, 4rem)');
  for (const bad of ['1rem; color:red', 'x /* y */', 'url(a)', '1rem}', 'a\\66', '@import "x"']) assert.throws(() => cssValue('font-size', bad), LibraryRefused, bad);
  assert.throws(() => cssValue('position', 'fixed'), /not a style the library keeps/);
});

test('content is checked for its kind, and secrets are refused', () => {
  assert.deepEqual(checkContent('colour', { value: '#000' }), { kind: 'colour', value: '#000' });
  assert.throws(() => checkContent('font', { styles: { 'font-size': '2rem' } }), /needs a font-family/);
  assert.equal(checkContent('header', { styles: { 'font-size': '3rem', 'font-weight': '800' } }).kind, 'header');
  assert.throws(() => checkContent('component', { code: '   ' }), /code is missing/);
  assert.throws(() => checkContent('component', { code: 'x'.repeat(100_001) }), /too long/);
  // Assembled at run time so the repository holds no secret-shaped text.
  const key = ['sk', 'live', 'a1b2c3d4e5f6g7h8i9'].join('_');
  assert.throws(() => checkContent('component', { code: `const k = "${key}";` }), /holds a secret/);
});

test('a piece keeps every version; saved versions cannot be changed and tampering is noticed', () => {
  const lib = fresh();
  const p = lib.add({ name: 'Brand blue', kind: 'colour', content: { value: '#0a4dff' }, madeFrom: 'My homepage header' }, 'owner');
  assert.equal(p.origin, 'original');
  assert.equal(p.versions.length, 1);
  const p2 = lib.addVersion(p.id, { value: '#0040e0' }, 'owner', 'a touch darker');
  assert.deepEqual(p2.versions.map((v) => v.n), [1, 2]);
  assert.deepEqual(lib.version(p.id, 1), { kind: 'colour', value: '#0a4dff' });
  assert.deepEqual(lib.version(p.id, 2), { kind: 'colour', value: '#0040e0' });
  // Version files are written once.
  const vfile = join(lib.dir, 'pieces', p.id, 'versions', '1.json');
  assert.throws(() => writeFileSync(vfile, '{}', { flag: 'wx' }));
  writeFileSync(vfile, JSON.stringify({ kind: 'colour', value: '#ff0000' }));
  assert.throws(() => lib.version(p.id, 1), /changed outside Studio/);
  assert.deepEqual(lib.version(p.id, 2), { kind: 'colour', value: '#0040e0' });
});

test('ids are checked so no path can leave the library folder', () => {
  const lib = fresh();
  for (const id of ['../x', 'p-..', 'p-0123456789ab/..', 'r-0123456789ab', '']) assert.throws(() => lib.piece(id), LibraryRefused, id);
  for (const id of ['../x', 'p-0123456789ab']) assert.throws(() => lib.request(id), LibraryRefused, id);
});

test('make me one like this: the owner asks, an agent answers with an original, asking again makes a new version', () => {
  const lib = fresh();
  const r = lib.ask({ kind: 'component', reference: 'https://example.com/pricing (the glowing button)', prompt: 'A glowing call-to-action button in my brand blue' });
  assert.equal(r.status, 'open');
  const text = lib.handoff(r.id);
  assert.match(text, /ORIGINAL component/);
  assert.match(text, /Do not copy code/);
  assert.match(text, new RegExp(r.id));

  const { piece, request } = lib.fulfil(r.id, { name: 'Glow button', content: { code: BUTTON } }, 'agent');
  assert.equal(request.status, 'done');
  assert.equal(piece.by, 'agent');
  assert.equal(piece.kind, 'component');
  assert.equal(piece.requestId, r.id);
  assert.equal(piece.madeFrom, r.reference);

  lib.reopen(r.id, 'Make the glow softer');
  assert.match(lib.request(r.id).prompt, /Then: Make the glow softer/);
  const again = lib.fulfil(r.id, { name: 'ignored', content: { code: BUTTON.replace('glow', 'glow soft') } }, 'agent');
  assert.equal(again.piece.id, piece.id);
  assert.equal(again.piece.versions.length, 2);

  lib.cancel(r.id);
  assert.throws(() => lib.fulfil(r.id, { name: 'x', content: { code: BUTTON } }, 'agent'), /cancelled/);
});

test('agents add versions only to pieces an agent made; removed pieces are hidden but kept', () => {
  const lib = fresh();
  const mine = lib.add({ name: 'Heading', kind: 'header', content: { styles: { 'font-size': '3rem' } } }, 'owner');
  assert.throws(() => lib.addVersion(mine.id, { styles: { 'font-size': '4rem' } }, 'agent'), /only add versions to pieces an agent made/);
  lib.update(mine.id, { favourite: true });
  assert.equal(lib.piece(mine.id).favourite, true);
  lib.update(mine.id, { retired: true });
  assert.equal(lib.pieces().length, 0);
  assert.equal(lib.pieces({ includeRetired: true }).length, 1);
  lib.update(mine.id, { retired: false });
  assert.equal(lib.pieces().length, 1);
});

test('the history log holds ids, kinds and version numbers, never content', () => {
  const lib = fresh();
  const r = lib.ask({ kind: 'component', reference: 'a pill-shaped button I saw', prompt: 'secret-sauce prompt words' });
  lib.fulfil(r.id, { name: 'Pill', content: { code: BUTTON } }, 'agent');
  lib.add({ name: 'Ink', kind: 'colour', content: { value: '#111111' } }, 'owner');
  const raw = readFileSync(join(lib.dir, 'log.jsonl'), 'utf8');
  for (const s of ['Book a call', 'pill-shaped', 'secret-sauce', '#111111', 'Pill', 'Ink']) assert.ok(!raw.includes(s), s);
  assert.deepEqual(lib.history().map((e) => e.action), ['add', 'fulfil', 'add', 'ask']);
  // No temporary files are left behind by the safe writes.
  assert.ok(!readdirSync(join(lib.dir, 'requests')).some((f) => f.endsWith('.tmp')));
});

test('pieces saved by a newer Studio are refused, not overwritten', () => {
  const lib = fresh();
  const p = lib.add({ name: 'Ink', kind: 'colour', content: { value: '#111' } }, 'owner');
  const f = join(lib.dir, 'pieces', p.id, 'piece.json');
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), formatVersion: 99 }));
  assert.throws(() => lib.update(p.id, { favourite: true }), /newer Studio/);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).formatVersion, 99);
  rmSync(lib.dir, { recursive: true, force: true });
});
