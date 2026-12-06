// Agent access (D-033): a second session key for AI agents, kept to copies in the import folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStudio } from '../../src/service/server.ts';
import { launcherFor } from '../../src/service/desktop.ts';
import type { ImportTools } from '../../src/service/importer.ts';

const tmp = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-agents-')));

/** A project record written straight into projects.json, as an approval would leave it. */
function record(id: string, root: string) {
  return { id, name: id, root, framework: 'astro', astroVersion: '7.4.13', configFile: 'astro.config.mjs', astroBin: join(root, 'node_modules/astro/bin/astro.mjs'), approvedCommand: 'x', approvedAt: '2026-12-06T00:00:00.000Z', acknowledgedWarningsHash: null };
}

/** A record in import-copies.json, as the importer leaves it, with the folder's identity. */
function copyRecord(path: string, by: 'owner' | 'agent', agents: 'no' | 'waiting' | 'yes', source = 'acme/site') {
  const s = statSync(path, { bigint: true });
  return { path, id: `${s.dev}:${s.ino}:${s.birthtimeNs}`, by, kind: 'repo', source, made: '2026-12-06T00:00:00.000Z', agents };
}

test('agent access: own key, only the agent\'s copies, deny by default, owner OK before code runs, logged', async () => {
  const dir = tmp();
  const work = join(dir, 'StudioWork');
  const copy = join(work, 'site');
  const waiting = join(work, 'unlisted');
  const ownerCopy = join(work, 'owners-import');
  const placed = join(work, 'placed-by-hand');
  const replaced = join(work, 'replaced');
  const owners = join(dir, 'owner-site');
  for (const d of [copy, waiting, ownerCopy, placed, replaced, owners]) mkdirSync(d, { recursive: true });
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ projects: [record('ownersite01', owners), record('agentcopy01', copy), record('waitcopy01', waiting), record('ownercopy01', ownerCopy), record('handplaced1', placed), record('replaced01', replaced)] }));
  // Only folders Studio made by importing count as copies, with the folder's identity at the time.
  const replacedRec = copyRecord(replaced, 'agent', 'yes');
  rmSync(replaced, { recursive: true });
  mkdirSync(replaced); // a different folder now at the same path
  writeFileSync(join(dataDir, 'import-copies.json'), JSON.stringify({ copies: [copyRecord(copy, 'agent', 'yes'), copyRecord(waiting, 'agent', 'waiting', 'stranger/site'), copyRecord(ownerCopy, 'owner', 'no'), replacedRec] }));
  const failGit: ImportTools = { async git() { return { code: 1, stdout: '', stderr: 'fatal: repository not found' }; }, async install() { /* not reached */ }, async capture() { throw new Error('not used'); } };

  const studio = await startStudio({ port: 0, dataDir, uiDir: join(dir, 'no-ui'), agents: true, imports: { parent: work, tools: failGit } });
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
    const ownerSession = (await call(studio.token, 'GET', '/api/session')).data;
    assert.equal(ownerSession.role, 'owner');
    assert.equal(ownerSession.agents, true);
    const csrf = agentSession.csrf as string;
    const own = (method: string, path: string, body?: unknown) => call(studio.token, method, path, body, method === 'POST' ? csrf : undefined);
    const ag = (method: string, path: string, body?: unknown) => call(agentKey, method, path, body, method === 'POST' ? csrf : undefined);

    // Agents see and use only their own copies: not the owner's projects or imports, not a folder
    // placed in StudioWork by hand, not a folder that replaced a copy at the same path.
    const ids = (r: { data: Record<string, unknown> }) => (r.data.projects as { id: string }[]).map((p) => p.id).sort();
    assert.deepEqual(ids(await own('GET', '/api/projects')), ['agentcopy01', 'handplaced1', 'ownercopy01', 'ownersite01', 'replaced01', 'waitcopy01']);
    assert.deepEqual(ids(await ag('GET', '/api/projects')), ['agentcopy01', 'waitcopy01']);
    for (const [id, want] of [['agentcopy01', 200], ['waitcopy01', 200], ['ownersite01', 403], ['ownercopy01', 403], ['handplaced1', 403], ['replaced01', 403]] as const) {
      assert.equal((await ag('GET', `/api/projects/${id}/dev`)).status, want, id);
    }
    assert.equal((await own('GET', '/api/projects/ownersite01/dev')).status, 200);

    // Checking or approving a folder outside the agent's copies is refused before anything is read.
    const outside = await ag('POST', '/api/projects/approve', { path: owners, command: 'x' });
    assert.equal(outside.status, 403);
    assert.equal(outside.data.code, 'agent_scope');
    assert.equal((await ag('POST', '/api/projects/inspect', { path: owners })).data.code, 'agent_scope');
    assert.equal((await ag('POST', '/api/projects/inspect', { path: work })).data.code, 'agent_scope', 'not the import folder itself');
    assert.equal((await ag('POST', '/api/projects/inspect', { path: ownerCopy })).data.code, 'agent_scope', 'not the owner\'s own import');
    assert.notEqual((await ag('POST', '/api/projects/inspect', { path: copy })).data.code, 'agent_scope', 'its own copy is fine');

    // A copy from a source not on the owner's list: the agent can look, but not approve or start it.
    assert.equal((await ag('POST', '/api/projects/inspect', { path: waiting })).status, 200);
    for (const r of [await ag('POST', '/api/projects/approve', { path: waiting, command: 'x' }), await ag('POST', '/api/projects/waitcopy01/dev/start', {})]) {
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'agent_needs_owner');
    }
    assert.notEqual((await ag('POST', '/api/projects/approve', { path: copy, command: 'x' })).data.code, 'agent_needs_owner', 'an allowed copy goes on to the normal checks');

    // The owner manages agent access; agents cannot.
    for (const [m, path, body] of [['GET', '/api/agent-access'], ['POST', '/api/agent-access/sources', { sources: ['stranger'] }], ['POST', '/api/agent-access/copy', { path: waiting, agents: 'yes' }]] as [string, string, unknown?][]) {
      assert.equal((await ag(m, path, body)).data.code, 'agent_not_allowed', path);
    }
    const settings = (await own('GET', '/api/agent-access')).data as { on: boolean; sources: string[]; copies: { path: string; agents: string; present: boolean }[] };
    assert.equal(settings.on, true);
    assert.deepEqual(settings.sources, []);
    assert.deepEqual(settings.copies.map((c) => [c.path, c.agents, c.present]), [[copy, 'yes', true], [waiting, 'waiting', true], [ownerCopy, 'no', true], [replaced, 'yes', false]]);
    assert.deepEqual((await own('POST', '/api/agent-access/sources', { sources: ['https://github.com/Acme/', 'acme/site.git', 'acme'] })).data.sources, ['acme', 'acme/site']);
    assert.equal((await own('POST', '/api/agent-access/sources', { sources: ['not a/valid/source'] })).data.code, 'bad_input');
    assert.equal((await own('POST', '/api/agent-access/copy', { path: replaced, agents: 'yes' })).data.code, 'copy_changed');
    assert.equal((await own('POST', '/api/agent-access/copy', { path: waiting, agents: 'yes' })).status, 200);
    assert.notEqual((await ag('POST', '/api/projects/approve', { path: waiting, command: 'x' })).data.code, 'agent_needs_owner', 'allowed by the owner');
    assert.equal((await own('POST', '/api/agent-access/copy', { path: ownerCopy, agents: 'yes' })).status, 200);
    assert.deepEqual(ids(await ag('GET', '/api/projects')), ['agentcopy01', 'ownercopy01', 'waitcopy01'], 'shared by the owner');
    await own('POST', '/api/agent-access/copy', { path: ownerCopy, agents: 'no' });
    assert.deepEqual(ids(await ag('GET', '/api/projects')), ['agentcopy01', 'waitcopy01'], 'and withdrawn');

    // Deny by default: routes outside the agent list are refused, including reading the log and changing Studio's own data.
    for (const [method, path, body] of [['GET', '/api/security-log'], ['GET', '/api/prompts'], ['GET', '/api/adapters'], ['POST', '/api/imports/link', { site: 'https://example.com', repo: null }], ['POST', '/api/prompts/import', { name: 'x', text: 'y' }], ['POST', '/api/projects/agentcopy01/handoff', {}]] as [string, string, unknown?][]) {
      const r = await ag(method, path, body);
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.data.code, 'agent_not_allowed', `${method} ${path}`);
    }
    assert.equal((await own('GET', '/api/security-log')).status, 200, 'the owner still can');

    // Imports: agents only see their own.
    const ownerJob = (await own('POST', '/api/imports/start', { link: 'https://github.com/acme/site' })).data.job as { id: string; by: string };
    assert.equal(ownerJob.by, 'owner');
    assert.equal((await own('GET', `/api/imports/${ownerJob.id}`)).status, 200);
    assert.equal((await ag('GET', `/api/imports/${ownerJob.id}`)).status, 404, 'an agent cannot see the owner\'s import');
    assert.equal((await ag('POST', `/api/imports/${ownerJob.id}/choose`, { app: '' })).status, 404, 'or finish it');
    const agentJob = (await ag('POST', '/api/imports/start', { link: 'https://github.com/acme/site' })).data.job as { id: string; by: string };
    assert.equal(agentJob.by, 'agent');
    assert.equal((await ag('GET', `/api/imports/${agentJob.id}`)).status, 200);

    // Emergency stop: an agent's stops only its own copies' dev servers, never the owner's.
    const fake = () => { const d = { status: 'running', stopped: false, async stop() { d.stopped = true; d.status = 'stopped'; } }; return d; };
    const ownerServer = fake();
    const agentServer = fake();
    (studio.devServers as Map<string, unknown>).set('ownersite01', ownerServer);
    (studio.devServers as Map<string, unknown>).set('agentcopy01', agentServer);
    assert.deepEqual((await ag('POST', '/api/stop', {})).data.stopped, ['agentcopy01']);
    assert.equal(agentServer.stopped, true);
    assert.equal(ownerServer.stopped, false, 'the owner\'s dev server keeps running');
    (studio.devServers as Map<string, unknown>).delete('ownersite01');
    (studio.devServers as Map<string, unknown>).delete('agentcopy01');

    // Security events an agent's page sends are marked as the agent's.
    await ag('POST', '/api/security-event', { event: 'bad-token', detail: 'made up' });
    // Agent requests are logged as soon as the key is checked, before the CSRF token or body are read.
    assert.equal((await call(agentKey, 'POST', '/api/imports/resolve', { link: 'x' }, 'wrong-csrf')).data.code, 'csrf');
    const bad = await ag('POST', '/api/projects/agentcopy01/propose', {});
    assert.ok(bad.status >= 400, 'a malformed change is refused');
    assert.equal((await ag('POST', '/api/imports/resolve', { link: 'https://github.com/acme/site' })).status, 200);

    const lines = readFileSync(join(studio.dataDir, 'security.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { source: string; event: string; detail: Record<string, unknown> | null });
    const ev = (event: string, path?: string) => lines.filter((l) => l.event === event && (!path || l.detail?.path === path));
    assert.equal(ev('agent-access-on').length, 1);
    const [req] = ev('agent-request', '/api/imports/resolve').slice(-1);
    const [done] = ev('agent-action', '/api/imports/resolve').slice(-1);
    assert.match(String(req.detail?.rid), /^[0-9a-f]{12}$/);
    assert.equal(done.detail?.rid, req.detail?.rid, 'request and outcome share one number');
    assert.ok(ev('agent-request-failed').some((l) => l.detail?.code === 'csrf'), 'a request with a wrong CSRF token is still logged');
    assert.ok(ev('agent-request-failed', '/api/projects/agentcopy01/propose').length === 1);
    assert.ok(ev('agent-not-allowed').length >= 6);
    assert.ok(ev('agent-scope-refused').length >= 5);
    assert.equal(ev('agent-needs-owner').length, 2);
    assert.ok(ev('agent-copy-allowed').length === 2 && ev('agent-copy-withdrawn').length === 1 && ev('agent-sources-changed').length === 1);
    assert.deepEqual(ev('bad-token').map((l) => l.source), ['agent-ui'], 'an agent cannot log as Studio');
    const log = lines.map((l) => JSON.stringify(l)).join('\n');
    assert.ok(!log.includes(agentKey) && !log.includes(studio.token), 'no keys in the log');
  } finally {
    await studio.close();
  }
  assert.equal(existsSync(join(dataDir, 'agent-access.json')), false, 'removed when Studio stops');
});

test('agent imports: a source on the owner\'s list can run straight away; any other waits for the owner; the owner\'s imports stay the owner\'s', async () => {
  const dir = tmp();
  const work = join(dir, 'StudioWork');
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'agent-sources.json'), JSON.stringify({ sources: ['trusted'] }));
  const gitCalls: { args: string[]; isolated: boolean }[] = [];
  const tools: ImportTools = {
    async git(args, _cwd, opts) {
      gitCalls.push({ args, isolated: !!opts?.isolated });
      if (args.includes('clone')) { const dest = args[args.length - 1]; mkdirSync(dest, { recursive: true }); writeFileSync(join(dest, 'package.json'), JSON.stringify({ name: 'x', dependencies: { astro: '7.4.13' } })); writeFileSync(join(dest, 'astro.config.mjs'), 'export default {};\n'); }
      return { code: 0, stdout: '', stderr: '' };
    },
    async install(folder) {
      installs.push(folder);
      mkdirSync(join(folder, 'node_modules'), { recursive: true });
      if (removeSourcesOnInstall) { removeSourcesOnInstall = false; writeFileSync(join(dataDir, 'agent-sources.json'), JSON.stringify({ sources: [] })); }
      if (replaceOnInstall && folder === replaceOnInstall) { renameSync(folder, `${folder}-moved`); mkdirSync(folder); replaceOnInstall = ''; }
    },
    // A live page; on bad.example the capture lets a raw expression through, as a capture bug might.
    async capture(o) {
      const host = new URL(o.url).host;
      const body = host === 'bad.example' ? '<main><p>{Astro.glob("/")}</p></main>' : '<main><h1>Fine</h1></main>';
      return { origin: `https://${host}`, sheets: [], assets: [], skipped: [], refused: [], pages: [{ url: `https://${host}/`, title: 'T', lang: 'en', htmlClass: null, bodyClass: null, description: null, canonical: null, viewport: null, metas: [], icons: [], jsonLd: [], styles: [], body, header: null, footer: null, removed: { scripts: 0, handlers: 0, attributes: 0 } }] };
    },
  };
  const installs: string[] = [];
  let removeSourcesOnInstall = false;
  let replaceOnInstall = '';
  const studio = await startStudio({ port: 0, dataDir, uiDir: join(dir, 'no-ui'), agents: true, imports: { parent: work, tools } });
  try {
    const agentKey = studio.agentUrl!.split('#token=')[1];
    const csrf = ((await (await fetch(`${studio.origin}/api/session`, { headers: { Authorization: `Bearer ${agentKey}` } })).json()) as { csrf: string }).csrf;
    const post = async (key: string, path: string, body: unknown) => (await fetch(`${studio.origin}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'X-WS-CSRF': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<Record<string, unknown>>;
    const get = async (key: string, path: string) => (await fetch(`${studio.origin}${path}`, { headers: { Authorization: `Bearer ${key}` } })).json() as Promise<Record<string, unknown>>;
    const finish = async (key: string, id: string) => {
      for (let i = 0; i < 200; i++) { const j = (await get(key, `/api/imports/${id}`)).job as { status: string; notes: string[]; root: string }; if (j.status !== 'running') return j; await new Promise((r) => setTimeout(r, 20)); }
      throw new Error('import did not finish');
    };
    const listed = await finish(agentKey, ((await post(agentKey, '/api/imports/start', { link: 'https://github.com/Trusted/site' })).job as { id: string }).id);
    const unlisted = await finish(agentKey, ((await post(agentKey, '/api/imports/start', { link: 'https://github.com/stranger/site' })).job as { id: string }).id);
    const ownerImport = await finish(studio.token, ((await post(studio.token, '/api/imports/start', { link: 'https://github.com/stranger/other' })).job as { id: string }).id);
    assert.equal(listed.status, 'done');
    assert.doesNotMatch(listed.notes.join(' '), /waits for the owner/);
    assert.match(unlisted.notes.join(' '), /stranger\/site is not on the owner's list/);
    type CopyView = { path: string; source: string; by: string; agents: string; allowedBy: string | null; packagesWaiting: boolean; installing: boolean };
    const copies = async () => (await get(studio.token, '/api/agent-access')).copies as CopyView[];
    assert.deepEqual((await copies()).map((c) => `${c.by} ${c.source} ${c.agents} ${c.allowedBy}`), ['agent Trusted/site yes source', 'agent stranger/site waiting null', 'owner stranger/other no null']);
    // Agent clones run git without the owner's settings or sign-in; the owner's use them.
    assert.deepEqual(gitCalls.map((c) => c.isolated), [true, true, true, true, false, false]);
    assert.ok(gitCalls.slice(0, 4).filter((c) => c.args.includes('clone')).every((c) => c.args.includes('credential.helper=')));

    // Packages for the waiting copy are not installed: its package.json decides what npm downloads.
    assert.deepEqual(installs, [listed.root, ownerImport.root]);
    assert.match(unlisted.notes.join(' '), /packages are installed, and its code can run, only once the owner allows it/);
    const waiting = (await copies()).find((c) => c.source === 'stranger/site')!;
    assert.equal(waiting.packagesWaiting, true);
    // The owner allows it: packages are installed (scripts never run), then agents may run it.
    assert.equal(((await post(studio.token, '/api/agent-access/copy', { path: waiting.path, agents: 'yes' })).copy as { installing: boolean }).installing, true);
    for (let i = 0; i < 100 && (await copies()).find((c) => c.path === waiting.path)!.installing; i++) await new Promise((r) => setTimeout(r, 20));
    const allowed = (await copies()).find((c) => c.path === waiting.path)!;
    assert.deepEqual([allowed.agents, allowed.allowedBy, allowed.packagesWaiting], ['yes', 'owner', false]);
    assert.deepEqual(installs, [listed.root, ownerImport.root, unlisted.root]);

    // Rebuilt sites: Studio's own code runs; a rebuild with anything else from the page waits.
    const good = await finish(agentKey, ((await post(agentKey, '/api/imports/start', { link: 'https://good.example/', mode: 'rebuild', maxPages: 1, confirmOwnership: true })).job as { id: string }).id);
    const bad = await finish(agentKey, ((await post(agentKey, '/api/imports/start', { link: 'https://bad.example/', mode: 'rebuild', maxPages: 1, confirmOwnership: true })).job as { id: string }).id);
    assert.equal(good.status, 'done');
    assert.equal(bad.status, 'done');
    assert.match(bad.notes.join(' '), /Not plain generated code: src\/pages\/index\.astro: an expression from the page/);
    assert.deepEqual((await copies()).filter((c) => c.source.endsWith('.example')).map((c) => `${c.source} ${c.agents} ${c.allowedBy} ${c.packagesWaiting}`), ['good.example yes rebuilt false', 'bad.example waiting null true']);
    assert.deepEqual(installs.slice(3), [good.root], 'the waiting rebuild gets no packages either');

    // The folder is checked again after its packages are installed: replaced meanwhile, agents are not let in.
    replaceOnInstall = bad.root;
    await post(studio.token, '/api/agent-access/copy', { path: bad.root, agents: 'yes' });
    for (let i = 0; i < 100 && (await copies()).find((c) => c.path === bad.root)!.installing; i++) await new Promise((r) => setTimeout(r, 20));
    const swapped = (await get(studio.token, '/api/agent-access')).copies as (CopyView & { installError: string | null; present: boolean })[];
    const badNow = swapped.find((c) => c.path === bad.root)!;
    assert.deepEqual([badNow.agents, badNow.present], ['waiting', false]);
    assert.match(badNow.installError ?? '', /folder changed while its packages were being installed/);

    // One decision per import: a source taken off the list while its copy is being made leaves the copy waiting.
    removeSourcesOnInstall = true;
    const racer = await finish(agentKey, ((await post(agentKey, '/api/imports/start', { link: 'https://github.com/trusted/racer' })).job as { id: string }).id);
    assert.equal(installs.at(-1), racer.root, 'it was listed when its packages were installed');
    assert.equal((await copies()).find((c) => c.path === racer.root)!.agents, 'waiting', 'but no longer when it was recorded');
    writeFileSync(join(dataDir, 'agent-sources.json'), JSON.stringify({ sources: ['trusted'] }));

    // Taking agents off a copy, or its source off the list, stops anything of it that is running.
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ projects: [record('listedcopy1', listed.root), record('allowedcop1', unlisted.root)] }));
    const fake = () => { const d = { status: 'running', stopped: false, async stop() { d.stopped = true; d.status = 'stopped'; } }; return d; };
    const listedServer = fake();
    const allowedServer = fake();
    (studio.devServers as Map<string, unknown>).set('listedcopy1', listedServer);
    (studio.devServers as Map<string, unknown>).set('allowedcop1', allowedServer);
    await post(studio.token, '/api/agent-access/copy', { path: unlisted.root, agents: 'no' });
    assert.equal(allowedServer.stopped, true, 'withdrawn: its preview is stopped');
    assert.equal((await copies()).find((c) => c.path === unlisted.root)!.agents, 'waiting', 'and it waits again');
    assert.equal(listedServer.stopped, false);
    assert.deepEqual((await post(studio.token, '/api/agent-access/sources', { sources: [] })).backToWaiting, [listed.root]);
    assert.equal(listedServer.stopped, true, 'source taken off the list: its preview is stopped');
    assert.equal((await copies()).find((c) => c.path === listed.root)!.agents, 'waiting');
    assert.equal((await copies()).find((c) => c.source === 'good.example')!.agents, 'yes', 'rebuilt sites do not depend on the list');
    (studio.devServers as Map<string, unknown>).clear();
  } finally {
    await studio.close();
  }
});

test('an install Studio stopped during keeps the copy waiting, and allowing it again finishes it', async () => {
  const dir = tmp();
  const work = join(dir, 'StudioWork');
  const dataDir = join(dir, 'data');
  const copy = join(work, 'site');
  mkdirSync(copy, { recursive: true });
  mkdirSync(dataDir);
  // A record from before the creation time was part of a folder's identity (device and file number only) still counts.
  const s = statSync(copy, { bigint: true });
  writeFileSync(join(dataDir, 'import-copies.json'), JSON.stringify({ copies: [{ ...copyRecord(copy, 'agent', 'waiting', 'stranger/site'), id: `${s.dev}:${s.ino}`, allowedBy: null, install: { dir: copy, command: 'ci' }, installing: true }] }));
  const installs: string[] = [];
  const tools: ImportTools = { async git() { return { code: 1, stdout: '', stderr: '' }; }, async install(folder) { installs.push(folder); }, async capture() { throw new Error('not used'); } };
  const studio = await startStudio({ port: 0, dataDir, uiDir: join(dir, 'no-ui'), agents: true, imports: { parent: work, tools } });
  try {
    const csrf = ((await (await fetch(`${studio.origin}/api/session`, { headers: { Authorization: `Bearer ${studio.token}` } })).json()) as { csrf: string }).csrf;
    const view = async () => ((await (await fetch(`${studio.origin}/api/agent-access`, { headers: { Authorization: `Bearer ${studio.token}` } })).json()) as { copies: { agents: string; installing: boolean; packagesWaiting: boolean; installError: string | null }[] }).copies[0];
    const before = await view();
    assert.deepEqual([before.agents, before.installing, before.packagesWaiting], ['waiting', false, true]);
    assert.match(before.installError ?? '', /Studio stopped while its packages were being installed/);
    const r = await fetch(`${studio.origin}/api/agent-access/copy`, { method: 'POST', headers: { Authorization: `Bearer ${studio.token}`, 'X-WS-CSRF': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: copy, agents: 'yes' }) });
    assert.equal(r.status, 200);
    for (let i = 0; i < 100 && (await view()).installing; i++) await new Promise((res) => setTimeout(res, 20));
    const after = await view();
    assert.deepEqual([after.agents, after.packagesWaiting, after.installError], ['yes', false, null]);
    assert.deepEqual(installs, [copy]);
    assert.match(readFileSync(join(dataDir, 'security.jsonl'), 'utf8'), /agent-copy-install-interrupted/);
  } finally {
    await studio.close();
  }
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
