// Rebuilding a live website as a new Astro project (D-032, "any site, rebuilt"). Pure: takes what
// the browser captured (pages, stylesheets, files) and returns the project's files. The capture
// itself (src/service/capture.ts) runs in Playwright's Chromium.
//
// The captured page body arrives as HTML with markers instead of raw values, so nothing has to be
// re-parsed here:
//   U+E000 / U+E001          a literal { or } in text or an attribute (Astro reads { } as code)
//   U+E002 url U+E003        a URL in an attribute, already absolute
//   U+E004 ... U+E005        a srcset value; each candidate is U+E002 url U+E003 plus its descriptor
//   U+E010 / U+E011          where the shared header / footer was (sent separately)
import { createHash } from 'node:crypto';
import { parseAstroSource, type AstNode } from './astro-source.ts';

export const ASTRO_VERSION = '7.4.13';
export const ASSET_DIR = 'site-assets';

export interface CapturedPage {
  url: string;
  title: string;
  lang: string | null;
  htmlClass: string | null;
  bodyClass: string | null;
  description: string | null;
  canonical: string | null;
  viewport: string | null;
  /** Other head metadata kept as-is: [attribute, value] pairs for each <meta>. */
  metas: [string, string][][];
  icons: { rel: string; href: string; sizes: string | null; type: string | null }[];
  jsonLd: string[];
  /** Stylesheets in document order. */
  styles: ({ kind: 'link'; url: string; media: string | null } | { kind: 'inline'; css: string; media: string | null })[];
  body: string;
  header: string | null;
  footer: string | null;
  removed: { scripts: number; handlers: number; attributes: number };
}
export interface CapturedSheet { url: string; css: string }
export interface CapturedAsset { url: string; contentType: string; bytes: Uint8Array }
export interface GeneratedFile { rel: string; content: string | Uint8Array; role: 'page' | 'layout' | 'component' | 'style' | 'asset' | 'config' }
export interface RebuildResult { files: GeneratedFile[]; pages: { url: string; route: string; file: string }[]; notes: string[] }

const sha8 = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex').slice(0, 8);

/** The Astro route and page file for a captured address. */
export function routeFor(url: string): { route: string; file: string } {
  const u = new URL(url);
  let p = u.pathname;
  try { p = decodeURIComponent(p); } catch { /* keep encoded */ }
  p = p.replace(/\/index\.(html?|php)$/i, '/').replace(/\.(html?|php|aspx?)$/i, '');
  const segs = p.split('/').filter(Boolean).map((s) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-.]+$/g, '') || 'page');
  if (!segs.length) return { route: '/', file: 'src/pages/index.astro' };
  return { route: `/${segs.join('/')}`, file: `src/pages/${segs.join('/')}.astro` };
}

const EXT_BY_TYPE: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico',
  'font/woff2': '.woff2', 'font/woff': '.woff', 'font/ttf': '.ttf', 'font/otf': '.otf', 'application/font-woff2': '.woff2', 'application/font-woff': '.woff', 'application/x-font-ttf': '.ttf',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'application/pdf': '.pdf',
};
const KNOWN_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|pdf)$/i;

/** Public path for a downloaded file: /site-assets/<hash>-<name>.<ext>. */
export function assetPath(url: string, contentType: string): string {
  const u = new URL(url);
  const last = u.pathname.split('/').filter(Boolean).pop() ?? 'file';
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* keep */ }
  let ext = KNOWN_EXT.exec(name)?.[0].toLowerCase() ?? EXT_BY_TYPE[contentType.split(';')[0].trim().toLowerCase()] ?? '';
  if (ext === '.jpeg') ext = '.jpg';
  const stem = name.replace(KNOWN_EXT, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'file';
  return `/${ASSET_DIR}/${sha8(url)}-${stem}${ext}`;
}

const decodeAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const encodeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');

/** Turns a JS value into an Astro expression attribute value: {"..."} with braces and < escaped. */
export function astroString(v: string): string {
  return `{${JSON.stringify(v).replace(/[{}<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}}`;
}

/** Rewrites url(...) in CSS: captured files to their local path, everything else to an absolute address. */
export function rewriteCssUrls(css: string, baseUrl: string, map: (abs: string) => string | null): string {
  return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gi, (all, a: string | undefined, b: string | undefined, c: string | undefined) => {
    const raw = (a ?? b ?? c ?? '').trim();
    if (!raw || /^(data|blob):/i.test(raw) || raw.startsWith('#')) return all;
    let abs: string;
    try { abs = new URL(raw, baseUrl).toString(); } catch { return all; }
    if (!/^https?:/i.test(abs)) return all;
    return `url("${(map(abs) ?? abs).replace(/"/g, '%22')}")`;
  });
}

/** Inlines @import rules whose stylesheet was captured (depth 4), and rewrites url(...). */
export function processCss(css: string, baseUrl: string, sheets: Map<string, string>, map: (abs: string) => string | null, depth = 0): string {
  const withImports = css.replace(/@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s;)'"]+))\s*\)?\s*([^;]*);/gi, (all, a: string | undefined, b: string | undefined, c: string | undefined, media: string) => {
    const raw = a ?? b ?? c ?? '';
    let abs: string;
    try { abs = new URL(raw, baseUrl).toString(); } catch { return all; }
    const inner = sheets.get(abs);
    if (inner === undefined || depth >= 4) return `@import url("${abs}")${media.trim() ? ' ' + media.trim() : ''};`;
    const body = processCss(inner, abs, sheets, map, depth + 1);
    const m = media.trim();
    return `/* from ${abs.replace(/\*\//g, '* /')} */\n${m && m !== 'all' ? `@media ${m} {\n${body}\n}` : body}\n`;
  });
  return rewriteCssUrls(withImports, baseUrl, map);
}

/** Replaces markers in captured HTML with Astro-safe text. */
export function resolveMarkers(html: string, map: (abs: string) => string | null): string {
  const one = (encoded: string) => {
    const abs = decodeAttr(encoded);
    return encodeAttr(map(abs) ?? abs);
  };
  return html
    .replace(/\uE004([^\uE005]*)\uE005/g, (_all, inner: string) => {
      const parts: string[] = [];
      for (const m of inner.matchAll(/\uE002([^\uE003]*)\uE003([^\uE002]*)/g)) {
        const local = map(decodeAttr(m[1]));
        if (local) parts.push(`${encodeAttr(local)}${m[2].replace(/[,\s]+$/, '').replace(/^\s*/, ' ').trimEnd()}`);
      }
      return parts.join(', ');
    })
    .replace(/\uE002([^\uE003]*)\uE003/g, (_all, u: string) => one(u))
    .replace(/\uE000/g, '&#123;')
    .replace(/\uE001/g, '&#125;')
    // Any other stray marker goes; the header and footer places (E010, E011) are filled in later.
    .replace(/[\uE000-\uE00F\uE012-\uE0FF]/g, '');
}

function indent(html: string, pad: string): string {
  return html.split('\n').map((l) => (l.trim() ? pad + l : l)).join('\n');
}

export interface RebuildInput {
  origin: string;
  pages: CapturedPage[];
  sheets: CapturedSheet[];
  assets: CapturedAsset[];
  date: string;
  siteName: string;
}

/** Builds the files of a new Astro project from a capture. */
export function buildAstroSite(input: RebuildInput): RebuildResult {
  const notes: string[] = [];
  const files: GeneratedFile[] = [];
  const sheetMap = new Map(input.sheets.map((s) => [s.url, s.css]));
  const assetByUrl = new Map<string, string>();
  const writtenAssets = new Set<string>();
  for (const a of input.assets) {
    const path = assetPath(a.url, a.contentType);
    assetByUrl.set(a.url, path);
    if (!writtenAssets.has(path)) { writtenAssets.add(path); files.push({ rel: `public${path}`, content: a.bytes, role: 'asset' }); }
  }

  // Routes for every captured page, unique.
  const usedFiles = new Set<string>();
  const pageRoutes = new Map<string, { route: string; file: string }>();
  for (const p of input.pages) {
    let r = routeFor(p.url);
    for (let i = 2; usedFiles.has(r.file); i++) {
      const base = routeFor(p.url);
      r = { route: `${base.route === '/' ? '/home' : base.route}-${i}`, file: base.file.replace(/\.astro$/, `-${i}.astro`) };
    }
    usedFiles.add(r.file);
    pageRoutes.set(p.url, r);
  }
  const map = (abs: string): string | null => {
    const asset = assetByUrl.get(abs);
    if (asset) return asset;
    let u: URL;
    try { u = new URL(abs); } catch { return null; }
    const hash = u.hash;
    u.hash = '';
    const page = pageRoutes.get(u.toString()) ?? pageRoutes.get(u.toString().replace(/\/$/, '')) ?? pageRoutes.get(u.toString() + '/');
    if (page) return page.route + hash;
    if (u.origin === input.origin && hash && pageRoutes.size) {
      // Same-site link to a page that was not rebuilt: keep it pointing at the live site.
      return null;
    }
    return null;
  };

  // Stylesheets: one file per distinct content, in each page's order.
  const cssIds = new Map<string, string>();
  const pageCss: string[][] = [];
  let missingSheets = 0;
  for (const p of input.pages) {
    const list: string[] = [];
    let inlineN = 0;
    for (const s of p.styles) {
      let css: string;
      let name: string;
      if (s.kind === 'link') {
        const text = sheetMap.get(s.url);
        if (text === undefined) { missingSheets++; continue; }
        css = processCss(text, s.url, sheetMap, map);
        name = (new URL(s.url).pathname.split('/').filter(Boolean).pop() ?? 'style').replace(/\.css$/i, '');
      } else {
        css = processCss(s.css, p.url, sheetMap, map);
        name = `inline-${++inlineN}`;
      }
      if (s.media && !/^\s*(all|screen)?\s*$/i.test(s.media)) css = `@media ${s.media} {\n${css}\n}`;
      if (!css.trim()) continue;
      const key = sha8(css);
      let rel = cssIds.get(key);
      if (!rel) {
        rel = `src/styles/site/${name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'style'}-${key}.css`;
        cssIds.set(key, rel);
        files.push({ rel, content: `/* Rebuilt on ${input.date} from ${s.kind === 'link' ? s.url : p.url}. */\n${css}\n`, role: 'style' });
      }
      if (!list.includes(rel)) list.push(rel);
    }
    pageCss.push(list);
  }
  if (missingSheets) notes.push(`${missingSheets} stylesheet link(s) could not be downloaded and were left out. Check the pages for missing styling.`);
  // CSS loaded on every page goes in the layout (the longest shared prefix keeps the order right).
  let shared: string[] = pageCss[0] ?? [];
  for (const l of pageCss) { let i = 0; while (i < shared.length && l[i] === shared[i]) i++; shared = shared.slice(0, i); }

  // Header and footer shared by every page become components.
  const resolvedHeaders = input.pages.map((p) => (p.header === null ? null : resolveMarkers(p.header, map)));
  const resolvedFooters = input.pages.map((p) => (p.footer === null ? null : resolveMarkers(p.footer, map)));
  const allSame = (xs: (string | null)[]) => xs.length > 1 && xs[0] !== null && xs.every((x) => x === xs[0]);
  const sharedHeader = allSame(resolvedHeaders) ? resolvedHeaders[0] : null;
  const sharedFooter = allSame(resolvedFooters) ? resolvedFooters[0] : null;
  if (sharedHeader) files.push({ rel: 'src/components/SiteHeader.astro', content: `---\n// Shared by every rebuilt page. Rebuilt on ${input.date} from ${input.origin}.\n---\n${sharedHeader}\n`, role: 'component' });
  if (sharedFooter) files.push({ rel: 'src/components/SiteFooter.astro', content: `---\n// Shared by every rebuilt page. Rebuilt on ${input.date} from ${input.origin}.\n---\n${sharedFooter}\n`, role: 'component' });

  // Icons from the first page that has them.
  const iconPage = input.pages.find((p) => p.icons.length);
  const iconLines = (iconPage?.icons ?? []).map((i) => {
    const local = assetByUrl.get(i.href);
    if (!local) return null;
    return `    <link rel="${encodeAttr(i.rel)}" href="${local}"${i.sizes ? ` sizes="${encodeAttr(i.sizes)}"` : ''}${i.type ? ` type="${encodeAttr(i.type)}"` : ''} />`;
  }).filter(Boolean);

  const layout = `---
// Layout for the rebuilt site. Rebuilt on ${input.date} from ${input.origin}.
${shared.map((c) => `import '${c.replace(/^src\//, '../')}';`).join('\n')}
interface Props { title: string; description?: string; canonical?: string; viewport?: string; lang?: string; htmlClass?: string; bodyClass?: string }
const { title, description, canonical, viewport = 'width=device-width, initial-scale=1', lang = 'en', htmlClass, bodyClass } = Astro.props;
---
<!doctype html>
<html lang={lang} class={htmlClass}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content={viewport} />
    <title>{title}</title>
    {description && <meta name="description" content={description} />}
    {canonical && <link rel="canonical" href={canonical} />}
${iconLines.join('\n')}
    <slot name="head" />
  </head>
  <body class={bodyClass}>
    <slot />
  </body>
</html>
`;
  files.push({ rel: 'src/layouts/Site.astro', content: layout, role: 'layout' });

  const pagesOut: RebuildResult['pages'] = [];
  let removedScripts = 0;
  let removedHandlers = 0;
  input.pages.forEach((p, i) => {
    const r = pageRoutes.get(p.url)!;
    const depth = r.file.split('/').length - 3; // src/pages/x.astro -> 0 extra folders
    const up = '../'.repeat(depth + 1);
    let body = resolveMarkers(p.body, map);
    body = body.replace('\uE010', sharedHeader ? '<SiteHeader />' : resolvedHeaders[i] ?? '');
    body = body.replace('\uE011', sharedFooter ? '<SiteFooter />' : resolvedFooters[i] ?? '');
    const own = pageCss[i].filter((c) => !shared.includes(c));
    const imports = [
      `import Site from '${up}layouts/Site.astro';`,
      ...(sharedHeader ? [`import SiteHeader from '${up}components/SiteHeader.astro';`] : []),
      ...(sharedFooter ? [`import SiteFooter from '${up}components/SiteFooter.astro';`] : []),
      ...own.map((c) => `import '${up}${c.replace(/^src\//, '')}';`),
    ];
    const props = [`title=${astroString(p.title || input.siteName)}`];
    if (p.description) props.push(`description=${astroString(p.description)}`);
    if (p.canonical) props.push(`canonical=${astroString(p.canonical)}`);
    if (p.viewport) props.push(`viewport=${astroString(p.viewport)}`);
    if (p.lang) props.push(`lang=${astroString(p.lang)}`);
    if (p.htmlClass) props.push(`htmlClass=${astroString(p.htmlClass)}`);
    if (p.bodyClass) props.push(`bodyClass=${astroString(p.bodyClass)}`);
    const head = [
      ...p.metas.map((attrs) => `<meta ${attrs.map(([k, v]) => `${k}="${encodeAttr(/^(og:image|twitter:image)/.test(attrs.find(([a]) => a === 'property' || a === 'name')?.[1] ?? '') && k === 'content' ? (assetByUrl.get(v) ?? v) : v)}"`).join(' ')} />`),
      ...p.jsonLd.map((j) => `<script type="application/ld+json" is:inline set:html=${astroString(j)}></script>`),
    ];
    const content = `---
// Rebuilt on ${input.date} from ${p.url}
${imports.join('\n')}
---
<Site ${props.join(' ')}>
${head.length ? `  <Fragment slot="head">\n${head.map((h) => `    ${h}`).join('\n')}\n  </Fragment>\n` : ''}${indent(body.trim(), '  ')}
</Site>
`;
    files.push({ rel: r.file, content, role: 'page' });
    pagesOut.push({ url: p.url, route: r.route, file: r.file });
    removedScripts += p.removed.scripts;
    removedHandlers += p.removed.handlers;
  });

  files.push({ rel: 'package.json', role: 'config', content: `${JSON.stringify({ name: input.siteName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'rebuilt-site', private: true, type: 'module', scripts: { dev: 'astro dev', build: 'astro build', preview: 'astro preview' }, dependencies: { astro: ASTRO_VERSION } }, null, 2)}\n` });
  files.push({ rel: 'astro.config.mjs', role: 'config', content: `// Rebuilt on ${input.date} from ${input.origin}.\nimport { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n` });
  files.push({ rel: 'README.md', role: 'config', content: `# ${input.siteName}\n\nRebuilt on ${input.date} by Website Studio from the public pages of ${input.origin}.\n\nPages: ${pagesOut.map((p) => `\`${p.route}\``).join(', ')}.\n\nWhat was not carried over: scripts (${removedScripts} removed), inline event handlers (${removedHandlers} removed), server code, forms' back ends and anything that loaded only after interaction. Interactive parts such as menus, sliders and forms need rebuilding.\n` });
  files.push({ rel: '.gitignore', role: 'config', content: 'node_modules/\ndist/\n.astro/\n' });

  if (removedScripts) notes.push(`${removedScripts} script(s) were removed. Menus, sliders, pop-ups and forms that depended on them will need rebuilding.`);
  if (removedHandlers) notes.push(`${removedHandlers} inline event handler(s) (onclick and similar) were removed.`);
  if (sharedHeader) notes.push('The header is the same on every page, so it is one component: src/components/SiteHeader.astro.');
  if (sharedFooter) notes.push('The footer is the same on every page, so it is one component: src/components/SiteFooter.astro.');
  return { files, pages: pagesOut, notes };
}

// ---------------------------------------------------------------------------------- code check (D-033)
// A rebuilt site may run without the owner being asked, because all of its code is Studio's own. This
// checks that the generated files really are only that, whatever the live pages contained: frontmatter
// is only comments and imports of the generated layout, components and stylesheets; the only template
// expressions are Studio's own (the layout's props, and JSON string literals made by astroString); no
// script except JSON-LD data; no components or directives from the page; and no file Studio does not
// write. Anything else is refused before the copy is written.
const LAYOUT_FRONTMATTER = new Set([
  'interface Props { title: string; description?: string; canonical?: string; viewport?: string; lang?: string; htmlClass?: string; bodyClass?: string }',
  "const { title, description, canonical, viewport = 'width=device-width, initial-scale=1', lang = 'en', htmlClass, bodyClass } = Astro.props;",
]);
const LAYOUT_EXPRESSIONS = ['{lang}', '{htmlClass}', '{viewport}', '{title}', '{description && <meta name="description" content={description} />}', '{canonical && <link rel="canonical" href={canonical} />}', '{bodyClass}'];
const FRONTMATTER_LINE = [
  /^$/,
  /^\/\/ [^\r\n\u2028\u2029]*$/,
  /^import '(?:\.\.\/){1,12}styles\/site\/[A-Za-z0-9_.-]+\.css';$/,
  /^import (?:Site from '(?:\.\.\/){1,12}layouts\/Site|SiteHeader from '(?:\.\.\/){1,12}components\/SiteHeader|SiteFooter from '(?:\.\.\/){1,12}components\/SiteFooter)\.astro';$/,
];
const JSON_LD = /<script type="application\/ld\+json" is:inline set:html=\{"(?:[^"\\{}<>\r\n]|\\.)*"\}><\/script>/g;
const STRING_PROP = /=\{"(?:[^"\\{}<>\r\n]|\\.)*"\}/g;
const ALLOWED_PATH = [
  /^src\/pages\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.astro$/, /^src\/layouts\/Site\.astro$/, /^src\/components\/Site(?:Header|Footer)\.astro$/,
  /^src\/styles\/site\/[A-Za-z0-9_.-]+\.css$/, /^public\/site-assets\/[A-Za-z0-9_.-]+$/,
  /^(?:package\.json|astro\.config\.mjs|README\.md|\.gitignore)$/,
];

/** Problems that would let a rebuilt site run anything but Studio's own code. Empty when it is safe to run. */
export function rebuiltCodeProblems(files: GeneratedFile[]): string[] {
  const problems: string[] = [];
  for (const f of files) {
    if (!ALLOWED_PATH.some((re) => re.test(f.rel))) { problems.push(`${f.rel}: not a file Studio writes for a rebuilt site`); continue; }
    if (typeof f.content !== 'string') { if (!f.rel.startsWith('public/site-assets/')) problems.push(`${f.rel}: unexpected binary file`); continue; }
    const text = f.content;
    if (f.rel === 'package.json') {
      let pkg: Record<string, unknown>;
      try { pkg = JSON.parse(text); } catch { problems.push('package.json: not JSON'); continue; }
      const keys = Object.keys(pkg).sort().join(',');
      const deps = pkg.dependencies as Record<string, unknown> | undefined;
      const scripts = pkg.scripts as Record<string, unknown> | undefined;
      if (keys !== 'dependencies,name,private,scripts,type' || !deps || Object.keys(deps).join(',') !== 'astro' || deps.astro !== ASTRO_VERSION
        || !scripts || JSON.stringify(scripts) !== JSON.stringify({ dev: 'astro dev', build: 'astro build', preview: 'astro preview' })) problems.push('package.json: not the one Studio writes');
      continue;
    }
    if (f.rel === 'astro.config.mjs') {
      if (!/^\/\/ Rebuilt on \d{4}-\d{2}-\d{2} from [^\r\n\u2028\u2029]*\nimport \{ defineConfig \} from 'astro\/config';\n\nexport default defineConfig\(\{\}\);\n$/.test(text)) problems.push('astro.config.mjs: not the one Studio writes');
      continue;
    }
    if (!f.rel.endsWith('.astro')) continue;
    const isLayout = f.rel === 'src/layouts/Site.astro';
    if (!text.startsWith('---\n')) { problems.push(`${f.rel}: no frontmatter`); continue; }
    const end = text.indexOf('\n---\n', 3);
    if (end < 0) { problems.push(`${f.rel}: frontmatter not closed`); continue; }
    const front = text.slice(4, end);
    if (/[\r\u2028\u2029]/.test(front)) problems.push(`${f.rel}: unexpected line break in the frontmatter`);
    for (const line of front.split('\n')) {
      if (!FRONTMATTER_LINE.some((re) => re.test(line)) && !(isLayout && LAYOUT_FRONTMATTER.has(line))) problems.push(`${f.rel}: code in the frontmatter: ${line.slice(0, 80)}`);
    }
    let template = text.slice(end + 5);
    if (isLayout) for (const e of LAYOUT_EXPRESSIONS) template = template.split(e).join('');
    template = template.replace(JSON_LD, '').replace(STRING_PROP, '=""');
    // Braces anywhere, even in quoted attribute values, are refused: Studio's capture encodes them all.
    if (/[{}]/.test(template)) problems.push(`${f.rel}: an expression from the page`);
    if (/<script\b/i.test(template)) problems.push(`${f.rel}: a script`);
    // Components and directives are looked for outside quoted attribute values (CSS such as "transition:all" is fine there).
    const bare = template.replace(/="[^"]*"/g, '=""').replace(/='[^']*'/g, "=''");
    const components = [...bare.matchAll(/<\/?([A-Z][\w.:-]*)/g)].map((m) => m[1]).filter((n) => !['Site', 'SiteHeader', 'SiteFooter', 'Fragment'].includes(n));
    if (components.length) problems.push(`${f.rel}: component(s) from the page: ${[...new Set(components)].slice(0, 5).join(', ')}`);
    const directive = /\s(?:set|define|is|client|server|transition):[\w-]*/i.exec(bare);
    if (directive) problems.push(`${f.rel}: Astro directive from the page: ${directive[0].trim()}`);
    // The same rules again, on the tree Astro's own parser builds, so text the patterns above misread is still caught.
    problems.push(...astroTreeProblems(f.rel, text, isLayout));
  }
  return problems;
}

const SITE_PROPS = new Set(['title', 'description', 'canonical', 'viewport', 'lang', 'htmlClass', 'bodyClass']);
const OWN_COMPONENTS = new Set(['Site', 'SiteHeader', 'SiteFooter', 'Fragment']);
const CSS_IMPORT = /^(?:\.\.\/){1,12}styles\/site\/[A-Za-z0-9_.-]+\.css$/;
const COMPONENT_IMPORT = /^(?:\.\.\/){1,12}(?:layouts\/(Site)|components\/(SiteHeader|SiteFooter))\.astro$/;
const LAYOUT_EXPRESSION_SET = new Set(LAYOUT_EXPRESSIONS);

/**
 * Checks a generated .astro file with Astro's own parser (the one Astro builds with). Deny by default:
 * the frontmatter may only import the generated layout, components and stylesheets; the template may only
 * hold plain elements, text, HTML comments, Studio's own components, JSON string literals as Site props
 * or JSON-LD data, and (in the layout only) the layout's fixed expressions.
 */
export function astroTreeProblems(rel: string, text: string, isLayout: boolean): string[] {
  const out: string[] = [];
  let ast: AstNode;
  try { ast = parseAstroSource(text).ast; } catch { return [`${rel}: Astro's parser could not read it`]; }
  const src = (n: AstNode) => text.slice(n.start, n.end);
  const isString = (n: unknown): boolean => !!n && (n as AstNode).type === 'Literal' && typeof (n as { value?: unknown }).value === 'string';
  const bad = (what: string) => { if (out.length < 20) out.push(`${rel}: ${what} (Astro's parser)`); };

  const front = ast.frontmatter as AstNode | null | undefined;
  const program = front ? front.program as AstNode | undefined : undefined;
  for (const s of (program?.body as AstNode[] | undefined) ?? []) {
    if (s.type === 'ImportDeclaration') {
      const from = (s.source as { value?: unknown } | undefined)?.value;
      const specs = (s.specifiers as AstNode[] | undefined) ?? [];
      const plain = s.importKind === 'value' && !s.phase && !((s.attributes as unknown[] | undefined)?.length);
      const m = typeof from === 'string' ? COMPONENT_IMPORT.exec(from) : null;
      const local = specs[0] && (specs[0].local as { name?: unknown } | undefined)?.name;
      if (plain && typeof from === 'string' && specs.length === 0 && CSS_IMPORT.test(from)) continue;
      if (plain && m && specs.length === 1 && specs[0].type === 'ImportDefaultSpecifier' && local === (m[1] ?? m[2])) continue;
    } else if (isLayout && LAYOUT_FRONTMATTER.has(src(s))) continue;
    bad(`code in the frontmatter: ${src(s).slice(0, 80)}`);
  }

  const elementName = (open: AstNode): string | null => {
    const n = open.name as AstNode | undefined;
    return n && n.type === 'JSXIdentifier' && typeof n.name === 'string' ? n.name : null;
  };
  const isJsonLd = (open: AstNode, kids: AstNode[]): boolean => {
    const attrs = (open.attributes as AstNode[] | undefined) ?? [];
    if (attrs.length !== 3 || attrs.some((a) => a.type !== 'JSXAttribute')) return false;
    const [t, inline, html] = attrs.map((a) => ({ name: (a.name as AstNode).type === 'JSXIdentifier' ? (a.name as { name?: unknown }).name : null, value: a.value as AstNode | null }));
    return t.name === 'type' && isString(t.value) && (t.value as { value?: unknown }).value === 'application/ld+json'
      && inline.name === 'is:inline' && inline.value === null
      && html.name === 'set:html' && html.value?.type === 'JSXExpressionContainer' && isString(html.value.expression)
      && kids.every((k) => k.type === 'JSXText' && (k as { value?: unknown }).value === '');
  };

  const walk = (n: AstNode) => {
    switch (n.type) {
      case 'JSXText': case 'AstroComment': case 'AstroDoctype': return;
      case 'JSXExpressionContainer':
        if (isLayout && LAYOUT_EXPRESSION_SET.has(src(n))) return;
        bad(`an expression from the page: ${src(n).slice(0, 60)}`);
        return;
      case 'JSXElement': {
        const open = n.openingElement as AstNode;
        const name = elementName(open);
        const kids = (n.children as AstNode[] | undefined) ?? [];
        if (name === null) { bad(`an element Studio does not write: ${src(open).slice(0, 60)}`); return; }
        if (/^[A-Z]/.test(name) && !OWN_COMPONENTS.has(name)) bad(`component from the page: ${name}`);
        if (name.toLowerCase() === 'script') {
          if (!isJsonLd(open, kids)) bad('a script');
          return;
        }
        for (const a of (open.attributes as AstNode[] | undefined) ?? []) {
          if (a.type !== 'JSXAttribute' || (a.name as AstNode).type !== 'JSXIdentifier') { bad(`an attribute Studio does not write: ${src(a).slice(0, 60)}`); continue; }
          const attr = String((a.name as { name?: unknown }).name);
          const v = a.value as AstNode | null;
          if (attr.includes(':')) bad(`Astro directive from the page: ${attr}`);
          if (!v || v.type === 'Literal') { if (v && !isString(v)) bad(`an attribute Studio does not write: ${src(a).slice(0, 60)}`); continue; }
          if (v.type === 'JSXExpressionContainer') {
            const e = v.expression as AstNode | undefined;
            if (name === 'Site' && SITE_PROPS.has(attr) && isString(e)) continue;
            if (isLayout && e?.type === 'Identifier' && SITE_PROPS.has(String((e as { name?: unknown }).name))) continue;
          }
          bad(`an expression from the page: ${src(a).slice(0, 60)}`);
        }
        for (const k of kids) walk(k);
        return;
      }
      default:
        bad(`something Studio does not write: ${n.type}`);
    }
  };
  for (const n of (ast.body as AstNode[] | undefined) ?? []) walk(n);
  return out;
}
