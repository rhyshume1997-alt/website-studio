// Stage 1: Studio says which copy of itself is running (folder, branch, commit), so the owner can
// check that a desktop shortcut opens the checkout they expect rather than an older one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildInfo, describeBuild } from '../../src/service/build-info.ts';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('build info: folder, branch and commit of a checkout, and how many tracked files changed', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-build-')));
  git(dir, 'init', '-q', '-b', 'claude/integrated-candidate');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-q', '-m', 'first');
  const sha = git(dir, 'rev-parse', '--short=10', 'HEAD');
  const b = buildInfo(dir);
  assert.deepEqual(b, { folder: dir, branch: 'claude/integrated-candidate', commit: sha, changedFiles: 0 });
  assert.equal(describeBuild(b), `${dir} (branch claude/integrated-candidate, commit ${sha})`);
  writeFileSync(join(dir, 'a.txt'), 'two\n');
  writeFileSync(join(dir, 'untracked.txt'), 'x\n');
  assert.equal(buildInfo(dir).changedFiles, 1, 'only tracked files count');
  assert.match(describeBuild(buildInfo(dir)), /1 file\(s\) changed locally/);
});

test('build info: a folder that is not a checkout, or no git, says so instead of failing', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-nobuild-')));
  const b = buildInfo(dir);
  assert.equal(b.branch, 'unknown');
  assert.match(b.commit, /^unknown/);
  const none = buildInfo(dir, join(dir, 'no-such-git'));
  assert.match(none.commit, /^unknown/);
  assert.equal(none.changedFiles, null);
});
