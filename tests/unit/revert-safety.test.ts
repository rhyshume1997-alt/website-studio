// Revert must only undo Studio's change in its original place, and refuse when that place can't
// be established reliably.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { planEdit, EditRefused } from '../../src/core/styles.ts';
import { ChangeStore } from '../../src/core/changes.ts';
import { canonicalRoot } from '../../src/core/paths.ts';

const PAGE = 'src/pages/index.astro';
let root: string;
let files: ProjectFiles;
let store: ChangeStore;
const read = () => readFileSync(join(root, PAGE), 'utf8');
const write = (t: string) => writeFileSync(join(root, PAGE), t);
function id(tag: string, cls?: string) {
  const idx = indexAstro(read());
  const el = idx.elements.find((e) => e.tag === tag && (!cls || e.classes.includes(cls)))!;
  return makeId(PAGE, el.offset, idx.hash8);
}
async function studioPadding(value: string) {
  const [p] = store.propose('t', files, [planEdit(files, { kind: 'style', id: id('a', 'btn'), property: 'padding', value })]);
  return store.apply(p.id, 't', files);
}

beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-revert-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
  store = new ChangeStore(join(tmp, '..', `ws-revert-log-${randomUUID()}`, 'changes.jsonl'));
});

test('reviewer scenario: the edited rule is removed and an identical line remains elsewhere: revert refuses', async () => {
  const change = await studioPadding('1rem 2rem');
  // Outside edit: delete the whole .btn rule, and give .card the very same padding line.
  let t = read();
  t = t.replace(/\n  \.btn \{[^}]*\}\n/, '\n');
  t = t.replace('  .card {\n    background: #ffffff;\n    padding: 1rem;', '  .card {\n    background: #ffffff;\n    padding: 1rem 2rem;');
  write(t);
  assert.equal((t.match(/padding: 1rem 2rem;/g) ?? []).length, 1, 'exactly one identical line remains, in .card');
  assert.throws(() => store.proposeRevert('t', files, change.id), (e: unknown) => e instanceof EditRefused && /not in their original place/.test((e as Error).message));
  assert.equal(read(), t, 'nothing changed');
});

test('identical line elsewhere, original still present: reverts the original, leaves the copy', async () => {
  const change = await studioPadding('1rem 2rem');
  const t = read().replace('  .card {\n    background: #ffffff;\n    padding: 1rem;', '  .card {\n    background: #ffffff;\n    padding: 1rem 2rem;');
  write(t);
  const r = store.proposeRevert('t', files, change.id);
  await store.apply(r.id, 't', files);
  const after = read();
  assert.match(after, /\.btn \{\n    display: inline-block;\n    padding: 0\.75rem 1\.25rem;/);
  assert.match(after, /\.card \{\n    background: #ffffff;\n    padding: 1rem 2rem;/, 'the outside copy is untouched');
});

test('the same line duplicated inside the same parent: ambiguous, so revert refuses', async () => {
  const [p] = store.propose('t', files, [planEdit(files, { kind: 'text', id: id('h1'), text: 'Studio heading' })]);
  const change = await store.apply(p.id, 't', files);
  const t = read().replace('    <h1>Studio heading</h1>\n', '    <h1>Studio heading</h1>\n    <h1>Studio heading</h1>\n');
  write(t);
  assert.throws(() => store.proposeRevert('t', files, change.id), /ambiguous|not in their original place/);
  assert.equal(read(), t);
});

test('kept: unrelated changes right next to the edit do not block a correct revert', async () => {
  const before = read();
  const change = await studioPadding('1rem 2rem');
  // Outside edits on both neighbouring lines of the changed line, inside the same rule.
  const t = read().replace('    display: inline-block;', '    display: inline-flex;').replace('    background: var(--color-brand);', '    background: var(--color-brand); /* brand */');
  write(t);
  const r = store.proposeRevert('t', files, change.id);
  assert.equal(r.linesRemoved, 1);
  assert.equal(r.linesAdded, 1);
  await store.apply(r.id, 't', files);
  assert.equal(read(), before.replace('    display: inline-block;', '    display: inline-flex;').replace('    background: var(--color-brand);', '    background: var(--color-brand); /* brand */'));
});

test('the enclosing rule was renamed: revert refuses rather than assume it is the same rule', async () => {
  const change = await studioPadding('1rem 2rem');
  write(read().replace('  .btn {', '  .button {'));
  assert.throws(() => store.proposeRevert('t', files, change.id), /not in their original place/);
});
