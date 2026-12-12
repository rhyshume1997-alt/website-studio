// The pre-start safety scan: each rule, on synthetic files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanProject } from '../../src/core/safety-scan.ts';

function site(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'ws-scan-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const kinds = (root: string) => scanProject(root).findings.map((f) => `${f.severity}:${f.kind}:${f.file}`).sort();

test('a clean synthetic site has no findings', () => {
  const r = scanProject(site({ 'package.json': '{"dependencies":{"astro":"7.4.13"}}', 'src/pages/index.astro': '<h1>Hello</h1>\n<a href="mailto:hello@example.invalid">Email</a>', 'src/styles/a.css': 'h1{color:red}' }));
  assert.deepEqual(r.findings, []);
  assert.equal(r.blocking, 0);
});

// Fake, secret-SHAPED values for the scanner to find. They are assembled at run time so that no
// complete key-like string sits in this public file (and repository secret scanners stay quiet).
const fake = {
  aws: ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join(''),
  stripe: ['sk', '_live_', 'abcdefghijklmnop'].join(''),
  pem: ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join(''),
  npm: ['//registry.npmjs.org/:_auth', 'Token=abc'].join(''),
};

test('blocking: env files, keys, credential files and live-looking secrets', () => {
  const root = site({
    '.env': 'X=1', '.env.production': 'X=1', 'certs/server.key': 'x', 'id_rsa': 'x', 'credentials.json': '{}',
    'src/lib/aws.ts': `const k = "${fake.aws}";`, 'src/lib/pay.ts': `const s = "${fake.stripe}";`,
    'notes.txt': fake.pem, '.npmrc': fake.npm,
  });
  const r = scanProject(root);
  assert.equal(r.blocking, 9, JSON.stringify(r.findings, null, 1));
  assert.ok(r.findings.every((f) => f.severity === 'block'));
});

test('warnings: forms, remote scripts and fonts, analytics, outside fetch, private env, data files, install scripts, remote packages, server code, deploy links', () => {
  const root = site({
    '.env.example': 'API_KEY=', 'exports/customers.csv': 'a,b',
    'package.json': JSON.stringify({ scripts: { postinstall: 'node setup.js' }, dependencies: { astro: '7.4.13', stripe: '1.0.0', '@astrojs/vercel': '1.0.0' } }),
    'astro.config.mjs': "export default { output: 'server' }",
    'src/pages/contact.astro': '<form action="https://formspree.io/f/x"></form>\n<script src="https://www.googletagmanager.com/gtag/js"></script>\n<link href="https://fonts.googleapis.com/css2?family=X" rel="stylesheet">',
    'src/pages/api/send.ts': 'export const POST = async () => { await fetch("https://api.example.com/send"); return new Response(import.meta.env.MAIL_SECRET); };',
    '.vercel/project.json': '{}',
  });
  const found = kinds(root);
  for (const k of ['warn:env-template', 'warn:data-file', 'warn:install-script', 'warn:remote-service', 'warn:server-output', 'warn:live-form', 'warn:remote-script', 'warn:analytics', 'warn:remote-font', 'warn:remote-request', 'warn:private-env', 'warn:endpoint', 'warn:deploy-link']) {
    assert.ok(found.some((f) => f.startsWith(k)), `missing ${k} in\n${found.join('\n')}`);
  }
  assert.equal(scanProject(root).blocking, 0);
});

test('symbolic links are reported and never followed', () => {
  const outside = site({ '.env': 'SECRET=1' });
  const root = site({ 'src/pages/index.astro': '<h1>x</h1>' });
  symlinkSync(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const r = scanProject(root);
  assert.deepEqual(r.findings.map((f) => `${f.severity}:${f.kind}:${f.file}`), ['warn:symlink:linked']);
});

test('the acknowledgement hash changes when the set of warnings changes', () => {
  const root = site({ 'src/pages/index.astro': '<script src="https://cdn.example.com/x.js"></script>' });
  const a = scanProject(root).warningsHash;
  writeFileSync(join(root, 'backup.sql'), 'x');
  assert.notEqual(scanProject(root).warningsHash, a);
});

test('findings never repeat secret-looking values or full outside URLs', () => {
  const value = ['Zq8', 'vN2xLp4', 'Rt7Wm'].join('');
  const root = site({
    'src/lib/config.ts': `export const api_key = "${value}";`,
    'src/pages/contact.astro': '<form action="https://forms.example.net/f/abc123XYZ?ref=site"></form>\n<script src="https://cdn.example.org/tag.js?id=G-12345"></script>',
    'src/lib/send.ts': 'await fetch("https://api.example.net/v1/messages/secretpath")',
    'src/pages/join.astro': '<form data-x action="https://formspree.io/f/xyzFORM9"></form>',
  });
  const text = JSON.stringify(scanProject(root).findings);
  assert.ok(!text.includes(value), text);
  for (const leaked of ['abc123XYZ', 'ref=site', 'G-12345', 'secretpath', '/f/', '/v1/', 'xyzFORM9']) assert.ok(!text.includes(leaked), `${leaked} leaked: ${text}`);
  for (const host of ['forms.example.net', 'cdn.example.org', 'api.example.net']) assert.ok(text.includes(host), `${host} is kept so the warning stays useful`);
  assert.match(text, /\[redacted\]/);
});

test('a worktree .git file still warns about the repository remote', () => {
  const git = mkdtempSync(join(tmpdir(), 'ws-git-'));
  mkdirSync(join(git, 'worktrees', 'wt'), { recursive: true });
  writeFileSync(join(git, 'config'), '[remote "origin"]\n\turl = https://example.invalid/studio.git\n');
  writeFileSync(join(git, 'worktrees', 'wt', 'commondir'), '../..\n');
  const copy = site({ 'src/pages/index.astro': '<h1>Hello</h1>' });
  writeFileSync(join(copy, '.git'), `gitdir: ${join(git, 'worktrees', 'wt')}\n`);
  const hit = scanProject(copy).findings.find((f) => f.kind === 'git-remote');
  assert.ok(hit, 'the remote is still a warning');
  assert.equal(hit.severity, 'warn');
  assert.match(hit.detail, /remote "origin"/);
});

test('a .git directory remote is still a warning', () => {
  const copy = site({ 'src/pages/index.astro': '<h1>Hello</h1>' });
  mkdirSync(join(copy, '.git'));
  writeFileSync(join(copy, '.git', 'config'), '[remote "origin"]\n\turl = https://example.invalid/studio.git\n');
  assert.ok(scanProject(copy).findings.some((f) => f.kind === 'git-remote' && f.severity === 'warn'));
});
