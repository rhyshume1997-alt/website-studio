// Windows-relevant path handling. Runs on every platform: Windows path logic is exercised through
// Node's path.win32, and the guard refuses Windows-only tricks everywhere for identical behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { canonicalRoot, resolveInside, PathRefused } from '../../src/core/paths.ts';
import { parseId, isIdSafePath, tagAstroSource, makeId } from '../../src/core/astro-source.ts';
import { configArgFor } from '../../src/service/devserver.ts';

const root = canonicalRoot(mkdtempSync(join(tmpdir(), 'ws-win-')));
mkdirSync(join(root, 'src', 'pages'), { recursive: true });

test('Windows-only path tricks are refused: data streams, device names, trailing dots and spaces, drive letters, UNC', () => {
  for (const bad of ['src/pages/index.astro:secret', 'src/pages/index.astro::$DATA', 'src/CON/x.css', 'src/pages/nul.astro', 'src/pages/LPT1.css', 'src/pages/index.astro.', 'src/pages/index.astro ', 'src/pages. /x.css', 'C:\\Windows\\win.ini', 'c:relative.css', '\\\\server\\share\\x.css', '..\\outside.css', 'src\\..\\..\\outside.css']) {
    assert.throws(() => resolveInside(root, bad), PathRefused, bad);
  }
});

test('backslashes and forward slashes both resolve inside the project', () => {
  writeFileSync(join(root, 'src', 'pages', 'x.astro'), '<p>x</p>');
  assert.equal(resolveInside(root, 'src\\pages\\x.astro'), resolveInside(root, 'src/pages/x.astro'));
});

test('file and folder names with spaces and accents can be selected; unsafe characters cannot', () => {
  for (const ok of ['src/pages/café.astro', 'src/pages/about us.astro', 'src/pages/ünïcödé/über (alt).astro']) {
    assert.ok(isIdSafePath(ok), ok);
    assert.deepEqual(parseId(makeId(ok, 12, 'abcdef12')), { relPath: ok, offset: 12, hash8: 'abcdef12' });
  }
  for (const bad of ['src/pages/a"b.astro', 'src/pages/<x>.astro', 'src/pages/a&b.astro', 'src/pages/a:b.astro', "src/pages/it's.astro"]) {
    assert.equal(isIdSafePath(bad), false, bad);
    assert.equal(parseId(`${bad}:1:abcdef12`), null, bad);
  }
  assert.match(tagAstroSource('<h1>Hi</h1>', 'src/pages/café.astro').code, /data-ws-id="src\/pages\/café\.astro:0:[0-9a-f]{8}"/);
  assert.throws(() => tagAstroSource('<h1>Hi</h1>', 'src/pages/a"b.astro'), /characters Studio does not put in element IDs/);
});

test('wrapper config on another drive: no relative path exists, so Studio uses the fallback', () => {
  assert.equal(configArgFor('D:\\Sites\\client trial', 'C:\\Studio\\.studio-data\\run\\abc\\astro.studio.config.mjs', win32), null);
  assert.equal(configArgFor('C:\\Sites\\client trial', 'C:\\Studio\\.studio-data\\run\\abc\\astro.studio.config.mjs', win32), '..\\..\\Studio\\.studio-data\\run\\abc\\astro.studio.config.mjs');
  assert.equal(configArgFor('c:\\sites\\a', 'C:\\Studio\\w.mjs', win32), '..\\..\\Studio\\w.mjs', 'drive letter case does not matter');
});
