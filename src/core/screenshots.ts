// Stage 4 (D-040): screenshots attached to a "make me one like this" request. The owner's browser
// re-encodes the image first (which drops metadata such as location and camera details) and shrinks
// it; Studio then checks the bytes again here: the type from its signature, the size, and the
// width and height from the header. Only PNG, JPEG and WebP are kept. Screenshots are stored in
// Studio's data folder, next to the request, never in a project, and nothing is fetched from anywhere.

export type ShotType = 'png' | 'jpeg' | 'webp';
export interface ShotInfo { type: ShotType; width: number; height: number; bytes: number }

export const SHOT_LIMITS = { bytes: 1_500_000, side: 4096, perRequest: 4 };

export class ScreenshotRefused extends Error {}

const u16be = (b: Buffer, o: number) => b.readUInt16BE(o);
const u32be = (b: Buffer, o: number) => b.readUInt32BE(o);
const u24le = (b: Buffer, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

function pngSize(b: Buffer): [number, number] {
  // Signature, then the IHDR chunk first.
  if (b.length < 33 || b.toString('ascii', 12, 16) !== 'IHDR') throw new ScreenshotRefused('The PNG has no header');
  return [u32be(b, 16), u32be(b, 20)];
}

function jpegSize(b: Buffer): [number, number] {
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) throw new ScreenshotRefused('The JPEG is damaged');
    const marker = b[o + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) { o += marker === 0xff ? 1 : 2; continue; }
    const len = u16be(b, o + 2);
    // Start-of-frame markers carry the size (C0-CF, except C4 DHT, C8 JPG and CC DAC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [u16be(b, o + 7), u16be(b, o + 5)];
    o += 2 + len;
  }
  throw new ScreenshotRefused('The JPEG has no size');
}

function webpSize(b: Buffer): [number, number] {
  const chunk = b.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && b.length >= 30) return [u24le(b, 24) + 1, u24le(b, 27) + 1];
  if (chunk === 'VP8 ' && b.length >= 30) return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (chunk === 'VP8L' && b.length >= 25) {
    const bits = b.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  throw new ScreenshotRefused('The WebP has no size');
}

/** Checks a screenshot's bytes. Throws ScreenshotRefused with a plain reason. */
export function checkScreenshot(b: Buffer): ShotInfo {
  if (b.length > SHOT_LIMITS.bytes) throw new ScreenshotRefused(`The screenshot is too big (at most ${SHOT_LIMITS.bytes / 1_000_000} MB after Studio shrinks it)`);
  if (b.length < 24) throw new ScreenshotRefused('That is not a PNG, JPEG or WebP image');
  let type: ShotType;
  let size: [number, number];
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) { type = 'png'; size = pngSize(b); }
  else if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { type = 'jpeg'; size = jpegSize(b); }
  else if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') { type = 'webp'; size = webpSize(b); }
  else throw new ScreenshotRefused('That is not a PNG, JPEG or WebP image');
  const [width, height] = size;
  if (!width || !height) throw new ScreenshotRefused('The image has no size');
  if (width > SHOT_LIMITS.side || height > SHOT_LIMITS.side) throw new ScreenshotRefused(`The image is too large (at most ${SHOT_LIMITS.side} pixels on a side)`);
  return { type, width, height, bytes: b.length };
}

/** A data: URL from the owner's browser: "data:image/webp;base64,...". */
export function screenshotFromDataUrl(v: unknown): Buffer {
  if (typeof v !== 'string') throw new ScreenshotRefused('The screenshot is missing');
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if (!m) throw new ScreenshotRefused('The screenshot must be a PNG, JPEG or WebP image');
  const b = Buffer.from(m[2], 'base64');
  const info = checkScreenshot(b);
  if (info.type !== m[1]) throw new ScreenshotRefused('The image is not the type it says it is');
  return b;
}

export const MIME: Record<ShotType, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
