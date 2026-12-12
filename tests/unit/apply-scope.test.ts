import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickLevel, type ScopeLevel } from '../../src/core/apply-scope.ts';
import { conceptSkipped } from '../../src/core/concept-copy.ts';
import { initialFace } from '../../ui/src/studio-face.ts';

const levels: ScopeLevel[] = [
  { key: 'token', label: 'Global design token --accent (changes everything that uses it)' },
  { key: 'rule', label: 'Add color to ".btn" (3 elements)' },
  { key: 'new-rule', label: 'Create a new rule ".btn { border-radius: … }" in src/styles/site.css' },
  { key: 'variant', label: 'Only the --accent value set by ".btn" (this variant)' },
];

test('Apply picks the narrowest real destination for each scope, and refuses a wider one', () => {
  assert.equal(pickLevel(levels, 'element')?.key, 'variant');
  assert.equal(pickLevel(levels, 'page')?.key, 'rule');
  assert.equal(pickLevel(levels, 'site')?.key, 'token');
  assert.equal(pickLevel([{ key: 'token', label: 'Global design token --ink' }], 'element'), null);
  assert.equal(pickLevel([{ key: 'rule', label: 'Add padding to ".card" (only this element)' }], 'page'), null);
  assert.equal(pickLevel([{ key: 'new-rule', label: 'Create a new rule' }], 'element')?.key, 'new-rule');
  assert.equal(pickLevel([{ key: 'token', label: 'Global design token --ink' }, { key: 'rule', label: 'This rule ".btn" only' }], 'element')?.key, 'rule');
  assert.equal(pickLevel([{ key: 'rule', label: 'This rule ".btn" only' }], 'site'), null);
});

test('a design concept copy leaves out installed packages and generated folders', () => {
  assert.equal(conceptSkipped('node_modules'), true);
  assert.equal(conceptSkipped('.git'), true);
  assert.equal(conceptSkipped('src'), false);
});

test('the design homepage is the default for a person, and tests keep the editor', () => {
  assert.equal(initialFace(false), 'home');
  assert.equal(initialFace(true), 'editor');
});
