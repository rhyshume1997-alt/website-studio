// Renders ui/public/icon.svg to the 192 and 512 pixel PNGs listed in the web app manifest, with
// the Playwright Chromium the tests already use. Run after changing the icon:
//   node scripts/render-icons.ts
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const pub = join(resolve(fileURLToPath(new URL('..', import.meta.url))), 'ui', 'public');
const svg = readFileSync(join(pub, 'icon.svg'), 'utf8');

const browser = await chromium.launch();
try {
  for (const size of [192, 512]) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await page.screenshot({ path: join(pub, `icon-${size}.png`), omitBackground: true });
    await page.close();
    console.log(`Wrote ui/public/icon-${size}.png`);
  }
} finally {
  await browser.close();
}
