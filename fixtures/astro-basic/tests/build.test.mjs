// Plain build check for the fixture. Run `npm run build` first, then `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const home = new URL('../dist/index.html', import.meta.url);
const contact = new URL('../dist/contact/index.html', import.meta.url);

test('home page built with its key parts', () => {
  assert.ok(existsSync(home), 'dist/index.html exists');
  const html = readFileSync(home, 'utf8');
  assert.match(html, /<h1[^>]*>[^<]+<\/h1>/, 'has a heading');
  assert.match(html, /class="btn"[^>]*href="\/contact"|href="\/contact"[^>]*class="btn"/, 'has the button link');
  assert.equal((html.match(/<article class="card"/g) || []).length, 3, 'has three cards');
  assert.match(html, /<astro-island/, 'has the React island');
  assert.match(html, /Open Monday to Friday/, 'has the JSON tagline');
});

test('contact page built', () => {
  assert.ok(existsSync(contact), 'dist/contact/index.html exists');
  assert.match(readFileSync(contact, 'utf8'), /Contact us/);
});
