// Selector matching from source (P0-1): attribute selectors, :not/:is/:where, :empty, combinators,
// class-list variants and specificity. 'unknown' must be returned whenever source can't decide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectorMatches, specificity, type ElementDesc } from '../../src/core/css.ts';

const el = (tag: string, extra: Partial<ElementDesc> = {}): ElementDesc => ({ tag, classes: [], id: null, attrs: {}, dynamicAttrs: [], hasSpread: false, emptiness: 'unknown', ...extra });
const m = (sel: string, e: ElementDesc, anc: ElementDesc[] = [], complete = true) => selectorMatches(sel, e, anc, complete);

test('attribute selectors: presence, every operator, the i flag, and absence', () => {
  const a = el('div', { attrs: { 'data-mode': 'dark warm', lang: 'en-GB', href: 'https://example.test/x.pdf', hidden: null } });
  assert.equal(m('[data-mode]', a), 'yes');
  assert.equal(m('[hidden]', a), 'yes', 'a bare attribute is present');
  assert.equal(m('[data-mode="dark warm"]', a), 'yes');
  assert.equal(m('[data-mode=dark]', a), 'no');
  assert.equal(m('[data-mode~="warm"]', a), 'yes');
  assert.equal(m('[lang|="en"]', a), 'yes');
  assert.equal(m('[href^="https:"]', a), 'yes');
  assert.equal(m('[href$=".PDF" i]', a), 'yes');
  assert.equal(m('[href$=".PDF"]', a), 'no');
  assert.equal(m('[href*="example"]', a), 'yes');
  assert.equal(m('[data-other]', a), 'no', 'an attribute that is not written is absent');
  assert.equal(m('div[data-mode]', a), 'yes');
  assert.equal(m('span[data-mode]', a), 'no');
});

test('attributes Studio cannot see are unknown: computed values, spreads, Astro\'s own', () => {
  assert.equal(m('[data-mode]', el('div', { dynamicAttrs: ['data-mode'] })), 'unknown');
  assert.equal(m('[data-mode="x"]', el('div', { hasSpread: true })), 'unknown');
  assert.equal(m('[data-astro-cid-abc]', el('div')), 'unknown');
});

test(':not, :is, :where and :empty', () => {
  const full = el('p', { attrs: { 'data-result': '' }, emptiness: 'not-empty' });
  const empty = el('p', { attrs: { 'data-result': '' }, emptiness: 'empty' });
  assert.equal(m('[data-result]:not(:empty)', full), 'yes');
  assert.equal(m('[data-result]:not(:empty)', empty), 'no');
  assert.equal(m('[data-result]:not(:empty)', el('p', { attrs: { 'data-result': '' } })), 'unknown');
  assert.equal(m('[data-result]:not(:empty)', el('h1')), 'no', 'no attribute: no match whatever the content');
  assert.equal(m(':is(h1, h2)', el('h2')), 'yes');
  assert.equal(m(':where(.a, .b)', el('p', { classes: ['c'] })), 'no');
  assert.equal(m('p:not(.lede)', el('p', { classes: ['lede'] })), 'no');
  assert.equal(m('a:hover', el('a')), 'state');
  assert.equal(m('a::before', el('a')), 'state');
  assert.equal(m('li:nth-child(2)', el('li')), 'unknown');
});

test('combinators: descendant and child are followed; siblings are unknown; incomplete ancestry stays unknown', () => {
  const h = el('h1');
  const main = el('main', { classes: ['page-head'] });
  const body = el('body');
  const html = el('html');
  assert.equal(m('.page-head h1', h, [main, body, html]), 'yes');
  assert.equal(m('body > main > h1', h, [main, body, html]), 'yes');
  assert.equal(m('body > h1', h, [main, body, html]), 'no');
  assert.equal(m('.other h1', h, [main, body, html]), 'no');
  assert.equal(m('.other h1', h, [main], false), 'unknown', 'the missing ancestors might have .other');
  assert.equal(m('h2 + h1', h, [main, body, html]), 'unknown');
});

test('class variants: a rule matches when every possible class list agrees', () => {
  const btn = el('a', { classes: ['btn'], classVariants: [['btn'], ['btn', 'btn--ghost']] });
  assert.equal(m('.btn', btn), 'yes');
  assert.equal(m('.btn--ghost', btn), 'unknown');
  assert.equal(m('.card', btn), 'no');
});

test('specificity follows CSS: :where is zero, :is/:not take their most specific argument', () => {
  assert.deepEqual(specificity(':where(.a, #b) p'), [0, 0, 1]);
  assert.deepEqual(specificity(':is(.a, #b) p'), [1, 0, 1]);
  assert.deepEqual(specificity('[data-x]:not(:empty)'), [0, 2, 0]);
  assert.deepEqual(specificity('a::before'), [0, 0, 2]);
});
