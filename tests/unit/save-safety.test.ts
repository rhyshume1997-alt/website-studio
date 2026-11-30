// Deterministic tests for saving: simultaneous Studio saves, outside changes during a save,
// Windows-style file locks, and interruption between replacing the file and logging it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { planEdit } from '../../src/core/styles.ts';
import { ChangeStore, StaleWrite, FileLocked, HistoryIncomplete } from '../../src/core/changes.ts';
import { canonicalRoot } from '../../src/core/paths.ts';

const PAGE = 'src/pages/index.astro';
let root: string;
let files: ProjectFiles;
let logPath: string;
let store: ChangeStore;

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const read = () => readFileSync(join(root, PAGE), 'utf8');
const tempFiles = () => readdirSync(join(root, 'src/pages')).filter((f) => f.includes('.ws-'));
function id(tag: string, cls?: string) {
  const idx = indexAstro(read());
  const el = idx.elements.find((e) => e.tag === tag && (!cls || e.classes.includes(cls)))!;
  return makeId(PAGE, el.offset, idx.hash8);
}
const textEdit = (text: string) => planEdit(files, { kind: 'text', id: id('h1'), text });
const eperm = () => Object.assign(new Error('EPERM: operation not permitted (simulated Windows lock)'), { code: 'EPERM' });

beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-save-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
  logPath = join(tmp, '..', `ws-save-log-${randomUUID()}`, 'changes.jsonl');
  store = new ChangeStore(logPath);
});

test('two simultaneous Studio saves to the same file: exactly one wins, the other is refused, nothing is mixed', async () => {
  const [a] = store.propose('t', files, [textEdit('Version A')]);
  const [b] = store.propose('t', files, [planEdit(files, { kind: 'style', id: id('a', 'btn'), property: 'padding', value: '9px' })]);
  const results = await Promise.allSettled([store.apply(a.id, 't', files), store.apply(b.id, 't', files)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  assert.ok(rejected.reason instanceof StaleWrite, String(rejected.reason));
  const content = read();
  assert.ok(content.includes('Version A'));
  assert.ok(!content.includes('padding: 9px'), 'the second save did not land on top of the first');
  assert.equal(store.history('t', files).filter((e) => e.status === 'saved').length, 1);
});

test('saves to different files at the same time both succeed', async () => {
  const [a] = store.propose('t', files, [textEdit('Parallel A')]);
  const [b] = store.propose('t', files, [planEdit(files, { kind: 'token', file: 'src/styles/tokens.css', name: '--space-3', value: '1rem' })]);
  const results = await Promise.all([store.apply(a.id, 't', files), store.apply(b.id, 't', files)]);
  assert.deepEqual(results.map((r) => r.status), ['saved', 'saved']);
});

test('an outside edit during the save (after Studio checked, before replacing) is detected; nothing is written', async () => {
  const [p] = store.propose('t', files, [textEdit('Studio version')]);
  const outside = read().replace('Book a visit', 'Book a visit (outside edit)');
  await assert.rejects(store.apply(p.id, 't', files, { beforeAttempt: (n) => { if (n === 0) writeFileSync(join(root, PAGE), outside); } }), StaleWrite);
  assert.equal(read(), outside, 'outside edit intact, Studio content absent');
  assert.deepEqual(tempFiles(), [], 'no temp file left behind');
  const h = store.history('t', files);
  assert.equal(h.length, 1);
  assert.equal(h[0].status, 'not-saved');
});

test('Windows-style lock: the hash is checked again before every retry, so an edit made while locked is kept', async () => {
  const [p] = store.propose('t', files, [textEdit('Studio version')]);
  const outside = read().replace('Book a visit', 'Edited while the file was locked');
  let renames = 0;
  await assert.rejects(store.apply(p.id, 't', files, {
    rename: async () => { renames++; throw eperm(); },
    beforeAttempt: (n) => { if (n === 2) writeFileSync(join(root, PAGE), outside); },
  }), StaleWrite);
  assert.equal(renames, 2, 'two locked attempts, then the recheck caught the change before a third');
  assert.equal(read(), outside);
  assert.deepEqual(tempFiles(), []);
});

test('a lock that never clears: refused after retries, original intact, reported as not saved', async () => {
  const before = read();
  const [p] = store.propose('t', files, [textEdit('Never lands')]);
  await assert.rejects(store.apply(p.id, 't', files, { rename: async () => { throw eperm(); } }), FileLocked);
  assert.equal(read(), before);
  assert.deepEqual(tempFiles(), []);
  assert.equal(store.history('t', files)[0].status, 'not-saved');
});

test('a lock that clears on the next try: saved', async () => {
  const [p] = store.propose('t', files, [textEdit('Lands on retry')]);
  let n = 0;
  const { rename } = await import('node:fs/promises');
  const entry = await store.apply(p.id, 't', files, { rename: async (a, b) => { if (n++ === 0) throw eperm(); await rename(a, b); } });
  assert.equal(entry.status, 'saved');
  assert.ok(read().includes('Lands on retry'));
});

test('interrupted after replacing the file but before logging it: reported, then recovered as saved and revertable', async () => {
  const before = read();
  const [p] = store.propose('t', files, [textEdit('Saved then interrupted')]);
  await assert.rejects(store.apply(p.id, 't', files, { beforeCommit: () => { throw new Error('simulated crash'); } }), HistoryIncomplete);
  assert.ok(read().includes('Saved then interrupted'), 'the file was replaced');
  // A fresh store is what Studio sees after a restart.
  const restarted = new ChangeStore(logPath);
  const h = restarted.history('t', files);
  assert.equal(h.length, 1);
  assert.equal(h[0].status, 'saved-recovered');
  assert.match(h[0].statusDetail, /confirmed from the file contents/);
  // Recovery is recorded once, not on every read.
  const lines = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).length;
  restarted.history('t', files);
  assert.equal(readFileSync(logPath, 'utf8').split('\n').filter(Boolean).length, lines);
  // And the recovered change can be reverted exactly.
  const r = restarted.proposeRevert('t', files, h[0].id);
  await restarted.apply(r.id, 't', files);
  assert.equal(read(), before);
});

test('interrupted before replacing the file: recovered as not saved, and cannot be reverted', () => {
  const content = read();
  appendFileSync(logPath, JSON.stringify({ record: 'change', id: 'c1', projectId: 't', time: new Date().toISOString(), kind: 'edit', file: PAGE, baseHash: sha(content), resultHash: sha('something else'), summaries: ['x'], hunks: [], revertOf: null, proposalId: 'p1' }) + '\n');
  appendFileSync(logPath, '{"record":"commit","id":"c'); // torn line from a crash mid-write
  const h = new ChangeStore(logPath).history('t', files);
  assert.equal(h[0].status, 'not-saved');
  assert.throws(() => store.proposeRevert('t', files, 'c1'), /not confirmed as saved/);
});

test('interrupted, then the file changed again: reported as unknown, never guessed', () => {
  appendFileSync(logPath, JSON.stringify({ record: 'change', id: 'c2', projectId: 't', time: new Date().toISOString(), kind: 'edit', file: PAGE, baseHash: sha('old'), resultHash: sha('new'), summaries: ['x'], hunks: [], revertOf: null, proposalId: 'p2' }) + '\n');
  const h = new ChangeStore(logPath).history('t', files);
  assert.equal(h[0].status, 'unknown');
  assert.match(h[0].statusDetail, /matches neither/);
});

test('a proposal cannot be applied twice, even concurrently', async () => {
  const [p] = store.propose('t', files, [textEdit('Once only')]);
  const results = await Promise.allSettled([store.apply(p.id, 't', files), store.apply(p.id, 't', files)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(store.history('t', files).length, 1);
});
