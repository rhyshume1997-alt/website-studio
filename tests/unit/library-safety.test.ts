// Checkpoint A security & integrity regression tests (Priorities 1, 2, 3-P2-1, 5):
// - Priority 1: Private library location outside repo, canonical bidirectional overlap checks,
//   symlink aliases (existing & dangling), Windows case-insensitive paths, startup/env/settings/UI
//   consistency, and refusing subsequently approved projects overlapping the library.
// - Priority 2: Backup & restore safety — no silent overwrite of approved revisions, empty-only
//   default, explicit merge conflict policies, identical-entry recognition, strict library schema
//   allowlist, malformed/duplicate/symlink-escape rejection, staging & rollback on interruption,
//   and explicit multi-project privacy warning.
// - Priority 3 (P2-1): Preventing accidental project -> global prompt promotion/duplication.
// - Priority 5: Required expectedHash on mutations, immutable approved variable definitions,
//   all-approved-revisions integrity verification, strict studio-prompt import hash, partial
//   failure orphan cleanup.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  defaultUserLibraryDir,
  pathsOverlap,
  validateLibraryDir,
  canonicalRoot,
  PathRefused,
} from '../../src/core/paths.ts';
import {
  PromptLibrary,
  PromptValidationError,
  PromptScopeError,
  PromptConflictError,
  RestoreConflictError,
  RevisionTamperedError,
  isAllowedLibraryExtraPath,
  parsePromptMarkdown,
  sha256Text,
} from '../../src/core/prompt-library.ts';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cleanup: string[] = [];

function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(d);
  return d;
}

function makeSyntheticAstroFolder(dir: string): void {
  mkdirSync(join(dir, 'src', 'pages'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'astro', 'bin'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'synth-site', dependencies: { astro: '^7.4.0' } }), 'utf8');
  writeFileSync(join(dir, 'astro.config.mjs'), 'export default {};\n', 'utf8');
  writeFileSync(join(dir, 'src', 'pages', 'index.astro'), '<html><body><h1>Synthetic</h1></body></html>\n', 'utf8');
  writeFileSync(join(dir, 'node_modules', 'astro', 'package.json'), JSON.stringify({ name: 'astro', version: '7.4.13' }), 'utf8');
  writeFileSync(join(dir, 'node_modules', 'astro', 'bin', 'astro.mjs'), '// synthetic unit-test stub\n', 'utf8');
}

after(() => {
  for (const d of cleanup) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// --------------------------------------------------------------------------- Priority 1

test('P1-1: defaultUserLibraryDir resolves outside Studio repo across Windows, macOS and Linux', () => {
  const winLocal = defaultUserLibraryDir({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
    homeDir: 'C:\\Users\\Alice',
  });
  assert.equal(winLocal, 'C:\\Users\\Alice\\AppData\\Local\\WebsiteStudio\\library');

  const winFallback = defaultUserLibraryDir({
    platform: 'win32',
    env: {},
    homeDir: 'C:\\Users\\Alice',
  });
  assert.equal(winFallback, 'C:\\Users\\Alice\\AppData\\Local\\WebsiteStudio\\library');

  const macDir = defaultUserLibraryDir({
    platform: 'darwin',
    env: {},
    homeDir: '/Users/alice',
  });
  assert.equal(macDir, '/Users/alice/Library/Application Support/WebsiteStudio/library');

  const linuxXdg = defaultUserLibraryDir({
    platform: 'linux',
    env: { XDG_DATA_HOME: '/home/alice/.data' },
    homeDir: '/home/alice',
  });
  assert.equal(linuxXdg, '/home/alice/.data/website-studio/library');

  const linuxDefault = defaultUserLibraryDir({
    platform: 'linux',
    env: {},
    homeDir: '/home/alice',
  });
  assert.equal(linuxDefault, '/home/alice/.local/share/website-studio/library');

  // Actual default on this machine must not overlap the Studio repository.
  const actualDefault = defaultUserLibraryDir();
  assert.equal(pathsOverlap(actualDefault, REPO), false, `Default library ${actualDefault} must sit outside repo ${REPO}`);
});

test('P1-2: validateLibraryDir rejects repo/project overlaps in both directions, symlinks and Windows case-insensitive paths', () => {
  const sandbox = tmpDir('ws-p1-valid-');
  const fakeRepo = join(sandbox, 'Studio-Repo');
  const fakeProj = join(sandbox, 'Client-Project');
  const safeLib = join(sandbox, 'Private-Lib');
  mkdirSync(fakeRepo, { recursive: true });
  mkdirSync(fakeProj, { recursive: true });

  // Valid external folder passes.
  assert.equal(
    validateLibraryDir(safeLib, { repoRoot: fakeRepo, projectRoots: [{ name: 'Client', root: fakeProj }] }),
    join(canonicalRoot(sandbox), 'Private-Lib'),
  );

  // Inside repo, equal to repo, and parent containing repo are all refused.
  assert.throws(() => validateLibraryDir(join(fakeRepo, '.studio-data', 'library'), { repoRoot: fakeRepo }), PathRefused);
  assert.throws(() => validateLibraryDir(fakeRepo, { repoRoot: fakeRepo }), PathRefused);
  assert.throws(() => validateLibraryDir(sandbox, { repoRoot: fakeRepo }), PathRefused);

  // Inside project, equal to project, and parent containing project are all refused.
  assert.throws(() => validateLibraryDir(join(fakeProj, 'prompts'), { projectRoots: [{ name: 'Client', root: fakeProj }] }), PathRefused);
  assert.throws(() => validateLibraryDir(fakeProj, { projectRoots: [{ name: 'Client', root: fakeProj }] }), PathRefused);
  assert.throws(() => validateLibraryDir(sandbox, { projectRoots: [{ name: 'Client', root: fakeProj }] }), PathRefused);

  // Windows case-insensitive bidirectional overlap checks.
  assert.equal(pathsOverlap('C:\\Users\\Alice\\Studio-Repo', 'c:\\users\\alice\\studio-repo\\library', { caseInsensitive: true }), true);
  assert.equal(pathsOverlap('c:\\users\\alice\\studio-repo', 'C:\\Users\\Alice', { caseInsensitive: true }), true);
  assert.equal(pathsOverlap('C:\\Users\\Alice\\Studio-Repo', 'C:\\Users\\Alice\\Studio-Repo-Backup', { caseInsensitive: true }), false);
  assert.throws(
    () => validateLibraryDir(join(sandbox, 'studio-repo', 'library'), { repoRoot: fakeRepo, caseInsensitive: true }),
    PathRefused,
  );
  assert.throws(
    () => validateLibraryDir(join(sandbox, 'client-project', 'nested'), { projectRoots: [{ name: 'Client', root: fakeProj }], caseInsensitive: true }),
    PathRefused,
  );

  // Symlink alias outside repo pointing INTO repo (existing and dangling).
  const aliasToRepo = join(sandbox, 'alias-to-repo');
  const danglingAliasToRepo = join(sandbox, 'dangling-alias-to-repo');
  const aliasInsideRepoToOutside = join(fakeRepo, 'link-out');
  mkdirSync(safeLib, { recursive: true });
  try {
    symlinkSync(fakeRepo, aliasToRepo, 'dir');
    symlinkSync(join(fakeRepo, 'nonexistent-subdir'), danglingAliasToRepo, 'dir');
    symlinkSync(safeLib, aliasInsideRepoToOutside, 'dir');

    assert.throws(() => validateLibraryDir(aliasToRepo, { repoRoot: fakeRepo }), PathRefused);
    assert.throws(() => validateLibraryDir(join(aliasToRepo, 'sub'), { repoRoot: fakeRepo }), PathRefused);
    assert.throws(() => validateLibraryDir(danglingAliasToRepo, { repoRoot: fakeRepo }), PathRefused);
    assert.throws(() => validateLibraryDir(aliasInsideRepoToOutside, { repoRoot: fakeRepo }), PathRefused);
  } catch (err) {
    // Windows without Developer Mode may refuse symlink creation with EPERM.
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
  }
});

test('P1-3: startup args, WS_LIBRARY_DIR env, saved settings.json, UI location change and subsequent project approval enforce canonical validation', async () => {
  const work = tmpDir('ws-p1-srv-');
  const fakeRepo = join(work, 'repo');
  const dataDir = join(work, 'data');
  const validLib = join(work, 'private-library');
  const projDir = join(work, 'synth-proj');
  mkdirSync(fakeRepo, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  makeSyntheticAstroFolder(projDir);

  // 1. Startup CLI/option inside repo refused.
  await assert.rejects(
    () => startStudio({ port: 0, dataDir, repoRoot: fakeRepo, libraryDir: join(fakeRepo, '.studio-data', 'library'), uiDir: join(REPO, 'ui/dist') }),
    PathRefused,
  );

  // 2. Startup WS_LIBRARY_DIR env var inside repo refused.
  const prevEnv = process.env.WS_LIBRARY_DIR;
  process.env.WS_LIBRARY_DIR = join(fakeRepo, 'env-lib');
  try {
    await assert.rejects(
      () => startStudio({ port: 0, dataDir, repoRoot: fakeRepo, uiDir: join(REPO, 'ui/dist') }),
      PathRefused,
    );
  } finally {
    if (prevEnv === undefined) delete process.env.WS_LIBRARY_DIR;
    else process.env.WS_LIBRARY_DIR = prevEnv;
  }

  // 3. Saved settings.json pointing inside repo refused at startup.
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ libraryDir: join(fakeRepo, 'saved-lib') }), 'utf8');
  await assert.rejects(
    () => startStudio({ port: 0, dataDir, repoRoot: fakeRepo, uiDir: join(REPO, 'ui/dist') }),
    PathRefused,
  );
  rmSync(join(dataDir, 'settings.json'), { force: true });

  // 4. Valid private library starts cleanly; UI location change rejects repo & project overlaps;
  //    subsequent project approval rejects any project overlapping the existing library!
  const studio = await startStudio({ port: 0, dataDir, repoRoot: fakeRepo, libraryDir: validLib, uiDir: join(REPO, 'ui/dist') });
  try {
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${studio.origin}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studio.token}`, 'Content-Type': 'application/json', 'X-WS-CSRF': studio.csrf },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: await res.json() as Record<string, unknown> };
    };

    // UI location change into repo or parent of repo -> 403 path_refused.
    assert.equal((await post('/api/prompt-library/location', { path: join(fakeRepo, 'ui-lib') })).status, 403);
    assert.equal((await post('/api/prompt-library/location', { path: work })).status, 403);

    // Approve valid external project.
    const insp = await post('/api/projects/inspect', { path: projDir });
    assert.equal(insp.status, 200);
    const safety = insp.json.safety as { warnings: number; warningsHash: string };
    const app = await post('/api/projects/approve', {
      path: projDir,
      name: 'Synth Project',
      command: insp.json.proposedCommand,
      acknowledgedWarnings: safety.warnings ? safety.warningsHash : undefined,
    });
    assert.equal(app.status, 200);

    // Now UI location change into that approved project -> 403 path_refused.
    assert.equal((await post('/api/prompt-library/location', { path: join(projDir, 'nested-lib') })).status, 403);

    // Now place a synthetic Astro project INSIDE the existing library folder and try to approve it -> refused!
    const projInsideLib = join(validLib, 'nested-astro-project');
    makeSyntheticAstroFolder(projInsideLib);
    const inspNested = await post('/api/projects/inspect', { path: projInsideLib });
    assert.equal(inspNested.status, 200);
    const nestedSafety = inspNested.json.safety as { warnings: number; warningsHash: string };
    const appNested = await post('/api/projects/approve', {
      path: projInsideLib,
      name: 'Overlapping Project',
      command: inspNested.json.proposedCommand,
      acknowledgedWarnings: nestedSafety.warnings ? nestedSafety.warningsHash : undefined,
    });
    assert.equal(appNested.status, 400);
    assert.match(String(appNested.json.error), /library folder/i);

    // Also verify a project that CONTAINS the existing library folder is refused!
    const libContainer = join(work, 'container-astro');
    makeSyntheticAstroFolder(libContainer);
    // Create a second studio whose library is inside container-astro/child-lib before container-astro is approved:
    const dataDir2 = join(work, 'data2');
    const studio2 = await startStudio({
      port: 0,
      dataDir: dataDir2,
      repoRoot: fakeRepo,
      libraryDir: join(libContainer, 'child-lib'),
      uiDir: join(REPO, 'ui/dist'),
    });
    try {
      const post2 = async (path: string, body: unknown) => {
        const res = await fetch(`${studio2.origin}${path}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${studio2.token}`, 'Content-Type': 'application/json', 'X-WS-CSRF': studio2.csrf },
          body: JSON.stringify(body),
        });
        return { status: res.status, json: await res.json() as Record<string, unknown> };
      };
      const inspParent = await post2('/api/projects/inspect', { path: libContainer });
      const pSafety = inspParent.json.safety as { warnings: number; warningsHash: string };
      const appParent = await post2('/api/projects/approve', {
        path: libContainer,
        name: 'Parent Containing Library',
        command: inspParent.json.proposedCommand,
        acknowledgedWarnings: pSafety.warnings ? pSafety.warningsHash : undefined,
      });
      assert.equal(appParent.status, 400);
      assert.match(String(appParent.json.error), /library folder/i);
    } finally {
      await studio2.close();
    }
  } finally {
    await studio.close();
  }
});

// --------------------------------------------------------------------------- Priority 2

test('P2-1: restoreBackup protects approved revisions, supports empty-only & merge conflict policies, recognises identical entries', async () => {
  const srcDir = tmpDir('ws-p2-src-');
  const srcLib = new PromptLibrary(srcDir);

  const p1 = await srcLib.create({ name: 'Approved Master', scope: { kind: 'global' }, body: 'v1 original' }, null);
  const p1r1 = await srcLib.approveRevision(p1.id, 1, null, p1.metadataHash);
  const pExtra = await srcLib.create({ name: 'Project Private', scope: { kind: 'project', projectId: 'proj-alpha' }, body: 'alpha secret' }, 'proj-alpha');

  // Take older backup (p1 at r1 approved, plus pExtra).
  const olderBackup = srcLib.createBackup();
  assert.equal(olderBackup.scopeSummary.fullLibrary, true);
  assert.equal(olderBackup.scopeSummary.globalPrompts, 1);
  assert.equal(olderBackup.scopeSummary.projectScopedPrompts, 1);
  assert.deepEqual(olderBackup.scopeSummary.projectIds, ['proj-alpha']);
  assert.match(olderBackup.scopeSummary.warning, /all projects/i);

  // Now advance p1 to r2 approved in the live library, and add another prompt pLive.
  const p1r2Draft = await srcLib.update(p1.id, { body: 'v2 newer approved content', expectedHash: p1r1.metadataHash }, null);
  await srcLib.approveRevision(p1.id, 2, null, p1r2Draft.metadataHash);
  const pLive = await srcLib.create({ name: 'Newer Live Prompt', scope: { kind: 'global' }, body: 'live only' }, null);

  // 1. Default mode ('empty-only') refuses restoring into a non-empty library.
  await assert.rejects(() => srcLib.restoreBackup(olderBackup), RestoreConflictError);

  // 2. Merge mode with default onConflict ('fail') refuses overwriting newer approved p1.
  await assert.rejects(() => srcLib.restoreBackup(olderBackup, { mode: 'merge', onConflict: 'fail' }), RestoreConflictError);
  assert.equal(srcLib.get(p1.id, null).currentRevision, 2);
  assert.equal(srcLib.getRevision(p1.id, 2, null).body, 'v2 newer approved content');

  // 3. Remove pExtra from live library, then merge with onConflict: 'keep-existing':
  //    - p1 (newer approved) MUST stay completely untouched (r2 preserved)
  //    - pExtra (missing in live) IS restored
  //    - pLive stays untouched
  rmSync(join(srcDir, 'prompts', pExtra.id), { recursive: true, force: true });
  srcLib.reindex();
  const r2MtimeBefore = statSync(join(srcDir, 'prompts', p1.id, 'revisions', '2.md')).mtimeMs;

  const merged = await srcLib.restoreBackup(olderBackup, { mode: 'merge', onConflict: 'keep-existing' });
  assert.equal(merged.restoredPrompts, 1);
  assert.equal(merged.skippedConflictPrompts, 1);
  assert.equal(srcLib.get(p1.id, null).currentRevision, 2);
  assert.equal(srcLib.getRevision(p1.id, 2, null).body, 'v2 newer approved content');
  assert.equal(statSync(join(srcDir, 'prompts', p1.id, 'revisions', '2.md')).mtimeMs, r2MtimeBefore);
  assert.equal(srcLib.get(pExtra.id, 'proj-alpha').body, 'alpha secret');
  assert.equal(srcLib.get(pLive.id, null).body, 'live only');

  // 4. Re-merging an identical backup recognises identical entries without rewriting!
  const currentBackup = srcLib.createBackup();
  const identicalRes = await srcLib.restoreBackup(currentBackup, { mode: 'merge', onConflict: 'fail' });
  assert.equal(identicalRes.restoredPrompts, 0);
  assert.equal(identicalRes.skippedIdenticalPrompts, 3);
  assert.equal(identicalRes.skippedConflictPrompts, 0);
});

test('P2-2: backup/restore blocks arbitrary extra files, malformed payloads, duplicate paths, symlink escapes, and rolls back interrupted restores', async () => {
  const srcDir = tmpDir('ws-p2-strict-src-');
  const srcLib = new PromptLibrary(srcDir);
  const p1 = await srcLib.create({ name: 'Prompt One', body: 'Body one' }, null);
  const p2 = await srcLib.create({ name: 'Prompt Two', body: 'Body two' }, null);

  // Place both a valid component file AND arbitrary stray files outside the defined schema.
  mkdirSync(join(srcDir, 'components', 'hero-card', 'variants'), { recursive: true });
  writeFileSync(join(srcDir, 'components', 'hero-card', 'component.json'), '{"id":"hero-card"}\n', 'utf8');
  writeFileSync(join(srcDir, 'components', 'hero-card', 'evil.sh'), '#!/bin/sh\necho nope\n', 'utf8');
  writeFileSync(join(srcDir, 'arbitrary-note.txt'), 'must not be backed up\n', 'utf8');
  writeFileSync(join(srcDir, '.env'), 'SECRET=nope\n', 'utf8');

  // Verify allowlist helper directly.
  assert.equal(isAllowedLibraryExtraPath('components/hero-card/component.json'), true);
  assert.equal(isAllowedLibraryExtraPath('components/hero-card/variants/warm.json'), true);
  assert.equal(isAllowedLibraryExtraPath('components/hero-card/versions/1/files/Card.astro'), true);
  assert.equal(isAllowedLibraryExtraPath('components/hero-card/evidence/1/desktop.png'), true);
  assert.equal(isAllowedLibraryExtraPath('components/hero-card/evil.sh'), false);
  assert.equal(isAllowedLibraryExtraPath('arbitrary-note.txt'), false);
  assert.equal(isAllowedLibraryExtraPath('prompts/x/prompt.json'), false);

  // createBackup excludes arbitrary files and keeps only defined schema files.
  const backup = srcLib.createBackup();
  assert.deepEqual(backup.extraFiles.map((f) => f.relPath), ['components/hero-card/component.json']);

  // Restore refuses arbitrary extra files outside schema.
  const arbitraryBackup = structuredClone(backup);
  arbitraryBackup.extraFiles.push({
    relPath: 'stray/notes.txt',
    sha256: sha256Text('stray'),
    contentBase64: Buffer.from('stray').toString('base64'),
  });
  const dst1 = tmpDir('ws-p2-dst-arb-');
  await assert.rejects(() => new PromptLibrary(dst1).restoreBackup(arbitraryBackup), PathRefused);
  assert.equal(existsSync(join(dst1, 'stray', 'notes.txt')), false);

  // Restore refuses missing or tampered backupHash.
  const missingHashBackup = structuredClone(backup);
  missingHashBackup.backupHash = '';
  await assert.rejects(() => new PromptLibrary(tmpDir('ws-p2-dst-nohash-')).restoreBackup(missingHashBackup), PromptValidationError);

  const tamperedHashBackup = structuredClone(backup);
  tamperedHashBackup.backupHash = '0'.repeat(64);
  await assert.rejects(() => new PromptLibrary(tmpDir('ws-p2-dst-badhash-')).restoreBackup(tamperedHashBackup), RevisionTamperedError);

  // Restore refuses case-insensitive duplicate prompt IDs and duplicate extra file paths.
  const dupIdBackup = structuredClone(backup);
  const dupPrompt = structuredClone(dupIdBackup.prompts[0]);
  dupPrompt.metadata.id = dupPrompt.metadata.id.toUpperCase();
  dupIdBackup.prompts.push(dupPrompt);
  await assert.rejects(() => new PromptLibrary(tmpDir('ws-p2-dst-dupid-')).restoreBackup(dupIdBackup), PromptValidationError);

  const dupPathBackup = structuredClone(backup);
  dupPathBackup.extraFiles.push({
    relPath: 'components/HERO-CARD/component.json',
    sha256: dupPathBackup.extraFiles[0].sha256,
    contentBase64: dupPathBackup.extraFiles[0].contentBase64,
  });
  await assert.rejects(() => new PromptLibrary(tmpDir('ws-p2-dst-duppath-')).restoreBackup(dupPathBackup), PromptValidationError);

  // Symlink escape inside destination library is refused before writing.
  const dstSym = tmpDir('ws-p2-dst-sym-');
  const outsideTarget = tmpDir('ws-p2-outside-');
  const symLib = new PromptLibrary(dstSym);
  mkdirSync(join(dstSym, 'components'), { recursive: true });
  try {
    symlinkSync(outsideTarget, join(dstSym, 'components', 'hero-card'), 'dir');
    await assert.rejects(() => symLib.restoreBackup(backup, { mode: 'merge', onConflict: 'fail' }), PathRefused);
    assert.equal(existsSync(join(outsideTarget, 'component.json')), false);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
  }

  // Interrupted restoration mid-commit rolls back every moved prompt and cleans up staging dir!
  const dstInterrupted = tmpDir('ws-p2-dst-interrupt-');
  const intLib = new PromptLibrary(dstInterrupted);
  await assert.rejects(
    () => intLib.restoreBackup(backup, {
      mode: 'empty-only',
      hooks: {
        afterPromptMove: (idx) => {
          if (idx === 0) throw new Error('Simulated crash after moving first prompt');
        },
      },
    }),
    /Simulated crash/,
  );
  // Zero partial prompts remain on disk, zero extra files written, zero staging dirs left!
  assert.equal(existsSync(join(dstInterrupted, 'prompts', p1.id)), false);
  assert.equal(existsSync(join(dstInterrupted, 'prompts', p2.id)), false);
  assert.equal(existsSync(join(dstInterrupted, 'components', 'hero-card', 'component.json')), false);
  const leftovers = readdirSync(dstInterrupted).filter((n) => n.startsWith('.ws-restore-stage-'));
  assert.deepEqual(leftovers, []);
});

// --------------------------------------------------------------------------- Priority 3 (P2-1)

test('P3-P2-1: converting or duplicating a private project prompt into Global requires explicit confirmation and reviewed body hash', async () => {
  const dir = tmpDir('ws-p3-promote-');
  const lib = new PromptLibrary(dir);
  const priv = await lib.create({
    name: 'Client Private Checklist',
    scope: { kind: 'project', projectId: 'proj-alpha' },
    body: 'Private checklist for Alpha.',
  }, 'proj-alpha');
  const bodyHash = sha256Text('Private checklist for Alpha.');

  // Update scope project -> global without confirmation -> refused (PromptScopeError).
  await assert.rejects(
    () => lib.update(priv.id, { scope: { kind: 'global' }, expectedHash: priv.metadataHash }, 'proj-alpha'),
    PromptScopeError,
  );
  // Update with confirmMakeGlobal=true but missing/wrong expectedBodyHash -> refused.
  await assert.rejects(
    () => lib.update(priv.id, { scope: { kind: 'global' }, confirmMakeGlobal: true, expectedBodyHash: '0'.repeat(64), expectedHash: priv.metadataHash }, 'proj-alpha'),
    PromptScopeError,
  );
  // Duplicate project -> global without confirmation -> refused.
  await assert.rejects(
    () => lib.duplicate(priv.id, { scope: { kind: 'global' } }, 'proj-alpha'),
    PromptScopeError,
  );
  // Duplicate with confirmation + matching body hash -> succeeds!
  const globalCopy = await lib.duplicate(priv.id, {
    name: 'Sanitised Global Copy',
    scope: { kind: 'global' },
    confirmMakeGlobal: true,
    expectedBodyHash: bodyHash,
  }, 'proj-alpha');
  assert.equal(globalCopy.scope.kind, 'global');

  // Update project -> global with confirmation + matching body hash -> succeeds!
  const promoted = await lib.update(priv.id, {
    scope: { kind: 'global' },
    confirmMakeGlobal: true,
    expectedBodyHash: bodyHash,
    expectedHash: priv.metadataHash,
  }, 'proj-alpha');
  assert.equal(promoted.scope.kind, 'global');
});

// --------------------------------------------------------------------------- Priority 5

test('P5-1: mutations require expectedHash, approved variable definitions stay immutable, older approved revision tampering is detected, and studio-prompt imports require sha256', async () => {
  const dir = tmpDir('ws-p5-integrity-');
  const lib = new PromptLibrary(dir);
  const p = await lib.create({
    name: 'Contract Prompt',
    body: 'Review {{CLIENT_NAME}}.',
    variables: [{ name: 'CLIENT_NAME', required: true, description: 'Client', defaultSource: 'project.name' }],
  }, null);

  // Missing expectedHash refused on update, approveRevision, overwriteRevision.
  await assert.rejects(() => lib.update(p.id, { description: 'no hash' }, null), PromptValidationError);
  await assert.rejects(() => lib.approveRevision(p.id, 1, null), PromptValidationError);
  await assert.rejects(() => lib.overwriteRevision(p.id, 1, 'new body', null), PromptValidationError);

  // Wrong expectedRevisionHash refused.
  await assert.rejects(
    () => lib.approveRevision(p.id, 1, null, p.metadataHash, '0'.repeat(64)),
    PromptConflictError,
  );

  // Approve r1.
  const approved = await lib.approveRevision(p.id, 1, null, p.metadataHash, p.revisions[0].sha256);
  assert.equal(approved.revisions[0].state, 'approved');
  assert.equal(approved.revisions[0].variables.length, 1);
  assert.equal(approved.revisions[0].variables[0].required, true);

  // Updating ONLY variable definitions on an approved prompt MUST NOT mutate r1.variables:
  // it creates a new draft revision r2 while r1.variables stays frozen!
  const r2 = await lib.update(p.id, {
    variables: [
      { name: 'CLIENT_NAME', required: false, description: 'Changed to optional', defaultSource: 'manual' },
      { name: 'EXTRA_NOTE', required: false, description: 'Added', defaultSource: 'manual' },
    ],
    expectedHash: approved.metadataHash,
  }, null);
  assert.equal(r2.currentRevision, 2);
  assert.equal(r2.revisions.length, 2);
  assert.equal(r2.revisions[0].state, 'approved');
  assert.equal(r2.revisions[0].variables.length, 1);
  assert.equal(r2.revisions[0].variables[0].required, true, 'approved r1 variable definition must remain immutable');
  assert.equal(r2.revisions[1].state, 'draft');
  assert.equal(r2.revisions[1].variables.length, 2);

  // Tamper with OLDER approved revision r1 on disk while currentRevision is draft r2!
  const r1Path = join(dir, 'prompts', p.id, 'revisions', '1.md');
  writeFileSync(r1Path, 'TAMPERED APPROVED R1', 'utf8');

  // get() detects the tampered older approved revision immediately.
  const readBack = lib.get(p.id, null);
  assert.equal(readBack.revisionIntegrity, 'tampered');
  assert.match(readBack.integrityDetail ?? '', /Approved revision 1/i);

  // Every mutation, duplicate, compare, export, and backup refuses while older approved r1 is tampered!
  await assert.rejects(() => lib.update(p.id, { description: 'blocked', expectedHash: readBack.metadataHash }, null), RevisionTamperedError);
  await assert.rejects(() => lib.approveRevision(p.id, 2, null, readBack.metadataHash), RevisionTamperedError);
  await assert.rejects(() => lib.duplicate(p.id, {}, null), RevisionTamperedError);
  assert.throws(() => lib.compareRevisions(p.id, 1, 2, null), RevisionTamperedError);
  assert.throws(() => lib.exportMarkdown(p.id, 2, null), RevisionTamperedError);
  assert.throws(() => lib.createBackup(), RevisionTamperedError);

  // studio-prompt Markdown import without sha256 header is refused.
  const noHashMd = '```studio-prompt\n' + JSON.stringify({
    formatVersion: 3,
    kind: 'website-studio-prompt',
    name: 'Missing Hash',
    scope: { kind: 'global' },
  }) + '\n```\n\nBody text';
  assert.throws(() => parsePromptMarkdown(noHashMd), PromptValidationError);
});
