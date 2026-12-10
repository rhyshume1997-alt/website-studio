// Unit tests for slice C1: selecting and editing component usages rendered on the server
// (a component used without a client: directive), as when a UI component is dropped into a page.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectFiles } from '../../src/core/project.ts';
import { indexAstro, makeId, tagAstroSource, USAGE_MARKER_PREFIX, USAGE_END_PREFIX, ISLAND_MARKER_PREFIX } from '../../src/core/astro-source.ts';
import { inspect, planEdit, EditRefused } from '../../src/core/styles.ts';
import { ChangeStore } from '../../src/core/changes.ts';
import { canonicalRoot } from '../../src/core/paths.ts';

let root: string;
let files: ProjectFiles;
let store: ChangeStore;
const PAGE = 'src/pages/index.astro';

function idOf(tag: string, rel = PAGE): string {
  const src = readFileSync(join(root, rel), 'utf8');
  const idx = indexAstro(src);
  const el = idx.elements.find((e) => e.tag === tag);
  assert.ok(el, `${tag} exists`);
  return makeId(rel, el.offset, idx.hash8);
}

before(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-c1-'));
  cpSync(new URL('../../fixtures/astro-basic/src', import.meta.url), join(tmp, 'src'), { recursive: true });
  writeFileSync(join(tmp, 'package.json'), '{}');
  root = canonicalRoot(tmp);
  files = new ProjectFiles(root);
  store = new ChangeStore(join(tmp, '..', `ws-c1-log-${Date.now()}.jsonl`));
});

const frontmatter = `---
import Base from '../layouts/Base.astro';
import Card from '../components/Card.astro';
import Badge from '../components/Badge.tsx';
import { Button } from '../components/ui/button.tsx';
import Counter from '../components/Counter.tsx';
const items = [1, 2];
const show = true;
---
`;

test('a server-rendered component usage gets start and end markers; nothing else does', () => {
  const src = `${frontmatter}<Base title="t">
  <section>
    <Badge tone="#123456">Hi</Badge>
    <Button className="rounded-3xl">Go</Button>
    <Card title="Astro component" />
    <Counter label="x" client:load />
    {items.map((i) => <Badge>{i}</Badge>)}
    {show && <Badge tone="#000000">Maybe</Badge>}
    <Badge slot="named">Named slot</Badge>
    <Badge {...{ tone: 'red' }}>Spread</Badge>
  </section>
</Base>
`;
  const idx = indexAstro(src);
  const usages = idx.elements.filter((e) => e.usage).map((e) => `${e.tag}:${e.line}`);
  // Only the plain Badge and Button usages: not the layout, the .astro component, the island,
  // the looped or conditional copies, the named-slot child or the spread.
  assert.deepEqual(usages, ['Badge:12', 'Button:13']);

  const { code } = tagAstroSource(src, PAGE);
  const badge = idx.elements.find((e) => e.tag === 'Badge')!;
  const id = makeId(PAGE, badge.offset, idx.hash8);
  assert.ok(code.includes(`<!--${USAGE_MARKER_PREFIX}${id}--><Badge tone="#123456">Hi</Badge><!--${USAGE_END_PREFIX}${id}-->`), code);
  assert.equal((code.match(new RegExp(USAGE_MARKER_PREFIX, 'g')) ?? []).length, 4, 'two start and two end markers');
  assert.equal((code.match(new RegExp(ISLAND_MARKER_PREFIX, 'g')) ?? []).length, 1, 'the island keeps its own marker');
  // The usage tag itself gets no Studio attribute: nothing is passed into the component.
  assert.ok(!/<Badge[^>]*data-ws-id/.test(code));
  assert.ok(!/<Button[^>]*data-ws-id/.test(code));
  // The marked source still parses.
  indexAstro(code);
});

test('no marker inside raw-text parents, and none for a top-level layout usage', () => {
  const src = `---
import Badge from '../components/Badge.tsx';
---
<Badge>Top level</Badge>
<html><head><title><Badge>In title</Badge></title></head><body><p><Badge>In body</Badge></p></body></html>
`;
  const idx = indexAstro(src);
  assert.deepEqual(idx.elements.filter((e) => e.usage).map((e) => e.text.kind === 'static' ? e.text.text : ''), ['In body']);
});

test('the fixture Badge usage inspects as a component with editable props and text, and no style editing', () => {
  const insp = inspect(files, idOf('Badge'));
  assert.equal(insp.label, 'component');
  assert.equal(insp.island?.hydrated, false);
  assert.equal(insp.island?.importFrom, '../components/Badge.tsx');
  assert.deepEqual(insp.island?.props.map((p) => [p.name, p.editable]), [['tone', true], ['className', true]]);
  assert.equal(insp.text.editable, true);
  assert.equal(insp.text.value, 'Fresh bread daily');
  assert.deepEqual(insp.styles, {});
  // The island is unchanged.
  const isl = inspect(files, idOf('Counter'));
  assert.equal(isl.label, 'island');
  assert.equal(isl.island?.hydrated, true);
  assert.equal(isl.text.editable, false);
});

test('prop and text edits on a usage are one-line splices of the usage only', () => {
  const id = idOf('Badge');
  for (const req of [
    { kind: 'prop', id, prop: 'tone', value: '#1d3557' },
    { kind: 'prop', id, prop: 'className', value: 'badge--hero rounded-md' },
    { kind: 'text', id, text: 'Fresh bread & cakes {daily}' },
  ] as const) {
    const op = planEdit(files, req as never);
    assert.equal(op.impact.scope, 'element');
    const [p] = store.propose('t', files, [op]);
    assert.equal(p.file, PAGE);
    assert.equal(p.linesRemoved, 1, p.diff);
    assert.equal(p.linesAdded, 1, p.diff);
    assert.match(p.diff, /\+\s+<Badge /);
    store.discard(p.id);
  }
  // Text is escaped for the template: braces and & cannot start an expression or an entity.
  const op = planEdit(files, { kind: 'text', id, text: 'Fresh bread & cakes {daily}' });
  assert.equal(op.splices[0].text, 'Fresh bread &amp; cakes &#123;daily&#125;');
});

test('refusals on usages: styles, unknown or directive props, unsafe values, the layout', () => {
  const id = idOf('Badge');
  assert.throws(() => planEdit(files, { kind: 'style', id, property: 'color', value: 'red' }), (e: unknown) => e instanceof EditRefused && /is a component/.test(e.reason));
  assert.throws(() => planEdit(files, { kind: 'prop', id, prop: 'colorTo', value: '#000000' }), (e: unknown) => e instanceof EditRefused && /Adding props needs an agent/.test(e.reason));
  assert.throws(() => planEdit(files, { kind: 'prop', id, prop: 'client:load', value: 'x' }), EditRefused);
  assert.throws(() => planEdit(files, { kind: 'prop', id, prop: 'slot', value: 'x' }), EditRefused);
  for (const bad of ['" onclick="x', 'a{b}', '<script>', 'a&b', 'back\\slash', 'x'.repeat(301)]) {
    assert.throws(() => planEdit(files, { kind: 'prop', id, prop: 'tone', value: bad }), EditRefused, bad);
  }
  assert.throws(() => planEdit(files, { kind: 'text', id, text: '   ' }), EditRefused);
  // The layout usage is not marked, so it is not a prop target.
  assert.throws(() => planEdit(files, { kind: 'prop', id: idOf('Base'), prop: 'title', value: 'x' }), EditRefused);
});

test('an approved prop edit keeps the file parseable and the usage still marked', async () => {
  const [p] = store.propose('t', files, [planEdit(files, { kind: 'prop', id: idOf('Badge'), prop: 'tone', value: '#1d3557' })]);
  await store.apply(p.id, 't', files);
  const after = readFileSync(join(root, PAGE), 'utf8');
  assert.match(after, /<Badge tone="#1d3557" className="badge--hero">Fresh bread daily<\/Badge>/);
  const idx = indexAstro(after);
  assert.equal(idx.elements.filter((e) => e.usage).length, 1);
});
