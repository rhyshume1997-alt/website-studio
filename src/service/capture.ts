// Captures the public pages of a live website in Playwright's Chromium, for "any site, rebuilt"
// (D-032). Studio's own process stays under the network guard: every outside request is made by
// the browser process, never by Studio's Node code.
//
// Rules the browser is held to:
//   - only GET and HEAD requests; forms, beacons and other posts are refused;
//   - no request to a local or private address (by name, IP literal, or the address the browser
//     actually connected to), unless a test passes allowLoopback;
//   - analytics and tracking requests are refused, so a rebuild does not count as visits;
//   - same-site pages only, up to maxPages; limits on file count and size.
import { chromium, type BrowserContext, type Page, type Response } from 'playwright';
import { isPrivateHost } from '../core/site-link.ts';
import type { CapturedAsset, CapturedPage, CapturedSheet } from '../core/rebuild.ts';

export interface CaptureOptions {
  url: string;
  maxPages: number;
  /** Test seam: lets the browser load a site served on 127.0.0.1. Production never sets it. */
  allowLoopback?: boolean;
  progress?: (msg: string) => void;
  isCancelled?: () => boolean;
}
export interface CaptureResult {
  origin: string;
  pages: CapturedPage[];
  sheets: CapturedSheet[];
  assets: CapturedAsset[];
  skipped: string[];
  refused: string[];
}

const TRACKERS = /(^|\.)(googletagmanager\.com|google-analytics\.com|analytics\.google\.com|doubleclick\.net|facebook\.net|connect\.facebook\.net|hotjar\.com|clarity\.ms|plausible\.io|segment\.com|segment\.io|mixpanel\.com|tiktok\.com|snapchat\.com|bat\.bing\.com|linkedin\.com|ads-twitter\.com|umami\.is|matomo\.cloud|stats\.wp\.com|pixel\.wp\.com)$/i;
const LIMITS = { assets: 600, assetBytes: 15_000_000, totalBytes: 80_000_000, sheetBytes: 3_000_000 };
const ASSET_TYPES = new Set(['image', 'font', 'media']);

/** Runs in the page. Returns the page with markers in place of braces and URLs (see src/core/rebuild.ts). */
function capturePage(): Omit<CapturedPage, 'url'> & { links: string[]; assetUrls: string[] } {
  const OPEN = '\uE000', CLOSE = '\uE001', U1 = '\uE002', U2 = '\uE003', S1 = '\uE004', S2 = '\uE005', H = '\uE010', F = '\uE011';
  const abs = (v: string | null): string | null => { if (v === null) return null; try { return new URL(v, document.baseURI).href; } catch { return null; } };
  const brace = (s: string) => s.replace(/\{/g, OPEN).replace(/\}/g, CLOSE);
  const mark = (v: string) => { const a = abs(v); return a ? U1 + a + U2 : brace(v); };
  const removed = { scripts: 0, handlers: 0, attributes: 0 };
  const assetUrls: string[] = [];

  const metas: [string, string][][] = [];
  for (const m of document.head.querySelectorAll('meta')) {
    const key = m.getAttribute('property') || m.getAttribute('name');
    if (!key || !/^(og:|twitter:|robots$|theme-color$|author$)/i.test(key)) continue;
    const pairs: [string, string][] = [];
    for (const a of [...m.attributes]) if (a.name === 'name' || a.name === 'property' || a.name === 'content') pairs.push([a.name, a.value]);
    metas.push(pairs);
    if (/^(og:image|twitter:image)/i.test(key)) { const c = abs(m.getAttribute('content')); if (c) assetUrls.push(c); }
  }
  const icons: CapturedPage['icons'] = [];
  for (const l of document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')) {
    const href = abs(l.getAttribute('href'));
    if (href) { icons.push({ rel: l.getAttribute('rel') ?? 'icon', href, sizes: l.getAttribute('sizes'), type: l.getAttribute('type') }); assetUrls.push(href); }
  }
  const jsonLd = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent ?? '').filter((t) => t.trim().length > 0 && t.length < 200_000);

  const styles: CapturedPage['styles'] = [];
  for (const el of document.querySelectorAll('link[rel~="stylesheet"], style')) {
    if (el instanceof HTMLLinkElement) {
      if (el.disabled) continue;
      const h = abs(el.getAttribute('href'));
      if (h) styles.push({ kind: 'link', url: h, media: el.getAttribute('media') });
    } else if (el instanceof HTMLStyleElement) {
      let css = el.textContent ?? '';
      // CSS-in-JS libraries insert rules without text; read them from the sheet instead.
      if (!css.trim() && el.sheet) { try { css = [...el.sheet.cssRules].map((r) => r.cssText).join('\n'); } catch { /* unreadable */ } }
      if (css.trim()) styles.push({ kind: 'inline', css, media: el.getAttribute('media') });
    }
  }
  for (const sheet of document.adoptedStyleSheets ?? []) {
    try { styles.push({ kind: 'inline', css: [...sheet.cssRules].map((r) => r.cssText).join('\n'), media: null }); } catch { /* unreadable */ }
  }

  // Header and footer candidates: the first banner and the last contentinfo, if they don't hold the main content.
  const main = document.querySelector('main, [role="main"], h1');
  const header = [...document.querySelectorAll('body header, body [role="banner"]')].find((h) => !(main && h.contains(main))) ?? null;
  const footers = [...document.querySelectorAll('body footer, body [role="contentinfo"]')].filter((f) => !(main && f.contains(main)) && !(header && (header.contains(f) || f.contains(header))));
  const footer = footers.length ? footers[footers.length - 1] : null;
  header?.setAttribute('data-ws-capture', 'header');
  footer?.setAttribute('data-ws-capture', 'footer');

  // Lazy images: use what the browser actually shows.
  const origImgs = [...document.body.querySelectorAll('img')];
  const clone = document.body.cloneNode(true) as HTMLElement;
  header?.removeAttribute('data-ws-capture');
  footer?.removeAttribute('data-ws-capture');
  const cloneImgs = [...clone.querySelectorAll('img')];
  cloneImgs.forEach((img, i) => {
    const o = origImgs[i];
    if (o && o.currentSrc && !o.currentSrc.startsWith('data:') && (!img.getAttribute('src') || img.getAttribute('src')!.startsWith('data:'))) img.setAttribute('src', o.currentSrc);
  });

  for (const s of [...clone.querySelectorAll('script')]) { if (s.getAttribute('type') !== 'application/ld+json') removed.scripts++; s.remove(); }
  removed.scripts += [...document.head.querySelectorAll('script')].filter((s) => s.getAttribute('type') !== 'application/ld+json').length;
  for (const el of [...clone.querySelectorAll('noscript, style, link, meta, base')]) el.remove();

  // Comments go (they can hold braces and conditional markup).
  const comments: Comment[] = [];
  const cw = document.createTreeWalker(clone, NodeFilter.SHOW_COMMENT);
  for (let n = cw.nextNode(); n; n = cw.nextNode()) comments.push(n as Comment);
  comments.forEach((c) => c.remove());

  const URL_ATTRS = new Set(['src', 'href', 'poster', 'data', 'action', 'xlink:href', 'data-src', 'data-bg', 'background', 'formaction']);
  const ASSET_ATTRS = new Set(['src', 'poster', 'data-src', 'data-bg', 'background']);
  const all = [clone, ...clone.querySelectorAll('*')];
  for (const el of all) {
    for (const a of [...el.attributes]) {
      const name = a.name;
      if (el === clone) continue;
      if (/^on/i.test(name)) { el.removeAttribute(name); removed.handlers++; continue; }
      if (!/^[a-zA-Z_][a-zA-Z0-9_.:-]*$/.test(name) || /^(is|set|client|server|transition|define|class):/i.test(name) || name === 'integrity' || name === 'nonce') { el.removeAttribute(name); removed.attributes++; continue; }
      if (name === 'data-ws-capture') continue;
      if (name === 'slot') { el.removeAttribute('slot'); el.setAttribute('data-slot', brace(a.value)); continue; }
      let v = a.value;
      if (URL_ATTRS.has(name.toLowerCase())) {
        if (/^\s*javascript:/i.test(v)) v = '#';
        else if (!(v.startsWith('#') || /^(mailto|tel|sms|data|blob):/i.test(v.trim()) || v.trim() === '')) {
          if (ASSET_ATTRS.has(name.toLowerCase()) || (name === 'href' && el.tagName.toLowerCase() === 'image') || name === 'xlink:href') { const u = abs(v); if (u) assetUrls.push(u); }
          v = mark(v.trim());
          el.setAttribute(name, v);
          continue;
        }
      } else if (name === 'srcset' || name === 'imagesrcset' || name === 'data-srcset') {
        const parts = v.split(/,\s+/).map((c) => c.trim()).filter(Boolean).map((c) => {
          const [u, ...d] = c.split(/\s+/);
          const absU = abs(u);
          if (absU) assetUrls.push(absU);
          return absU ? U1 + absU + U2 + (d.length ? ' ' + d.join(' ') : '') : '';
        }).filter(Boolean);
        el.setAttribute(name, S1 + parts.join(', ') + S2);
        continue;
      } else if (name === 'style') {
        v = v.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (_m, _q, u: string) => { const absU = abs(u); if (absU && !absU.startsWith('data:')) { assetUrls.push(absU); return `url(${U1}${absU}${U2})`; } return _m; });
      }
      el.setAttribute(name, brace(v));
    }
  }
  const tw = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) { const t = n as Text; if (/[{}]/.test(t.data)) t.data = brace(t.data); }

  const hc = clone.querySelector('[data-ws-capture="header"]');
  const fc = clone.querySelector('[data-ws-capture="footer"]');
  hc?.removeAttribute('data-ws-capture');
  fc?.removeAttribute('data-ws-capture');
  const headerHtml = hc ? hc.outerHTML : null;
  const footerHtml = fc ? fc.outerHTML : null;
  hc?.replaceWith(document.createTextNode(H));
  fc?.replaceWith(document.createTextNode(F));

  const here = new URL(location.href);
  const links = [...document.querySelectorAll('a[href]')].map((a) => (a as HTMLAnchorElement).href).filter((h) => {
    try { const u = new URL(h); return u.origin === here.origin && /^https?:$/.test(u.protocol); } catch { return false; }
  });
  return {
    title: document.title,
    lang: document.documentElement.getAttribute('lang'),
    htmlClass: document.documentElement.getAttribute('class') || null,
    bodyClass: document.body.getAttribute('class') || null,
    description: document.querySelector('meta[name="description"]')?.getAttribute('content') ?? null,
    canonical: abs(document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null),
    viewport: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
    metas, icons, jsonLd, styles,
    body: clone.innerHTML,
    header: headerHtml,
    footer: footerHtml,
    removed,
    links,
    assetUrls,
  };
}

/** Address to queue: same origin, no fragment, no query, and not a file download. */
export function pageKey(href: string, origin: string): string | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  if (u.origin !== origin || u.search) return null;
  if (/\.(pdf|zip|jpe?g|png|gif|webp|avif|svg|mp4|mp3|docx?|xlsx?|pptx?|xml|txt|json|css|js|ico)$/i.test(u.pathname)) return null;
  if (/\/(wp-admin|wp-login\.php|admin|login|logout|cart|checkout|account|feed)(\/|$)/i.test(u.pathname)) return null;
  u.hash = '';
  return u.toString();
}

async function autoScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
    for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 60; y += step, i++) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);
  }).catch(() => undefined);
}

export async function captureSite(opts: CaptureOptions): Promise<CaptureResult> {
  const say = opts.progress ?? (() => undefined);
  const refused: string[] = [];
  const skipped: string[] = [];
  const sheets = new Map<string, string>();
  const assets = new Map<string, CapturedAsset>();
  let totalBytes = 0;
  let privateHit = false;
  const refuse = (why: string) => { if (refused.length < 200 && !refused.includes(why)) refused.push(why); };

  const browser = await chromium.launch();
  let context: BrowserContext | null = null;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', acceptDownloads: false, javaScriptEnabled: true });
    await context.route('**/*', async (route) => {
      const req = route.request();
      let u: URL;
      try { u = new URL(req.url()); } catch { return route.abort('blockedbyclient'); }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return route.abort('blockedbyclient');
      if (!opts.allowLoopback && isPrivateHost(u.hostname)) { refuse(`local or private address: ${u.hostname}`); return route.abort('blockedbyclient'); }
      if (req.method() !== 'GET' && req.method() !== 'HEAD') { refuse(`${req.method()} request to ${u.hostname}`); return route.abort('blockedbyclient'); }
      if (TRACKERS.test(u.hostname)) { refuse(`analytics or tracking: ${u.hostname}`); return route.abort('blockedbyclient'); }
      return route.continue();
    });
    const pending: Promise<void>[] = [];
    const onResponse = (resp: Response) => {
      pending.push((async () => {
        const addr = await resp.serverAddr().catch(() => null);
        if (addr && !opts.allowLoopback && isPrivateHost(addr.ipAddress)) { privateHit = true; refuse(`a public name that led to a private address: ${new URL(resp.url()).hostname}`); return; }
        const type = resp.request().resourceType();
        if (!resp.ok()) return;
        const url = resp.url();
        if (type === 'stylesheet' && !sheets.has(url)) {
          const body = await resp.body().catch(() => null);
          if (body && body.length <= LIMITS.sheetBytes) sheets.set(url, body.toString('utf8'));
        } else if (ASSET_TYPES.has(type) && !assets.has(url) && assets.size < LIMITS.assets) {
          const body = await resp.body().catch(() => null);
          if (body && body.length <= LIMITS.assetBytes && totalBytes + body.length <= LIMITS.totalBytes) {
            totalBytes += body.length;
            assets.set(url, { url, contentType: resp.headers()['content-type'] ?? '', bytes: new Uint8Array(body) });
          }
        }
      })().catch(() => undefined));
    };
    context.on('response', onResponse);

    const page = await context.newPage();
    const pages: CapturedPage[] = [];
    const wanted = new Set<string>();
    let origin = new URL(opts.url).origin;
    const queue: string[] = [opts.url];
    const seen = new Set<string>();
    while (queue.length && pages.length < opts.maxPages) {
      if (opts.isCancelled?.()) throw new Error('Stopped');
      const next = queue.shift()!;
      if (seen.has(next)) continue;
      seen.add(next);
      say(`Reading page ${pages.length + 1} of up to ${opts.maxPages}: ${new URL(next).pathname}`);
      let resp: Response | null;
      try { resp = await page.goto(next, { waitUntil: 'load', timeout: 45_000 }); } catch (e) { skipped.push(`${next}: ${(e as Error).message.split('\n')[0].slice(0, 120)}`); continue; }
      if (privateHit) throw new Error('The site pointed the browser at a local or private network address, so Studio stopped. Nothing was saved.');
      if (!resp || !resp.ok()) { skipped.push(`${next}: status ${resp?.status() ?? 'none'}`); continue; }
      const finalUrl = new URL(page.url());
      if (!pages.length) origin = finalUrl.origin; // follow http -> https and www redirects on the first page
      else if (finalUrl.origin !== origin) { skipped.push(`${next}: moved to another site`); continue; }
      if (!/text\/html|application\/xhtml/i.test(resp.headers()['content-type'] ?? '')) { skipped.push(`${next}: not a web page`); continue; }
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await autoScroll(page);
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
      const data = await page.evaluate(capturePage);
      const key = pageKey(finalUrl.toString(), origin) ?? finalUrl.toString();
      if (pages.some((p) => p.url === key)) continue;
      const { links, assetUrls, ...rest } = data;
      pages.push({ url: key, ...rest });
      for (const a of assetUrls) wanted.add(a);
      for (const l of links) { const k = pageKey(l, origin); if (k && !seen.has(k) && !queue.includes(k)) queue.push(k); }
    }
    await Promise.all(pending.splice(0));
    if (privateHit) throw new Error('The site pointed the browser at a local or private network address, so Studio stopped. Nothing was saved.');
    if (!pages.length) throw new Error(`No page could be read from ${opts.url}${skipped.length ? `: ${skipped[0]}` : ''}`);

    // Files the CSS and page refer to that the browser never loaded (other font subsets, lazy images, icons).
    for (const [sheetUrl, css] of sheets) {
      for (const m of css.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g)) {
        if (/^(data|blob):/i.test(m[1]) || m[1].startsWith('#')) continue;
        try { const u = new URL(m[1], sheetUrl); if (/\.(woff2?|ttf|otf|png|jpe?g|gif|webp|avif|svg)(\?|$)/i.test(u.pathname)) wanted.add(u.toString()); } catch { /* skip */ }
      }
    }
    for (const p of pages) for (const s of p.styles) if (s.kind === 'inline') {
      for (const m of s.css.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g)) { try { const u = new URL(m[1], p.url); if (/^https?:/.test(u.protocol)) wanted.add(u.toString()); } catch { /* skip */ } }
    }
    const missing = [...wanted].filter((u) => !assets.has(u) && /^https?:/i.test(u)).slice(0, Math.max(0, LIMITS.assets - assets.size));
    if (missing.length) say(`Downloading ${missing.length} more file(s) the pages refer to`);
    for (const u of missing) {
      if (opts.isCancelled?.()) throw new Error('Stopped');
      const got = await page.evaluate(async (url: string) => {
        try {
          const r = await fetch(url, { credentials: 'omit' });
          if (!r.ok) return null;
          const buf = new Uint8Array(await r.arrayBuffer());
          if (buf.length > 15_000_000) return null;
          let bin = '';
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          return { type: r.headers.get('content-type') ?? '', b64: btoa(bin) };
        } catch { return null; }
      }, u).catch(() => null);
      if (!got) continue;
      const bytes = new Uint8Array(Buffer.from(got.b64, 'base64'));
      if (totalBytes + bytes.length > LIMITS.totalBytes) break;
      totalBytes += bytes.length;
      assets.set(u, { url: u, contentType: got.type, bytes });
    }
    await Promise.all(pending.splice(0));
    if (privateHit) throw new Error('The site pointed the browser at a local or private network address, so Studio stopped. Nothing was saved.');
    return { origin, pages, sheets: [...sheets].map(([url, css]) => ({ url, css })), assets: [...assets.values()], skipped, refused };
  } finally {
    await context?.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}
