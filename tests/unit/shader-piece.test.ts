// Stage 3c (D-039): shader pieces. A piece supplies only a GLSL fragment shader body; Studio's fixed
// WebGL2 runner is the only JavaScript, in previews (served with a nonce CSP) and in projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library, LibraryRefused } from '../../src/core/library.ts';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { canonicalRoot } from '../../src/core/paths.ts';
import { pieceComponentSource, planPieceInsert } from '../../src/core/piece-insert.ts';
import { STARTER_PIECES } from '../../src/core/starter-pieces.ts';
import { STARTER_SHADERS } from '../../src/core/starter-shaders.ts';
import { PieceRefused, checkStudioPiece, scriptPreviewCsp, scriptPreviewDocument, shaderUniforms, type Param } from '../../src/core/studio-piece.ts';
import { shaderScript, uniformName } from '../../src/core/shader-runtime.ts';

const P = (o: Partial<Param> & { name: string }): Param => ({ label: o.name.slice(2), type: 'number', group: 'shader', default: '1', min: 0, max: 2, step: 0.1, ...o });
const piece = (params: Param[], fragment = 'void main() { fragColor = vec4(u_a, 0.0, 0.0, 1.0); }', html = '<div class="x"><canvas class="x__c"></canvas></div>') =>
  ({ html, css: '.x { padding: 1px; }', params, shader: { fragment } });
const NONCE = 'abcdefabcdefabcdef12';

test('the three shader starters pass the piece checks, and every parameter is used by the CSS or the shader', () => {
  assert.equal(STARTER_SHADERS.length, 3);
  assert.deepEqual(STARTER_SHADERS.map((s) => s.category), ['shaders', 'shaders', 'shaders']);
  for (const s of STARTER_SHADERS) {
    assert.ok(STARTER_PIECES.includes(s), `${s.name} is in the starters`);
    const c = checkStudioPiece(s);
    assert.ok(c.shader, s.name);
    const uniforms = shaderUniforms(c).map((u) => u.param);
    for (const p of c.params) assert.ok(uniforms.includes(p.name) || c.css.includes(`var(${p.name})`), `${s.name} ${p.name} is used`);
    // Each shader reads at least three of its parameters, and has a CSS fallback background.
    assert.ok(uniforms.length >= 3, `${s.name}: ${uniforms.length} uniforms`);
    assert.match(c.css, /background:/, `${s.name} has a fallback background`);
  }
});

test('uniform names and kinds', () => {
  assert.equal(uniformName('--wave-speed'), 'u_wave_speed');
  const c = checkStudioPiece(piece([P({ name: '--a' }), P({ name: '--tint', type: 'colour', default: '#ff0000' }), P({ name: '--pulse', type: 'time', default: '500ms', min: 100, max: 900, step: 100 })],
    'void main() { fragColor = vec4(u_tint * u_a, u_pulse); }'));
  assert.deepEqual(shaderUniforms(c), [
    { param: '--a', uniform: 'u_a', kind: 'float' },
    { param: '--tint', uniform: 'u_tint', kind: 'colour' },
    { param: '--pulse', uniform: 'u_pulse', kind: 'seconds' },
  ]);
});

test('shader checks refuse what the runner cannot safely take', () => {
  const ok = [P({ name: '--a' })];
  assert.throws(() => checkStudioPiece(piece(ok, '')), /The shader is missing/);
  assert.throws(() => checkStudioPiece(piece(ok, 'void main() {}'.padEnd(8001, ' '))), /too long/);
  assert.throws(() => checkStudioPiece(piece(ok, '#extension GL_X : enable\nvoid main() { u_a; }')), /may not hold # lines/);
  assert.throws(() => checkStudioPiece(piece(ok, 'void main() { float é = u_a; }')), /plain ASCII/);
  assert.throws(() => checkStudioPiece(piece(ok, 'void other() { u_a; }')), /void main\(\)/);
  assert.throws(() => checkStudioPiece(piece(ok, undefined, '<div class="x"></div>')), /needs a <canvas>/);
  // A parameter neither the CSS nor the shader reads is refused: no decorative controls.
  assert.throws(() => checkStudioPiece(piece([P({ name: '--a' }), P({ name: '--b' })])), /--b is declared but the CSS never uses var\(--b\) and the shader never reads u_b/);
  // The shader can read numbers, colours, lengths and times only.
  assert.throws(() => checkStudioPiece(piece([P({ name: '--a', type: 'select', default: 'x', options: ['x', 'y'] })])), /a shader can read numbers, colours, lengths and times, not select/);
  // u_ab does not count as reading u_a.
  assert.throws(() => checkStudioPiece(piece([P({ name: '--a' })], 'void main() { float u_ab = 1.0; }')), /--a is declared/);
});

test('the preview page: no meta CSP, one nonce script with the runner, data kept as data', () => {
  const c = checkStudioPiece(piece([P({ name: '--a' })], 'void main() { /* </script> */ fragColor = vec4(u_a); }'));
  const doc = scriptPreviewDocument(c, {}, NONCE);
  assert.doesNotMatch(doc, /http-equiv="Content-Security-Policy"/);
  assert.equal(doc.match(/<script\b/g)?.length, 1);
  assert.match(doc, new RegExp(`<script nonce="${NONCE}">\\(function \\(rootSelector`));
  assert.equal(doc.match(/<\/script>/g)?.length, 1, 'the fragment cannot end the script early');
  assert.match(doc, /wsShaderStill/, 'the preview hook is there for checks');
  assert.throws(() => scriptPreviewDocument(c, {}, 'short'), PieceRefused);
  assert.throws(() => scriptPreviewDocument(c, {}, 'x"><script>'.padEnd(20, 'a')), PieceRefused);
  assert.throws(() => scriptPreviewDocument(checkStudioPiece({ html: '<div class="x"></div>', css: '.x { padding: var(--a); }', params: [P({ name: '--a', type: 'length', default: '1px', max: 9 })] }), {}, NONCE), /no shader/);
  assert.equal(scriptPreviewCsp(NONCE), `default-src 'none'; script-src 'nonce-${NONCE}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts`);
  // The script for projects has no preview hook.
  assert.doesNotMatch(shaderScript('x', 'void main() {}', []), /wsShaderStill/);
});

test('agents cannot save shader pieces; the owner can; agents can still save static pieces', () => {
  const lib = new Library(mkdtempSync(join(tmpdir(), 'studio-shader-lib-')));
  const shader = piece([P({ name: '--a' })]);
  assert.throws(() => lib.add({ name: 'S', kind: 'piece', content: shader }, 'agent'), (e: Error) => e instanceof LibraryRefused && /Agents cannot save shader pieces/.test(e.message));
  const stat = { html: '<div class="x"></div>', css: '.x { padding: var(--a); }', params: [P({ name: '--a', type: 'length', default: '1px', max: 9 })] };
  const mine = lib.add({ name: 'Agent static', kind: 'piece', content: stat }, 'agent');
  assert.throws(() => lib.addVersion(mine.id, shader, 'agent'), /Agents cannot save shader pieces/);
  const owned = lib.add({ name: 'Owner shader', kind: 'piece', content: shader }, 'owner');
  assert.equal(owned.by, 'owner');
  // Requests fulfilled by an agent go through the same check.
  const r = lib.ask({ kind: 'piece', reference: 'a moving background', prompt: 'Make one like this' });
  assert.throws(() => lib.fulfil(r.id, { name: 'Fulfilled', content: shader }, 'agent'), /Agents cannot save shader pieces/);
});

test('a shader piece added to a page: one inline runner script, flagged in the review, parses as Astro', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-3c-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'site', private: true }) + '\n');
  const files = new ProjectFiles(canonicalRoot(tmp));
  const s = STARTER_SHADERS[1];
  const content = checkStudioPiece(s);
  const src = pieceComponentSource({ name: s.name, version: 1, variant: null, licence: 'Studio original', content, values: { '--speed': '2' }, date: '2026-12-11' });
  assert.equal(src.match(/<script\b/g)?.length, 1);
  assert.match(src, /<script is:inline>\n\(function \(rootSelector/);
  assert.match(src, /"\.ws-waves"/, 'the runner is pointed at this piece only');
  assert.match(src, /--speed: 2;/);
  assert.doesNotMatch(src, /wsShaderStill|data-ws|website-studio/i, 'no Studio preview hook or attributes in the project');
  indexAstro(src);
  const page = 'src/pages/index.astro';
  const idx = indexAstro(files.read(page).content);
  const h1 = idx.elements.find((e) => e.tag === 'h1')!;
  const plan = planPieceInsert(files, { name: s.name, version: 1, variant: null, licence: 'Studio original', content, values: {}, targetId: makeId(page, h1.offset, idx.hash8), position: 'after', date: '2026-12-11' });
  assert.equal(plan.findings.length, 1);
  assert.equal(plan.findings[0].severity, 'warn');
  assert.match(plan.findings[0].detail, /runs a small script in visitors' browsers/);
  assert.equal(plan.findings[0].line, src.split('\n').indexOf('<script is:inline>') + 1);
  assert.deepEqual(plan.packages, []);
  assert.equal(plan.hydration.directive, null);
  assert.match(plan.files[0].role, /WebGL2 shader runner/);
  // A static piece still gets no script and no findings.
  const soft = STARTER_PIECES.find((x) => x.name === 'Soft card')!;
  const staticSrc = pieceComponentSource({ name: soft.name, version: 1, variant: null, licence: 'Studio original', content: checkStudioPiece(soft), values: {}, date: '2026-12-11' });
  assert.doesNotMatch(staticSrc, /<script/);
});
