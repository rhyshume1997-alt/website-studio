// Unit tests for slice C3: inserting a pasted component into a page (src/core/insert.ts,
// src/core/insertions.ts, src/service/packages.ts, src/integration/check-code.ts).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transformWithOxc } from 'vite';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId } from '../../src/core/astro-source.ts';
import { EditRefused } from '../../src/core/styles.ts';
import { canonicalRoot } from '../../src/core/paths.ts';
import { planInsert, readInput, findImports, exportedComponents, staticCheck, hydrationFor, registryDependencies, CN_HELPER, type InsertRequest } from '../../src/core/insert.ts';
import { InsertionStore, type PackageTool, type ApprovedPackage } from '../../src/core/insertions.ts';
import { lookupPackages, npmEnv } from '../../src/service/packages.ts';
import { checkFiles } from '../../src/integration/check-code.ts';

const PAGE = 'src/pages/index.astro';
let root: string;
let files: ProjectFiles;
let store: InsertionStore;

const PKG = JSON.stringify({ name: 'site', private: true, dependencies: { react: '19.3.1', 'react-dom': '19.3.1', tailwindcss: '4.3.5' } }, null, 2) + '\n';
const LOCK = JSON.stringify({ name: 'site', lockfileVersion: 3, packages: {} }, null, 2) + '\n';

beforeEach(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-c3-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  writeFileSync(join(tmp, 'package.json'), PKG);
  writeFileSync(join(tmp, 'package-lock.json'), LOCK);
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
  store = new InsertionStore(mkdtempSync(join(tmpdir(), 'ws-c3-data-')));
});

function idOf(pred: (e: ReturnType<typeof indexAstro>['elements'][number]) => boolean, rel = PAGE): string {
  const idx = indexAstro(readFileSync(join(root, rel), 'utf8'));
  const el = idx.elements.find(pred);
  assert.ok(el, 'element exists');
  return makeId(rel, el.offset, idx.hash8);
}
const btnId = () => idOf((e) => e.tag === 'a' && e.classes.includes('btn'));
const heroId = () => idOf((e) => e.tag === 'section' && e.classes.includes('hero'));

const PLAIN = `export default function Shine({ label = 'Hi' }: { label?: string }) {
  return <span className="shine">{label}</span>;
}
`;
const INTERACTIVE = `"use client";
import { useState } from 'react';
import { cn } from "@/lib/utils";
export default function GradientSlideButton({ className, children }: { className?: string; children?: React.ReactNode }) {
  const [on, setOn] = useState(false);
  return <button onClick={() => setOn(!on)} className={cn("rounded-3xl px-4", className)}>{children} it's here</button>;
}
`;
const req = (over: Partial<InsertRequest> = {}): InsertRequest => ({ code: PLAIN, targetId: btnId(), position: 'after', date: '2026-12-06', ...over });

/** Every file under the project, with content, for byte-for-byte comparisons. */
function snapshot(dir = root, base = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${name.name}` : name.name;
    if (name.isDirectory()) { out[rel + '/'] = ''; Object.assign(out, snapshot(join(dir, name.name), rel)); }
    else out[rel] = readFileSync(join(dir, name.name), 'utf8');
  }
  return out;
}

const fakeTool = (log: string[] = [], fail = false): PackageTool => ({
  async install(r, pkgs: ApprovedPackage[]) {
    log.push(`install ${pkgs.map((p) => `${p.name}@${p.version}`).join(' ')}`);
    const pkg = JSON.parse(readFileSync(join(r, 'package.json'), 'utf8'));
    for (const p of pkgs) pkg.dependencies[p.name] = p.version;
    writeFileSync(join(r, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    writeFileSync(join(r, 'package-lock.json'), LOCK.replace('"packages": {}', `"packages": {"node_modules/${pkgs[0].name}": {"version": "${pkgs[0].version}"}}`));
    if (fail) throw new Error('simulated npm failure');
  },
  async sync() { log.push('sync'); },
});

// ------------------------------------------------------------------ reading the input

test('readInput: a single file, a registry item, and what is refused', () => {
  assert.equal(readInput(PLAIN).length, 1);
  const item = JSON.stringify({ name: 'x', dependencies: ['clsx', 'motion@^12.0.0'], files: [{ path: 'registry/ui/shine.tsx', type: 'registry:ui', content: PLAIN }, { path: 'lib/utils.ts', type: 'registry:lib', content: CN_HELPER }] });
  const files2 = readInput(item);
  assert.deepEqual(files2.map((f) => [f.kind, f.name]), [['ui', 'shine.tsx'], ['lib', 'utils.ts']]);
  assert.deepEqual(registryDependencies(item), [{ name: 'clsx', range: null }, { name: 'motion', range: '^12.0.0' }]);
  assert.throws(() => readInput(''), EditRefused);
  assert.throws(() => readInput('{ not json'), /not valid JSON/);
  assert.throws(() => readInput(JSON.stringify({ files: [{ path: 'x.tsx', url: 'https://example.invalid/x' }] })), /needs a "path" and its "content"/);
  assert.throws(() => readInput(JSON.stringify({ files: [{ path: '../../run.sh', content: 'x' }] })), /Unsupported file name/);
  assert.throws(() => readInput('x'.repeat(200_001)), /KB/);
  assert.throws(() => registryDependencies(JSON.stringify({ files: [], dependencies: ['bad name!'] })), /Not a valid package name/);
});

test('findImports and exportedComponents', () => {
  const code = `import a from 'pkg-a';\nimport { b } from "@scope/b/sub";\nimport './x.css';\nexport { c } from './c';\nconst d = await import('dyn');\nconst e = require('fs');\nexport default function MyThing() {}\nexport const Other = () => null;\nconst helper = 1;\n`;
  assert.deepEqual(findImports(code).map((i) => [i.spec, i.dynamic, i.require]), [['pkg-a', false, false], ['@scope/b/sub', false, false], ['./x.css', false, false], ['./c', false, false], ['dyn', true, false], ['fs', false, true]]);
  assert.deepEqual(exportedComponents(code).map((e) => e.name), ['MyThing', 'Other']);
  assert.deepEqual(exportedComponents('function Card() {}\nexport default Card;\n').map((e) => [e.name, e.isDefault]), [['Card', true]]);
});

test('staticCheck flags network, eval, raw HTML and outside URLs, but not SVG namespaces', () => {
  const code = `fetch('https://api.example.invalid/x');\neval(s);\n<div dangerouslySetInnerHTML={{ __html: h }} />\n<svg xmlns="http://www.w3.org/2000/svg" />\nnew WebSocket(u);\nlocalStorage.x = 1;`;
  const details = staticCheck('a.tsx', code).map((f) => `${f.line}:${f.detail}`);
  assert.ok(details.some((d) => d.startsWith('1:calls fetch()')));
  assert.ok(details.some((d) => d.startsWith('1:contains an outside address: https://api.example.invalid/x')));
  assert.ok(details.some((d) => d.startsWith('2:uses eval()')));
  assert.ok(details.some((d) => d.startsWith('3:uses dangerouslySetInnerHTML')));
  assert.ok(details.some((d) => d.startsWith('5:opens network connections (WebSocket)')));
  assert.ok(details.some((d) => d.startsWith('6:stores data in the browser (localStorage)')));
  assert.ok(!details.some((d) => d.includes('w3.org')));
});

test('hydrationFor: only plain browser code adds a client: directive (D-031 decision 6)', () => {
  assert.equal(hydrationFor([{ rel: 'a.tsx', content: PLAIN }], []).directive, null);
  assert.equal(hydrationFor([{ rel: 'a.tsx', content: '<a className="hover:underline" />' }], []).directive, null);
  assert.equal(hydrationFor([{ rel: 'a.tsx', content: INTERACTIVE }], []).directive, 'client:load');
  assert.match(hydrationFor([{ rel: 'a.tsx', content: 'const [a] = useState(0);' }], []).reason, /useState/);
  assert.match(hydrationFor([{ rel: 'a.tsx', content: '<button onClick={go} />' }], []).reason, /onClick/);
  assert.match(hydrationFor([{ rel: 'a.tsx', content: PLAIN }], ['motion']).reason, /motion/);
});

// ------------------------------------------------------------------ the plan

test('planInsert: a plain component below the selected element, re-parsed, no client: directive', () => {
  const before = readFileSync(join(root, PAGE), 'utf8');
  const plan = planInsert(files, req());
  assert.equal(plan.componentName, 'Shine');
  assert.deepEqual(plan.files.map((f) => f.rel), ['src/components/Shine.tsx']);
  assert.ok(plan.files[0].content.startsWith('// Added on 2026-12-06 from code pasted by the site owner.\n// Source: not given. Licence: not given.\n'));
  assert.ok(!/studio/i.test(plan.files[0].content), 'nothing Studio-specific in the new file');
  assert.equal(plan.importLine, "import Shine from '../components/Shine.tsx';");
  assert.equal(plan.usage, '<Shine />');
  assert.equal(plan.hydration.directive, null);
  assert.deepEqual(plan.packages, []);
  const after = plan.page.newContent;
  assert.ok(after.includes(`import site from '../data/site.json';\nimport Shine from '../components/Shine.tsx';\n`), 'import goes after the last import');
  assert.ok(after.includes('<a class="btn" href="/contact">Book a visit</a>\n    <Shine />\n'));
  assert.equal(readFileSync(join(root, PAGE), 'utf8'), before, 'planning writes nothing');
  const idx = indexAstro(after);
  const parsed = /:(\d+):/.exec(plan.usageId)!;
  assert.equal(idx.byOffset.get(Number(parsed[1]))?.tag, 'Shine');
  assert.ok(idx.byOffset.get(Number(parsed[1]))?.usage, 'the new usage can be selected in the preview');
});

test('planInsert: above and inside, with text between the tags (escaped)', () => {
  const above = planInsert(files, req({ position: 'before', text: 'Cakes <today> {x}' }));
  assert.ok(above.page.newContent.includes('    <Shine>Cakes &lt;today&gt; &#123;x&#125;</Shine>\n    <a class="btn"'));
  const inside = planInsert(files, req({ position: 'inside', targetId: heroId() }));
  assert.match(inside.page.newContent, /<p class="tagline">\{site\.tagline\}<\/p>\n    <Shine \/>\n  <\/section>/);
});

test('planInsert: an interactive shadcn-style component gets client:load, the cn helper and two packages', () => {
  const plan = planInsert(files, req({ code: INTERACTIVE, source: 'https://example.invalid/button', licence: 'MIT', text: 'See today’s cakes' }));
  assert.deepEqual(plan.files.map((f) => f.rel), ['src/components/GradientSlideButton.tsx', 'src/lib/utils.ts']);
  assert.ok(plan.files[0].content.includes('import { cn } from "../lib/utils";'), 'the @/ alias becomes a relative path');
  assert.ok(plan.files[0].content.includes('// Source: https://example.invalid/button. Licence: MIT.'));
  assert.equal(plan.files[1].content, CN_HELPER);
  assert.deepEqual(plan.packages.map((p) => p.name), ['clsx', 'tailwind-merge']);
  assert.deepEqual(plan.existingPackages, ['react']);
  assert.equal(plan.usage, '<GradientSlideButton client:load>See today’s cakes</GradientSlideButton>');
  assert.ok(indexAstro(plan.page.newContent).elements.some((e) => e.tag === 'GradientSlideButton' && e.isIsland));
});

test('planInsert: an existing src/lib/utils is used as it is', () => {
  mkdirSync(join(root, 'src', 'lib'));
  writeFileSync(join(root, 'src', 'lib', 'utils.ts'), 'export const cn = (...a: string[]) => a.join(" ");\n');
  const plan = planInsert(files, req({ code: INTERACTIVE }));
  assert.deepEqual(plan.files.map((f) => f.rel), ['src/components/GradientSlideButton.tsx']);
  assert.deepEqual(plan.packages, []);
});

test('planInsert refuses Node modules, missing imports, overwrites, name clashes, loops and void elements', () => {
  assert.throws(() => planInsert(files, req({ code: `import { readFileSync } from 'node:fs';\n${PLAIN}` })), /Node's "node:fs" module/);
  assert.throws(() => planInsert(files, req({ code: `import cp from 'child_process';\n${PLAIN}` })), /Node's "child_process" module/);
  assert.throws(() => planInsert(files, req({ code: `import w from 'worker_threads';\n${PLAIN}` })), /Node's "worker_threads" module/);
  assert.throws(() => planInsert(files, req({ code: `import x from './missing';\n${PLAIN}` })), /not in the pasted code/);
  assert.throws(() => planInsert(files, req({ code: `import x from '@/components/nowhere';\n${PLAIN}` })), /neither in the pasted code nor in the project/);
  assert.throws(() => planInsert(files, req({ code: 'export const x = 1;\n' })), /No exported React component/);
  writeFileSync(join(root, 'src', 'components', 'Shine.tsx'), 'different\n');
  assert.throws(() => planInsert(files, req()), /already exists with different content/);
  assert.throws(() => planInsert(files, req({ code: PLAIN.replace('Shine', 'Badge') })), /already exists with different content|already imports something called Badge/);
  assert.throws(() => planInsert(files, req({ code: PLAIN.replace('Shine', 'Shine2'), targetId: idOf((e) => e.tag === 'article') })), /inside a loop/);
  const page = readFileSync(join(root, PAGE), 'utf8').replace('<p class="lede">', '<img src="/a.png" alt="" />\n    <p class="lede">');
  writeFileSync(join(root, PAGE), page);
  assert.throws(() => planInsert(files, req({ code: PLAIN.replace('Shine', 'Shine3'), position: 'inside', targetId: idOf((e) => e.tag === 'img') })), /no inside/);
});

test('planInsert: identical existing file is reused; Tailwind classes without Tailwind are warned about', () => {
  const first = planInsert(files, req());
  writeFileSync(join(root, 'src', 'components', 'Shine.tsx'), first.files[0].content);
  assert.equal(planInsert(files, req()).files[0].exists, true);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { react: '19.3.1' } }));
  const tw = planInsert(files, req({ code: 'export default function Tw() { return <div className="flex rounded-md px-4" />; }\n' }));
  assert.ok(tw.findings.some((f) => /does not have Tailwind/.test(f.detail)));
});

test('planInsert: a page without frontmatter gets one', () => {
  writeFileSync(join(root, 'src', 'pages', 'plain.astro'), '<main>\n  <h1>Plain</h1>\n</main>\n');
  const plan = planInsert(files, req({ targetId: idOf((e) => e.tag === 'h1', 'src/pages/plain.astro') }));
  assert.equal(plan.page.newContent, "---\nimport Shine from '../components/Shine.tsx';\n---\n<main>\n  <h1>Plain</h1>\n  <Shine />\n</main>\n");
});

test('planInsert: a registry item puts files in fixed folders and records its dependencies', () => {
  const item = JSON.stringify({ name: 'shine', dependencies: ['motion@12.0.0'], files: [
    { path: '../../outside/shine.tsx', type: 'registry:ui', content: `import { cn } from '@/lib/utils';\nimport { motion } from 'motion/react';\n${PLAIN}` },
    { path: 'lib/utils.ts', type: 'registry:lib', content: CN_HELPER },
  ] });
  const plan = planInsert(files, req({ code: item }));
  assert.deepEqual(plan.files.map((f) => f.rel), ['src/components/ui/shine.tsx', 'src/lib/utils.ts']);
  assert.ok(plan.files[0].content.includes("from '../../lib/utils'"));
  assert.deepEqual(plan.packages.map((p) => `${p.name}:${p.range}`), ['clsx:null', 'motion:12.0.0', 'tailwind-merge:null']);
  assert.equal(plan.hydration.directive, 'client:load', 'motion animates in the browser');
});

// ------------------------------------------------------------------ apply and revert

test('apply then revert: files and page change together, and revert is byte-for-byte', async () => {
  const before = snapshot();
  const plan = planInsert(files, req({ code: INTERACTIVE }));
  const prop = store.proposeInsert('p1', files, plan, []);
  // No packages approved here: this exercises files only (the fake tool is not needed).
  const entry = await store.apply(prop.id, 'p1', files, null);
  assert.equal(entry.status, 'saved');
  assert.ok(existsSync(join(root, 'src', 'lib', 'utils.ts')));
  assert.equal(readFileSync(join(root, PAGE), 'utf8'), plan.page.newContent);
  assert.equal(store.history('p1', files)[0].status, 'saved');
  const rev = store.proposeRevert('p1', files, entry.id);
  assert.equal(rev.steps.length, 3);
  await store.apply(rev.id, 'p1', files, null);
  assert.deepEqual(snapshot(), before, 'the project is exactly as before, empty folders included');
  assert.throws(() => store.proposeRevert('p1', files, entry.id), /already reverted/);
});

test('apply with packages: installs first, records exact versions, and revert restores package.json and the lockfile', async () => {
  const before = snapshot();
  const log: string[] = [];
  const plan = planInsert(files, req({ code: INTERACTIVE }));
  const prop = store.proposeInsert('p1', files, plan, [{ name: 'clsx', version: '2.1.1', licence: 'MIT' }, { name: 'tailwind-merge', version: '3.3.1', licence: 'MIT' }]);
  await assert.rejects(store.apply(prop.id, 'p1', files, null), /cannot run npm/);
  const entry = await store.apply(prop.id, 'p1', files, fakeTool(log));
  assert.deepEqual(log, ['install clsx@2.1.1 tailwind-merge@3.3.1']);
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies.clsx, '2.1.1');
  assert.ok(entry.files.some((f) => f.rel === 'package-lock.json' && f.afterHash !== f.beforeHash));
  const rev = store.proposeRevert('p1', files, entry.id);
  assert.equal(rev.restorePackages, true);
  await store.apply(rev.id, 'p1', files, fakeTool(log));
  assert.deepEqual(log, ['install clsx@2.1.1 tailwind-merge@3.3.1', 'sync']);
  assert.deepEqual(snapshot(), before);
});

test('apply rolls everything back when the install fails, and when a file changed after review', async () => {
  const before = snapshot();
  const plan = planInsert(files, req({ code: INTERACTIVE }));
  const prop = store.proposeInsert('p1', files, plan, [{ name: 'clsx', version: '2.1.1', licence: 'MIT' }]);
  const log: string[] = [];
  await assert.rejects(store.apply(prop.id, 'p1', files, fakeTool(log, true)), /Nothing was changed: simulated npm failure/);
  assert.deepEqual(log, ['install clsx@2.1.1', 'sync']);
  assert.deepEqual(snapshot(), before);
  assert.equal(store.history('p1', files)[0].status, 'rolled-back');

  const plan2 = planInsert(files, req());
  const prop2 = store.proposeInsert('p1', files, plan2, []);
  writeFileSync(join(root, PAGE), readFileSync(join(root, PAGE), 'utf8') + '\n');
  await assert.rejects(store.apply(prop2.id, 'p1', files, null), /changed on disk after Studio checked it/);
  assert.ok(!existsSync(join(root, 'src', 'components', 'Shine.tsx')));
});

test('revert keeps later edits to the page, but refuses when a new file or the packages changed', async () => {
  const plan = planInsert(files, req({ code: INTERACTIVE }));
  const entry = await store.apply(store.proposeInsert('p1', files, plan, [{ name: 'clsx', version: '2.1.1', licence: 'MIT' }]).id, 'p1', files, fakeTool());
  // A later, unrelated edit to the page survives the revert.
  writeFileSync(join(root, PAGE), readFileSync(join(root, PAGE), 'utf8').replace('Welcome to the fixture café', 'Welcome!'));
  writeFileSync(join(root, 'src', 'lib', 'utils.ts'), CN_HELPER + '// edited\n');
  assert.throws(() => store.proposeRevert('p1', files, entry.id), /was changed after the insertion/);
  writeFileSync(join(root, 'src', 'lib', 'utils.ts'), CN_HELPER);
  writeFileSync(join(root, 'package.json'), readFileSync(join(root, 'package.json'), 'utf8').replace('"react"', '"other": "1.0.0",\n    "react"'));
  assert.throws(() => store.proposeRevert('p1', files, entry.id), /package\.json changed after the insertion/);
});

test('revert of the page keeps a later edit elsewhere in the page', async () => {
  const plan = planInsert(files, req());
  const entry = await store.apply(store.proposeInsert('p1', files, plan, []).id, 'p1', files, null);
  writeFileSync(join(root, PAGE), readFileSync(join(root, PAGE), 'utf8').replace('Welcome to the fixture café', 'Welcome!'));
  await store.apply(store.proposeRevert('p1', files, entry.id).id, 'p1', files, null);
  const page = readFileSync(join(root, PAGE), 'utf8');
  assert.ok(page.includes('Welcome!') && !page.includes('Shine'));
});

// ------------------------------------------------------------------ packages and the code check

test('lookupPackages: exact version and licence; install scripts refused; unusual licences warned', async () => {
  const answers: Record<string, unknown> = {
    'clsx@latest': { name: 'clsx', version: '2.1.1', license: 'MIT', scripts: { build: 'x' } },
    'motion@^12': [{ name: 'motion', version: '12.0.0', license: 'MIT' }, { name: 'motion', version: '12.4.2', license: 'MIT' }],
    'odd@latest': { name: 'odd', version: '1.0.0', license: 'SSPL-1.0' },
    'bad@latest': { name: 'bad', version: '1.0.0', license: 'MIT', scripts: { postinstall: 'node x.js' } },
  };
  const calls: string[][] = [];
  const run = async (_root: string, args: string[]) => { calls.push(args); return { code: 0, stdout: JSON.stringify(answers[args[1]]), stderr: '' }; };
  const got = await lookupPackages(root, [{ name: 'clsx', range: null, reason: 'a' }, { name: 'motion', range: '^12', reason: 'b' }, { name: 'odd', range: null, reason: 'c' }], run);
  assert.deepEqual(got.map((g) => `${g.name}@${g.version} ${g.licence} ${g.warning ? 'warn' : 'ok'}`), ['clsx@2.1.1 MIT ok', 'motion@12.4.2 MIT ok', 'odd@1.0.0 SSPL-1.0 warn']);
  assert.deepEqual(calls[0], ['view', 'clsx@latest', 'name', 'version', 'license', 'scripts', '--json']);
  await assert.rejects(lookupPackages(root, [{ name: 'bad', range: null, reason: 'x' }], run), /install script \(postinstall\)/);
});

test('npmEnv: no network guard, scripts off, nothing inherited beyond the clean list', () => {
  const env = npmEnv();
  assert.equal(env.npm_config_ignore_scripts, 'true');
  assert.equal(env.WS_NETGUARD_MODE, undefined);
  assert.equal(env.NODE_OPTIONS, '--use-system-ca');
  for (const k of Object.keys(env)) assert.ok(!/token|secret|password/i.test(k), k);
});

test('checkFiles: the project\'s parser accepts valid TSX (with apostrophes in text) and refuses broken TSX', async () => {
  const results = await checkFiles(transformWithOxc as never, [{ name: 'A.tsx', code: INTERACTIVE }, { name: 'B.tsx', code: 'export default function B() { return <p>x</div>; }' }, { name: 'c.css', code: '.a{}' }]);
  assert.deepEqual(results.map((r) => [r.name, r.ok]), [['A.tsx', true], ['B.tsx', false], ['c.css', true]]);
  assert.match(results[1].error!, /closing tag/i);
});
