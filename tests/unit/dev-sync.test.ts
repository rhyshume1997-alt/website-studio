// D-028: saving and checking are separate. The recovery step that refreshes the dev server's cache
// is the settle step (tests/unit/settle.test.ts covers its nonce, path and invalidation checks, and
// tests/e2e/verify.test.ts covers recovery end to end). This file covers the three outcomes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ChangeStore } from '../../src/core/changes.ts';
import { ProjectFiles } from '../../src/core/project.ts';
import { planEdit } from '../../src/core/styles.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';

function project() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-sync-')));
  mkdirSync(join(root, 'src/pages'), { recursive: true });
  writeFileSync(join(root, 'src/pages/index.astro'), '<h1 class="t">Hi</h1>\n<style>\n  .t {\n    color: red;\n  }\n</style>\n');
  return root;
}

test('verification outcomes: verified, mismatch and not-ready are recorded distinctly and must agree with ok', async () => {
  const root = project();
  const files = new ProjectFiles(root);
  const store = new ChangeStore(join(root, '..', `log-${randomUUID()}`, 'changes.jsonl'));
  const idx = indexAstro(readFileSync(join(root, 'src/pages/index.astro'), 'utf8'));
  const el = idx.elements.find((e) => e.tag === 'h1')!;
  const op = planEdit(files, { kind: 'style', id: makeId('src/pages/index.astro', el.offset, idx.hash8), property: 'color', value: 'blue', media: null });
  const [p] = store.propose('t', files, [op]);
  const c = await store.apply(p.id, 't', files);
  assert.equal(store.recordVerification('t', c.id, false, 'preview never updated', 'not-ready').outcome, 'not-ready');
  assert.equal(store.history('t').find((x) => x.id === c.id)!.verification!.outcome, 'not-ready');
  assert.throws(() => store.recordVerification('t', c.id, true, 'x', 'mismatch'), /disagree/);
  assert.throws(() => store.recordVerification('t', c.id, false, 'x', 'verified'), /disagree/);
  assert.throws(() => store.recordVerification('t', c.id, false, 'x', 'bogus' as never), /Unknown verification outcome/);
  assert.equal(store.recordVerification('t', c.id, false, 'red shown', 'mismatch').outcome, 'mismatch');
  assert.equal(store.recordVerification('t', c.id, true, 'ok').outcome, undefined, 'older callers still work');
});
