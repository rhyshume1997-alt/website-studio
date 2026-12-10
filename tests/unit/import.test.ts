// Opening a site from a link (D-032): link parsing, safe-copy rules, the rebuild generator and the
// import jobs with fake tools. No network, no git, no npm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, cpSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseLink, isPrivateHost, filesToLeaveOut, findAstroApps, installFolder, SiteLinks, freeFolder, LinkRefused, branchSplits, isMissingBranch } from '../../src/core/site-link.ts';
import { routeFor, assetPath, rewriteCssUrls, processCss, resolveMarkers, buildAstroSite, astroString, rebuiltCodeProblems, astroTreeProblems, type CapturedPage } from '../../src/core/rebuild.ts';
import { indexAstro } from '../../src/core/astro-source.ts';
import { Importer, cloneArgs, realImportTools, REMOVE_REMOTE_ARGS, type ImportTools, type ImportJob } from '../../src/service/importer.ts';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Real, long path: Windows runners give a short 8.3 temp path (RUNNER~1), which Studio expands.
const tmp = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-import-')));
const put = (root: string, rel: string, text: string) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };
const astroApp = (root: string, rel = '') => {
  put(root, join(rel, 'package.json'), JSON.stringify({ name: 'x', dependencies: { astro: '7.4.13' } }));
  put(root, join(rel, 'astro.config.mjs'), 'export default {};\n');
  put(root, join(rel, 'src/pages/index.astro'), '<h1>Hi</h1>\n');
};

test('parseLink: GitHub repository links in their usual forms', () => {
  const a = parseLink('https://github.com/acme/site');
  assert.deepEqual(a, { kind: 'repo', cloneUrl: 'https://github.com/acme/site.git', label: 'acme/site', repoName: 'site', branch: null, subdir: null });
  assert.equal(parseLink('github.com/acme/site.git').kind, 'repo');
  assert.deepEqual(parseLink('git@github.com:acme/site.git'), a);
  const t = parseLink('https://github.com/acme/mono/tree/main/apps/web');
  assert.equal(t.kind === 'repo' && t.branch, 'main');
  assert.equal(t.kind === 'repo' && t.subdir, 'apps/web');
});

test('parseLink: refuses unsafe or unclear links', () => {
  for (const bad of ['', 'ftp://example.com', 'https://user:pw@github.com/a/b', 'https://github.com/acme', 'https://github.com/acme/site/blob/main/x.astro', 'https://github.com/acme/site/tree/-x', 'https://github.com/acme/site/tree/main/a%5Cb','http://localhost:4321', 'http://192.168.1.10', 'http://[::1]/', 'file:///etc/passwd', 'intranet', 'a b']) {
    assert.throws(() => parseLink(bad), LinkRefused, bad);
  }
  // Test seams only.
  assert.equal(parseLink('http://127.0.0.1:8080/', { allowLoopbackSites: true }).kind, 'website');
  assert.equal(parseLink('file:///tmp/repo.git', { allowFileRepos: true }).kind, 'repo');
});

test('parseLink: websites are normalised to their address and host', () => {
  assert.deepEqual(parseLink('Example.co.uk/about#team'), { kind: 'website', url: 'https://example.co.uk/about', host: 'example.co.uk' });
});

test('isPrivateHost covers loopback, private, link-local and mapped addresses', () => {
  for (const h of ['localhost', 'a.localhost', '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '[::1]', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', 'printer.local']) assert.equal(isPrivateHost(h), true, h);
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '2606:4700::1']) assert.equal(isPrivateHost(h), false, h);
});

test('filesToLeaveOut finds env files, keys, credentials, deploy links and npm tokens, not templates', () => {
  const root = tmp();
  put(root, '.env', 'X=1');
  put(root, '.env.production', 'X=1');
  put(root, '.env.example', 'X=');
  put(root, 'certs/site.pem', 'x');
  put(root, 'credentials.json', '{}');
  put(root, '.vercel/project.json', '{}');
  put(root, '.npmrc', '//registry.npmjs.org/:_authToken=abc');
  put(root, 'apps/web/.npmrc', 'save-exact=true');
  put(root, 'src/pages/index.astro', 'x');
  const out = filesToLeaveOut(root).map((f) => f.rel).sort();
  assert.deepEqual(out, ['.env', '.env.production', '.npmrc', '.vercel', 'certs/site.pem', 'credentials.json']);
});

test('findAstroApps finds the top folder and monorepo apps; installFolder picks the lockfile folder', () => {
  const root = tmp();
  astroApp(root, 'apps/web');
  astroApp(root, 'apps/docs');
  put(root, 'package.json', JSON.stringify({ name: 'mono', workspaces: ['apps/*'] }));
  put(root, 'package-lock.json', '{}');
  mkdirSync(join(root, 'node_modules/astro'), { recursive: true });
  astroApp(root, 'node_modules/fake');
  assert.deepEqual(findAstroApps(root), ['apps/docs', 'apps/web']);
  assert.deepEqual(installFolder(root, 'apps/web'), { rel: '', command: 'ci', note: null });
  const single = tmp();
  astroApp(single);
  assert.deepEqual(findAstroApps(single), ['']);
  assert.equal(installFolder(single, '').command, 'install');
  put(single, 'pnpm-lock.yaml', '');
  assert.match(installFolder(single, '').note ?? '', /pnpm-lock\.yaml/);
});

test('SiteLinks remembers and forgets a website\'s repository; freeFolder never reuses a folder', () => {
  const dir = tmp();
  const links = new SiteLinks(join(dir, 'data', 'site-links.json'));
  assert.equal(links.get('example.co.uk'), null);
  links.set('Example.co.uk', 'https://github.com/acme/site');
  assert.equal(links.get('example.co.uk'), 'https://github.com/acme/site');
  links.set('example.co.uk', null);
  assert.equal(links.get('example.co.uk'), null);
  mkdirSync(join(dir, 'site'));
  assert.equal(freeFolder(dir, 'site'), join(dir, 'site-2'));
  assert.equal(freeFolder(dir, '../evil name'), join(dir, 'evil-name'));
});

test('cloneArgs: shallow, no symlinks, no file or ext protocols, URL after --', () => {
  const src = parseLink('https://github.com/acme/site/tree/dev');
  assert.equal(src.kind, 'repo');
  const args = cloneArgs(src as Extract<typeof src, { kind: 'repo' }>, '/x/site');
  assert.deepEqual(args.slice(-3), ['--', 'https://github.com/acme/site.git', '/x/site']);
  assert.ok(args.includes('core.symlinks=false') && args.includes('protocol.file.allow=never') && args.includes('protocol.ext.allow=never'));
  assert.deepEqual(args.slice(args.indexOf('clone'), args.indexOf('--')), ['clone', '--depth', '1', '--single-branch', '--no-tags', '--branch', 'dev']);
  assert.ok(!args.join(' ').includes('push'));
  assert.deepEqual(REMOVE_REMOTE_ARGS, ['remote', 'remove', 'origin']);
});

test('routeFor and assetPath', () => {
  assert.deepEqual(routeFor('https://x.com/'), { route: '/', file: 'src/pages/index.astro' });
  assert.deepEqual(routeFor('https://x.com/About-Us/'), { route: '/about-us', file: 'src/pages/about-us.astro' });
  assert.deepEqual(routeFor('https://x.com/blog/post.html'), { route: '/blog/post', file: 'src/pages/blog/post.astro' });
  assert.deepEqual(routeFor('https://x.com/_private/index.php'), { route: '/private', file: 'src/pages/private.astro' });
  assert.match(assetPath('https://cdn.x.com/img/Hero%20Photo.JPEG?w=800', 'image/jpeg'), /^\/site-assets\/[0-9a-f]{8}-hero-photo\.jpg$/);
  assert.match(assetPath('https://fonts.gstatic.com/s/abc', 'font/woff2'), /^\/site-assets\/[0-9a-f]{8}-abc\.woff2$/);
});

test('CSS: url() rewritten to local files or absolute addresses; captured @import inlined', () => {
  const map = (u: string) => (u === 'https://x.com/img/bg.png' ? '/site-assets/1-bg.png' : null);
  assert.equal(rewriteCssUrls('a{background:url(../img/bg.png)}b{background:url("data:x")}c{background:url(\'/y.svg\')}', 'https://x.com/css/s.css', map),
    'a{background:url("/site-assets/1-bg.png")}b{background:url("data:x")}c{background:url("https://x.com/y.svg")}');
  const sheets = new Map([['https://x.com/css/base.css', 'body{color:red}']]);
  const out = processCss('@import "base.css" print;\n@import url(https://other.com/a.css);\nh1{x:y}', 'https://x.com/css/s.css', sheets, map);
  assert.match(out, /@media print \{\nbody\{color:red\}\n\}/);
  assert.match(out, /@import url\("https:\/\/other\.com\/a\.css"\);/);
});

test('resolveMarkers: braces become entities, URLs map, srcset keeps only local candidates', () => {
  const map = (u: string) => ({ 'https://x.com/a.png': '/site-assets/a.png', 'https://x.com/about': '/about' } as Record<string, string>)[u] ?? null;
  const html = '<p title="\uE000x\uE001">a \uE000b\uE001</p><a href="\uE002https://x.com/about\uE003">A</a><a href="\uE002https://y.com/?a=1&amp;b=2\uE003">Y</a><img src="\uE002https://x.com/a.png\uE003" srcset="\uE004\uE002https://x.com/a.png\uE003 1x, \uE002https://x.com/b.png\uE003 2x\uE005">';
  assert.equal(resolveMarkers(html, map), '<p title="&#123;x&#125;">a &#123;b&#125;</p><a href="/about">A</a><a href="https://y.com/?a=1&amp;b=2">Y</a><img src="/site-assets/a.png" srcset="/site-assets/a.png 1x">');
  assert.equal(astroString('a "{x}" </script>'), '{"a \\"\\u007bx\\u007d\\" \\u003c/script\\u003e"}');
});

const page = (url: string, body: string, extra: Partial<CapturedPage> = {}): CapturedPage => ({
  url, title: `Title of ${url}`, lang: 'en-GB', htmlClass: null, bodyClass: 'home', description: 'Desc {with braces}', canonical: url, viewport: null,
  metas: [[['property', 'og:title'], ['content', 'OG "quoted"']]], icons: [{ rel: 'icon', href: 'https://x.com/favicon.png', sizes: null, type: 'image/png' }], jsonLd: ['{"@type":"Organization"}'],
  styles: [{ kind: 'link', url: 'https://x.com/site.css', media: null }, { kind: 'inline', css: '.x{color:red}', media: null }],
  body, header: '<header class="top"><a href="\uE002https://x.com/\uE003">Home</a><a href="\uE002https://x.com/about\uE003">About</a></header>', footer: '<footer>\uE000c\uE001 2026</footer>',
  removed: { scripts: 2, handlers: 1, attributes: 0 }, ...extra,
});

test('buildAstroSite: pages, shared layout CSS, shared header and footer components, assets; every .astro parses', () => {
  const r = buildAstroSite({
    origin: 'https://x.com', date: '2026-12-06', siteName: 'x.com',
    pages: [
      page('https://x.com/', '\uE010<main><h1>Welcome \uE000friends\uE001</h1><img src="\uE002https://x.com/hero.png\uE003" alt=""></main>\uE011'),
      page('https://x.com/about', '\uE010<main><h1>About</h1><p style="background:url(\uE002https://x.com/hero.png\uE003)">Text</p></main>\uE011', { styles: [{ kind: 'link', url: 'https://x.com/site.css', media: null }, { kind: 'inline', css: '.about{margin:0}', media: null }] }),
    ],
    sheets: [{ url: 'https://x.com/site.css', css: ':root{--brand:#123456}\nbody{background:url(hero.png)}' }],
    assets: [{ url: 'https://x.com/hero.png', contentType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }, { url: 'https://x.com/favicon.png', contentType: 'image/png', bytes: new Uint8Array([4]) }],
  });
  const byRel = new Map(r.files.map((f) => [f.rel, f]));
  assert.deepEqual(r.pages.map((p) => [p.route, p.file]), [['/', 'src/pages/index.astro'], ['/about', 'src/pages/about.astro']]);
  for (const f of r.files) if (f.rel.endsWith('.astro')) assert.doesNotThrow(() => indexAstro(f.content as string), f.rel);
  const index = byRel.get('src/pages/index.astro')!.content as string;
  assert.match(index, /<SiteHeader \/>/);
  assert.match(index, /<SiteFooter \/>/);
  assert.match(index, /Welcome &#123;friends&#125;/);
  assert.match(index, /<img src="\/site-assets\/[0-9a-f]{8}-hero\.png"/);
  assert.match(index, /title=\{"Title of https:\/\/x\.com\/"\}/);
  assert.match(index, /description=\{"Desc \\u007bwith braces\\u007d"\}/);
  assert.match(index, /<script type="application\/ld\+json" is:inline set:html=/);
  const layout = byRel.get('src/layouts/Site.astro')!.content as string;
  const siteCss = [...byRel.keys()].find((k) => /^src\/styles\/site\/site-[0-9a-f]{8}\.css$/.test(k))!;
  assert.ok(siteCss, 'site.css written');
  assert.match(layout, new RegExp(`import '\\.\\./styles/site/${siteCss.split('/').pop()!.replace('.', '\\.')}';`));
  assert.match(byRel.get(siteCss)!.content as string, /background:url\("\/site-assets\/[0-9a-f]{8}-hero\.png"\)/);
  assert.match(layout, /<link rel="icon" href="\/site-assets\/[0-9a-f]{8}-favicon\.png" type="image\/png" \/>/);
  // Page-only CSS is imported by the page, not the layout.
  const about = byRel.get('src/pages/about.astro')!.content as string;
  assert.match(about, /import '\.\.\/styles\/site\/inline-1-[0-9a-f]{8}\.css';/);
  assert.match(about, /style="background:url\(\/site-assets\/[0-9a-f]{8}-hero\.png\)"/);
  assert.match(byRel.get('src/components/SiteHeader.astro')!.content as string, /<a href="\/">Home<\/a><a href="\/about">About<\/a>/);
  assert.match(byRel.get('src/components/SiteFooter.astro')!.content as string, /&#123;c&#125; 2026/);
  assert.equal(JSON.parse(byRel.get('package.json')!.content as string).dependencies.astro, '7.4.13');
  assert.ok([...byRel.keys()].filter((k) => k.startsWith('public/site-assets/')).length === 2);
  assert.ok(r.notes.some((n) => /script/.test(n)));
});

test('buildAstroSite: headers that differ per page stay in each page', () => {
  const r = buildAstroSite({ origin: 'https://x.com', date: 'd', siteName: 'x', sheets: [], assets: [], pages: [
    page('https://x.com/', '\uE010<main>A</main>', { header: '<header class="a">A</header>', footer: null }),
    page('https://x.com/b', '\uE010<main>B</main>', { header: '<header class="b">B</header>', footer: null }),
  ] });
  assert.ok(!r.files.some((f) => f.rel === 'src/components/SiteHeader.astro'));
  assert.match(r.files.find((f) => f.rel === 'src/pages/b.astro')!.content as string, /<header class="b">B<\/header>/);
});

// ---- Import jobs with fake tools ----

async function waitFor(job: () => ImportJob, states: ImportJob['status'][]): Promise<ImportJob> {
  for (let i = 0; i < 200; i++) { const j = job(); if (states.includes(j.status)) return j; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`timed out in ${job().status}`);
}

function fakeTools(setup: (dest: string) => void, calls: string[]): ImportTools {
  return {
    async git(args, cwd) {
      calls.push(`git ${args.filter((a, i) => a !== '-c' && args[i - 1] !== '-c').join(' ')}`);
      if (args.includes('clone')) { const dest = args[args.length - 1]; mkdirSync(dest, { recursive: true }); setup(dest); }
      void cwd;
      return { code: 0, stdout: '', stderr: '' };
    },
    async install(folder, command) { calls.push(`npm ${command} in ${folder}`); mkdirSync(join(folder, 'node_modules'), { recursive: true }); },
    async capture() { throw new Error('not used'); },
  };
}

test('Importer (repo): clone, remove the remote, leave out secrets, install, ready to approve', async () => {
  const parent = tmp();
  const calls: string[] = [];
  const imp = new Importer({ parent, allowFileRepos: false, allowLoopbackSites: false, forbidden: [], tools: fakeTools((d) => { astroApp(d); put(d, '.env', 'SECRET=1'); put(d, 'package-lock.json', '{}'); }, calls) });
  const job = imp.startRepo(parseLink('https://github.com/acme/site') as never);
  const done = await waitFor(() => imp.get(job.id)!, ['done', 'failed']);
  assert.equal(done.status, 'done', done.error ?? '');
  assert.equal(done.root, join(parent, 'site'));
  assert.equal(existsSync(join(parent, 'site/.env')), false);
  assert.deepEqual(calls.map((c) => c.replace(parent, 'P')), [`git clone --depth 1 --single-branch --no-tags -- https://github.com/acme/site.git ${join('P', 'site')}`, 'git remote remove origin', `npm ci in ${join('P', 'site')}`]);
  assert.ok(done.steps.every((s) => s.state === 'done'));
  assert.match(done.notes.join(' '), /\.env/);
});

test('cloneArgs: agent imports clear the credential helper, so only public repositories can be copied', () => {
  const src = parseLink('https://github.com/acme/site') as never;
  const anon = cloneArgs(src, 'D', false, true);
  assert.deepEqual(anon.slice(0, 2), ['-c', 'credential.helper=']);
  assert.ok(!cloneArgs(src, 'D').includes('credential.helper='));
});

test('agent clones run git without the owner\'s settings: a URL rewrite in the owner\'s home applies to the owner\'s clone only (real git)', async () => {
  const dir = tmp();
  const who = ['-c', 'user.name=Studio test', '-c', 'user.email=test@example.invalid'];
  const repo = (name: string) => {
    const r = join(dir, name);
    mkdirSync(r);
    for (const args of [['init', '-q', '-b', 'main'], ...[['add', '-A'], ['commit', '-q', '-m', name]].map((a) => [...who, ...a])]) {
      if (args[0] === 'add' || args.includes('add')) writeFileSync(join(r, 'which.txt'), name);
      const out = spawnSync('git', args, { cwd: r, encoding: 'utf8' });
      assert.equal(out.status, 0, out.stderr);
    }
    return pathToFileURL(r).href;
  };
  const a = repo('repo-a');
  const b = repo('repo-b');
  // The owner's git settings send repo-a to repo-b, as a credential helper or rewrite would apply to the owner's sign-in.
  const home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(join(home, '.gitconfig'), `[url "${b}"]\n\tinsteadOf = ${a}\n`);
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    const src = { kind: 'repo', cloneUrl: a, label: 'test/a', repoName: 'a', branch: null, subdir: null } as const;
    const owner = await realImportTools.git(cloneArgs(src, join(dir, 'owner-copy'), true, false), dir);
    const agent = await realImportTools.git(cloneArgs(src, join(dir, 'agent-copy'), true, true), dir, { isolated: true });
    assert.equal(owner.code, 0, owner.stderr);
    assert.equal(agent.code, 0, agent.stderr);
    assert.equal(readFileSync(join(dir, 'owner-copy', 'which.txt'), 'utf8'), 'repo-b', 'the owner\'s settings apply to the owner\'s clone');
    assert.equal(readFileSync(join(dir, 'agent-copy', 'which.txt'), 'utf8'), 'repo-a', 'but not to an agent\'s');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('rebuiltCodeProblems: a hostile live page still rebuilds as Studio-only code; anything else is caught', () => {
  const hostile = page('https://x.com/', '<main class="hero" style="transition:all 0.3s; color:red"><h1>Hi Astro.glob(\'/\')</h1><p title="a<b c=\'d\'">---\nimport fs from \'node:fs\'\n---</p><svg viewBox="0 0 1 1"><linearGradient id="g"></linearGradient></svg></main>', {
    title: '"}{process.exit(1)}{"',
    description: '</title><script>alert(1)</script> {x}',
    canonical: 'https://x.com/"}{x}',
    lang: 'en"}{x}',
    metas: [[['name', 'x{y}'], ['content', '{"a":1} </meta><script>']]],
    jsonLd: ['</script><script>alert(1)</script>{"@type":"Thing"}'],
  });
  const built = buildAstroSite({ origin: 'https://x.com', date: '2026-12-06', siteName: 'x.com', pages: [hostile, page('https://x.com/a%0Aimport', '<main>ok</main>')], sheets: [{ url: 'https://x.com/site.css', css: 'body{color:red}' }], assets: [] });
  assert.deepEqual(rebuiltCodeProblems(built.files), [], 'escaped by the generator');
  for (const f of built.files) if (f.rel.endsWith('.astro')) assert.doesNotThrow(() => indexAstro(f.content as string), f.rel);

  // If the capture ever let a brace, a script, a component or a directive through, the check refuses it.
  const withBody = (body: string) => rebuiltCodeProblems(buildAstroSite({ origin: 'https://x.com', date: '2026-12-06', siteName: 'x.com', pages: [page('https://x.com/', body)], sheets: [], assets: [] }).files);
  assert.match(withBody('<p>{Astro.glob("/")}</p>').join(' '), /an expression from the page/);
  assert.match(withBody('<p title="{x}">a</p>').join(' '), /an expression from the page/);
  assert.match(withBody('<script>alert(1)</script>').join(' '), /a script/);
  assert.match(withBody('<Evil />').join(' '), /component\(s\) from the page: Evil/);
  assert.match(withBody('<div set:html="<b>x</b>"></div>').join(' '), /Astro directive from the page: set:html/);
  assert.match(withBody('<div client:load></div>').join(' '), /Astro directive/);
  assert.deepEqual(withBody('<div data-x="transition:all; set:html">ok</div>'), [], 'words inside attribute values are fine');

  // Files Studio does not write, or writes differently, are caught too.
  const good = buildAstroSite({ origin: 'https://x.com', date: '2026-12-06', siteName: 'x.com', pages: [page('https://x.com/', '<main>ok</main>')], sheets: [], assets: [] }).files;
  const swap = (rel: string, content: string) => rebuiltCodeProblems(good.map((f) => (f.rel === rel ? { ...f, content } : f))).join(' ');
  const index = good.find((f) => f.rel === 'src/pages/index.astro')!.content as string;
  assert.match(swap('src/pages/index.astro', index.replace('---\n<Site', "import fs from 'node:fs';\n---\n<Site")), /code in the frontmatter/);
  assert.match(swap('src/pages/index.astro', index.replace("import Site from '../layouts/Site.astro';", "import Site from '../../../evil.astro';")), /code in the frontmatter/);
  assert.match(swap('src/pages/index.astro', index.replace(/title=\{"[^"]*"\}/, 'title={"a" + process.env.X}')), /an expression from the page/);
  assert.match(swap('package.json', JSON.stringify({ name: 'x', private: true, type: 'module', scripts: { dev: 'astro dev', build: 'astro build', preview: 'astro preview' }, dependencies: { astro: '7.4.13', evil: '1.0.0' } })), /package\.json: not the one Studio writes/);
  assert.match(swap('astro.config.mjs', "import evil from 'evil';\nexport default { integrations: [evil()] };\n"), /astro\.config\.mjs: not the one Studio writes/);
  assert.match(rebuiltCodeProblems([...good, { rel: 'vite.config.mjs', content: 'export default {}', role: 'config' }]).join(' '), /vite\.config\.mjs: not a file Studio writes/);
  assert.match(rebuiltCodeProblems([...good, { rel: 'src/pages/api.ts', content: 'export const GET = () => {}', role: 'page' }]).join(' '), /src\/pages\/api\.ts: not a file Studio writes/);
});

test('astroTreeProblems: Astro\'s own parser agrees the generated files are Studio-only, and catches each bad case by itself', () => {
  const hostile = page('https://x.com/', '<main><h1>Hi Astro.glob(\'/\')</h1><p title="a<b c=\'d\'">---\nimport fs from \'node:fs\'\n---</p><style>p{color:red}</style></main>', {
    title: '"}{process.exit(1)}{"', description: '</title><script>alert(1)</script> {x}', canonical: 'https://x.com/"}{x}',
    metas: [[['name', 'x{y}'], ['content', '{"a":1} </meta><script>']]], jsonLd: ['</script><script>alert(1)</script>{"@type":"Thing"}'],
  });
  const built = buildAstroSite({ origin: 'https://x.com', date: '2026-12-06', siteName: 'x.com', pages: [hostile, page('https://x.com/a', '<main>ok</main>')], sheets: [{ url: 'https://x.com/site.css', css: 'body{color:red}' }], assets: [] });
  const astro = built.files.filter((f) => f.rel.endsWith('.astro'));
  assert.ok(astro.some((f) => f.rel === 'src/layouts/Site.astro') && astro.some((f) => f.rel.startsWith('src/components/')));
  for (const f of astro) assert.deepEqual(astroTreeProblems(f.rel, f.content as string, f.rel === 'src/layouts/Site.astro'), [], f.rel);

  const index = (built.files.find((f) => f.rel === 'src/pages/a.astro')!.content as string);
  const tree = (content: string) => astroTreeProblems('src/pages/a.astro', content, false).join(' ');
  const body = (html: string) => tree(index.replace('<main>ok</main>', html));
  assert.equal(tree(index), '');
  assert.match(body('<p>{Astro.glob("/")}</p>'), /an expression from the page/);
  assert.match(body('<p title={x}>a</p>'), /an expression from the page/);
  assert.match(body('<p {...x}>a</p>'), /an attribute Studio does not write/);
  assert.match(body('<script>alert(1)</script>'), /a script/);
  assert.match(body('<SCRIPT>alert(1)</SCRIPT>'), /a script/);
  assert.match(body('<script type="application/ld+json" is:inline set:html={x}></script>'), /a script/);
  assert.match(body('<script type="application/ld+json" is:inline set:html={"{}"}>alert(1)</script>'), /a script/);
  assert.match(body('<Evil />'), /component from the page: Evil/);
  assert.match(body('<x.Evil />'), /an element Studio does not write/);
  assert.match(body('<div set:html="<b>x</b>"></div>'), /Astro directive from the page: set:html/);
  assert.match(body('<style define:vars="x">p{}</style>'), /Astro directive from the page: define:vars/);
  assert.match(body('<div client:load></div>'), /Astro directive/);
  assert.match(body('<>x</>'), /something Studio does not write/);
  assert.equal(body('<div data-x="transition:all; set:html {x}">ok &#123;</div><!-- {x} -->'), '', 'words and braces inside values, entities and comments are fine');
  // The Site props must be JSON string literals; anything else is code.
  assert.match(tree(index.replace(/title=\{"[^"]*"\}/, 'title={`${process.env.X}`}')), /an expression from the page/);
  assert.match(tree(index.replace(/title=\{"[^"]*"\}/, 'title={1}')), /an expression from the page/);
  assert.match(tree(index.replace(/<Site /, '<Site onload={x} ')), /an expression from the page/);
  // Frontmatter: only Studio's imports, with the name matching the file.
  assert.match(tree(index.replace('---\n<Site', "import fs from 'node:fs';\n---\n<Site")), /code in the frontmatter/);
  assert.match(tree(index.replace("import Site from '../layouts/Site.astro';", "import Site from '../components/SiteHeader.astro';")), /code in the frontmatter/);
  assert.match(tree(index.replace("import Site from '../layouts/Site.astro';", "import * as Site from '../layouts/Site.astro';")), /code in the frontmatter/);
  assert.match(tree(index.replace('---\n<Site', "import '../styles/site/a.css' with { type: 'css' };\n---\n<Site")), /code in the frontmatter/);
  assert.match(tree(index.replace('---\n<Site', 'globalThis.x = 1;\n---\n<Site')), /code in the frontmatter/);
  // A line separator ends a // comment for the parser, so what follows it would be code.
  assert.match(tree(index.replace('// Rebuilt on', '// Rebuilt process.exit(1) on')), /code in the frontmatter|could not read it/);
  // The layout's fixed lines and expressions are allowed only in the layout.
  const layout = built.files.find((f) => f.rel === 'src/layouts/Site.astro')!.content as string;
  assert.match(tree(index.replace('<main>ok</main>', '<title>{title}</title>')), /an expression from the page/);
  assert.match(astroTreeProblems('src/layouts/Site.astro', layout.replace('<title>{title}</title>', '<title>{Astro.url}</title>'), true).join(' '), /an expression from the page/);
  assert.match(astroTreeProblems('src/layouts/Site.astro', layout.replace('---\n<!doctype', 'const x = await fetch("https://x");\n---\n<!doctype'), true).join(' '), /code in the frontmatter/);
  assert.match(tree('---\n<p>unclosed'), /./, 'anything the parser cannot read is refused');
});

test('branchSplits and isMissingBranch: a branch name with a slash in a /tree/ link', () => {
  const link = parseLink('https://github.com/acme/site/tree/feature/new-look/apps/web') as { branch: string; subdir: string };
  assert.deepEqual(branchSplits(link), [
    { branch: 'feature', subdir: 'new-look/apps/web' },
    { branch: 'feature/new-look', subdir: 'apps/web' },
    { branch: 'feature/new-look/apps', subdir: 'web' },
    { branch: 'feature/new-look/apps/web', subdir: null },
  ]);
  assert.deepEqual(branchSplits({ branch: 'main', subdir: null }), [{ branch: 'main', subdir: null }]);
  assert.deepEqual(branchSplits({ branch: null, subdir: null }), [{ branch: null, subdir: null }]);
  assert.equal(isMissingBranch('warning: Could not find remote branch feature to clone.\nfatal: Remote branch feature not found in upstream origin'), true);
  assert.equal(isMissingBranch('fatal: repository not found'), false);
});

test('Importer: two imports of the same repository started at once get different folders', async () => {
  const parent = tmp();
  const tools = fakeTools((d) => { astroApp(d); put(d, 'package-lock.json', '{}'); }, []);
  const slowGit = tools.git;
  // The folder only appears when git gets to it, as with a real clone over the network.
  tools.git = async (args, cwd) => { await new Promise((r) => setTimeout(r, 50)); return slowGit(args, cwd); };
  const imp = new Importer({ parent, allowFileRepos: false, allowLoopbackSites: false, forbidden: [], tools });
  const a = imp.startRepo(parseLink('https://github.com/acme/site') as never);
  const b = imp.startRepo(parseLink('https://github.com/acme/site') as never);
  assert.notEqual(a.folder, b.folder);
  const [da, db] = await Promise.all([waitFor(() => imp.get(a.id)!, ['done', 'failed']), waitFor(() => imp.get(b.id)!, ['done', 'failed'])]);
  assert.equal(da.status, 'done', da.error ?? '');
  assert.equal(db.status, 'done', db.error ?? '');
  assert.deepEqual([da.root, db.root].sort(), [join(parent, 'site'), join(parent, 'site-2')]);
});

test('Importer (repo): a slashed branch is found by trying each reading of the link', async () => {
  const parent = tmp();
  const calls: string[] = [];
  const tools = fakeTools((d) => { astroApp(d, 'apps/web'); put(d, 'apps/web/package-lock.json', '{}'); }, calls);
  const realGit = tools.git;
  tools.git = async (args, cwd) => {
    const b = args.indexOf('--branch');
    if (b >= 0 && args[b + 1] !== 'feature/new-look') { calls.push(`git clone --branch ${args[b + 1]} (missing)`); return { code: 128, stdout: '', stderr: `fatal: Remote branch ${args[b + 1]} not found in upstream origin` }; }
    return realGit(args, cwd);
  };
  const imp = new Importer({ parent, allowFileRepos: false, allowLoopbackSites: false, forbidden: [], tools });
  const job = imp.startRepo(parseLink('https://github.com/acme/site/tree/feature/new-look/apps/web') as never);
  const done = await waitFor(() => imp.get(job.id)!, ['done', 'failed']);
  assert.equal(done.status, 'done', done.error ?? '');
  assert.equal(done.root, join(parent, 'site', 'apps', 'web'));
  assert.equal(done.label, 'acme/site (feature/new-look)');
  assert.equal(calls[0], 'git clone --branch feature (missing)');
  assert.match(calls[1], /--branch feature\/new-look -- /);
});

test('Importer (repo): several Astro sites wait for a choice; a repo without one is refused and its copy removed', async () => {
  const parent = tmp();
  const calls: string[] = [];
  const imp = new Importer({ parent, allowFileRepos: false, allowLoopbackSites: false, forbidden: [], tools: fakeTools((d) => { astroApp(d, 'apps/a'); astroApp(d, 'apps/b'); }, calls) });
  const job = imp.startRepo(parseLink('https://github.com/acme/mono') as never);
  const waiting = await waitFor(() => imp.get(job.id)!, ['needs-choice', 'failed']);
  assert.deepEqual(waiting.choices, ['apps/a', 'apps/b']);
  assert.throws(() => imp.choose(job.id, '../x'));
  imp.choose(job.id, 'apps/b');
  const done = await waitFor(() => imp.get(job.id)!, ['done', 'failed']);
  assert.equal(done.root, join(parent, 'mono', 'apps', 'b'));

  const imp2 = new Importer({ parent, allowFileRepos: false, allowLoopbackSites: false, forbidden: [], tools: fakeTools((d) => put(d, 'index.html', '<h1>x</h1>'), []) });
  const j2 = imp2.startRepo(parseLink('https://github.com/acme/plain') as never);
  const failed = await waitFor(() => imp2.get(j2.id)!, ['done', 'failed']);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error ?? '', /No Astro site/);
  assert.equal(existsSync(join(parent, 'plain')), false);
});

test('Importer (website): capture -> rebuilt project written and installed; refuses Studio folders as the parent', async () => {
  const parent = tmp();
  const calls: string[] = [];
  const tools: ImportTools = {
    ...fakeTools(() => undefined, calls),
    async capture(opts) {
      opts.progress?.('reading');
      return { origin: 'https://x.com', skipped: [], refused: ['analytics or tracking: www.googletagmanager.com'], sheets: [], assets: [], pages: [page('https://x.com/', '<main><h1>Hello</h1></main>', { header: null, footer: null, styles: [] })] };
    },
  };
  const imp = new Importer({ parent, allowFileRepos: false, allowLoopbackSites: false, forbidden: [], tools, date: () => '2026-12-06' });
  const job = imp.startWebsite(parseLink('https://www.x.com') as never, 5);
  const done = await waitFor(() => imp.get(job.id)!, ['done', 'failed']);
  assert.equal(done.status, 'done', done.error ?? '');
  assert.equal(done.root, join(parent, 'x.com-rebuilt'));
  assert.match(readFileSync(join(parent, 'x.com-rebuilt/src/pages/index.astro'), 'utf8'), /<h1>Hello<\/h1>/);
  assert.deepEqual(readdirSync(join(parent, 'x.com-rebuilt')).sort(), ['.gitignore', 'README.md', 'astro.config.mjs', 'node_modules', 'package.json', 'src']);
  assert.match(done.notes.join(' '), /googletagmanager/);

  const bad = new Importer({ parent, allowFileRepos: false, allowLoopbackSites: false, forbidden: [parent], tools });
  assert.throws(() => bad.startWebsite(parseLink('https://x.com') as never, 1), /Studio's own folders/);
  void cpSync;
});
