// Stage 3a (D-036): Studio pieces (HTML, scoped CSS and declared parameters) and the starter set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PieceRefused, PARAM_GROUPS, PREVIEW_CSP, checkParamValue, checkPieceCss, checkPieceHtml, checkStudioPiece, previewDocument, previewMarkup, resolveValues, pieceLook, LOOK_PROPERTIES, type Param } from '../../src/core/studio-piece.ts';
import { STARTER_PIECES } from '../../src/core/starter-pieces.ts';
import { Library, LibraryRefused, CATEGORIES } from '../../src/core/library.ts';

const fresh = () => new Library(mkdtempSync(join(tmpdir(), 'studio-library-3a-')));
const P = (o: Partial<Param> & { name: string }): Param => ({ label: 'X', type: 'length', group: 'radius', default: '4px', min: 0, max: 40, ...o });
const piece = (params: Param[], css = '.x { border-radius: var(--r); }', html = '<div class="x">Hi</div>') => ({ html, css, params });

test('starter pieces: each is valid, original, in a real category, and every control is used by the CSS', () => {
  assert.ok(STARTER_PIECES.length >= 4);
  const names = new Set<string>();
  for (const s of STARTER_PIECES) {
    assert.ok(!names.has(s.name), `duplicate name ${s.name}`); names.add(s.name);
    assert.ok(CATEGORIES.some((c) => c.id === s.category), s.name);
    const c = checkStudioPiece({ html: s.html, css: s.css, params: s.params, ...(s.shader ? { shader: s.shader } : {}) });
    assert.equal(c.params.length, s.params.length, s.name);
    // Shader pieces' parameters may be read by the shader instead (tests/unit/shader-piece.test.ts).
    if (!s.shader) for (const p of c.params) assert.match(s.css, new RegExp(`var\\(\\s*${p.name}\\s*[,)]`), `${s.name}: ${p.name} is used`);
    // Respect reduced motion whenever something moves.
    // Shader pieces' motion is drawn by Studio's runner, which shows one still frame under reduced motion.
    if (!s.shader && s.params.some((p) => p.group === 'motion' || p.group === 'animation')) assert.match(s.css, /prefers-reduced-motion/, s.name);
    assert.doesNotMatch(s.html + s.css, /https?:|@import|<script/i, s.name);
  }
  // At least the groups the plan names have a control somewhere in the starters.
  const used = new Set(STARTER_PIECES.flatMap((s) => s.params.map((p) => p.group)));
  for (const g of ['radius', 'spacing', 'size', 'colour', 'border', 'shadow', 'typography', 'states', 'motion', 'animation']) assert.ok(used.has(g as Param['group']), `group ${g}`);
  assert.equal(PARAM_GROUPS.length, 12);
});

test('a declared parameter the CSS never uses is refused: no decorative controls', () => {
  assert.throws(() => checkStudioPiece(piece([P({ name: '--r' }), P({ name: '--unused', label: 'Unused' })])), /--unused is declared but the CSS never uses/);
  assert.doesNotThrow(() => checkStudioPiece(piece([P({ name: '--r' })])));
  // A fallback form counts as used.
  assert.doesNotThrow(() => checkStudioPiece(piece([P({ name: '--r' })], '.x { border-radius: var(--r, 4px); }')));
  // A prefix of another name does not count.
  assert.throws(() => checkStudioPiece(piece([P({ name: '--r' })], '.x { border-radius: var(--radius); }')), PieceRefused);
});

test('parameters: names, types, groups, ranges and duplicates are checked', () => {
  for (const bad of [
    [P({ name: 'r' })], [P({ name: '--R' })], [P({ name: '--r', type: 'colourz' as Param['type'] })], [P({ name: '--r', group: 'misc' as Param['group'] })],
    [P({ name: '--r', min: undefined })], [P({ name: '--r', min: 10, max: 10 })], [P({ name: '--r', default: '99px' })], [P({ name: '--r', label: '<b>' })],
    [P({ name: '--r' }), P({ name: '--r' })], [P({ name: '--r', type: 'select', options: ['only'], default: 'only' })],
  ]) assert.throws(() => checkStudioPiece(piece(bad)), PieceRefused, JSON.stringify(bad));
  assert.throws(() => checkStudioPiece(piece(Array.from({ length: 41 }, (_, i) => P({ name: `--r${i}` })))), /At most 40/);
});

test('values: each type accepts plain values and refuses everything else', () => {
  const ok: [Param, string][] = [
    [P({ name: '--a' }), '12px'], [P({ name: '--a' }), '1.5rem'], [P({ name: '--a', min: -10, max: 10 }), '-2px'],
    [P({ name: '--c', type: 'colour', group: 'colour' }), '#1a2b3c'], [P({ name: '--c', type: 'colour', group: 'colour' }), 'rgb(0 0 0 / 0.2)'], [P({ name: '--c', type: 'colour', group: 'colour' }), 'oklch(70% 0.1 200deg)'],
    [P({ name: '--n', type: 'number', group: 'opacity', min: 0, max: 1 }), '0.5'],
    [P({ name: '--t', type: 'time', group: 'motion', min: 0, max: 1000 }), '200ms'], [P({ name: '--t', type: 'time', group: 'motion', min: 0, max: 1000 }), '0.3s'],
    [P({ name: '--e', type: 'easing', group: 'motion' }), 'ease-out'], [P({ name: '--e', type: 'easing', group: 'motion' }), 'cubic-bezier(0.34, 1.56, 0.64, 1)'],
    [P({ name: '--s', type: 'select', group: 'typography', options: ['none', 'uppercase'] }), 'uppercase'],
    [P({ name: '--h', type: 'shadow', group: 'shadow' }), '0 4px 12px rgb(0 0 0 / 0.2)'], [P({ name: '--h', type: 'shadow', group: 'shadow' }), 'none'], [P({ name: '--h', type: 'shadow', group: 'shadow' }), 'inset 0 0 0 2px #fff, 0 1px 2px #000'],
  ];
  for (const [p, v] of ok) assert.equal(checkParamValue(p, ` ${v} `), v, `${p.type} ${v}`);
  const bad: [Param, unknown][] = [
    [P({ name: '--a' }), '12'], [P({ name: '--a' }), '41px'], [P({ name: '--a' }), '4px; color: red'], [P({ name: '--a' }), 'calc(1px + 2px)'], [P({ name: '--a' }), 4],
    [P({ name: '--c', type: 'colour', group: 'colour' }), 'url(https://example.test/x.png)'], [P({ name: '--c', type: 'colour', group: 'colour' }), 'var(--x)'], [P({ name: '--c', type: 'colour', group: 'colour' }), 'red}body{x'],
    [P({ name: '--n', type: 'number', group: 'opacity', min: 0, max: 1 }), '2'],
    [P({ name: '--t', type: 'time', group: 'motion', min: 0, max: 1000 }), '2s'], [P({ name: '--t', type: 'time', group: 'motion', min: 0, max: 1000 }), '-1ms'],
    [P({ name: '--e', type: 'easing', group: 'motion' }), 'cubic-bezier(2, 0, 0, 1)'], [P({ name: '--e', type: 'easing', group: 'motion' }), 'steps(4)'],
    [P({ name: '--s', type: 'select', group: 'typography', options: ['none', 'uppercase'] }), 'lowercase'],
    [P({ name: '--h', type: 'shadow', group: 'shadow' }), '0 4px'], [P({ name: '--h', type: 'shadow', group: 'shadow' }), '0 0 0 1px red, 0 0 0 1px red, 0 0 0 1px red, 0 0 0 1px red'],
    [P({ name: '--a' }), '</style><script>x</script>'], [P({ name: '--a' }), '1px /* x */'],
  ];
  for (const [p, v] of bad) assert.throws(() => checkParamValue(p, v), PieceRefused, `${p.type} ${String(v)}`);
});

test('markup and CSS: nothing that runs, loads or escapes the style block', () => {
  for (const html of [
    '<script>alert(1)</script>', '<iframe src="#x"></iframe>', '<div onclick="x()">', '<div style="color:red">', '<a href="https://example.test">x</a>',
    '<a href="//example.test">x</a>', '<img src="x.png">', '<a href=https://example.test>x</a>', '<a href="javascript:x()">x</a>', '<form action="/x">', '<style>x{}</style>',
    '<link rel="stylesheet" href="#x">', '<meta http-equiv="refresh" content="0">', '<base href="#x">', '<object data="x"></object>', '<template>x</template>', '',
  ]) assert.throws(() => checkPieceHtml(html), PieceRefused, html);
  for (const html of ['<a class="x" href="#book">Book</a>', "<a href='#top'>Top</a>", '<img alt="" src="data:image/png;base64,iVBORw0KGgo=">', '<button type="button" class="b">Go</button>']) assert.equal(checkPieceHtml(html), html);
  for (const css of ['@import "x.css";', '.x { background: url(https://example.test/a.png) }', '.x { background: url(x.png) }', '@font-face { font-family: x; src: local(x) }', '.x { content: "\\3c" }', '.x{}</style><script>', '.x { width: expression(1) }', '']) assert.throws(() => checkPieceCss(css), PieceRefused, css);
  assert.ok(checkPieceCss('.x { background: url("data:image/png;base64,iVBORw0KGgo=") }'));
});

test('preview page: CSP first, script-free, values checked again, unknown parameters refused', () => {
  const s = STARTER_PIECES[0];
  const c = checkStudioPiece({ html: s.html, css: s.css, params: s.params });
  const doc = previewDocument(c, { '--radius': '30px' });
  assert.ok(doc.indexOf(`content="${PREVIEW_CSP}"`) > 0 && doc.indexOf(`content="${PREVIEW_CSP}"`) < doc.indexOf(s.css), 'CSP before the piece');
  assert.match(PREVIEW_CSP, /default-src 'none'/);
  assert.doesNotMatch(PREVIEW_CSP, /script-src/);
  assert.match(doc, /--radius: 30px;/);
  assert.doesNotMatch(doc, /\shref=/, 'links in a preview cannot navigate it');
  assert.match(doc, /<a class="ws-soft-card__link" tabindex="0">Book a place<\/a>/);
  assert.equal(previewMarkup(`<a href='#x' class="b">x</a><a class="c" href=#y>y</a><abbr href="#z">z</abbr>`), `<a tabindex="0" class="b">x</a><a class="c" tabindex="0">y</a><abbr href="#z">z</abbr>`);
  assert.match(STARTER_PIECES[0].html, /href="#book"/, 'the saved piece keeps its link');
  for (const p of c.params) if (p.name !== '--radius') assert.match(doc, new RegExp(`${p.name}: ${p.default.replace(/[()./]/g, '\\$&')};`));
  assert.doesNotMatch(doc, /<script/i);
  assert.throws(() => previewDocument(c, { '--radius': '30px; } body { display:none' }), PieceRefused);
  assert.throws(() => previewDocument(c, { '--nope': '1px' }), /not one of this piece's parameters/);
  assert.deepEqual(Object.keys(resolveValues(c)), c.params.map((p) => p.name));
});

test('library: Studio pieces are a kind; starters add once, as originals; variants only set declared, valid values', () => {
  const lib = fresh();
  const added = lib.addStarters();
  assert.deepEqual(added.map((p) => p.name), STARTER_PIECES.map((s) => s.name));
  for (const p of added) {
    assert.equal(p.kind, 'piece');
    assert.equal(p.by, 'owner');
    assert.equal(p.licence, 'Studio original (written for Website Studio)');
    assert.equal(p.madeFrom, 'Website Studio starter piece');
  }
  assert.deepEqual(lib.addStarters(), [], 'pressing it twice adds nothing');
  // A starter the owner removed stays removed.
  lib.update(added[0].id, { retired: true });
  assert.deepEqual(lib.addStarters(), []);

  const card = added[1];
  const v = lib.addVariant(card.id, { name: 'Round', version: 1, values: { '--radius': '999px' } });
  assert.equal(v.variants[0].values['--radius'], '999px');
  for (const values of [{ '--nope': '1px' }, { '--radius': 'red' }, { '--radius': '2000px' }, { '--bg': 'url(x)' }]) {
    assert.throws(() => lib.addVariant(card.id, { name: `Bad ${JSON.stringify(values)}`, version: 1, values }), LibraryRefused, JSON.stringify(values));
  }
  // Refused pieces never reach the files.
  assert.throws(() => lib.add({ name: 'Bad', kind: 'piece', content: { html: '<script>x</script>', css: '.x{}', params: [] } }, 'owner'), LibraryRefused);
  assert.throws(() => lib.add({ name: 'Decor', kind: 'piece', content: piece([P({ name: '--r' }), P({ name: '--gone', label: 'Gone' })]) } as never, 'owner'), /never uses var\(--gone\)/);
  assert.deepEqual(lib.pieces({ includeRetired: true }).map((p) => p.name).filter((n) => n === 'Bad' || n === 'Decor'), [], 'nothing refused was saved');
});

test('an untouched starter is brought up to date once; a variant keeps the owner\'s copy', () => {
  const lib = fresh();
  const s = STARTER_PIECES[0];
  const stale = lib.add({
    name: s.name, kind: 'piece', category: s.category, tags: ['studio'],
    licence: 'Studio original (written for Website Studio)', madeFrom: 'Website Studio starter piece',
    content: { html: s.html.replace('Morning', 'Old'), css: s.css, params: s.params, ...(s.shader ? { shader: s.shader } : {}) },
  }, 'owner');
  const added = lib.addStarters();
  assert.equal(added.length, STARTER_PIECES.length - 1);
  assert.equal(lib.piece(stale.id).versions.length, 2);
  assert.match((lib.version(stale.id, 2) as { html: string }).html, /Morning/);
  lib.addStarters();
  assert.equal(lib.piece(stale.id).versions.length, 2, 'a second press adds no version');
  lib.addVariant(stale.id, { name: 'Mine', version: 2, values: { '--radius': '20px' } });
  lib.addVersion(stale.id, { html: s.html.replace('Morning', 'Old'), css: s.css, params: s.params, ...(s.shader ? { shader: s.shader } : {}) }, 'owner', 'owner edit');
  const n = lib.piece(stale.id).versions.length;
  lib.addStarters();
  assert.equal(lib.piece(stale.id).versions.length, n, 'a variant stops the starter from replacing the piece');
  assert.match((lib.version(stale.id, n) as { html: string }).html, /Old/);
});

test('use its look (D-037): the outer element\'s styles with values filled in, only what the inspector edits; the rest listed', () => {
  const card = STARTER_PIECES.find((p) => p.name === 'Soft card')!;
  const look = pieceLook(card, { '--radius': '30px', '--bg': '#fde68a' });
  assert.deepEqual(look.styles, { padding: '24px', 'background-color': '#fde68a', color: '#1f2937', 'border-radius': '30px', 'font-size': '16px', 'box-shadow': '0 2px 8px rgb(0 0 0 / 0.08)' });
  for (const n of ['border', 'transition', 'width', 'hover and press effects', 'styles of the inner parts']) assert.ok(look.notApplied.includes(n), n);
  assert.ok(!look.notApplied.includes('box-shadow'));
  for (const p of Object.keys(look.styles)) assert.ok((LOOK_PROPERTIES as readonly string[]).includes(p));
  // Values are checked as everywhere else; unknown parameters are refused.
  assert.throws(() => pieceLook(card, { '--radius': '1px; color: red' }), PieceRefused);
  assert.throws(() => pieceLook(card, { '--nope': '1px' }), PieceRefused);
  // @media blocks are left out; a background keyword is not turned into a colour.
  const odd = checkStudioPiece({ kind: 'piece', html: '<div class="x">Hi</div>', css: '.x { background: none; color: var(--c); }\n@media (min-width: 600px) { .x { padding: 9px; } }', params: [{ name: '--c', label: 'Text', type: 'colour', group: 'colour', default: '#111111' }] });
  assert.deepEqual(pieceLook(odd), { styles: { color: '#111111' }, notApplied: ['background'] });
  // Every starter gives at least one style to use.
  for (const p of STARTER_PIECES) assert.ok(Object.keys(pieceLook(p).styles).length > 0, `${p.name}: something to use`);
});
