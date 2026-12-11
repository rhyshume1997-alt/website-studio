// Stage 4 (D-040): a screenshot is re-encoded in the owner's browser before Studio keeps it. Drawing it
// onto a canvas and saving it again drops everything but the pixels (location, camera and editing
// metadata), and shrinks it to at most 1600 pixels on its longer side. Studio's service checks the
// result again.

const MAX_SIDE = 1600;
const MAX_BYTES = 1_400_000;

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Studio could not read the image'));
    r.readAsDataURL(blob);
  });
}

export async function shrinkScreenshot(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error(`${file.name}: only PNG, JPEG or WebP screenshots`);
  if (file.size > 40_000_000) throw new Error(`${file.name} is too big to read`);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error(`${file.name} could not be opened as an image`); }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.85, 0.7, 0.55, 0.4]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    // A browser without WebP encoding gives PNG instead, which is fine if it is small enough.
    if (blob && blob.size <= MAX_BYTES && /^image\/(webp|png)$/.test(blob.type)) return asDataUrl(blob);
  }
  throw new Error(`${file.name} is too detailed to keep under ${MAX_BYTES / 1_000_000} MB; crop it and try again`);
}
