// Studio pieces (Stage 3a, D-036): first-party library pieces made of plain HTML, scoped CSS and declared
// parameters. Every parameter is a CSS custom property that the CSS actually uses, so every workshop
// control changes something real. Pieces are previewed in an iframe with sandbox="" and a CSP that
// allows inline styles only: no script can run and nothing can be fetched.
//
// Plain functions with no Node or browser APIs: the service checks pieces with them and the interface
// builds previews with them.

import { shaderScript, uniformName, type ShaderUniform } from './shader-runtime.ts';

export class PieceRefused extends Error {}

export const PARAM_TYPES = ['length', 'colour', 'number', 'time', 'easing', 'select', 'shadow'] as const;
export type ParamType = (typeof PARAM_TYPES)[number];
/** Control groups, in the order the workshop shows them (PRODUCT-PLAN section 3). */
export const PARAM_GROUPS = [
  { id: 'radius', label: 'Corners' }, { id: 'spacing', label: 'Spacing' }, { id: 'size', label: 'Size' },
  { id: 'colour', label: 'Colours' }, { id: 'border', label: 'Border' }, { id: 'shadow', label: 'Shadow' },
  { id: 'typography', label: 'Text' }, { id: 'opacity', label: 'Opacity' }, { id: 'states', label: 'Hover and press' },
  { id: 'motion', label: 'Motion' }, { id: 'animation', label: 'Animation' },
  { id: 'shader', label: 'Shader' },
] as const;
export type ParamGroup = (typeof PARAM_GROUPS)[number]['id'];
export const LENGTH_UNITS = ['px', 'rem', 'em', '%', 'vw', 'vh'] as const;
export const EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'] as const;

export interface Param {
  /** The CSS custom property, like --radius. */
  name: string;
  label: string;
  type: ParamType;
  group: ParamGroup;
  default: string;
  /** For length, number and time: the slider's range, in the value's unit (time: milliseconds). */
  min?: number;
  max?: number;
  step?: number;
  /** For select. */
  options?: string[];
}
/**
 * Stage 3c (D-039): a shader piece also has a GLSL fragment shader body. Studio's fixed WebGL2 runner
 * (shader-runtime.ts) is the only JavaScript; the piece supplies no script of its own.
 */
export interface PieceShader { fragment: string }
export interface StudioPieceContent { kind: 'piece'; html: string; css: string; params: Param[]; shader?: PieceShader }

export const PIECE_LIMITS = { html: 20_000, css: 30_000, params: 40, label: 60, options: 20, option: 60, shader: 8000 };

/** The page's Content Security Policy: inline styles only. No scripts, connections, frames, fonts or remote images. */
export const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

const NUM = '-?(?:\\d+\\.?\\d*|\\.\\d+)';
const LENGTH_RE = new RegExp(`^(${NUM})(px|rem|em|%|vw|vh)$`);
const TIME_RE = new RegExp(`^(${NUM})(ms|s)$`);
const NUMBER_RE = new RegExp(`^${NUM}$`);
const COLOUR_RE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(\s*[0-9.,%\s/+-]*(deg|turn|rad)?[0-9.,%\s/+-]*\)|[a-z]{3,30})$/i;
const BEZIER_RE = new RegExp(`^cubic-bezier\\(\\s*(${NUM})\\s*,\\s*(${NUM})\\s*,\\s*(${NUM})\\s*,\\s*(${NUM})\\s*\\)$`);
/** One shadow: 2 to 4 lengths (0 allowed without a unit), then a colour; optional "inset". */
const SHADOW_PART = `(?:inset\\s+)?(?:(?:${NUM}(?:px|rem|em)|0)\\s+){2,4}(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch)\\([0-9.,%\\s/+-]*\\)|[a-z]{3,30})`;
const SHADOW_RE = new RegExp(`^(?:none|${SHADOW_PART}(?:\\s*,\\s*${SHADOW_PART}){0,2})$`, 'i');

const inRange = (n: number, p: Param) => (p.min === undefined || n >= p.min) && (p.max === undefined || n <= p.max);

/** Checks one value for a declared parameter and returns it, normalised (trimmed). */
export function checkParamValue(p: Param, raw: unknown): string {
  if (typeof raw !== 'string') throw new PieceRefused(`${p.label}: the value must be text`);
  const v = raw.trim();
  if (!v || v.length > 200) throw new PieceRefused(`${p.label}: the value is missing or too long`);
  if (/[;{}<>\\]|\/\*|url\s*\(|var\s*\(|expression\s*\(/i.test(v)) throw new PieceRefused(`${p.label}: "${v.slice(0, 40)}" is not a plain value`);
  switch (p.type) {
    case 'length': {
      const m = LENGTH_RE.exec(v);
      if (!m) throw new PieceRefused(`${p.label}: use a length like 12px or 1.5rem`);
      if (!inRange(Number(m[1]), p)) throw new PieceRefused(`${p.label}: ${v} is outside ${p.min} to ${p.max}`);
      return v;
    }
    case 'time': {
      const m = TIME_RE.exec(v);
      if (!m) throw new PieceRefused(`${p.label}: use a time like 200ms or 0.3s`);
      const ms = Number(m[1]) * (m[2] === 's' ? 1000 : 1);
      if (ms < 0 || !inRange(ms, p)) throw new PieceRefused(`${p.label}: ${v} is outside ${p.min ?? 0} to ${p.max} ms`);
      return v;
    }
    case 'number': {
      if (!NUMBER_RE.test(v) || !inRange(Number(v), p)) throw new PieceRefused(`${p.label}: use a number from ${p.min} to ${p.max}`);
      return v;
    }
    case 'colour':
      if (!COLOUR_RE.test(v)) throw new PieceRefused(`${p.label}: use a colour like #1a2b3c or rgb(26 43 60)`);
      return v;
    case 'easing': {
      if ((EASINGS as readonly string[]).includes(v)) return v;
      const m = BEZIER_RE.exec(v);
      if (!m || [m[1], m[3]].some((x) => Number(x) < 0 || Number(x) > 1)) throw new PieceRefused(`${p.label}: use ${EASINGS.join(', ')} or cubic-bezier(x1, y1, x2, y2) with x between 0 and 1`);
      return v;
    }
    case 'select':
      if (!p.options?.includes(v)) throw new PieceRefused(`${p.label}: choose one of ${(p.options ?? []).join(', ')}`);
      return v;
    case 'shadow':
      if (!SHADOW_RE.test(v)) throw new PieceRefused(`${p.label}: use none, or a shadow like 0 4px 12px rgb(0 0 0 / 0.2)`);
      return v;
  }
}

function checkParam(raw: unknown, css: string, shader: string | null): Param {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name : '';
  if (!/^--[a-z][a-z0-9-]{0,39}$/.test(name)) throw new PieceRefused(`"${String(r.name).slice(0, 40)}" is not a parameter name (like --radius)`);
  const label = typeof r.label === 'string' ? r.label.trim() : '';
  if (!label || label.length > PIECE_LIMITS.label || /[<>]/.test(label)) throw new PieceRefused(`${name}: the label is missing, too long or has < >`);
  if (typeof r.type !== 'string' || !(PARAM_TYPES as readonly string[]).includes(r.type)) throw new PieceRefused(`${name}: type must be one of ${PARAM_TYPES.join(', ')}`);
  if (typeof r.group !== 'string' || !PARAM_GROUPS.some((g) => g.id === r.group)) throw new PieceRefused(`${name}: group must be one of ${PARAM_GROUPS.map((g) => g.id).join(', ')}`);
  const p: Param = { name, label, type: r.type as ParamType, group: r.group as ParamGroup, default: '' };
  for (const k of ['min', 'max', 'step'] as const) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) throw new PieceRefused(`${name}: ${k} must be a number`);
    p[k] = r[k] as number;
  }
  if (p.type === 'length' || p.type === 'number' || p.type === 'time') {
    if (p.min === undefined || p.max === undefined || p.min >= p.max) throw new PieceRefused(`${name}: a ${p.type} needs min and max, with min below max`);
  }
  if (p.type === 'select') {
    const o = r.options;
    if (!Array.isArray(o) || o.length < 2 || o.length > PIECE_LIMITS.options || o.some((x) => typeof x !== 'string' || !/^[a-z0-9 .%-]{1,60}$/i.test(x))) throw new PieceRefused(`${name}: a select needs 2 to ${PIECE_LIMITS.options} plain options`);
    p.options = o as string[];
  }
  p.default = checkParamValue(p, r.default);
  // No decorative controls: the CSS must use the parameter, or the shader must read it as a uniform.
  const uniform = `u_${name.slice(2).replace(/-/g, '_')}`;
  const inShader = !!shader && new RegExp(`\\b${uniform}\\b`).test(shader);
  if (inShader && !['number', 'colour', 'length', 'time'].includes(p.type)) throw new PieceRefused(`${name}: a shader can read numbers, colours, lengths and times, not ${p.type}`);
  if (!inShader && !new RegExp(`var\\(\\s*${name}\\s*[,)]`).test(css)) throw new PieceRefused(`${name} is declared but the CSS never uses var(${name})${shader ? ` and the shader never reads ${uniform}` : ''}, so its control would change nothing`);
  return p;
}

/** Markup a piece may hold: static HTML only. Containment comes from the sandbox and CSP; these checks keep pieces insertable and honest. */
export function checkPieceHtml(html: unknown): string {
  if (typeof html !== 'string' || !html.trim()) throw new PieceRefused('The markup is missing');
  if (html.length > PIECE_LIMITS.html) throw new PieceRefused(`The markup is too long (at most ${PIECE_LIMITS.html} characters)`);
  const bad: [RegExp, string][] = [
    [/<\s*(script|iframe|frame|object|embed|link|meta|base|style|template|svg\s[^>]*xlink|math)\b/i, 'a tag Studio pieces cannot hold (script, frame, object, link, meta, base, style or template)'],
    [/\son[a-z]+\s*=/i, 'an event handler attribute (on...)'],
    [/\sstyle\s*=/i, 'an inline style="" (pieces use classes and the scoped CSS)'],
    [/\s(srcdoc|formaction|action|ping|background|xmlns:xlink)\s*=/i, 'an attribute that loads or sends something'],
    [/javascript:|vbscript:|data:text/i, 'a script URL'],
    [/\s(?:src|href|poster)\s*=\s*(?:"(?!#|data:image\/(?:png|gif|webp|jpeg);base64,)|'(?!#|data:image\/(?:png|gif|webp|jpeg);base64,)|(?!["'#]|data:image\/(?:png|gif|webp|jpeg);base64,))/i, 'a link or source that is not "#..." or an inline image'],
  ];
  for (const [re, why] of bad) if (re.test(html)) throw new PieceRefused(`The markup has ${why}`);
  return html;
}

/** Scoped CSS a piece may hold: no imports, external URLs, escapes or anything that ends the style block. */
export function checkPieceCss(css: unknown): string {
  if (typeof css !== 'string' || !css.trim()) throw new PieceRefused('The CSS is missing');
  if (css.length > PIECE_LIMITS.css) throw new PieceRefused(`The CSS is too long (at most ${PIECE_LIMITS.css} characters)`);
  if (/@import|@font-face|@namespace|expression\s*\(|javascript:|behavior\s*:|-moz-binding|<\/?\s*style|\\/i.test(css)) throw new PieceRefused('The CSS has something Studio pieces cannot hold (@import, @font-face, expressions, escapes or a style tag)');
  if (/url\s*\(\s*(?!["']?data:image\/(png|gif|webp|jpeg);base64,)/i.test(css)) throw new PieceRefused('The CSS loads something from outside (only inline data: images are allowed)');
  return css;
}

/** Checks a whole Studio piece. */
export function checkStudioPiece(raw: unknown): StudioPieceContent {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const html = checkPieceHtml(c.html);
  const css = checkPieceCss(c.css);
  if (!Array.isArray(c.params)) throw new PieceRefused('params must be a list');
  if (c.params.length > PIECE_LIMITS.params) throw new PieceRefused(`At most ${PIECE_LIMITS.params} parameters`);
  const shader = c.shader === undefined ? undefined : checkPieceShader(c.shader, html);
  const params = c.params.map((p) => checkParam(p, css, shader?.fragment ?? null));
  const names = new Set<string>();
  for (const p of params) { if (names.has(p.name)) throw new PieceRefused(`${p.name} is declared twice`); names.add(p.name); }
  return shader ? { kind: 'piece', html, css, params, shader } : { kind: 'piece', html, css, params };
}

/**
 * A shader piece's fragment shader body (GLSL ES 3.00, after Studio's own header: u_time, u_resolution,
 * the declared uniforms and fragColor). It is data for Studio's runner, never script: no preprocessor
 * lines, and the markup must hold a <canvas> to draw into.
 */
export function checkPieceShader(raw: unknown, html: string): PieceShader {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const f = r.fragment;
  if (typeof f !== 'string' || !f.trim()) throw new PieceRefused('The shader is missing');
  if (f.length > PIECE_LIMITS.shader) throw new PieceRefused(`The shader is too long (at most ${PIECE_LIMITS.shader} characters)`);
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(f)) throw new PieceRefused('The shader may only hold plain ASCII text');
  if (/^\s*#/m.test(f)) throw new PieceRefused('The shader may not hold # lines (Studio writes the version and precision itself)');
  if (!/\bvoid\s+main\s*\(\s*\)/.test(f)) throw new PieceRefused('The shader needs a void main()');
  if (!/<canvas\b/i.test(html)) throw new PieceRefused('A shader piece needs a <canvas> in its markup to draw into');
  return { fragment: f };
}

/** Checks a full set of values against the declared parameters; missing ones take the default. */
export function resolveValues(piece: Pick<StudioPieceContent, 'params'>, values: Record<string, unknown> = {}): Record<string, string> {
  for (const k of Object.keys(values)) if (!piece.params.some((p) => p.name === k)) throw new PieceRefused(`${k} is not one of this piece's parameters`);
  return Object.fromEntries(piece.params.map((p) => [p.name, values[p.name] === undefined ? p.default : checkParamValue(p, values[p.name])]));
}

/**
 * The markup as shown in a preview: links lose their href (and stay keyboard-focusable), so clicking one
 * cannot navigate the preview. A srcdoc page resolves "#book" against Studio's own address, and Studio's
 * CSP (base-uri 'none', inherited by srcdoc) rules out a <base> tag, so without this a click would replace
 * the preview with an error page. Forms are already stopped by the sandbox. The saved piece keeps its links.
 */
export function previewMarkup(html: string): string {
  return html.replace(/(<a\b[^>]*?)\s+href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1 tabindex="0"');
}

/**
 * The preview page: CSP first, the piece's CSS, the parameter values on :root, and the markup.
 * Shown in an iframe with sandbox="" (no scripts, no same-origin access). Values are checked again here.
 */
export function previewDocument(piece: StudioPieceContent, values: Record<string, unknown> = {}, opts: { background?: string } = {}): string {
  const resolved = resolveValues(piece, values);
  const vars = Object.entries(resolved).map(([k, v]) => `${k}: ${v};`).join(' ');
  const bg = opts.background && COLOUR_RE.test(opts.background) ? opts.background : '#f6f7f9';
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>html,body{margin:0}a{cursor:pointer}body{min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:${bg};font-family:system-ui,sans-serif}</style>`,
    `<style>${piece.css}</style>`,
    `<style>:root { ${vars} }</style>`,
    `</head><body>${previewMarkup(piece.html)}</body></html>`,
  ].join('\n');
}

/**
 * Stage 3b, "use its look" (D-037): the styles of the piece's outer element, with the values filled
 * in, limited to what Studio's inspector edits on an existing element. They become ordinary pending
 * edits on the selected element (token first, then the scoped style block), reviewed and approved as
 * usual. Shadow and opacity on the element itself are included. Hover, press, transition and
 * movement are listed and not written here: they belong with the piece's reduced-motion rule, so
 * they go on the page only by inserting the piece.
 */
export const LOOK_PROPERTIES = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'padding', 'border-radius', 'box-shadow', 'opacity'] as const;

export function pieceLook(piece: Pick<StudioPieceContent, 'html' | 'css' | 'params'>, values: Record<string, unknown> = {}): { styles: Record<string, string>; notApplied: string[] } {
  const resolved = resolveValues(piece, values);
  const root = /^\s*<[a-z][a-z0-9-]*\b[^>]*?\bclass\s*=\s*"([^"]*)"/i.exec(piece.html)?.[1].trim().split(/\s+/)[0];
  const styles: Record<string, string> = {};
  const notApplied = new Set<string>();
  if (!root) return { styles, notApplied: ['the piece has no outer class'] };
  // Top-level rules only; @media and other at-rule blocks are left out.
  const css = piece.css;
  let depth = 0;
  let start = 0;
  let selector = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') {
      if (depth === 0) { selector = css.slice(start, i).trim(); start = i + 1; }
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) {
        const body = css.slice(start, i);
        start = i + 1;
        if (selector.startsWith('@')) continue;
        const sels = selector.split(',').map((s) => s.trim());
        if (!sels.includes(`.${root}`)) {
          if (sels.some((s) => s.startsWith(`.${root}:`))) notApplied.add('hover and press effects');
          else if (sels.some((s) => s.startsWith(`.${root}`))) notApplied.add('styles of the inner parts');
          continue;
        }
        for (const decl of body.split(';')) {
          const m = /^\s*([a-z-]+)\s*:\s*([^]*?)\s*$/.exec(decl);
          if (!m) continue;
          let [, prop, value] = m;
          let unknown = false;
          value = value.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g, (_, n: string) => { if (resolved[n] === undefined) unknown = true; return resolved[n] ?? ''; });
          if (unknown || /var\(/.test(value)) { notApplied.add(prop); continue; }
          if (prop === 'background' && COLOUR_RE.test(value) && !/^(none|inherit|initial|unset|revert)$/i.test(value)) prop = 'background-color';
          if ((LOOK_PROPERTIES as readonly string[]).includes(prop)) styles[prop] = value;
          else notApplied.add(prop);
        }
      }
    }
  }
  return { styles, notApplied: [...notApplied] };
}


/** The piece's outer class: the first class of its first element (where values and the shader runner attach). */
export function pieceRootClass(html: string): string | null {
  return /^\s*<[a-z][a-z0-9-]*\b[^>]*?\bclass\s*=\s*"([^"]*)"/i.exec(html)?.[1].trim().split(/\s+/)[0] || null;
}

/** The uniforms a shader piece's runner sets, from the parameters its shader reads. */
export function shaderUniforms(piece: Pick<StudioPieceContent, 'params' | 'shader'>): ShaderUniform[] {
  if (!piece.shader) return [];
  return piece.params
    .filter((p) => new RegExp(`\\b${uniformName(p.name)}\\b`).test(piece.shader!.fragment))
    .map((p) => ({ param: p.name, uniform: uniformName(p.name), kind: p.type === 'colour' ? 'colour' : p.type === 'time' ? 'seconds' : 'float' }));
}

/**
 * Stage 3c (D-039): the CSP for a preview that runs Studio's shader runner. Only the script carrying this
 * page's nonce runs; nothing can be fetched or connected to; the page is sandboxed to an opaque origin
 * by the CSP itself as well as by the iframe.
 */
export const scriptPreviewCsp = (nonce: string) => `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts`;

/**
 * The preview page for a shader piece: the same page as previewDocument, plus Studio's fixed runner with
 * a nonce. Served by Studio's own preview route (a srcdoc frame would inherit Studio's CSP, which blocks
 * inline scripts), shown in an iframe with sandbox="allow-scripts" and no same-origin access.
 */
export function scriptPreviewDocument(piece: StudioPieceContent, values: Record<string, unknown>, nonce: string): string {
  if (!piece.shader) throw new PieceRefused('This piece has no shader');
  if (!/^[A-Za-z0-9]{16,64}$/.test(nonce)) throw new PieceRefused('Bad nonce');
  const root = pieceRootClass(piece.html);
  if (!root) throw new PieceRefused('The piece has no outer class');
  const page = previewDocument(piece, values).replace(`<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">\n`, '');
  const script = `<script nonce="${nonce}">${shaderScript(root, piece.shader.fragment, shaderUniforms(piece), { previewHook: true })}</script>`;
  return page.replace('</body></html>', `${script}</body></html>`);
}
