// Agent access (D-033): a second session key for AI agents, kept to copies in the import folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStudio } from '../../src/service/server.ts';
import { launcherFor } from '../../src/service/desktop.ts';

const tmp = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-agents-')));

/** A project record written straight into projects.json, as an approval would leave it. */
function record(id: string, root: string) {
  return { id, name: id, root, framework: 'astro', astroVersion: '7.4.13', configFile: 'astro.config.mjs', astroBin: join(root, 'node_modules/astro/bin/astro.mjs'), approvedCommand: 'x', approvedAt: '2026-12-06T00:00:00.000Z', acknowledgedWarningsHash: null };
}

test('agent access: own key in agent-access.json, kept to the import folder, actions logged, file removed on stop', async () => {
  const dir = tmp();
  const work = join(dir, 'StudioWork');
  const copy = join(work, 'site');
  const owners = join(dir, 'owner-site');
  const placed = join(work, 'placed-by-hand');
  mkdirSync(copy, { recursive: true });
  mkdirSync(owners, { recursive: true });
  mkdirSync(placed, { recursive: true });
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ projects: [record('ownersite01', owners), record('agentcopy01', copy), record('handplaced1', placed)] }));
  // Only folders Studio made by importing count as copies, not anything else put in StudioWork.
  writeFileSync(join(dataDir, 'import-copies.json'), JSON.stringify({ copies: [copy] }));

  const studio = await startStudio({ port: 0, dataDir, uiDir: join(dir, 'no-ui'), agents: true, imports: { parent: work } });
  try {
    assert.ok(studio.agentFile && existsSync(studio.agentFile), 'agent-access.json written');
    const access = JSON.parse(readFileSync(studio.agentFile, 'utf8')) as { url: string; workFolder: string };
    assert.equal(access.url, studio.agentUrl);
    assert.equal(access.workFolder, work);
    const agentKey = access.url.split('#token=')[1];
    assert.ok(agentKey && agentKey !== studio.token, 'a different key from the owner\'s');

    const call = async (key: string, method: string, path: string, body?: unknown, csrf?: string) => {
      const r = await fetch(`${studio.origin}${path}`, { method, headers: { Authorization: `Bearer ${key}`, ...(csrf ? { 'X-WS-CSRF': csrf } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, data: await r.json() as Record<string, unknown> };
    };
    const agentSession = (await call(agentKey, 'GET', '/api/session')).data;
    assert.equal(agentSession.role, 'agent');
    assert.equal(agentSession.workFolder, work);
    assert.equal((await call(studio.token, 'GET', '/api/session')).data.role, 'owner');

    // The project list and per-project routes: agents only see and use copies in the import folder.
    const ids = (r: { data: Record<string, unknown> }) => (r.data.projects as { id: string }[]).map((p) => p.id).sort();
    assert.deepEqual(ids(await call(studio.token, 'GET', '/api/projects')), ['agentcopy01', 'handplaced1', 'ownersite01']);
    assert.deepEqual(ids(await call(agentKey, 'GET', '/api/projects')), ['agentcopy01']);
    assert.equal((await call(agentKey, 'GET', '/api/projects/ownersite01/dev')).status, 403);
    assert.equal((await call(agentKey, 'GET', '/api/projects/agentcopy01/dev')).status, 200);
    assert.equal((await call(agentKey, 'GET', '/api/projects/handplaced1/dev')).status, 403, 'a folder placed in StudioWork by hand is not a copy');
    assert.equal((await call(studio.token, 'GET', '/api/projects/ownersite01/dev')).status, 200);

    // Checking or approving a folder outside the import folder is refused before anything is read.
    const csrf = agentSession.csrf as string;
    const outside = await call(agentKey, 'POST', '/api/projects/approve', { path: owners, command: 'x' }, csrf);
    assert.equal(outside.status, 403);
    assert.equal(outside.data.code, 'agent_scope');
    assert.equal((await call(agentKey, 'POST', '/api/projects/inspect', { path: owners }, csrf)).data.code, 'agent_scope');
    assert.equal((await call(agentKey, 'POST', '/api/projects/inspect', { path: work }, csrf)).data.code, 'agent_scope', 'not the import folder itself');
    assert.notEqual((await call(agentKey, 'POST', '/api/projects/inspect', { path: copy }, csrf)).data.code, 'agent_scope', 'a copy inside it is fine');

    // Deny by default: routes outside the agent list are refused, including reading the log and changing Studio's own data.
    for (const [method, path, body] of [['GET', '/api/security-log'], ['GET', '/api/prompts'], ['GET', '/api/adapters'], ['POST', '/api/imports/link', { site: 'https://example.com', repo: null }], ['POST', '/api/prompts/import', { name: 'x', text: 'y' }], ['POST', '/api/projects/agentcopy01/handoff', {}]] as [string, string, unknown?][]) {
      const r = await call(agentKey, method, path, body, method === 'POST' ? csrf : undefined);
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.data.code, 'agent_not_allowed', `${method} ${path}`);
    }
    assert.equal((await call(studio.token, 'GET', '/api/security-log')).status, 200, 'the owner still can');
    // An agent's emergency stop works, and only for its own copies (nothing is running here).
    assert.deepEqual((await call(agentKey, 'POST', '/api/stop', {}, csrf)).data.stopped, []);

    // Agent changes are logged before and after; the keys never are.
    const bad = await call(agentKey, 'POST', '/api/projects/agentcopy01/propose', {}, csrf);
    assert.ok(bad.status >= 400, 'a malformed change is refused');
    assert.equal((await call(agentKey, 'POST', '/api/imports/resolve', { link: 'https://github.com/acme/site' }, csrf)).status, 200);
    const log = readFileSync(join(studio.dataDir, 'security.jsonl'), 'utf8');
    assert.match(log, /"event":"agent-access-on"/);
    assert.match(log, /"event":"agent-request","detail":\{"path":"\/api\/imports\/resolve"\}/);
    assert.match(log, /"event":"agent-action","detail":\{"path":"\/api\/imports\/resolve"\}/);
    assert.match(log, /"event":"agent-request-failed","detail":\{"path":"\/api\/projects\/agentcopy01\/propose"/);
    assert.match(log, /"event":"agent-not-allowed"/);
    assert.match(log, /"event":"agent-scope-refused"/);
    assert.ok(!log.includes(agentKey) && !log.includes(studio.token), 'no keys in the log');
  } finally {
    await studio.close();
  }
  assert.equal(existsSync(join(dataDir, 'agent-access.json')), false, 'removed when Studio stops');
});

test('agent access is off unless asked for: no file, and no second key is accepted', async () => {
  const dir = tmp();
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'agent-access.json'), '{"url":"left over from a crash"}');
  const studio = await startStudio({ port: 0, dataDir, uiDir: join(dir, 'no-ui') });
  try {
    assert.equal(studio.agentUrl, null);
    assert.equal(studio.agentFile, null);
    assert.equal(existsSync(join(dataDir, 'agent-access.json')), false, 'a stale file is removed');
    const r = await fetch(`${studio.origin}/api/session`, { headers: { Authorization: 'Bearer ' + 'a'.repeat(43) } });
    assert.equal(r.status, 401);
  } finally {
    await studio.close();
  }
});

test('launcher with --agents', () => {
  const win = launcherFor({ platform: 'win32', node: 'C:\\node\\node.exe', repoRoot: 'C:\\studio', agents: true });
  assert.match(win.content, /main\.ts" --app --agents\r?\n/);
  const plain = launcherFor({ platform: 'win32', node: 'C:\\node\\node.exe', repoRoot: 'C:\\studio' });
  assert.doesNotMatch(plain.content, /--agents/);
  assert.match(launcherFor({ platform: 'linux', node: '/usr/bin/node', repoRoot: '/opt/studio', agents: true }).content, /--app --agents/);
});

test('project names: copies with the same name show their folder in the list', async () => {
  const { projectLabel } = await import('../../ui/src/project-label.ts');
  const a = { id: 'a', name: 'astro-basic', root: 'C:/Users/x/StudioWork/website-studio-2/fixtures/astro-basic' };
  const b = { id: 'b', name: 'astro-basic', root: '/home/x/StudioWork/website-studio-3/fixtures/astro-basic' };
  const c = { id: 'c', name: 'Bakery', root: '/home/x/StudioWork/bakery' };
  assert.equal(projectLabel(a, [a, b, c]), 'astro-basic (website-studio-2/fixtures/astro-basic)');
  assert.equal(projectLabel(b, [a, b, c]), 'astro-basic (website-studio-3/fixtures/astro-basic)');
  assert.equal(projectLabel(c, [a, b, c]), 'Bakery');
  assert.equal(projectLabel(a, [a]), 'astro-basic');
});
