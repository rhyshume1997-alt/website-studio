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
/** Start and end comment markers around a component usage rendered on the server (no client: directive). */
export const USAGE_MARKER_PREFIX = 'ws-use:';
export const USAGE_END_PREFIX = '/ws-use:';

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
  /**
   * A component usage Studio marks with comments so the preview can select what it renders:
   * not an island, not a layout (top level), outside loops, conditions and expressions, not in a
   * named slot, and imported from a non-.astro file (an .astro component's own elements are
   * already tagged in its own file).
   */
  usage: boolean;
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
  /** Offsets of every enclosing element AND component usage in this file, nearest first. */
  outer: number[];
  text: TextStatus;
  taggable: boolean;
  /** Every possible class set (one entry when the class list is static). null = can't tell. */
  classVariants: string[][] | null;
  /** Static attribute values as written (null = present without a value). */
  attrMap: Record<string, string | null>;
  /** Attributes whose value is computed by code. */
  dynamicAttrs: string[];
  hasSpread: boolean;
  emptiness: 'empty' | 'not-empty' | 'unknown';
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

  const walk = (node: AstNode, ctx: Context, ancestors: number[], outer: number[]) => {
    if (node.type === 'AstroFrontmatter') { visitFrontmatter(node); return; }
    if (node.type === 'JSXElement') {
      const info = describeElement(source, node, ctx, ancestors, imports, outer);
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
        for (const c of childrenOf(node)) walk(c, ctx, nextAncestors, [info.offset, ...outer]);
        return;
      }
    }
    let nextCtx = ctx;
    if (node.type === 'CallExpression') nextCtx = 'repeated';
    else if ((node.type === 'LogicalExpression' || node.type === 'ConditionalExpression') && ctx !== 'repeated') nextCtx = 'conditional';
    else if (node.type === 'JSXExpressionContainer' && ctx === 'static') nextCtx = 'expression';
    for (const c of childrenOf(node)) walk(c, nextCtx, ancestors, outer);
  };

  walk(ast, 'static', [], []);
  const byOffset = new Map(elements.map((e) => [e.offset, e]));
  for (const el of elements) el.usage = isMarkableUsage(el, byOffset, imports);
  return { source, hash8: hashText(source).slice(0, 8), elements, byOffset, styles, imports, cssImports, diagnostics };
}

function describeElement(source: string, node: AstNode, ctx: Context, ancestors: number[], imports: Map<string, string>, outer: number[]): ElementInfo | null {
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
  const classNodes: { name: string; node: AstNode | null }[] = [];
  for (const a of (open.attributes as AstNode[]) ?? []) {
    if (a.type === 'JSXSpreadAttribute') {
      attrs.push({ name: '...', start: a.start, end: a.end, kind: 'spread', value: source.slice(a.start, a.end), valueStart: null, valueEnd: null, quote: null });
      continue;
    }
    const n = a.name as AstNode;
    const name = source.slice(n.start, n.end);
    const v = a.value as AstNode | null;
    if (name === 'class' || name === 'class:list') classNodes.push({ name, node: v });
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
  const classVariants = isComponent ? [[]] : classVariantsOf(source, classNodes, attrs.some((a) => a.kind === 'spread'));
  // Classes present in every variant.
  const classes = classVariants ? classVariants.reduce((acc, v) => acc.filter((c) => v.includes(c)), classVariants[0] ?? []) : [];
  const attrMap: Record<string, string | null> = {};
  const dynamicAttrs: string[] = [];
  for (const a of attrs) {
    if (a.kind === 'spread' || a.name.includes(':')) continue;
    const key = a.name.toLowerCase();
    if (a.kind === 'string') attrMap[key] = decodeEntities(a.value ?? '');
    else if (a.kind === 'boolean') attrMap[key] = null;
    else dynamicAttrs.push(key);
  }
  const idA = attrs.find((a) => a.name === 'id');
  const isIsland = isComponent && attrs.some((a) => a.name.startsWith('client:'));
  const { line, column } = lineCol(source, open.start);
  const kids = childrenOf(node).filter((c) => c.type !== 'JSXOpeningElement' && c.type !== 'JSXClosingElement' && c.type !== 'JSXIdentifier');
  const emptiness: ElementInfo['emptiness'] = kids.length === 0 ? 'empty'
    : kids.some((c) => (c.type === 'JSXText' && source.slice(c.start, c.end).length > 0) || c.type === 'JSXElement') ? 'not-empty' : 'unknown';
  return {
    offset: open.start,
    outer,
    classVariants,
    attrMap,
    dynamicAttrs,
    hasSpread: attrs.some((a) => a.kind === 'spread'),
    emptiness,
    tag,
    isComponent,
    isIsland,
    usage: false,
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

/** Elements whose content is raw text: a comment marker inside them would show as text. */
const RAW_TEXT_PARENTS = new Set(['title', 'textarea', 'script', 'style']);

function isMarkableUsage(el: ElementInfo, byOffset: Map<number, ElementInfo>, imports: Map<string, string>): boolean {
  if (!el.isComponent || el.isIsland || NEVER_TAG.has(el.tag)) return false;
  // Top-level usages are layouts: a comment before them would come before <html>.
  if (el.context !== 'static' || el.outer.length === 0) return false;
  // A comment would move into the default slot and could change what the parent renders.
  if (el.attrs.some((a) => a.name === 'slot' || a.kind === 'spread')) return false;
  const parent = el.ancestors.length ? byOffset.get(el.ancestors[0]) : undefined;
  if (parent && RAW_TEXT_PARENTS.has(parent.tag.toLowerCase())) return false;
  const spec = imports.get(el.tag);
  return typeof spec === 'string' && !/\.astro$/.test(spec);
}

// ---------------------------------------------------------------------------------------------
// Possible class sets for class={...} and class:list={...}, worked out from the expression's
// shape: string and template literals, `cond ? 'a' : 'b'`, `cond && 'a'`, '+' concatenation,
// arrays and { name: cond } objects. Anything else (a variable, a function call) is unknown.

const MAX_VARIANTS = 32;

function cartesian(parts: string[][]): string[] | null {
  let out = [''];
  for (const p of parts) {
    const next: string[] = [];
    for (const a of out) for (const b of p) next.push(a + b);
    if (next.length > MAX_VARIANTS) return null;
    out = next;
  }
  return out;
}

function stringVariants(source: string, n: AstNode | undefined | null): string[] | null {
  if (!n) return null;
  switch (n.type) {
    case 'Literal': case 'StringLiteral': {
      const v = (n as { value?: unknown }).value;
      return typeof v === 'string' || typeof v === 'number' ? [String(v)] : v === null || v === false || v === undefined ? [''] : null;
    }
    case 'TemplateLiteral': {
      const quasis = n.quasis as (AstNode & { value: { cooked: string | null; raw: string } })[];
      const exprs = n.expressions as AstNode[];
      const parts: string[][] = [];
      for (let i = 0; i < quasis.length; i++) {
        parts.push([quasis[i].value.cooked ?? quasis[i].value.raw]);
        if (i < exprs.length) { const v = stringVariants(source, exprs[i]); if (!v) return null; parts.push(v); }
      }
      return cartesian(parts);
    }
    case 'ConditionalExpression': {
      const a = stringVariants(source, n.consequent as AstNode); const b = stringVariants(source, n.alternate as AstNode);
      return a && b ? [...new Set([...a, ...b])] : null;
    }
    case 'LogicalExpression': {
      if (n.operator !== '&&') return null;
      const r = stringVariants(source, n.right as AstNode);
      return r ? [...new Set(['', ...r])] : null;
    }
    case 'BinaryExpression': {
      if (n.operator !== '+') return null;
      const l = stringVariants(source, n.left as AstNode); const r = stringVariants(source, n.right as AstNode);
      return l && r ? cartesian([l, r]) : null;
    }
    case 'ParenthesizedExpression': return stringVariants(source, n.expression as AstNode);
    case 'JSXExpressionContainer': return stringVariants(source, n.expression as AstNode);
    default: return null;
  }
}

/** class:list items: each item contributes a list of possible class-token sets. */
function listVariants(source: string, n: AstNode | undefined | null): string[][] | null {
  if (!n) return null;
  if (n.type === 'JSXExpressionContainer' || n.type === 'ParenthesizedExpression') return listVariants(source, n.expression as AstNode);
  if (n.type === 'ArrayExpression') {
    let acc: string[][] = [[]];
    for (const el of (n.elements as AstNode[]) ?? []) {
      const v = listVariants(source, el);
      if (!v) return null;
      const next: string[][] = [];
      for (const a of acc) for (const b of v) next.push([...a, ...b]);
      if (next.length > MAX_VARIANTS) return null;
      acc = next;
    }
    return acc;
  }
  if (n.type === 'ObjectExpression') {
    let acc: string[][] = [[]];
    for (const p of (n.properties as AstNode[]) ?? []) {
      if (p.type !== 'Property' || p.computed) return null;
      const k = p.key as AstNode & { name?: string; value?: unknown };
      const name = k.type === 'Identifier' ? k.name : typeof k.value === 'string' ? k.value : null;
      if (!name) return null;
      const val = p.value as AstNode & { value?: unknown };
      const always = (val.type === 'Literal' && val.value === true);
      const never = (val.type === 'Literal' && (val.value === false || val.value === null));
      const options = always ? [[name]] : never ? [[]] : [[], [name]];
      const next: string[][] = [];
      for (const a of acc) for (const b of options) next.push([...a, ...b]);
      if (next.length > MAX_VARIANTS) return null;
      acc = next;
    }
    return acc;
  }
  const sv = stringVariants(source, n);
  return sv ? sv.map((x) => x.split(/\s+/).filter(Boolean)) : null;
}

function classVariantsOf(source: string, nodes: { name: string; node: AstNode | null }[], hasSpread: boolean): string[][] | null {
  if (hasSpread) return null;
  let acc: string[][] = [[]];
  for (const { name, node } of nodes) {
    const v = name === 'class:list' ? listVariants(source, node) : node && (node.type === 'Literal' || node.type === 'StringLiteral') ? [String((node as { value?: unknown }).value ?? '').split(/\s+/).filter(Boolean)] : listVariants(source, node);
    if (!v) return null;
    const next: string[][] = [];
    for (const a of acc) for (const b of v) next.push([...a, ...b]);
    acc = next;
  }
  const uniq = new Map(acc.map((v) => { const set = [...new Set(v)].sort(); return [set.join(' '), set]; }));
  return uniq.size > MAX_VARIANTS ? null : [...uniq.values()];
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
 * Adds data-ws-id to every taggable element, an HTML comment marker before every React island
 * usage, and start and end comment markers around every marked component usage (see `usage`).
 * Offsets in the IDs refer to the ORIGINAL source, so the service can find them.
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
    } else if (el.usage) {
      s.prependRight(el.offset, `<!--${USAGE_MARKER_PREFIX}${id}-->`);
      s.appendLeft(el.end, `<!--${USAGE_END_PREFIX}${id}-->`);
      count++;
    }
  }
  return { code: s.toString(), map: s.generateMap({ hires: true, source: relPath, includeContent: true }), count, index };
}
