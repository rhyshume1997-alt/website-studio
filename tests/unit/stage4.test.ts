// Stage 4 (D-040): screenshots on requests, and the rights check and metadata for pasted code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importRights } from '../../src/core/import-rights.ts';
import { checkScreenshot, screenshotFromDataUrl, ScreenshotRefused, SHOT_LIMITS } from '../../src/core/screenshots.ts';
import { Library, LibraryRefused, dependenciesOf } from '../../src/core/library.ts';

// Headers only: the check reads the signature and the size, never decodes pixels.
function png(w: number, h: number, pad = 0): Buffer {
  const b = Buffer.alloc(33 + pad);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
function jpeg(w: number, h: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}
function webp(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(22, 4); b.write('WEBP', 8, 'ascii'); b.write('VP8X', 12, 'ascii');
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3);
  return b;
}
const dataUrl = (type: string, b: Buffer) => `data:image/${type};base64,${b.toString('base64')}`;

test('screenshots: PNG, JPEG and WebP sizes are read from their headers; anything else is refused', () => {
  assert.deepEqual(checkScreenshot(png(1200, 800)), { type: 'png', width: 1200, height: 800, bytes: 33 });
  assert.deepEqual(checkScreenshot(jpeg(640, 480)).width, 640);
  assert.deepEqual(checkScreenshot(jpeg(640, 480)).height, 480);
  assert.deepEqual(checkScreenshot(webp(1600, 900)), { type: 'webp', width: 1600, height: 900, bytes: 30 });
  assert.throws(() => checkScreenshot(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), /not a PNG, JPEG or WebP/);
  assert.throws(() => checkScreenshot(Buffer.from('GIF89a' + 'x'.repeat(40))), /not a PNG, JPEG or WebP/);
  assert.throws(() => checkScreenshot(png(5000, 10)), /at most 4096 pixels/);
  assert.throws(() => checkScreenshot(png(0, 10)), /no size/);
  assert.throws(() => checkScreenshot(png(10, 10, SHOT_LIMITS.bytes)), /too big/);
  // The data URL's type must match the bytes.
  assert.equal(screenshotFromDataUrl(dataUrl('png', png(10, 10))).length, 33);
  assert.throws(() => screenshotFromDataUrl(dataUrl('webp', png(10, 10))), /not the type it says/);
  assert.throws(() => screenshotFromDataUrl('data:image/svg+xml;base64,PHN2Zz4='), ScreenshotRefused);
  assert.throws(() => screenshotFromDataUrl('https://example.com/x.png'), ScreenshotRefused);
});

test('screenshots on a request: stored in the data folder, at most four, checked on read, removable, mentioned to agents', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-shots-'));
  const lib = new Library(dir);
  const r = lib.ask({ kind: 'component', reference: 'the pricing cards on a site I like', prompt: 'softer' });
  lib.addScreenshot(r.id, png(1200, 800));
  lib.addScreenshot(r.id, webp(800, 600));
  const got = lib.request(r.id).screenshots!;
  assert.deepEqual(got.map((s) => [s.n, s.type, s.width, s.height]), [[1, 'png', 1200, 800], [2, 'webp', 800, 600]]);
  assert.deepEqual(readdirSync(join(dir, 'request-shots', r.id)).sort(), ['1.png', '2.webp']);
  assert.ok(lib.screenshot(r.id, 2).image.equals(webp(800, 600)));
  const text = lib.handoff(r.id);
  assert.match(text, /Screenshots: 2 \(1200x800, 800x600\)/);
  assert.match(text, /do not copy text, logos, photos or other assets/);
  lib.addScreenshot(r.id, jpeg(100, 100));
  lib.addScreenshot(r.id, png(10, 10));
  assert.throws(() => lib.addScreenshot(r.id, png(10, 10)), /At most 4 screenshots/);
  assert.throws(() => lib.addScreenshot(r.id, Buffer.from('not an image at all, not at all')), LibraryRefused);
  // Changed on disk after it was attached: refused, not served.
  writeFileSync(join(dir, 'request-shots', r.id, '1.png'), png(1201, 800));
  assert.throws(() => lib.screenshot(r.id, 1), /changed on disk/);
  lib.removeScreenshot(r.id, 1);
  assert.ok(!existsSync(join(dir, 'request-shots', r.id, '1.png')));
  assert.deepEqual(lib.request(r.id).screenshots!.map((s) => s.n), [2, 3, 4]);
  assert.throws(() => lib.screenshot(r.id, 1), /Unknown screenshot/);
  assert.throws(() => lib.screenshot('r-../../x', 1), /Unknown request/);
  // A cancelled request takes no more.
  lib.cancel(r.id);
  lib.removeScreenshot(r.id, 2);
  assert.throws(() => lib.addScreenshot(r.id, png(10, 10)), /cancelled/);
  // Older requests without screenshots still read and hand off.
  const old = lib.ask({ kind: 'colour', reference: 'a warm red', prompt: '' });
  assert.equal(lib.request(old.id).screenshots, undefined);
  assert.doesNotMatch(lib.handoff(old.id), /Screenshots/);
});

test('rights: permissive and own work pass; no-redistribution is refused; unknown, copyleft and paid-looking need the owner', () => {
  const code = 'export default function X() { return <b>x</b>; }';
  for (const licence of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', '0BSD', 'Unlicense', 'CC0-1.0', 'Your own work', 'Original (yours)', 'Studio original (written for Website Studio)'])
    assert.deepEqual(importRights({ licence, source: 'https://github.com/someone/thing', code }), { level: 'ok', reasons: [] }, licence);
  for (const licence of ['All rights reserved', 'Personal use only', 'Proprietary', 'CC BY-NC 4.0 non-commercial', 'Do not redistribute'])
    assert.equal(importRights({ licence, code }).level, 'refuse', licence);
  assert.equal(importRights({ licence: 'MIT', code: `/* Copyright Someone. All rights reserved. */\n${code}` }).level, 'refuse', 'a licence header in the code wins');
  assert.match(importRights({ code }).reasons[0], /No licence was given/);
  assert.match(importRights({ licence: 'Some licence I found', code }).reasons[0], /does not recognise the licence/);
  assert.match(importRights({ licence: 'GPL-3.0', code }).reasons[0], /copyleft/);
  assert.match(importRights({ licence: 'MIT', source: 'https://ui.example.com/pro/pricing-card', code }).reasons[0], /paid or members-only area/);
  assert.match(importRights({ licence: 'MIT', code: `// Premium component: licensed to Jo Bloggs\n${code}` }).reasons[0], /paid or members-only library/);
  assert.equal(importRights({ licence: 'MIT', source: 'https://example.com/products', code }).level, 'ok', '"pro" inside a word is not a paid area');
  // Only comments are read in the code, not strings or names.
  assert.equal(importRights({ licence: 'MIT', code: 'const premium = "All rights reserved"; export default () => premium;' }).level, 'ok');
});

test('library pieces keep an author and the packages they need', () => {
  const lib = new Library(mkdtempSync(join(tmpdir(), 'studio-meta-')));
  const p = lib.add({ name: 'Glow pill', kind: 'component', content: { code: 'export default () => null;' }, madeFrom: 'https://github.com/someone/pill', licence: 'MIT', author: 'Someone', dependencies: ['motion', '@radix-ui/react-slot', 'motion'] }, 'owner');
  assert.equal(p.author, 'Someone');
  assert.deepEqual(p.dependencies, ['@radix-ui/react-slot', 'motion']);
  assert.equal(lib.update(p.id, { author: '' }).author, undefined);
  assert.throws(() => dependenciesOf(['../evil']), /not a package name/);
  assert.throws(() => dependenciesOf('motion'), /must be a list/);
  assert.throws(() => dependenciesOf(Array.from({ length: 41 }, (_, i) => `p${i}`)), /At most 40/);
  const plain = lib.add({ name: 'Plain', kind: 'colour', content: { value: '#ff0000' } }, 'owner');
  assert.equal(plain.author, undefined);
  assert.equal(plain.dependencies, undefined);
});
