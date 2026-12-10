// Phase 2 P2-2 Prompt Variables & Context unit and service tests.
// Covers L3, L4, L16 (fill/copy/manifests), L18 (explicit review & bounded excerpts) and L19 (logs).
// Uses synthetic data only; secret-shaped test strings are assembled at run time (D-020).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalRoot } from '../../src/core/paths.ts';
import { PromptLibrary, sha256Text } from '../../src/core/prompt-library.ts';
import {
  extractProjectContext,
  fillPrompt,
  listContextManifests,
  recordContextManifest,
  substitutePromptVariables,
  SecretValueRefusedError,
  ReviewRequiredError,
} from '../../src/core/prompt-vars.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { startStudio } from '../../src/service/server.ts';

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const FIX = join(REPO, 'fixtures', 'astro-basic');

function tmpWork(prefix = 'ws-vars-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

// --------------------------------------------------------------------------- L3: syntax, literals, escape, injection safety, single-pass
test('L3: variable syntax substitutes {{UPPER_SNAKE_CASE}} only, preserves code/braces/escapes and stays literal on probes', () => {
  const body = [
    'Client: {{CLIENT_NAME}}',
    'Escaped: {{!CLIENT_NAME}}',
    'Lowercase: {{lowercase}}',
    'Spaced: {{ CLIENT_NAME }}',
    'JS braces: const x = { a: 1, b: `${foo}` };',
    'Probe 1: {{constructor}}',
    'Probe 2: {{__proto__}}',
    'Probe 3: {{TO_STRING}}',
    'Probe 4: ${process.exit()}',
    'Manual: {{REQUESTED_CHANGE}}',
  ].join('\n');

  const values = new Map<string, string>([
    ['CLIENT_NAME', 'Synthetic Bakery'],
    // Value itself contains another variable and template syntax — must NEVER be recursively expanded.
    ['REQUESTED_CHANGE', 'Keep {{CLIENT_NAME}} literal and leave ${process.exit()} alone'],
  ]);

  const out = substitutePromptVariables(body, values);
  assert.ok(out.includes('Client: Synthetic Bakery'));
  assert.ok(out.includes('Escaped: {{CLIENT_NAME}}'));
  assert.ok(out.includes('Lowercase: {{lowercase}}'));
  assert.ok(out.includes('Spaced: {{ CLIENT_NAME }}'));
  assert.ok(out.includes('JS braces: const x = { a: 1, b: `${foo}` };'));
  assert.ok(out.includes('Probe 1: {{constructor}}'));
  assert.ok(out.includes('Probe 2: {{__proto__}}'));
  assert.ok(out.includes('Probe 3: {{TO_STRING}}'));
  assert.ok(out.includes('Probe 4: ${process.exit()}'));
  assert.ok(out.includes('Manual: Keep {{CLIENT_NAME}} literal and leave ${process.exit()} alone'));
});

// --------------------------------------------------------------------------- L3 + L18: project & selection context, bounded excerpts, missing required blocks copy
test('L3 & L18: fills from fixture project CSS tokens, selected element and bounded requirements excerpt; missing required blocks copy', async () => {
  const work = tmpWork('ws-l3-');
  const siteDirRaw = join(work, 'site');
  cpSync(join(FIX, 'src'), join(siteDirRaw, 'src'), { recursive: true });
  const siteDir = canonicalRoot(siteDirRaw);

  // Create a 70-line synthetic approved requirements file to prove whole files are never attached.
  mkdirSync(join(siteDir, 'docs'), { recursive: true });
  const reqLines = Array.from({ length: 70 }, (_, i) => `Requirement ${i + 1}: synthetic verified specification line.`);
  writeFileSync(join(siteDir, 'docs', 'requirements.md'), reqLines.join('\n') + '\n', 'utf8');

  const pageSrc = readFileSync(join(siteDir, 'src', 'pages', 'index.astro'), 'utf8');
  const idx = indexAstro(pageSrc);
  const btn = idx.elements.find((e) => e.tag === 'a' && e.classes.includes('btn'))!;
  const btnId = makeId('src/pages/index.astro', btn.offset, idx.hash8);

  const ctx = extractProjectContext({
    project: {
      id: 'proj-synth',
      name: 'Synthetic Fixture Site',
      astroVersion: '7.4.13',
      root: siteDir,
      context: {
        businessType: 'Synthetic Workshop',
        websiteUrl: 'https://synthetic.invalid',
        approvedRequirementsFile: 'docs/requirements.md',
      },
    },
    selection: {
      id: btnId,
      route: '/',
      viewport: { width: 390, height: 844 },
    },
  });

  assert.equal(ctx.values['project.name'], 'Synthetic Fixture Site');
  assert.match(ctx.values['project.brandColours'] ?? '', /--color-brand: #1d4ed8/);
  assert.match(ctx.values['project.fontSystem'] ?? '', /--font-heading: Georgia/);
  assert.match(ctx.values['project.fontSystem'] ?? '', /Inter Display/);
  assert.match(ctx.values['selection.element'] ?? '', /<a class="btn"> at src\/pages\/index\.astro:18/);
  assert.match(ctx.values['selection.viewport'] ?? '', /390×844px \(mobile\)/);

  // Bounded excerpts: source excerpt is <= 8 lines around line 18; requirements excerpt is capped at 40 of 70 lines.
  assert.ok(ctx.excerpts['selection.sourceCode']);
  assert.equal(ctx.excerpts['selection.sourceCode']?.truncated, true);
  assert.ok(ctx.excerpts['project.approvedRequirements']);
  assert.equal(ctx.excerpts['project.approvedRequirements']?.truncated, true);
  assert.ok(!ctx.values['project.approvedRequirements']?.includes('Requirement 65'), 'whole file must not be attached');

  const lib = new PromptLibrary(join(work, 'lib'));
  const prompt = await lib.create({
    name: 'Button Polish Prompt',
    body: [
      'Client: {{CLIENT_NAME}}',
      'Colours:\n{{BRAND_COLOURS}}',
      'Fonts:\n{{FONT_SYSTEM}}',
      'Element: {{SELECTED_ELEMENT}} at {{VIEWPORT}}',
      'Source:\n{{SOURCE_CODE}}',
      'Requirements:\n{{APPROVED_REQUIREMENTS}}',
      'Request: {{REQUESTED_CHANGE}}',
    ].join('\n\n'),
    variables: [
      { name: 'CLIENT_NAME', required: true, description: '', defaultSource: 'project.name' },
      { name: 'BRAND_COLOURS', required: false, description: '', defaultSource: 'project.brandColours' },
      { name: 'FONT_SYSTEM', required: false, description: '', defaultSource: 'project.fontSystem' },
      { name: 'SELECTED_ELEMENT', required: true, description: '', defaultSource: 'selection.element' },
      { name: 'VIEWPORT', required: false, description: '', defaultSource: 'selection.viewport' },
      { name: 'SOURCE_CODE', required: false, description: '', defaultSource: 'selection.sourceCode' },
      { name: 'APPROVED_REQUIREMENTS', required: false, description: '', defaultSource: 'project.approvedRequirements' },
      { name: 'REQUESTED_CHANGE', required: true, description: 'What to change', defaultSource: 'manual' },
    ],
  }, 'proj-synth');

  // Missing required REQUESTED_CHANGE blocks copy.
  const unfilled = fillPrompt({
    prompt,
    revision: 1,
    revisionBody: prompt.body,
    revisionHash: prompt.revisions[0].sha256,
    context: ctx,
    manualValues: {},
  });
  assert.deepEqual(unfilled.missingRequired, ['REQUESTED_CHANGE']);
  assert.equal(unfilled.canCopy, false);
  assert.throws(() => recordContextManifest({
    libraryRoot: lib.root,
    fill: unfilled,
    reviewedOutgoing: true,
    reviewedExcerptHashes: unfilled.excerpts.map((e) => e.sha256),
  }), /missing required/i);

  // Fill REQUESTED_CHANGE: copy still refused until BOTH excerpts AND outgoing text are explicitly reviewed (L18).
  const filled = fillPrompt({
    prompt,
    revision: 1,
    revisionBody: prompt.body,
    revisionHash: prompt.revisions[0].sha256,
    context: ctx,
    manualValues: { REQUESTED_CHANGE: 'Increase button vertical padding slightly.' },
  });
  assert.equal(filled.canCopy, true);
  assert.equal(filled.excerpts.length, 2);

  assert.throws(() => recordContextManifest({
    libraryRoot: lib.root,
    fill: filled,
    reviewedOutgoing: false,
    reviewedExcerptHashes: filled.excerpts.map((e) => e.sha256),
  }), ReviewRequiredError);

  assert.throws(() => recordContextManifest({
    libraryRoot: lib.root,
    fill: filled,
    reviewedOutgoing: true,
    reviewedExcerptHashes: [filled.excerpts[0].sha256], // missing second excerpt!
  }), ReviewRequiredError);

  // Missing or outdated expectedOutgoingHash MUST be refused (Priority 4).
  assert.throws(() => recordContextManifest({
    libraryRoot: lib.root,
    fill: filled,
    reviewedOutgoing: true,
    reviewedExcerptHashes: filled.excerpts.map((e) => e.sha256),
  }), ReviewRequiredError);

  assert.throws(() => recordContextManifest({
    libraryRoot: lib.root,
    fill: filled,
    reviewedOutgoing: true,
    reviewedExcerptHashes: filled.excerpts.map((e) => e.sha256),
    expectedOutgoingHash: '0'.repeat(64),
  }), ReviewRequiredError);

  const manifest = recordContextManifest({
    libraryRoot: lib.root,
    fill: filled,
    reviewedOutgoing: true,
    reviewedExcerptHashes: filled.excerpts.map((e) => e.sha256),
    expectedOutgoingHash: filled.outgoingHash,
  });
  assert.equal(manifest.outgoingHash, filled.outgoingHash);
  assert.equal(manifest.promptRevision, 1);
  // Manifest history is strictly scoped to activeProjectId (Priority 3).
  assert.equal(listContextManifests(lib.root, prompt.id, 'proj-synth').length, 1);
  assert.equal(listContextManifests(lib.root, prompt.id, 'proj-other').length, 0);
  assert.equal(listContextManifests(lib.root, prompt.id, null).length, 0);
});

function makeSyntheticAstroFolder(dir: string): void {
  mkdirSync(join(dir, 'node_modules', 'astro', 'bin'), { recursive: true });
  cpSync(join(FIX, 'src'), join(dir, 'src'), { recursive: true });
  cpSync(join(FIX, 'astro.config.mjs'), join(dir, 'astro.config.mjs'));
  cpSync(join(FIX, 'package.json'), join(dir, 'package.json'));
  writeFileSync(join(dir, 'node_modules', 'astro', 'package.json'), JSON.stringify({ name: 'astro', version: '7.4.13' }), 'utf8');
  writeFileSync(join(dir, 'node_modules', 'astro', 'bin', 'astro.mjs'), '// synthetic unit-test stub\n', 'utf8');
}

// --------------------------------------------------------------------------- L4, L16, L19: secret refusal, scope enforcement on fill/copy, no values in logs/manifests
test('L4, L16 & L19: secrets refused without echoing; cross-project fill/copy refused; manifests and logs contain no bodies or values', async () => {
  const work = tmpWork('ws-l4-');
  const projADir = join(work, 'proj-a');
  const projBDir = join(work, 'proj-b');
  makeSyntheticAstroFolder(projADir);
  makeSyntheticAstroFolder(projBDir);

  const studio = await startStudio({
    port: 0,
    dataDir: join(work, 'studio-data'),
    libraryDir: join(work, 'library'),
    uiDir: join(REPO, 'ui', 'dist'),
  });

  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${studio.token}` };
    if (method === 'POST') { headers['Content-Type'] = 'application/json'; headers['X-WS-CSRF'] = studio.csrf; }
    const res = await fetch(`${studio.origin}${path}`, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: res.status, data: await res.json() as Record<string, unknown> };
  };

  try {
    const approveProj = async (dir: string, name: string) => {
      const insp = await call('POST', '/api/projects/inspect', { path: dir });
      const safety = insp.data.safety as { warnings: number; warningsHash: string };
      const app = await call('POST', '/api/projects/approve', { path: dir, name, command: insp.data.proposedCommand, acknowledgedWarnings: safety.warnings ? safety.warningsHash : undefined });
      return (app.data.project as { id: string }).id;
    };

    const idA = await approveProj(projADir, 'Synthetic Alpha');
    const idB = await approveProj(projBDir, 'Synthetic Beta');

    const bodyMarker = 'SYNTHETIC_PROMPT_BODY_SECRET_CHECK_88421';
    const valueMarker = 'SYNTHETIC_FILLED_VALUE_NEVER_LOG_77319';
    // Runtime-assembled synthetic secret-shaped token (D-020).
    const fakeSecret = ['sk', '_live_', 'syntheticTestOnly99887766'].join('');

    const created = await call('POST', '/api/prompts', {
      projectId: idA,
      name: 'Alpha Scoped Prompt',
      scope: { kind: 'project', projectId: idA },
      body: `${bodyMarker}\nClient: {{CLIENT_NAME}}\nChange: {{REQUESTED_CHANGE}}`,
      variables: [
        { name: 'CLIENT_NAME', required: true, description: '', defaultSource: 'project.name' },
        { name: 'REQUESTED_CHANGE', required: true, description: '', defaultSource: 'manual' },
      ],
    });
    assert.equal(created.status, 200);
    const promptId = (created.data.prompt as { id: string }).id;

    // Cross-project fill, copy-record and manifests MUST be refused by the service (403 scope_refused).
    assert.equal((await call('POST', `/api/prompts/${promptId}/fill`, { projectId: idB, values: { REQUESTED_CHANGE: 'hi' } })).status, 403);
    assert.equal((await call('POST', `/api/prompts/${promptId}/copy-record`, { projectId: idB, values: { REQUESTED_CHANGE: 'hi' }, reviewedOutgoing: true })).status, 403);
    assert.equal((await call('GET', `/api/prompts/${promptId}/manifests?projectId=${idB}`)).status, 403);

    // Secret-looking manual value MUST be refused (400 secret_refused) without echoing the secret.
    const secretRes = await call('POST', `/api/prompts/${promptId}/fill`, {
      projectId: idA,
      values: { REQUESTED_CHANGE: `Use key ${fakeSecret}` },
    });
    assert.equal(secretRes.status, 400);
    assert.equal(secretRes.data.code, 'secret_refused');
    assert.ok(!JSON.stringify(secretRes.data).includes(fakeSecret), 'error must never repeat the secret value');

    // Valid fill + reviewed copy records manifest cleanly.
    const fillRes = await call('POST', `/api/prompts/${promptId}/fill`, {
      projectId: idA,
      values: { REQUESTED_CHANGE: valueMarker },
    });
    assert.equal(fillRes.status, 200);
    const fill = fillRes.data.fill as { outgoingHash: string; rendered: string };
    assert.ok(fill.rendered.includes('Synthetic Alpha'));
    assert.ok(fill.rendered.includes(valueMarker));

    const copyRes = await call('POST', `/api/prompts/${promptId}/copy-record`, {
      projectId: idA,
      values: { REQUESTED_CHANGE: valueMarker },
      reviewedOutgoing: true,
      reviewedExcerptHashes: [],
      expectedOutgoingHash: fill.outgoingHash,
    });
    assert.equal(copyRes.status, 200);

    // L19: verify NONE of the body marker, filled value marker, or refused secret appear in ANY log or manifest file!
    const filesToCheck = [
      join(work, 'library', 'log.jsonl'),
      join(work, 'library', 'manifests.jsonl'),
      join(work, 'studio-data', 'security.jsonl'),
    ];
    for (const f of filesToCheck) {
      const content = readFileSync(f, 'utf8');
      assert.ok(!content.includes(bodyMarker), `${f} leaked prompt body`);
      assert.ok(!content.includes(valueMarker), `${f} leaked filled variable value`);
      assert.ok(!content.includes(fakeSecret), `${f} leaked refused secret`);
    }
  } finally {
    await studio.close();
  }
});

// Verify core SecretValueRefusedError directly as well.
test('L4: core fillPrompt throws SecretValueRefusedError for synthetic AWS/PEM/hard-coded secrets', async () => {
  const dir = tmpWork('ws-l4-core-');
  const lib = new PromptLibrary(dir);
  const p = await lib.create({
    name: 'Secret Gate Test',
    body: 'Note: {{REQUESTED_CHANGE}}',
    variables: [{ name: 'REQUESTED_CHANGE', required: true, description: '', defaultSource: 'manual' }],
  }, null);
  const ctx = extractProjectContext({ project: null });

  const syntheticSecrets = [
    ['AK', 'IA', '0123456789ABCDEF'].join(''),
    ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join(''),
    ['api_', 'key = "', 'superSyntheticSecret999"'].join(''),
  ];
  for (const s of syntheticSecrets) {
    assert.throws(
      () => fillPrompt({ prompt: p, revision: 1, revisionBody: p.body, revisionHash: p.revisions[0].sha256, context: ctx, manualValues: { REQUESTED_CHANGE: s } }),
      SecretValueRefusedError,
    );
  }
});

test('P3 & P4 & P5: copy-record requires expectedOutgoingHash, global manifest history hides other projects, selection.projectId is enforced, approved r1 keeps frozen variables', async () => {
  const work = tmpWork('ws-p345-');
  const projADir = join(work, 'proj-a');
  const projBDir = join(work, 'proj-b');
  makeSyntheticAstroFolder(projADir);
  makeSyntheticAstroFolder(projBDir);
  mkdirSync(join(projADir, 'docs'), { recursive: true });
  writeFileSync(join(projADir, 'docs', 'alpha-private-spec.md'), 'Alpha requirement line 1\n', 'utf8');

  const studio = await startStudio({
    port: 0,
    dataDir: join(work, 'studio-data'),
    libraryDir: join(work, 'library'),
    uiDir: join(REPO, 'ui', 'dist'),
  });

  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${studio.token}` };
    if (method === 'POST') { headers['Content-Type'] = 'application/json'; headers['X-WS-CSRF'] = studio.csrf; }
    const res = await fetch(`${studio.origin}${path}`, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: res.status, data: await res.json() as Record<string, unknown> };
  };

  try {
    const approveProj = async (dir: string, name: string) => {
      const insp = await call('POST', '/api/projects/inspect', { path: dir });
      const safety = insp.data.safety as { warnings: number; warningsHash: string };
      const app = await call('POST', '/api/projects/approve', { path: dir, name, command: insp.data.proposedCommand, acknowledgedWarnings: safety.warnings ? safety.warningsHash : undefined });
      return (app.data.project as { id: string }).id;
    };
    const idA = await approveProj(projADir, 'Synthetic Alpha');
    const idB = await approveProj(projBDir, 'Synthetic Beta');

    // Configure Alpha's private requirements file path.
    assert.equal((await call('POST', `/api/projects/${idA}/context`, { approvedRequirementsFile: 'docs/alpha-private-spec.md' })).status, 200);

    // Create a GLOBAL prompt with a required variable, approve r1, then edit variables -> creates draft r2.
    const created = await call('POST', '/api/prompts', {
      name: 'Global Review Brief',
      scope: { kind: 'global' },
      body: 'Client: {{CLIENT_NAME}}\nSpec: {{APPROVED_REQUIREMENTS}}\nAsk: {{REQUESTED_CHANGE}}',
      variables: [
        { name: 'CLIENT_NAME', required: true, description: '', defaultSource: 'project.name' },
        { name: 'APPROVED_REQUIREMENTS', required: false, description: '', defaultSource: 'project.approvedRequirements' },
        { name: 'REQUESTED_CHANGE', required: true, description: '', defaultSource: 'manual' },
      ],
    });
    assert.equal(created.status, 200);
    const p1 = created.data.prompt as { id: string; metadataHash: string };
    const appRes = await call('POST', `/api/prompts/${p1.id}/approve`, { revision: 1, expectedHash: p1.metadataHash });
    assert.equal(appRes.status, 200);
    const p1App = appRes.data.prompt as { id: string; metadataHash: string };

    // Change REQUESTED_CHANGE to optional -> creates draft r2 while approved r1 still requires REQUESTED_CHANGE!
    const updRes = await call('POST', `/api/prompts/${p1.id}/update`, {
      expectedHash: p1App.metadataHash,
      variables: [
        { name: 'CLIENT_NAME', required: true, description: '', defaultSource: 'project.name' },
        { name: 'APPROVED_REQUIREMENTS', required: false, description: '', defaultSource: 'project.approvedRequirements' },
        { name: 'REQUESTED_CHANGE', required: false, description: 'now optional in r2', defaultSource: 'manual' },
      ],
    });
    assert.equal(updRes.status, 200);
    assert.equal((updRes.data.prompt as { currentRevision: number }).currentRevision, 2);

    // Filling approved r1 with empty REQUESTED_CHANGE still sees REQUESTED_CHANGE as required!
    const r1Unfilled = await call('POST', `/api/prompts/${p1.id}/fill`, { projectId: idA, revision: 1, values: {} });
    assert.equal(r1Unfilled.status, 200);
    assert.deepEqual((r1Unfilled.data.fill as { missingRequired: string[] }).missingRequired, ['REQUESTED_CHANGE']);

    // Filling draft r2 with empty REQUESTED_CHANGE succeeds as optional.
    const r2Filled = await call('POST', `/api/prompts/${p1.id}/fill`, { projectId: idA, revision: 2, values: {} });
    assert.equal(r2Filled.status, 200);
    assert.deepEqual((r2Filled.data.fill as { missingRequired: string[] }).missingRequired, []);

    // Cross-project selection.projectId mismatch MUST be refused with 403 scope_refused.
    const crossSelFill = await call('POST', `/api/prompts/${p1.id}/fill`, {
      projectId: idB,
      revision: 1,
      selection: { projectId: idA, route: '/' },
      values: { REQUESTED_CHANGE: 'Check heading' },
    });
    assert.equal(crossSelFill.status, 403);
    assert.equal(crossSelFill.data.code, 'scope_refused');

    // Fill r1 for Project Alpha cleanly.
    const fillA = await call('POST', `/api/prompts/${p1.id}/fill`, {
      projectId: idA,
      revision: 1,
      selection: { projectId: idA, route: '/' },
      values: { REQUESTED_CHANGE: 'Tighten hero rhythm' },
    });
    assert.equal(fillA.status, 200);
    const fillData = fillA.data.fill as { outgoingHash: string; rendered: string; excerpts: { sha256: string }[] };
    const excerptHashes = fillData.excerpts.map((e) => e.sha256);

    // Priority 4: copy-record refuses missing expectedOutgoingHash (400 review_required).
    const missingHash = await call('POST', `/api/prompts/${p1.id}/copy-record`, {
      projectId: idA,
      revision: 1,
      values: { REQUESTED_CHANGE: 'Tighten hero rhythm' },
      reviewedOutgoing: true,
      reviewedExcerptHashes: excerptHashes,
    });
    assert.equal(missingHash.status, 400);
    assert.equal(missingHash.data.code, 'review_required');

    // Priority 4: copy-record refuses outdated expectedOutgoingHash (400 review_required).
    const staleHash = await call('POST', `/api/prompts/${p1.id}/copy-record`, {
      projectId: idA,
      revision: 1,
      values: { REQUESTED_CHANGE: 'Updated value after review' },
      reviewedOutgoing: true,
      reviewedExcerptHashes: excerptHashes,
      expectedOutgoingHash: fillData.outgoingHash,
    });
    assert.equal(staleHash.status, 400);
    assert.equal(staleHash.data.code, 'review_required');

    // Valid copy-record returns server-recomputed outgoing text and matching outgoingHash.
    const goodCopy = await call('POST', `/api/prompts/${p1.id}/copy-record`, {
      projectId: idA,
      revision: 1,
      values: { REQUESTED_CHANGE: 'Tighten hero rhythm' },
      reviewedOutgoing: true,
      reviewedExcerptHashes: excerptHashes,
      expectedOutgoingHash: fillData.outgoingHash,
    });
    assert.equal(goodCopy.status, 200);
    assert.equal(goodCopy.data.outgoingHash, fillData.outgoingHash);
    assert.equal(sha256Text(String(goodCopy.data.rendered)), fillData.outgoingHash);

    // Priority 3: Global prompt manifest history MUST NOT leak Alpha's manifest or file path to Beta or projectless queries!
    const manA = await call('GET', `/api/prompts/${p1.id}/manifests?projectId=${idA}`);
    assert.equal(manA.status, 200);
    assert.equal((manA.data.manifests as unknown[]).length, 1);
    assert.ok(JSON.stringify(manA.data.manifests).includes('alpha-private-spec.md'));

    const manB = await call('GET', `/api/prompts/${p1.id}/manifests?projectId=${idB}`);
    assert.equal(manB.status, 200);
    assert.equal((manB.data.manifests as unknown[]).length, 0);
    assert.ok(!JSON.stringify(manB.data.manifests).includes('alpha-private-spec.md'));

    const manNone = await call('GET', `/api/prompts/${p1.id}/manifests`);
    assert.equal(manNone.status, 200);
    assert.equal((manNone.data.manifests as unknown[]).length, 0);
  } finally {
    await studio.close();
  }
});
