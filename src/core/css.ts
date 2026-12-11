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
  'display', 'opacity', 'border-color', 'border-width', 'box-shadow',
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
// Selector matching against what we know statically about an element from its source: tag,
// classes (including every possible class set when the class list is built by an expression),
// id, attributes, and its ancestors (through layouts, see styles.ts). Anything that can't be
// decided from source is 'unknown', and callers refuse to edit rather than guess.

export interface ElementDesc {
  tag: string;
  /** Classes that are always present. */
  classes: string[];
  /** Every possible class set, when the class list is built by an expression. null = can't tell. */
  classVariants?: string[][] | null;
  id: string | null;
  /** Static attributes as written in source (null value = present without a value). */
  attrs?: Record<string, string | null>;
  /** Attributes whose value is computed by code (they may also be absent). */
  dynamicAttrs?: string[];
  /** A spread ({...props}) can add any attribute. */
  hasSpread?: boolean;
  /** Whether the element has content in source. */
  emptiness?: 'empty' | 'not-empty' | 'unknown';
}
export type MatchResult = 'yes' | 'no' | 'state' | 'unknown';

const STATE_PSEUDO = new Set(['hover', 'focus', 'focus-visible', 'focus-within', 'active', 'visited', 'checked', 'disabled', 'enabled', 'target', 'placeholder-shown', 'invalid', 'valid', 'user-invalid', 'user-valid', 'focus-ring', 'open', 'closed', 'popover-open', 'autofill', 'indeterminate', 'default', 'required', 'optional', 'read-only', 'read-write', 'in-range', 'out-of-range']);

interface Simple { kind: 'tag' | 'universal' | 'class' | 'id' | 'attr' | 'pseudo' | 'element'; name: string; op?: string; value?: string; flag?: string; args?: string }
interface Complex { compounds: Simple[][]; combinators: string[] }

/** Splits on top-level occurrences of `sep` (outside (), [] and quotes). */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0; let quote = ''; let cur = '';
  for (const ch of text) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function parseCompound(text: string): Simple[] | null {
  const out: Simple[] = [];
  let i = 0;
  const ident = () => { const m = /^-?[A-Za-z_][\w-]*|^\*/.exec(text.slice(i)); if (!m) return null; i += m[0].length; return m[0]; };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '.') { i++; const n = ident(); if (!n) return null; out.push({ kind: 'class', name: n }); }
    else if (ch === '#') { i++; const n = ident(); if (!n) return null; out.push({ kind: 'id', name: n }); }
    else if (ch === '[') {
      let depth = 0; let j = i; let quote = '';
      for (; j < text.length; j++) { const c = text[j]; if (quote) { if (c === quote) quote = ''; continue; } if (c === '"' || c === "'") quote = c; else if (c === '[') depth++; else if (c === ']') { depth--; if (depth === 0) break; } }
      if (j >= text.length) return null;
      const body = text.slice(i + 1, j).trim();
      i = j + 1;
      const m = /^([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))\s*([iIsS])?)?$/.exec(body);
      if (!m) return null;
      out.push({ kind: 'attr', name: m[1].toLowerCase(), op: m[2], value: m[3] ?? m[4] ?? m[5], flag: m[6]?.toLowerCase() });
    } else if (ch === ':') {
      const isElement = text[i + 1] === ':';
      i += isElement ? 2 : 1;
      const n = ident(); if (!n) return null;
      let args: string | undefined;
      if (text[i] === '(') {
        let depth = 0; let j = i;
        for (; j < text.length; j++) { if (text[j] === '(') depth++; else if (text[j] === ')') { depth--; if (depth === 0) break; } }
        if (j >= text.length) return null;
        args = text.slice(i + 1, j);
        i = j + 1;
      }
      out.push({ kind: isElement ? 'element' : 'pseudo', name: n.toLowerCase(), args });
    } else if (ch === '*') { i++; out.push({ kind: 'universal', name: '*' }); }
    else { const n = ident(); if (!n) return null; out.push({ kind: 'tag', name: n.toLowerCase() }); }
  }
  return out;
}

function parseComplex(selector: string): Complex | null {
  // Tokenise into compounds and combinators at the top level.
  const compounds: Simple[][] = [];
  const combinators: string[] = [];
  let depth = 0; let quote = ''; let cur = ''; let pendingComb = '';
  const flush = () => {
    if (!cur.trim()) return true;
    const c = parseCompound(cur.trim());
    if (!c) return false;
    if (compounds.length) combinators.push(pendingComb || ' ');
    compounds.push(c);
    cur = ''; pendingComb = '';
    return true;
  };
  for (const ch of selector) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && (ch === '>' || ch === '+' || ch === '~' || /\s/.test(ch))) {
      if (!flush()) return null;
      if (ch !== ' ' && !/\s/.test(ch)) pendingComb = ch;
      else if (!pendingComb && compounds.length) pendingComb = pendingComb || ' ';
      continue;
    }
    cur += ch;
  }
  if (!flush()) return null;
  return compounds.length ? { compounds, combinators } : null;
}

const combineAnd = (a: MatchResult, b: MatchResult): MatchResult => (a === 'no' || b === 'no' ? 'no' : a === 'unknown' || b === 'unknown' ? 'unknown' : a === 'state' || b === 'state' ? 'state' : 'yes');

/** Any-of over a selector list (for :is, :where, and the inner list of :not). */
function listMatch(args: string, el: ElementDesc): MatchResult {
  const results = splitTop(args, ',').map((part) => {
    const c = parseComplex(part);
    if (!c || c.compounds.length !== 1) return 'unknown' as MatchResult; // complex arguments need ancestors
    return compoundMatch(c.compounds[0], el);
  });
  if (results.includes('yes')) return 'yes';
  if (results.every((r) => r === 'no')) return 'no';
  return results.includes('unknown') ? 'unknown' : 'state';
}

function attrMatch(s: Simple, el: ElementDesc): MatchResult {
  if (s.name.startsWith('data-astro-') || s.name.startsWith('data-ws-')) return 'unknown'; // added at render time
  let value: string | null | undefined;
  if (s.name === 'class') {
    if (el.classVariants === null) return 'unknown';
    value = el.classes.length ? el.classes.join(' ') : undefined;
  } else if (s.name === 'id') {
    value = el.id ?? undefined;
  } else {
    value = el.attrs?.[s.name];
    if (value === undefined && (el.dynamicAttrs?.includes(s.name) || el.hasSpread)) return 'unknown';
  }
  if (s.name === 'id' && value === undefined && (el.dynamicAttrs?.includes('id') || el.hasSpread)) return 'unknown';
  if (value === undefined) return 'no';
  if (!s.op) return 'yes';
  let v = value ?? '';
  let want = s.value ?? '';
  if (s.flag === 'i') { v = v.toLowerCase(); want = want.toLowerCase(); }
  switch (s.op) {
    case '=': return v === want ? 'yes' : 'no';
    case '~=': return v.split(/\s+/).includes(want) ? 'yes' : 'no';
    case '|=': return v === want || v.startsWith(want + '-') ? 'yes' : 'no';
    case '^=': return want && v.startsWith(want) ? 'yes' : 'no';
    case '$=': return want && v.endsWith(want) ? 'yes' : 'no';
    case '*=': return want && v.includes(want) ? 'yes' : 'no';
    default: return 'unknown';
  }
}

function simpleMatch(s: Simple, el: ElementDesc): MatchResult {
  switch (s.kind) {
    case 'universal': return 'yes';
    case 'tag': return s.name === el.tag.toLowerCase() ? 'yes' : 'no';
    case 'class': return el.classes.includes(s.name) ? 'yes' : el.classVariants === null || el.hasSpread ? 'unknown' : 'no';
    case 'id': return el.id === s.name ? 'yes' : el.dynamicAttrs?.includes('id') || el.hasSpread ? 'unknown' : 'no';
    case 'attr': return attrMatch(s, el);
    case 'element': return 'state'; // ::before, ::placeholder: styles something other than the element itself
    case 'pseudo': {
      if (s.name === 'root') return el.tag === 'html' ? 'yes' : 'no';
      if (STATE_PSEUDO.has(s.name)) return 'state';
      if (s.name === 'not' && s.args !== undefined) { const r = listMatch(s.args, el); return r === 'yes' ? 'no' : r === 'no' ? 'yes' : r; }
      if ((s.name === 'is' || s.name === 'where' || s.name === 'matches') && s.args !== undefined) return listMatch(s.args, el);
      if (s.name === 'empty') return el.emptiness === 'empty' ? 'yes' : el.emptiness === 'not-empty' ? 'no' : 'unknown';
      if (s.name === 'link' || s.name === 'any-link') return (el.tag === 'a' || el.tag === 'area') && el.attrs && 'href' in el.attrs ? 'yes' : 'no';
      return 'unknown'; // structural (:first-child, :nth-*), :has, :lang and others
    }
  }
}

function compoundMatch(compound: Simple[], el: ElementDesc): MatchResult {
  // Class-list variants: the compound matches if it matches every possible class set.
  if (el.classVariants && el.classVariants.length > 1) {
    const rs = el.classVariants.map((cls) => compoundMatch(compound, { ...el, classes: cls, classVariants: undefined }));
    if (rs.every((r) => r === 'yes')) return 'yes';
    if (rs.every((r) => r === 'no')) return 'no';
    return rs.includes('unknown') ? 'unknown' : rs.includes('state') && !rs.includes('no') ? 'state' : 'unknown';
  }
  let result: MatchResult = 'yes';
  for (const s of compound) {
    const r = simpleMatch(s, el);
    if (r === 'no') return 'no';
    result = combineAnd(result, r);
  }
  return result;
}

/** Matches compounds[i] and everything to its left against ancestors from index `start` on. */
function chainMatch(c: Complex, i: number, ancestors: ElementDesc[], start: number, complete: boolean): MatchResult {
  if (i < 0) return 'yes';
  const comb = c.combinators[i]; // between compounds[i] and compounds[i + 1]
  if (comb === '+' || comb === '~') return 'unknown'; // siblings are not tracked
  let sawUnknown = false; let sawState = false;
  const last = comb === '>' ? Math.min(start, ancestors.length - 1) : ancestors.length - 1;
  for (let j = start; j <= last; j++) {
    const r = compoundMatch(c.compounds[i], ancestors[j]);
    if (r !== 'no') {
      const total = combineAnd(r, chainMatch(c, i - 1, ancestors, j + 1, complete));
      if (total === 'yes') return 'yes';
      if (total === 'state') sawState = true;
      else if (total === 'unknown') sawUnknown = true;
    }
  }
  // Ran out of known ancestors: if the chain isn't known to reach the root, it might still match.
  if (!complete && (comb !== '>' || start >= ancestors.length)) sawUnknown = true;
  return sawState ? 'state' : sawUnknown ? 'unknown' : 'no';
}

/**
 * ancestors: nearest first. `ancestorsComplete` says whether the list reaches the document root.
 * Returns 'yes' (always matches), 'no', 'state' (only in a state such as :hover, or a
 * pseudo-element), or 'unknown' (can't be decided from source).
 */
export function selectorMatches(selector: string, el: ElementDesc, ancestors: ElementDesc[], ancestorsComplete: boolean): MatchResult {
  const c = parseComplex(selector);
  if (!c) return 'unknown';
  const self = compoundMatch(c.compounds[c.compounds.length - 1], el);
  if (self === 'no') return 'no';
  return combineAnd(self, chainMatch(c, c.compounds.length - 2, ancestors, 0, ancestorsComplete));
}

/** CSS specificity (ids, classes/attributes/pseudo-classes, types/pseudo-elements). */
export function specificity(selector: string): [number, number, number] {
  const c = parseComplex(selector);
  if (!c) return [0, 0, 0];
  const sum: [number, number, number] = [0, 0, 0];
  const add = (x: [number, number, number]) => { sum[0] += x[0]; sum[1] += x[1]; sum[2] += x[2]; };
  for (const compound of c.compounds) for (const s of compound) {
    if (s.kind === 'id') add([1, 0, 0]);
    else if (s.kind === 'class' || s.kind === 'attr') add([0, 1, 0]);
    else if (s.kind === 'tag' || s.kind === 'element') add([0, 0, 1]);
    else if (s.kind === 'pseudo') {
      if (s.name === 'where') continue;
      if ((s.name === 'is' || s.name === 'not' || s.name === 'matches' || s.name === 'has') && s.args !== undefined) {
        const parts = splitTop(s.args, ',').map(specificity);
        add(parts.reduce((m, x) => (compareSpecificity(x, m) > 0 ? x : m), [0, 0, 0] as [number, number, number]));
      } else add([0, 1, 0]);
    }
  }
  return sum;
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

export type DeclPair = [string, string];

/** True when the rule is written on one line, e.g. `.btn { padding: 1rem; }`. */
export function isOneLine(css: string, rule: RuleLoc): boolean {
  return !css.slice(rule.start, rule.end).includes('\n');
}

/** The stylesheet's own habit: most rules written on one line, or across several lines. */
export function prefersOneLine(css: string): boolean {
  let one = 0;
  let multi = 0;
  for (const r of listRules(css)) { if (r.unsupportedNesting) continue; if (isOneLine(css, r)) one++; else multi++; }
  return one > multi;
}

const declText = (decls: DeclPair[], sep: string) => decls.map(([p, v]) => `${p}: ${v};`).join(sep);

/** Adds declarations at the end of an existing rule (or after `after`), in the rule's own layout. */
export function spliceAddDecls(css: string, rule: RuleLoc, decls: DeclPair[], after?: DeclLoc): Splice {
  const eol = detectEol(css);
  const nodes = rule.rule.nodes?.filter((n): n is Declaration => n.type === 'decl') ?? [];
  const ref = after ?? (nodes.length ? declLoc(css, nodes[nodes.length - 1]) : null);
  if (isOneLine(css, rule)) {
    if (ref) {
      const hasSemi = css[ref.end - 1] === ';';
      return { start: ref.end, end: ref.end, text: `${hasSemi ? '' : ';'} ${declText(decls, ' ')}` };
    }
    const close = rule.end - 1;
    const before = css.slice(rule.start, close);
    return { start: close, end: close, text: `${/\s$/.test(before) ? '' : ' '}${declText(decls, ' ')} ` };
  }
  const ruleIndent = indentOf(rule.rule.raws.before, '');
  const declIndent = nodes.length ? indentOf(nodes[0].raws.before, ruleIndent + '  ') : ruleIndent + '  ';
  const lines = decls.map(([p, v]) => `${eol}${declIndent}${p}: ${v};`).join('');
  if (ref) {
    const hasSemi = css[ref.end - 1] === ';';
    return { start: ref.end, end: ref.end, text: `${hasSemi ? '' : ';'}${lines}` };
  }
  const close = rule.end - 1;
  return { start: close, end: close, text: `${lines}${eol}${ruleIndent}` };
}

/** Adds "prop: value;" as the last declaration of an existing rule. */
export function spliceAddDecl(css: string, rule: RuleLoc, prop: string, value: string, after?: DeclLoc): Splice {
  return spliceAddDecls(css, rule, [[prop, value]], after);
}

/** Appends a new rule (optionally wrapped in @media) after the last node, in the stylesheet's own layout. */
export function spliceAppendRuleDecls(css: string, selector: string, decls: DeclPair[], media: string | null): Splice {
  const eol = detectEol(css);
  const root = parseCss(css);
  const firstRule = root.nodes.find((n: ChildNode) => n.type === 'rule' || n.type === 'atrule');
  const base = firstRule ? indentOf(firstRule.raws.before, '') : '';
  const step = '  ';
  const lastNode = root.nodes[root.nodes.length - 1];
  const insertAt = lastNode?.source?.end?.offset ?? css.trimEnd().length;
  let block: string;
  if (prefersOneLine(css)) {
    const rule = `${selector} { ${declText(decls, ' ')} }`;
    block = `${eol}${eol}${base}${media ? `@media ${media} { ${rule} }` : rule}`;
  } else if (media) {
    block = `${eol}${eol}${base}@media ${media} {${eol}${base}${step}${selector} {${decls.map(([p, v]) => `${eol}${base}${step}${step}${p}: ${v};`).join('')}${eol}${base}${step}}${eol}${base}}`;
  } else {
    block = `${eol}${eol}${base}${selector} {${decls.map(([p, v]) => `${eol}${base}${step}${p}: ${v};`).join('')}${eol}${base}}`;
  }
  return { start: insertAt, end: insertAt, text: block };
}

export function spliceAppendRule(css: string, selector: string, prop: string, value: string, media: string | null): Splice {
  return spliceAppendRuleDecls(css, selector, [[prop, value]], media);
}

/** Adds a rule inside the last top-level @media block with these params, in that block's layout. */
export function spliceAddRuleInMediaDecls(css: string, mediaParams: string, selector: string, decls: DeclPair[]): Splice | null {
  const root = parseCss(css);
  const eol = detectEol(css);
  let target: AtRule | null = null;
  root.each((n) => { if (n.type === 'atrule' && n.name === 'media' && normaliseMedia(n.params) === mediaParams) target = n; });
  if (!target) return null;
  const t = target as AtRule;
  const last = t.nodes?.[t.nodes.length - 1];
  const at = last?.source?.end?.offset ?? (t.source!.end!.offset - 1);
  if (!css.slice(t.source!.start!.offset, t.source!.end!.offset).includes('\n')) {
    return { start: at, end: at, text: ` ${selector} { ${declText(decls, ' ')} }` };
  }
  const base = indentOf(t.raws.before, '');
  const inner = last ? indentOf(last.raws.before, base + '  ') : base + '  ';
  return { start: at, end: at, text: `${eol}${inner}${selector} {${decls.map(([p, v]) => `${eol}${inner}  ${p}: ${v};`).join('')}${eol}${inner}}` };
}

export function spliceAddRuleInMedia(css: string, mediaParams: string, selector: string, prop: string, value: string): Splice | null {
  return spliceAddRuleInMediaDecls(css, mediaParams, selector, [[prop, value]]);
}
