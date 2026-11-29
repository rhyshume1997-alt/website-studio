// Reads .astro source with Astro's own parser (@astrojs/compiler-rs) and builds an index of
// elements with exact character offsets. The same code runs in two places:
//   1. the dev-only Vite plugin, which adds data-ws-id attributes before Astro compiles, and
//   2. the Studio service, which turns an ID from the browser back into a source range.
// The service never trusts the browser: it re-reads the file and re-derives everything here.
import { parse } from '@astrojs/compiler-rs';
import MagicString from 'magic-string';
import { createHash } from 'node:crypto';

export const ID_ATTR = 'data-ws-id';
export const ISLAND_MARKER_PREFIX = 'ws-island:';

/** Elements we never tag: their content is not markup, or Astro treats them specially. */
const NEVER_TAG = new Set(['style', 'script', 'slot', 'template', 'Fragment']);

export interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface AttrInfo {
  name: string;
  start: number;
  end: number;
  /** 'string' = quoted literal, 'expression' = {...}, 'boolean' = bare name, 'spread' = {...x} */
  kind: 'string' | 'expression' | 'boolean' | 'spread';
  /** For strings: the text between the quotes. For expressions: the source inside the braces. */
  value: string | null;
  valueStart: number | null;
  valueEnd: number | null;
  quote: string | null;
}

export type Context = 'static' | 'repeated' | 'conditional' | 'expression';

export type TextStatus =
  | { kind: 'static'; start: number; end: number; raw: string; text: string }
  | { kind: 'expression'; expression: string; dataSource: string | null }
  | { kind: 'mixed' }
  | { kind: 'none' };

export interface ElementInfo {
  offset: number;
  tag: string;
  isComponent: boolean;
  isIsland: boolean;
  line: number;
  column: number;
  openStart: number;
  openEnd: number;
  end: number;
  attrs: AttrInfo[];
  classes: string[];
  idAttr: string | null;
  context: Context;
  /** Offsets of ancestor elements in this file, nearest first. */
  ancestors: number[];
  text: TextStatus;
  taggable: boolean;
}

export interface StyleBlock {
  index: number;
  /** Offsets of the CSS text inside <style>...</style>. */
  contentStart: number;
  contentEnd: number;
  isGlobal: boolean;
  lang: string | null;
}

export interface AstroIndex {
  source: string;
  hash8: string;
  elements: ElementInfo[];
  byOffset: Map<number, ElementInfo>;
  styles: StyleBlock[];
  /** default/named import name -> module specifier, from the frontmatter */
  imports: Map<string, string>;
  cssImports: string[];
  diagnostics: unknown[];
}

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function makeId(relPath: string, offset: number, hash8: string): string {
  return `${relPath}:${offset}:${hash8}`;
}

export interface ParsedId { relPath: string; offset: number; hash8: string }

/**
 * Characters allowed in a project-relative path inside an element ID: letters and digits in any
 * script (e.g. "café"), space and a few safe punctuation marks. Excludes quotes, < > & and ":" so
 * an ID can never break the HTML attribute it sits in, or the ID format.
 */
const ID_PATH = /^[\p{L}\p{N}_\-./@ ()+,~]+$/u;
export function isIdSafePath(rel: string): boolean {
  return rel.length <= 400 && ID_PATH.test(rel) && rel.endsWith('.astro');
}

/** Parses an element ID. Returns null for anything malformed. Path safety is checked separately. */
export function parseId(id: unknown): ParsedId | null {
  if (typeof id !== 'string' || id.length > 600) return null;
  const m = /^(.+\.astro):(\d{1,9}):([0-9a-f]{8})$/u.exec(id);
  if (!m || !isIdSafePath(m[1])) return null;
  return { relPath: m[1], offset: Number(m[2]), hash8: m[3] };
}

function lineCol(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let last = -1;
  for (let i = source.indexOf('\n'); i !== -1 && i < offset; i = source.indexOf('\n', i + 1)) {
    line++;
    last = i;
  }
  return { line, column: offset - last };
}

export function lineOf(source: string, offset: number): number {
  return lineCol(source, offset).line;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITY[body.toLowerCase()] ?? all;
  });
}

/** Escapes plain text for an Astro template text position. Braces would start an expression. */
export function escapeAstroText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{/g, '&#123;')
    .replace(/\}/g, '&#125;');
}

function isNode(v: unknown): v is AstNode {
  return !!v && typeof v === 'object' && typeof (v as AstNode).type === 'string' && typeof (v as AstNode).start === 'number';
}

function childrenOf(node: AstNode): AstNode[] {
  const out: AstNode[] = [];
  for (const key of Object.keys(node)) {
    if (key === 'start' || key === 'end' || key === 'type') continue;
    const v = node[key];
    if (Array.isArray(v)) for (const x of v) { if (isNode(x)) out.push(x); }
    else if (isNode(v)) out.push(v);
  }
  return out.sort((a, b) => a.start - b.start);
}

export class AstroParseError extends Error {}

export function parseAstroSource(source: string): { ast: AstNode; diagnostics: unknown[] } {
  const result = parse(source);
  const ast = result.ast as unknown as AstNode;
  const errors = (result.diagnostics ?? []).filter((d) => (d as { severity?: string }).severity === 'error');
  if (!isNode(ast) || errors.length) {
    throw new AstroParseError(`Astro parser reported ${errors.length} error(s): ${JSON.stringify(errors).slice(0, 400)}`);
  }
  return { ast, diagnostics: result.diagnostics ?? [] };
}

export function indexAstro(source: string): AstroIndex {
  const { ast, diagnostics } = parseAstroSource(source);
  const elements: ElementInfo[] = [];
  const styles: StyleBlock[] = [];
  const imports = new Map<string, string>();
  const cssImports: string[] = [];

  // Frontmatter imports (used to explain where expression text comes from).
  const visitFrontmatter = (n: AstNode) => {
    if (n.type === 'ImportDeclaration') {
      const src = (n.source as AstNode & { value?: string })?.value;
      if (typeof src === 'string') {
        const specs = (n.specifiers as AstNode[]) ?? [];
        if (specs.length === 0 && /\.css$/.test(src)) cssImports.push(src);
        for (const s of specs) {
          const local = (s.local as AstNode & { name?: string })?.name;
          if (local) imports.set(local, src);
        }
      }
    }
    for (const c of childrenOf(n)) visitFrontmatter(c);
  };

  const walk = (node: AstNode, ctx: Context, ancestors: number[], exprStack: AstNode[]) => {
    if (node.type === 'AstroFrontmatter') { visitFrontmatter(node); return; }
    if (node.type === 'JSXElement') {
      const info = describeElement(source, node, ctx, ancestors, imports);
      if (info) {
        elements.push(info);
        if (info.tag === 'style') {
          const kids = childrenOf(node).filter((c) => c.type === 'JSXText');
          const open = node.openingElement as AstNode;
          const close = node.closingElement as AstNode | null;
          const contentStart = kids.length ? kids[0].start : open.end;
          const contentEnd = kids.length ? kids[kids.length - 1].end : close ? close.start : open.end;
          const lang = info.attrs.find((a) => a.name === 'lang')?.value ?? null;
          styles.push({ index: styles.length, contentStart, contentEnd, isGlobal: info.attrs.some((a) => a.name === 'is:global'), lang });
          return;
        }
        if (info.tag === 'script') return;
        const nextAncestors = info.isComponent ? ancestors : [info.offset, ...ancestors];
        for (const c of childrenOf(node)) walk(c, ctx, nextAncestors, exprStack);
        return;
      }
    }
    let nextCtx = ctx;
    if (node.type === 'CallExpression') nextCtx = 'repeated';
    else if ((node.type === 'LogicalExpression' || node.type === 'ConditionalExpression') && ctx !== 'repeated') nextCtx = 'conditional';
    else if (node.type === 'JSXExpressionContainer' && ctx === 'static') nextCtx = 'expression';
    for (const c of childrenOf(node)) walk(c, nextCtx, ancestors, exprStack);
  };

  walk(ast, 'static', [], []);
  const byOffset = new Map(elements.map((e) => [e.offset, e]));
  return { source, hash8: hashText(source).slice(0, 8), elements, byOffset, styles, imports, cssImports, diagnostics };
}

function describeElement(source: string, node: AstNode, ctx: Context, ancestors: number[], imports: Map<string, string>): ElementInfo | null {
  const open = node.openingElement as AstNode | undefined;
  if (!open) return null;
  const nameNode = open.name as AstNode;
  const tag = source.slice(nameNode.start, nameNode.end);
  // Fail closed if the parser's offset does not point at "<tag".
  if (source[open.start] !== '<' || source.slice(open.start + 1, open.start + 1 + tag.length) !== tag) {
    throw new AstroParseError(`Offset check failed for <${tag}> at ${open.start}`);
  }
  const isComponent = /^[A-Z]/.test(tag) || tag.includes('.');
  const attrs: AttrInfo[] = [];
  for (const a of (open.attributes as AstNode[]) ?? []) {
    if (a.type === 'JSXSpreadAttribute') {
      attrs.push({ name: '...', start: a.start, end: a.end, kind: 'spread', value: source.slice(a.start, a.end), valueStart: null, valueEnd: null, quote: null });
      continue;
    }
    const n = a.name as AstNode;
    const name = source.slice(n.start, n.end);
    const v = a.value as AstNode | null;
    if (!v) { attrs.push({ name, start: a.start, end: a.end, kind: 'boolean', value: null, valueStart: null, valueEnd: null, quote: null }); continue; }
    if (v.type === 'Literal' || v.type === 'StringLiteral') {
      const quote = source[v.start];
      if ((quote === '"' || quote === "'") && source[v.end - 1] === quote) {
        attrs.push({ name, start: a.start, end: a.end, kind: 'string', value: source.slice(v.start + 1, v.end - 1), valueStart: v.start + 1, valueEnd: v.end - 1, quote });
        continue;
      }
    }
    attrs.push({ name, start: a.start, end: a.end, kind: 'expression', value: source.slice(v.start, v.end), valueStart: v.start, valueEnd: v.end, quote: null });
  }
  const classAttr = attrs.find((a) => a.name === 'class');
  const classes = classAttr && classAttr.kind === 'string' && classAttr.value ? classAttr.value.split(/\s+/).filter(Boolean) : [];
  const idA = attrs.find((a) => a.name === 'id');
  const isIsland = isComponent && attrs.some((a) => a.name.startsWith('client:'));
  const { line, column } = lineCol(source, open.start);
  return {
    offset: open.start,
    tag,
    isComponent,
    isIsland,
    line,
    column,
    openStart: open.start,
    openEnd: open.end,
    end: node.end,
    attrs,
    classes,
    idAttr: idA && idA.kind === 'string' ? idA.value : null,
    context: ctx,
    ancestors,
    text: textStatus(source, node, imports),
    taggable: !isComponent && !NEVER_TAG.has(tag),
  };
}

function containsJsx(n: AstNode): boolean {
  if (n.type === 'JSXElement' || n.type === 'JSXFragment') return true;
  return childrenOf(n).some(containsJsx);
}

function textStatus(source: string, node: AstNode, imports: Map<string, string>): TextStatus {
  const kids = childrenOf(node).filter((c) => c.type !== 'JSXOpeningElement' && c.type !== 'JSXClosingElement' && c.type !== 'JSXIdentifier');
  const meaningful = kids.filter((c) => !(c.type === 'JSXText' && source.slice(c.start, c.end).trim() === '') && c.type !== 'AstroComment');
  if (meaningful.length === 0) return { kind: 'none' };
  if (meaningful.length === 1 && meaningful[0].type === 'JSXText') {
    const t = meaningful[0];
    const raw = source.slice(t.start, t.end);
    const lead = raw.length - raw.trimStart().length;
    const trail = raw.length - raw.trimEnd().length;
    const start = t.start + lead;
    const end = t.end - trail;
    const core = source.slice(start, end);
    return { kind: 'static', start, end, raw: core, text: decodeEntities(core) };
  }
  if (meaningful.length === 1 && meaningful[0].type === 'JSXExpressionContainer' && !containsJsx(meaningful[0])) {
    const e = meaningful[0];
    const expression = source.slice(e.start + 1, e.end - 1).trim();
    const root = /^([A-Za-z_$][\w$]*)/.exec(expression)?.[1];
    const spec = root ? imports.get(root) : undefined;
    return { kind: 'expression', expression, dataSource: spec && /\.(json|ya?ml|md|mdx)$/.test(spec) ? spec : null };
  }
  return { kind: 'mixed' };
}

/**
 * Adds data-ws-id to every taggable element and an HTML comment marker before every React
 * island usage. Offsets in the IDs refer to the ORIGINAL source, so the service can find them.
 */
export function tagAstroSource(source: string, relPath: string): { code: string; map: ReturnType<MagicString['generateMap']>; count: number; index: AstroIndex } {
  // Fail closed: a file whose path can't be written safely into an ID stays untagged (not selectable).
  if (!isIdSafePath(relPath)) throw new AstroParseError(`File path has characters Studio does not put in element IDs: ${relPath}`);
  const index = indexAstro(source);
  const s = new MagicString(source);
  let count = 0;
  for (const el of index.elements) {
    const id = makeId(relPath, el.offset, index.hash8);
    if (el.taggable) {
      s.appendLeft(el.offset + 1 + el.tag.length, ` ${ID_ATTR}="${id}"`);
      count++;
    } else if (el.isIsland) {
      s.prependRight(el.offset, `<!--${ISLAND_MARKER_PREFIX}${id}-->`);
      count++;
    }
  }
  return { code: s.toString(), map: s.generateMap({ hires: true, source: relPath, includeContent: true }), count, index };
}
