// CSS reading and editing with exact source positions (postcss). Every edit is returned as a
// list of splices (start, end, text) against the original CSS text so that callers can apply
// them with magic-string and nothing else in the file moves.
import postcss from 'postcss';
import type { Declaration, Rule, AtRule, Root, ChildNode } from 'postcss';

export interface Splice { start: number; end: number; text: string }

export interface DeclLoc {
  prop: string;
  value: string;
  important: boolean;
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
}

export interface RuleLoc {
  selector: string;
  selectors: string[];
  media: string | null;
  /** true when nested in something other than a single top-level @media */
  unsupportedNesting: boolean;
  start: number;
  end: number;
  decls: DeclLoc[];
  rule: Rule;
}

export const SAFE_PROPERTIES = new Set([
  'color', 'background-color', 'background',
  'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align', 'text-decoration',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'gap', 'row-gap', 'column-gap', 'border-radius', 'width', 'max-width', 'min-width', 'height', 'min-height', 'max-height',
  'display', 'opacity', 'border-color', 'border-width',
]);

/** Shorthands that can set a longhand. Used to find where a computed value comes from. */
export const SHORTHANDS: Record<string, string[]> = {
  'background-color': ['background'],
  'font-family': ['font'], 'font-size': ['font'], 'font-weight': ['font'], 'line-height': ['font'],
  'padding-top': ['padding'], 'padding-right': ['padding'], 'padding-bottom': ['padding'], 'padding-left': ['padding'],
  'margin-top': ['margin'], 'margin-right': ['margin'], 'margin-bottom': ['margin'], 'margin-left': ['margin'],
  'row-gap': ['gap'], 'column-gap': ['gap'],
  'border-color': ['border'], 'border-width': ['border'],
};

export const INHERITED = new Set(['color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align']);

export class CssEditError extends Error {}

/** Rejects anything that could break out of a declaration value. */
export function validateCssValue(value: unknown): string {
  if (typeof value !== 'string') throw new CssEditError('Value must be text');
  const v = value.trim();
  if (!v || v.length > 200) throw new CssEditError('Value must be 1 to 200 characters');
  if (/[;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|@import|[\u0000-\u001f]/i.test(v)) {
    throw new CssEditError('Value contains characters Studio will not write (; { } < > \\ comments, url(), @import)');
  }
  // Must parse as a single declaration value.
  try {
    const root = postcss.parse(`a{x:${v}}`);
    const rule = root.first as Rule;
    if (root.nodes.length !== 1 || rule.nodes.length !== 1 || (rule.first as Declaration).value !== v) throw new Error('shape');
  } catch {
    throw new CssEditError('Value is not a valid single CSS value');
  }
  return v;
}

export function validateTokenName(name: unknown): string {
  if (typeof name !== 'string' || !/^--[a-zA-Z0-9-]{1,60}$/.test(name)) throw new CssEditError('Token names look like --color-brand');
  return name;
}

export function validateProperty(prop: unknown): string {
  if (typeof prop !== 'string' || !SAFE_PROPERTIES.has(prop)) throw new CssEditError(`Property not supported in Phase 1: ${String(prop)}`);
  return prop;
}

export function parseCss(css: string, from = 'inline.css'): Root {
  return postcss.parse(css, { from });
}

function declLoc(css: string, d: Declaration): DeclLoc {
  const start = d.source!.start!.offset;
  const end = d.source!.end!.offset;
  const between = d.raws.between ?? ':';
  const raw = (d.raws.value as { raw?: string } | undefined)?.raw ?? d.value;
  const valueStart = start + d.prop.length + between.length;
  const valueEnd = valueStart + raw.length;
  if (css.slice(start, start + d.prop.length) !== d.prop || css.slice(valueStart, valueEnd) !== raw) {
    throw new CssEditError(`Position check failed for "${d.prop}" at ${start}`);
  }
  return { prop: d.prop, value: d.value, important: !!d.important, start, end, valueStart, valueEnd };
}

export function normaliseSelector(sel: string): string {
  return sel.replace(/\s+/g, ' ').replace(/\s*([>+~,])\s*/g, '$1').trim();
}

export function normaliseMedia(params: string): string {
  return params.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s*:\s*/g, ': ').trim();
}

export function listRules(css: string, root: Root = parseCss(css)): RuleLoc[] {
  const out: RuleLoc[] = [];
  root.walkRules((rule) => {
    let media: string | null = null;
    let unsupportedNesting = false;
    let p = rule.parent;
    let depth = 0;
    while (p && p.type !== 'root') {
      depth++;
      if (p.type === 'atrule' && (p as AtRule).name === 'media' && depth === 1 && p.parent?.type === 'root') media = normaliseMedia((p as AtRule).params);
      else unsupportedNesting = true;
      p = p.parent;
    }
    if (rule.parent?.type === 'rule') unsupportedNesting = true;
    const decls: DeclLoc[] = [];
    for (const n of rule.nodes ?? []) if (n.type === 'decl') decls.push(declLoc(css, n));
    out.push({
      selector: normaliseSelector(rule.selector),
      selectors: rule.selectors.map(normaliseSelector),
      media,
      unsupportedNesting,
      start: rule.source!.start!.offset,
      end: rule.source!.end!.offset,
      decls,
      rule,
    });
  });
  return out;
}

export interface TokenDef { name: string; decl: DeclLoc; selector: string }

export function findTokenDefs(css: string, name: string): TokenDef[] {
  return listRules(css)
    .filter((r) => !r.media && !r.unsupportedNesting && r.selectors.some((s) => s === ':root' || s === 'html'))
    .flatMap((r) => r.decls.filter((d) => d.prop === name).map((decl) => ({ name, decl, selector: r.selector })));
}

/** Returns the token name if the value is exactly one var() reference, e.g. "var(--color-brand)". */
export function singleTokenRef(value: string): string | null {
  const m = /^var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,[^()]*)?\)$/.exec(value.trim());
  return m ? m[1] : null;
}

export function tokenRefs(value: string): string[] {
  return [...value.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]);
}

// ---------------------------------------------------------------------------------------------
// Selector matching against what we know statically about an element: tag, classes, id, and
// its ancestors inside the same file. Anything we cannot decide is reported as 'unknown'.

export interface ElementDesc { tag: string; classes: string[]; id: string | null }
export type MatchResult = 'yes' | 'no' | 'state' | 'unknown';

const STATE_PSEUDO = /^:(hover|focus|focus-visible|focus-within|active|visited|checked|disabled|target|placeholder-shown)$/;

function compoundMatch(compound: string, el: ElementDesc): MatchResult {
  const m = /^(\*|[a-zA-Z][\w-]*)?((?:[.#][\w-]+|::?[\w-]+(?:\([^)]*\))?|\[[^\]]*\])*)$/.exec(compound);
  if (!m) return 'unknown';
  const [, tag, rest] = m;
  if (tag && tag !== '*' && tag.toLowerCase() !== el.tag.toLowerCase()) return 'no';
  let state = false;
  for (const part of rest.match(/[.#][\w-]+|::?[\w-]+(?:\([^)]*\))?|\[[^\]]*\]/g) ?? []) {
    if (part[0] === '.') { if (!el.classes.includes(part.slice(1))) return 'no'; }
    else if (part[0] === '#') { if (el.id !== part.slice(1)) return 'no'; }
    else if (part === ':root') { if (el.tag !== 'html') return 'no'; }
    else if (part.startsWith('::')) return 'state';
    else if (STATE_PSEUDO.test(part)) state = true;
    else return 'unknown';
  }
  return state ? 'state' : 'yes';
}

/** ancestors: nearest first. `ancestorsComplete` says whether the list reaches the document root. */
export function selectorMatches(selector: string, el: ElementDesc, ancestors: ElementDesc[], ancestorsComplete: boolean): MatchResult {
  if (/[+~]/.test(selector)) return 'unknown';
  const parts = selector.replace(/\s*>\s*/g, ' > ').trim().split(/\s+/);
  const last = parts.pop()!;
  const self = compoundMatch(last, el);
  if (self === 'no' || self === 'unknown') return self;
  let result: MatchResult = self;
  let ai = 0;
  while (parts.length) {
    let combinator = ' ';
    if (parts[parts.length - 1] === '>') { combinator = '>'; parts.pop(); }
    const comp = parts.pop()!;
    let found = false;
    while (ai < ancestors.length) {
      const r = compoundMatch(comp, ancestors[ai++]);
      if (r === 'unknown') return 'unknown';
      if (r === 'yes' || r === 'state') { if (r === 'state') result = 'state'; found = true; break; }
      if (combinator === '>') return 'no';
    }
    if (!found) return ancestorsComplete ? 'no' : 'unknown';
  }
  return result;
}

export function specificity(selector: string): [number, number, number] {
  const s = selector.replace(/::?[\w-]+\(([^)]*)\)/g, ' ');
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length;
  const tags = (s.replace(/[.#:][\w-]+|\[[^\]]*\]/g, ' ').match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length;
  return [ids, classes, tags];
}

export function compareSpecificity(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

// ---------------------------------------------------------------------------------------------
// Edits. All functions take the CSS text and return splices against it.

export function spliceDeclValue(decl: DeclLoc, value: string): Splice {
  return { start: decl.valueStart, end: decl.valueEnd, text: value };
}

function indentOf(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const nl = raw.lastIndexOf('\n');
  return nl === -1 ? fallback : raw.slice(nl + 1);
}

export function detectEol(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

/** Adds "prop: value;" as the last declaration of an existing rule. */
export function spliceAddDecl(css: string, rule: RuleLoc, prop: string, value: string, after?: DeclLoc): Splice {
  const eol = detectEol(css);
  const decls = rule.rule.nodes?.filter((n): n is Declaration => n.type === 'decl') ?? [];
  const ref = after ?? (decls.length ? declLoc(css, decls[decls.length - 1]) : null);
  const ruleIndent = indentOf(rule.rule.raws.before, '');
  const declIndent = decls.length ? indentOf(decls[0].raws.before, ruleIndent + '  ') : ruleIndent + '  ';
  if (ref) {
    const hasSemi = css[ref.end - 1] === ';';
    return { start: ref.end, end: ref.end, text: `${hasSemi ? '' : ';'}${eol}${declIndent}${prop}: ${value};` };
  }
  // Empty rule: insert before the closing brace.
  const close = rule.end - 1;
  return { start: close, end: close, text: `${eol}${declIndent}${prop}: ${value};${eol}${ruleIndent}` };
}

/** Appends a new rule (optionally wrapped in @media) after the last node of the stylesheet. */
export function spliceAppendRule(css: string, selector: string, prop: string, value: string, media: string | null): Splice {
  const eol = detectEol(css);
  const root = parseCss(css);
  const firstRule = root.nodes.find((n: ChildNode) => n.type === 'rule' || n.type === 'atrule');
  const base = firstRule ? indentOf(firstRule.raws.before, '') : '';
  const step = '  ';
  const lastNode = root.nodes[root.nodes.length - 1];
  const insertAt = lastNode?.source?.end?.offset ?? css.trimEnd().length;
  let block: string;
  if (media) {
    block = `${eol}${eol}${base}@media ${media} {${eol}${base}${step}${selector} {${eol}${base}${step}${step}${prop}: ${value};${eol}${base}${step}}${eol}${base}}`;
  } else {
    block = `${eol}${eol}${base}${selector} {${eol}${base}${step}${prop}: ${value};${eol}${base}}`;
  }
  return { start: insertAt, end: insertAt, text: block };
}

/** Adds a rule inside an existing top-level @media block. */
export function spliceAddRuleInMedia(css: string, mediaParams: string, selector: string, prop: string, value: string): Splice | null {
  const root = parseCss(css);
  const eol = detectEol(css);
  let target: AtRule | null = null;
  root.each((n) => { if (n.type === 'atrule' && n.name === 'media' && normaliseMedia(n.params) === mediaParams) target = n; });
  if (!target) return null;
  const t = target as AtRule;
  const base = indentOf(t.raws.before, '');
  const last = t.nodes?.[t.nodes.length - 1];
  const at = last?.source?.end?.offset ?? (t.source!.end!.offset - 1);
  const inner = last ? indentOf(last.raws.before, base + '  ') : base + '  ';
  return { start: at, end: at, text: `${eol}${inner}${selector} {${eol}${inner}  ${prop}: ${value};${eol}${inner}}` };
}
