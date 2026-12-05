// The Studio page's checks on messages from the preview (ui/src/preview-client.ts), for the drag
// handles' "resized" report: only width or padding, only plain px values, only a sane DOM path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCHEMAS } from '../../ui/src/preview-client.ts';

const resized = (over: Record<string, unknown>) => SCHEMAS.resized({ id: 'src/pages/index.astro:616:3e9d4111', domPath: [1, 0, 2], property: 'width', value: '240px', ...over });

test('resized: plain px widths and 2 to 4 value px paddings are accepted', () => {
  assert.equal(resized({}), true);
  assert.equal(resized({ value: '240.5px' }), true);
  for (const v of ['24px 32px', '24px 32px 20px', '24px 32px 20px 30px', '0px 12.25px']) assert.equal(resized({ property: 'padding', value: v }), true, v);
});

test('resized: anything else is rejected', () => {
  for (const v of ['240', '240em', '-5px', 'calc(1px)', '1px; color: red', '1px !important', '999999px']) assert.equal(resized({ value: v }), false, `width ${v}`);
  for (const v of ['24px', '1px 2px 3px 4px 5px', '1px,2px', '1px  2px']) assert.equal(resized({ property: 'padding', value: v }), false, `padding ${v}`);
  assert.equal(resized({ property: 'color', value: '240px' }), false);
  assert.equal(resized({ id: 'x'.repeat(601) }), false);
  assert.equal(resized({ domPath: [-1] }), false);
  assert.equal(resized({ domPath: 'a' }), false);
  assert.equal(resized({ domPath: new Array(61).fill(0) }), false);
});
