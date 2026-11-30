// Inspection and edit planning. Given an element ID from the preview, works out what the
// element is, whether it can be edited, and where each style value really comes from.
// Edit target order (approved): CSS token first, then the component's scoped <style> block,
// then a named CSS file. Never inline style="".
import {
  listRules, findTokenDefs, singleTokenRef, selectorMatches, specificity, compareSpecificity,
  validateCssValue, validateProperty, validateTokenName, spliceDeclValue, spliceAddDecl,
  spliceAppendRule, spliceAddRuleInMedia, normaliseMedia, normaliseSelector, SHORTHANDS, INHERITED, tokenRefs,
  type ElementDesc, type RuleLoc, type DeclLoc, type Splice,
} from './css.ts';
import { parseId, lineOf, escapeAstroText, type ElementInfo, type AstroIndex } from './astro-source.ts';
import type { ProjectFiles, SourceFile } from './project.ts';
import { projectModel, tokenDefinitions, tokenImpact, tokenUsers, ruleImpact, elementImpact, locationOf, hasDynamicClass, ctxFor, type Impact, type ProjectModel, type SourceLocation } from './impact.ts';
import { matchIn, ancestorCtx, withClasses, type Ctx } from './context.ts';
import { PathRefused } from './paths.ts';

export class EditRefused extends Error {
  readonly reason: string;
  constructor(reason: string) { super(reason); this.reason = reason; }
}

export type Label = 'editable text' | 'style only' | 'shared' | 'read only' | 'needs agent' | 'island';

export interface CssSource { file: string; kind: 'scoped' | 'file'; base: number; css: string; fileContent: string; order: number }

export interface Located { file: string; line: number; selector: string; media: string | null; prop: string; value: string; kind: 'scoped' | 'file' }

export interface ResolvedProp {
  property: string;
  declared: Located | null;
  token: { name: string; file: string; line: number; value: string } | null;
  inherited: boolean;
  /** What an edit to this property would change, in plain words. */
  target: string;
  editable: boolean;
  reason?: string;
  /** Set when Studio cannot say for sure where the value comes from. Editing is then refused. */
  ambiguity?: string;
  /** For inherited values: where the inherited value is set, if Studio can tell. */
  inheritedFrom?: string;
  /** Breakpoint rules that set this property on the element at some widths. */
  overriddenAt: Located[];
  /** Where an edit can go, widest first; the first is the default. Empty when not editable. */
  levels: EditLevel[];
  defaultLevel: LevelKey | null;
  notes: string[];
  others: Located[];
  uncertain: Located[];
}

export interface Inspection {
  id: string;
  file: string;
  line: number;
  column: number;
  tag: string;
  classes: string[];
  label: Label;
  labelReason: string;
  context: ElementInfo['context'];
  text: { editable: boolean; value: string | null; reason: string };
  island: null | { component: string; importFrom: string | null; props: { name: string; kind: string; value: string | null; editable: boolean }[] };
  styles: Record<string, ResolvedProp>;
}

export const INSPECTED_PROPERTIES = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'padding', 'margin', 'gap', 'display', 'width', 'max-width', 'border-radius'];

export function loadElement(files: ProjectFiles, id: unknown): { file: SourceFile; index: AstroIndex; el: ElementInfo } {
  const parsed = parseId(id);
  if (!parsed) throw new EditRefused('Malformed element ID');
  let file: SourceFile;
  let index: AstroIndex;
  try { ({ file, index } = files.index(parsed.relPath)); } catch (e) {
    if (e instanceof PathRefused) throw new EditRefused(e.message);
    throw e;
  }
  if (index.hash8 !== parsed.hash8) throw new EditRefused('The file changed since the preview was rendered. Reload the preview and select again.');
  const el = index.byOffset.get(parsed.offset);
  if (!el) throw new EditRefused('No element starts at that position in the file');
  return { file, index, el };
}

export function cssSourcesFor(files: ProjectFiles, file: SourceFile, index: AstroIndex): CssSource[] {
  const out: CssSource[] = [];
  let order = 0;
  for (const rel of files.globalCss()) {
    const f = files.read(rel);
    out.push({ file: f.rel, kind: 'file', base: 0, css: f.content, fileContent: f.content, order: order++ });
  }
  for (const s of index.styles) {
    if (s.lang && s.lang !== 'css') continue;
    out.push({ file: file.rel, kind: s.isGlobal ? 'file' : 'scoped', base: s.contentStart, css: file.content.slice(s.contentStart, s.contentEnd), fileContent: file.content, order: order++ });
  }
  return out;
}

interface Candidate { src: CssSource; rule: RuleLoc; selector: string; decl: DeclLoc; spec: [number, number, number]; position: number }

function locate(c: Candidate): Located {
  return { file: c.src.file, line: lineOf(c.src.fileContent, c.src.base + c.decl.start), selector: c.selector, media: c.rule.media, prop: c.decl.prop, value: c.decl.value, kind: c.src.kind };
}

function findCandidates(sources: CssSource[], ctx: Ctx, property: string, media: string | null): { matched: Candidate[]; uncertain: Candidate[] } {
  const props = property.startsWith('--') ? [property] : [property, ...(SHORTHANDS[property] ?? [])];
  const matched: Candidate[] = [];
  const uncertain: Candidate[] = [];
  for (const src of sources) {
    for (const rule of listRules(src.css)) {
      if (rule.unsupportedNesting || rule.media !== media) continue;
      for (const selector of rule.selectors) {
        const m = matchIn(selector, src.kind, src.file, ctx);
        if (m === 'no' || m === 'state') continue;
        for (const decl of rule.decls) {
          if (!props.includes(decl.prop)) continue;
          let spec = specificity(selector);
          if (src.kind === 'scoped') spec = [spec[0], spec[1] + 1, spec[2]];
          const cand = { src, rule, selector, decl, spec, position: src.order * 1e7 + decl.start };
          (m === 'yes' ? matched : uncertain).push(cand);
        }
      }
    }
  }
  matched.sort((a, b) => {
    if (a.decl.important !== b.decl.important) return a.decl.important ? 1 : -1;
    return compareSpecificity(a.spec, b.spec) || a.position - b.position;
  });
  return { matched, uncertain };
}

/**
 * Adds the global style blocks (<style is:global>) of the layouts and components this element sits
 * inside, so a layout's global CSS is considered as the browser would.
 */
function withChainStyles(sources: CssSource[], model: ProjectModel, ctx: Ctx): CssSource[] {
  const files = new Set(ctx.chains.flatMap((c) => c.ancestors.map((a) => a.file)));
  files.delete(ctx.file);
  const extra = (model.sources as CssSource[]).filter((s) => s.kind === 'file' && files.has(s.file) && !sources.some((x) => x.file === s.file && x.base === s.base));
  return [...sources, ...extra.map((s, i) => ({ ...s, order: sources.length + i }))];
}

interface Analysis {
  matched: Candidate[];
  uncertain: Candidate[];
  winner: Candidate | null;
  ambiguity: string | null;
}

const at = (c: Candidate) => `${c.src.file}:${lineOf(c.src.fileContent, c.src.base + c.decl.start)}`;

/** Breakpoint rules that set the property on this element. */
function mediaOverrides(sources: CssSource[], ctx: Ctx, property: string): Located[] {
  const medias = new Set<string>();
  for (const src of sources) for (const r of listRules(src.css)) if (r.media) medias.add(r.media);
  return [...medias].flatMap((m) => findCandidates(sources, ctx, property, m).matched.map(locate));
}

/** The same ambiguity rules for any property (including custom properties). */
function judge(matched: Candidate[], uncertain: Candidate[], property: string): string | null {
  const winner = matched[matched.length - 1] ?? null;
  const risky = uncertain.filter((u) => !winner || u.decl.important || compareSpecificity(u.spec, winner.spec) >= 0);
  if (risky.length) return `A rule Studio cannot fully evaluate may also set ${property}: "${risky[0].selector}" (${at(risky[0])}). Studio will not guess which rule wins.`;
  if (matched.length >= 2) {
    const a = matched[matched.length - 1];
    const b = matched[matched.length - 2];
    if (a.decl.important === b.decl.important && compareSpecificity(a.spec, b.spec) === 0 && (a.src.file !== b.src.file || a.src.base !== b.src.base)) {
      return `Two rules with equal priority set ${property} in different stylesheets: "${b.selector}" (${at(b)}) and "${a.selector}" (${at(a)}). Which one wins depends on load order, so Studio will not guess.`;
    }
  }
  return null;
}

/**
 * Works out where a property's value comes from, and whether that is certain. Studio refuses to
 * edit when it is not: class lists it can't follow, rules it cannot evaluate that might win, and
 * equal-priority rules in different stylesheets.
 */
function analyse(model: ProjectModel, sources: CssSource[], ctx: Ctx, el: ElementInfo, property: string): Analysis {
  const { matched, uncertain } = findCandidates(sources, ctx, property, null);
  const winner = matched[matched.length - 1] ?? null;
  const out: Analysis = { matched, uncertain, winner, ambiguity: null };
  if (hasDynamicClass(el) && ctx.desc.classVariants !== undefined) {
    out.ambiguity = 'This element\'s classes are computed by code that Studio can\'t follow (a variable, function call or spread), so Studio cannot tell which rules apply. Use an agent handoff.';
    return out;
  }
  out.ambiguity = judge(matched, uncertain, property);
  return out;
}

/** Where an inherited value comes from: the nearest ancestor (through layouts) with a winning rule. */
function inheritedSource(model: ProjectModel, sources: CssSource[], ctx: Ctx, el: ElementInfo, property: string): string {
  const all = model.sources as CssSource[];
  const answers = new Set<string>();
  for (let i = 0; i < ctx.chains.length; i++) {
    let found: string | null = null;
    for (let k = 0; k < ctx.chains[i].ancestors.length; k++) {
      const anc = ctx.chains[i].ancestors[k];
      const w = findCandidates(all, ancestorCtx(ctx, i, k), property, null).matched.pop();
      if (w) { found = `inherited from <${anc.tag}${anc.classes.length ? '.' + anc.classes[0] : ''}> via "${w.selector}" (${at(w)})`; break; }
    }
    if (found) answers.add(found);
  }
  if (answers.size === 1) return [...answers][0];
  if (answers.size > 1) return `inherited from different places depending on where this element is used: ${[...answers].join('; ')}`;
  const props = [property, ...(SHORTHANDS[property] ?? [])];
  let found: string | null = null;
  for (const src of sources) {
    if (src.kind !== 'file') continue;
    for (const r of listRules(src.css)) {
      if (r.media || !r.selectors.some((x) => x === 'body' || x === 'html' || x === ':root')) continue;
      for (const d of r.decls) if (props.includes(d.prop)) found = `inherited from "${r.selector}" (${src.file}:${lineOf(src.fileContent, src.base + d.start)})`;
    }
  }
  return found ?? `not set by any stylesheet Studio can read for this element: it may be the browser's default for <${el.tag}>, or set on a parent element in another component`;
}

// ---------------------------------------------------------------------------------------------
// Custom properties follow the cascade: the definition that applies to an element is the winning
// matched rule defining it on the element, or (inherited) on the nearest ancestor that has one.

interface VarDef { cand: Candidate; onElement: boolean }

function resolveVar(model: ProjectModel, ctx: Ctx, name: string): { def: VarDef | null; ambiguity: string | null } {
  const all = model.sources as CssSource[];
  const own = findCandidates(all, ctx, name, null);
  const ownAmb = judge(own.matched, own.uncertain, name);
  if (ownAmb) return { def: null, ambiguity: ownAmb };
  const w = own.matched[own.matched.length - 1];
  if (w) return { def: { cand: w, onElement: true }, ambiguity: null };
  let found: Candidate | null = null;
  for (let i = 0; i < ctx.chains.length; i++) {
    let here: Candidate | null = null;
    for (let k = 0; k < ctx.chains[i].ancestors.length; k++) {
      const r = findCandidates(all, ancestorCtx(ctx, i, k), name, null);
      const amb = judge(r.matched, r.uncertain, name);
      if (amb) return { def: null, ambiguity: amb };
      const aw = r.matched[r.matched.length - 1];
      if (aw) { here = aw; break; }
    }
    if (!here) return { def: null, ambiguity: ctx.chains[i].complete ? `${name} is not defined for this element in any stylesheet Studio can read.` : `Studio can't see every element above this one, so it can't tell where ${name} is set.` };
    if (found && (found.src.file !== here.src.file || found.src.base !== here.src.base || found.decl.start !== here.decl.start)) {
      return { def: null, ambiguity: `${name} gets its value from different rules depending on where this element is used, so Studio will not guess.` };
    }
    found = here;
  }
  return { def: found ? { cand: found, onElement: false } : null, ambiguity: found ? null : `${name} is not defined in any stylesheet Studio can read.` };
}

const isRootSelector = (sel: string) => sel.split(',').map((x) => x.trim()).every((x) => x === ':root' || x === 'html');

// ---------------------------------------------------------------------------------------------
// Edit levels: the places an edit can go, widest first. Default is token first (approved order).

export type LevelKey = 'token' | 'variant' | 'rule' | 'new-rule';
export interface EditLevel { key: LevelKey; label: string; file: string; line: number; selector: string; prop: string; currentValue: string | null }
interface Level extends EditLevel { src: CssSource; ruleLoc: RuleLoc | null; decl: DeclLoc | null; addAfter?: DeclLoc; newSelector?: string }

/** Where a new rule for this element would go: its component's style block, else the stylesheet its page imports. */
function stylesheetFor(files: ProjectFiles, model: ProjectModel, file: SourceFile, index: AstroIndex, sources: CssSource[], ctx: Ctx): CssSource | null {
  const scoped = sources.find((s) => s.kind === 'scoped' && s.file === file.rel);
  if (scoped) return scoped;
  // CSS imported by this file or by the layouts it sits in (nearest first), else any global file.
  const chainFiles = [file.rel, ...new Set((ctx.chains[0]?.ancestors ?? []).map((a) => a.file))];
  for (const f of chainFiles) {
    const doc = model.astro.find((d) => d.file.rel === f);
    for (const spec of [...(doc?.index.cssImports ?? [])].reverse()) {
      const rel = files.resolveImport(f, spec);
      const src = rel ? sources.find((s) => s.kind === 'file' && s.file === rel && s.base === 0) : undefined;
      if (src) return src;
    }
  }
  return sources.filter((s) => s.kind === 'file' && s.base === 0).pop() ?? null;
}

/** A selector for a new rule aimed at this element: its class, its id, or nearest classed ancestor + tag. */
function newRuleSelector(ctx: Ctx, el: ElementInfo): string | null {
  if (el.classes.length) return `.${el.classes[0]}`;
  if (el.idAttr && /^[A-Za-z][\w-]*$/.test(el.idAttr)) return `#${el.idAttr}`;
  for (const a of ctx.chains[0]?.ancestors ?? []) {
    if (a.file !== ctx.file) break;
    if (a.classes.length) return `.${a.classes[0]} ${el.tag}`;
    if (a.id && /^[A-Za-z][\w-]*$/.test(a.id)) return `#${a.id} ${el.tag}`;
  }
  return null;
}

interface Targets { analysis: Analysis; levels: Level[]; ambiguity: string | null; inheritedFrom?: string; notes: string[] }

function targetsFor(files: ProjectFiles, model: ProjectModel, file: SourceFile, index: AstroIndex, el: ElementInfo, sources: CssSource[], ctx: Ctx, property: string): Targets {
  const a = analyse(model, sources, ctx, el, property);
  const notes: string[] = [];
  if (a.ambiguity) return { analysis: a, levels: [], ambiguity: a.ambiguity, notes };
  const levels: Level[] = [];
  const w = a.winner;
  if (w) {
    const line = lineOf(w.src.fileContent, w.src.base + w.decl.start);
    // Follow var() references to the definitions that apply here.
    let ref = singleTokenRef(w.decl.value);
    const chain: Level[] = [];
    let guard = 0;
    let varCtx = ctx;
    while (ref && guard++ < 5) {
      const r = resolveVar(model, varCtx, ref);
      if (r.ambiguity || !r.def) { if (r.ambiguity) notes.push(r.ambiguity); break; }
      const d = r.def.cand;
      const root = isRootSelector(d.rule.selector) && !d.rule.media && d.src.kind === 'file';
      chain.push({ key: root ? 'token' : 'variant', label: root ? `Global design token ${ref} (changes everything that uses it)` : `Only the ${ref} value set by "${d.selector}" (this variant)`, file: d.src.file, line: lineOf(d.src.fileContent, d.src.base + d.decl.start), selector: d.rule.selector, prop: ref, currentValue: d.decl.value, src: d.src, ruleLoc: d.rule, decl: d.decl });
      ref = singleTokenRef(d.decl.value);
    }
    // Widest first: the deepest global token, then variant values (outermost first).
    const tokens = chain.filter((l) => l.key === 'token');
    const variants = chain.filter((l) => l.key === 'variant').reverse();
    levels.push(...tokens.slice(-1), ...variants);
    if (w.decl.prop !== property) levels.push({ key: 'rule', label: `This rule "${w.selector}" only (adds ${property} after its ${w.decl.prop} shorthand)`, file: w.src.file, line, selector: w.rule.selector, prop: property, currentValue: null, src: w.src, ruleLoc: w.rule, decl: null, addAfter: w.decl });
    else levels.push({ key: 'rule', label: `This rule "${w.selector}" only`, file: w.src.file, line, selector: w.rule.selector, prop: property, currentValue: w.decl.value, src: w.src, ruleLoc: w.rule, decl: w.decl });
    return { analysis: a, levels, ambiguity: null, notes };
  }
  // Nothing sets the property on the element: add to an existing rule for it, or create one.
  const inheritedFrom = INHERITED.has(property) ? inheritedSource(model, sources, ctx, el, property) : undefined;
  const selector = newRuleSelector(ctx, el);
  const sheet = stylesheetFor(files, model, file, index, sources, ctx);
  if (!selector || !sheet) {
    return { analysis: a, levels: [], ambiguity: !sheet ? 'No stylesheet Studio can write to for this element (no style block and no imported CSS file).' : 'Studio can\'t name this element in a new rule (no class, id, or classed parent in this file) and will not add inline styles.', inheritedFrom, notes };
  }
  const existing = listRules(sheet.css).find((r) => !r.media && !r.unsupportedNesting && r.selectors.length === 1 && r.selector === selector);
  const line = existing ? lineOf(sheet.fileContent, sheet.base + existing.start) : lineOf(sheet.fileContent, sheet.base + sheet.css.length);
  levels.push(existing
    ? { key: 'rule', label: `Add ${property} to the existing rule "${selector}"`, file: sheet.file, line, selector, prop: property, currentValue: null, src: sheet, ruleLoc: existing, decl: null }
    : { key: 'new-rule', label: `Create a new rule "${selector} { ${property}: … }" in ${sheet.file}`, file: sheet.file, line, selector, prop: property, currentValue: null, src: sheet, ruleLoc: null, decl: null, newSelector: selector });
  return { analysis: a, levels, ambiguity: null, inheritedFrom, notes };
}

const publicLevel = (l: Level): EditLevel => ({ key: l.key, label: l.label, file: l.file, line: l.line, selector: l.selector, prop: l.prop, currentValue: l.currentValue });

// ---------------------------------------------------------------------------------------------
// Browser confirmation: the rules the real browser matched for the selected element.

export interface ObservedRule { file: string | null; selector: string; media: string | null; prop: string; value: string; important: boolean }
export interface Observed { classes: string[]; rules: Record<string, ObservedRule[]>; unreadable?: number }

/** Selector text in one form for comparing source with the browser (quotes, pseudo-element colons, Astro scoping). */
export const canonicalSelector = (sel: string) => normaliseSelector(sel
  .replace(/\[data-astro-cid-[\w-]+\]/g, '').replace(/:where\(\.astro-[\w-]+\)/g, '')
  .replace(/\[\s*([\w-]+)\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*(i|s)?\s*\]/g, (_m, n, op, a, b, c, f) => `[${n}${op}"${a ?? b ?? c}"${f ? ' ' + f : ''}]`)
  .replace(/(^|[^:]):(before|after|first-line|first-letter)\b/g, '$1::$2'));

/** Narrows a looped element to the class set the browser shows. Refuses if it isn't one Studio predicted. */
function narrowToObserved(ctx: Ctx, el: ElementInfo, observed: Observed | undefined): { ctx: Ctx; problem: string | null } {
  if (!observed || !el.classVariants || el.classVariants.length < 2) return { ctx, problem: null };
  const known = new Set(el.classVariants.flat());
  const seen = [...new Set(observed.classes.filter((c) => known.has(c)))].sort();
  const match = el.classVariants.find((v) => [...v].sort().join(' ') === seen.join(' '));
  if (!match) return { ctx, problem: `The browser shows classes "${observed.classes.join(' ')}" that Studio did not predict for this element, so it will not guess.` };
  return { ctx: withClasses(ctx, match), problem: null };
}

/** Compares the source answer with what the browser matched. Any difference means refuse. */
function disagreement(property: string, a: Analysis, observed: Observed | undefined, toRel: (f: string | null) => string | null): string | null {
  if (observed?.unreadable) return `The browser has ${observed.unreadable} stylesheet(s) Studio can't read, so it can't confirm which rules apply. Studio won't edit.`;
  const seen = observed?.rules?.[property];
  if (!seen) return null;
  const props = [property, ...(SHORTHANDS[property] ?? [])];
  const browser = new Set(seen.filter((r) => r.media === null && props.includes(r.prop)).map((r) => `${toRel(r.file) ?? '(inline or unknown stylesheet)'}|${canonicalSelector(r.selector)}`));
  const source = new Set(a.matched.map((c) => `${c.src.file}|${canonicalSelector(c.rule.selector)}`));
  for (const b of browser) if (!source.has(b)) { const [f, sel] = b.split('|'); return `The browser applies a rule Studio's source analysis did not find ("${sel}" in ${f}). Studio won't edit until both agree.`; }
  for (const x of source) if (!browser.has(x)) { const [f, sel] = x.split('|'); return `Studio expected "${sel}" (${f}) to apply here, but the browser doesn't. Studio won't edit until both agree.`; }
  return null;
}

export function observedFileToRel(root: string): (f: string | null) => string | null {
  return (f) => {
    if (!f) return null;
    let clean = f.split('?')[0].replace(/\\/g, '/');
    try { clean = decodeURIComponent(clean); } catch { /* keep as is */ }
    if (clean.startsWith('/@fs/')) clean = clean.slice(4);
    const r = root.replace(/\\/g, '/').replace(/\/$/, '') + '/';
    const lower = process.platform === 'win32' || process.platform === 'darwin';
    const starts = (p: string) => (lower ? p.toLowerCase().startsWith(r.toLowerCase()) : p.startsWith(r));
    if (starts(clean)) return clean.slice(r.length);
    if (/^\/[A-Za-z]:\//.test(clean) && starts(clean.slice(1))) return clean.slice(1 + r.length);
    // A URL path served from the project root (e.g. /src/styles/site.css).
    if (clean.startsWith('/') && !clean.includes('/../')) return clean.slice(1);
    return `outside the project: ${clean.split('/').pop()}`;
  };
}

export function resolveProperty(files: ProjectFiles, file: SourceFile, index: AstroIndex, el: ElementInfo, property: string, sources = cssSourcesFor(files, file, index), model: ProjectModel = projectModel(files), observed?: Observed): ResolvedProp {
  const narrowed = narrowToObserved(ctxFor(model, file.rel, el), el, observed);
  const ctx = narrowed.ctx;
  sources = withChainStyles(sources, model, ctx);
  const t = targetsFor(files, model, file, index, el, sources, ctx, property);
  const winner = t.analysis.winner;
  const base: ResolvedProp = {
    property, declared: winner ? locate(winner) : null, token: null, inherited: false, target: '', editable: true,
    overriddenAt: mediaOverrides(sources, ctx, property),
    others: t.analysis.matched.slice(0, -1).map(locate), uncertain: t.analysis.uncertain.map(locate),
    levels: t.levels.map(publicLevel), defaultLevel: t.levels[0]?.key ?? null, notes: t.notes,
  };
  const tok = t.levels.find((l) => l.key === 'token');
  if (tok) base.token = { name: tok.prop, file: tok.file, line: tok.line, value: tok.currentValue ?? '' };
  const problem = narrowed.problem ?? t.ambiguity ?? disagreement(property, t.analysis, observed, observedFileToRel(files.root));
  if (problem || t.levels.length === 0) {
    base.ambiguity = problem ?? 'Studio found no safe place to make this change.';
    base.editable = false;
    base.reason = base.ambiguity;
    base.target = 'not editable';
    base.levels = [];
    base.defaultLevel = null;
    return base;
  }
  if (!winner && INHERITED.has(property)) { base.inherited = true; base.inheritedFrom = t.inheritedFrom; }
  base.target = t.levels[0].label;
  return base;
}

export function inspect(files: ProjectFiles, id: string, observed?: Observed): Inspection {
  const { file, index, el } = loadElement(files, id);
  let label: Label;
  let labelReason: string;
  const text = { editable: false, value: null as string | null, reason: '' };
  if (el.text.kind === 'static') { text.value = el.text.text; }

  if (el.isIsland) {
    label = 'island';
    labelReason = 'React island. Plain string props passed here can be edited; anything inside the component needs an agent.';
  } else if (el.context === 'repeated') {
    label = 'shared';
    labelReason = 'Generated by a loop: one line of source makes every copy. Text comes from data; style edits change every copy.';
    text.reason = 'Repeated element';
  } else if (el.text.kind === 'expression') {
    label = 'read only';
    labelReason = el.text.dataSource
      ? `Text comes from data (${el.text.dataSource}, expression "${el.text.expression}"). Edit the data file instead.`
      : `Text comes from code ("${el.text.expression}").`;
    text.reason = labelReason;
  } else if (el.text.kind === 'static') {
    label = 'editable text';
    labelReason = el.context === 'conditional' ? 'Static text inside a conditional block: it only shows when the condition is true.' : 'Static text written directly in this file.';
    text.editable = true;
    text.reason = 'Static text';
  } else if (el.text.kind === 'mixed') {
    label = 'style only';
    labelReason = 'Contains other elements or mixed content: style edits only. Text changes need an agent.';
    text.reason = 'Mixed content';
  } else {
    label = 'style only';
    labelReason = 'No direct text.';
    text.reason = 'No text';
  }
  if (el.attrs.some((a) => a.name === 'set:html' || a.name === 'set:text')) {
    label = 'read only';
    labelReason = 'Content is set by set:html or set:text from code.';
    text.editable = false;
  }

  let island: Inspection['island'] = null;
  if (el.isIsland) {
    island = {
      component: el.tag,
      importFrom: index.imports.get(el.tag) ?? null,
      props: el.attrs.filter((a) => a.kind !== 'spread' && !a.name.includes(':')).map((a) => ({ name: a.name, kind: a.kind, value: a.value, editable: a.kind === 'string' && el.context === 'static' })),
    };
  }

  const styles: Record<string, ResolvedProp> = {};
  if (!el.isIsland) {
    const sources = cssSourcesFor(files, file, index);
    const model = projectModel(files);
    for (const p of INSPECTED_PROPERTIES) styles[p] = resolveProperty(files, file, index, el, p, sources, model, observed);
  }
  return { id, file: file.rel, line: el.line, column: el.column, tag: el.tag, classes: el.classes, label, labelReason, context: el.context, text, island, styles };
}

// ---------------------------------------------------------------------------------------------
// Typed edit operations. Each produces splices against one file. Nothing is written here.

export interface PlannedOp { file: string; splices: Splice[]; summary: string; kind: 'text' | 'token' | 'declaration' | 'prop'; impact: Impact }

export type EditRequest =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'style'; id: string; property: string; value: string; media?: string | null; level?: LevelKey; observed?: Observed }
  | { kind: 'token'; file: string; name: string; value: string }
  | { kind: 'prop'; id: string; prop: string; value: string };

export function planEdit(files: ProjectFiles, req: EditRequest): PlannedOp {
  if (!req || typeof req !== 'object') throw new EditRefused('Malformed edit');
  switch (req.kind) {
    case 'text': return planText(files, req.id, req.text);
    case 'style': return planStyle(files, req.id, req.property, req.value, req.media ?? null, req.level, validObserved(req.observed));
    case 'token': return planToken(files, req.file, req.name, req.value);
    case 'prop': return planProp(files, req.id, req.prop, req.value);
    default: throw new EditRefused('Unknown edit kind');
  }
}

/** Observed data comes from the browser: accept only the expected shape and sizes. */
export function validObserved(o: unknown): Observed | undefined {
  if (o === undefined || o === null) return undefined;
  const bad = () => { throw new EditRefused('Malformed browser observation'); };
  if (typeof o !== 'object') bad();
  const x = o as { classes?: unknown; rules?: unknown };
  if (!Array.isArray(x.classes) || x.classes.length > 100 || !x.classes.every((c) => typeof c === 'string' && c.length <= 100)) bad();
  if (!x.rules || typeof x.rules !== 'object') bad();
  const unreadable = (o as { unreadable?: unknown }).unreadable;
  if (unreadable !== undefined && !(Number.isInteger(unreadable) && (unreadable as number) >= 0 && (unreadable as number) < 10000)) bad();
  const rules: Record<string, ObservedRule[]> = {};
  for (const [prop, list] of Object.entries(x.rules as Record<string, unknown>)) {
    if (!/^[a-z-]{1,40}$/.test(prop) || !Array.isArray(list) || list.length > 200) bad();
    rules[prop] = (list as unknown[]).map((r) => {
      const y = r as Record<string, unknown>;
      if (!y || typeof y !== 'object' || (y.file !== null && typeof y.file !== 'string') || typeof y.selector !== 'string' || (y.media !== null && typeof y.media !== 'string') || typeof y.prop !== 'string' || typeof y.value !== 'string') bad();
      return { file: (y.file as string | null)?.slice(0, 600) ?? null, selector: (y.selector as string).slice(0, 600), media: (y.media as string | null)?.slice(0, 200) ?? null, prop: (y.prop as string).slice(0, 60), value: (y.value as string).slice(0, 300), important: y.important === true };
    });
  }
  return { classes: x.classes as string[], rules, unreadable: (unreadable as number | undefined) ?? 0 };
}

function planText(files: ProjectFiles, id: string, text: unknown): PlannedOp {
  if (typeof text !== 'string' || text.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new EditRefused('Text must be under 2000 characters with no control characters');
  if (!text.trim()) throw new EditRefused('Text cannot be empty (removing content needs explicit confirmation, not supported yet)');
  const { file, index, el } = loadElement(files, id);
  const insp = inspect(files, id);
  if (!insp.text.editable) throw new EditRefused(`This text is ${insp.label}: ${insp.labelReason}`);
  if (el.text.kind !== 'static') throw new EditRefused('Not static text');
  const escaped = escapeAstroText(text.replace(/\r?\n/g, ' '));
  return { file: file.rel, kind: 'text', summary: `Text of <${el.tag}> at ${file.rel}:${el.line}`, splices: [{ start: el.text.start, end: el.text.end, text: escaped }], impact: elementImpact(file, index, el, 'Changes its text.') };
}

export function planToken(files: ProjectFiles, rel: string, name: string, value: string, model: ProjectModel = projectModel(files)): PlannedOp {
  validateTokenName(name);
  const v = validateCssValue(value);
  const f = files.read(rel);
  const all = tokenDefinitions(model, name);
  if (all.length !== 1) throw new EditRefused(`${name} is defined in ${all.length} places${all.length ? ` (${all.map((d) => `${d.file}:${d.line}`).join(', ')})` : ''}. Studio only edits a token by name when it has exactly one definition; select an element to edit the definition that applies to it.`);
  const defs = findTokenDefs(f.content, name);
  if (defs.length !== 1 || all[0].file !== f.rel) throw new EditRefused(`${name} is not defined on :root in ${rel}`);
  return { file: f.rel, kind: 'token', summary: `Token ${name} in ${f.rel}`, splices: [spliceDeclValue(defs[0].decl, v)], impact: tokenImpact(model, name, all[0]) };
}

function shift(s: Splice, base: number): Splice { return { start: s.start + base, end: s.end + base, text: s.text }; }

/** A not-yet-existing rule, for impact purposes. */
function virtualRule(selector: string, media: string | null): RuleLoc {
  return { selector, selectors: [selector], media, unsupportedNesting: false, start: 0, end: 0, decls: [], rule: null as never };
}

function withOverrides(impact: Impact, overriddenAt: Located[], media: string | null): Impact {
  if (media === null && overriddenAt.length) {
    impact.overriddenAt = overriddenAt.map((o) => ({ file: o.file, line: o.line, selector: o.selector, media: o.media, prop: o.prop, value: o.value, kind: o.kind }));
    impact.notes.push(`For the selected element this is overridden at some screen widths: ${overriddenAt.map((o) => `@media ${o.media} "${o.selector}" sets ${o.prop}: ${o.value} (${o.file}:${o.line})`).join('; ')}.`);
  }
  return impact;
}

/** Other definitions of a token (other selectors or breakpoints) that this edit does NOT change. */
function otherDefinitionsNote(model: ProjectModel, name: string, editedFile: string, editedLine: number): string | null {
  const others = tokenDefinitions(model, name).filter((d) => !(d.file === editedFile && d.line === editedLine));
  return others.length ? `${name} is also set by ${others.map((d) => `"${d.selector}"${d.media ? ` @media ${d.media}` : ''} (${d.file}:${d.line})`).join('; ')}; those values are not changed.` : null;
}

function planStyle(files: ProjectFiles, id: string, property: string, value: string, media: string | null, levelKey?: LevelKey, observed?: Observed): PlannedOp {
  validateProperty(property);
  const v = validateCssValue(value);
  const mediaNorm = media == null ? null : normaliseMedia(String(media));
  if (mediaNorm !== null && !/^\((max|min)-width: \d{3,4}px\)$/.test(mediaNorm)) throw new EditRefused('Only (max-width: Npx) or (min-width: Npx) breakpoints are supported');
  if (levelKey !== undefined && !['token', 'variant', 'rule', 'new-rule'].includes(levelKey)) throw new EditRefused('Unknown edit level');
  const { file, index, el } = loadElement(files, id);
  if (el.isIsland) throw new EditRefused('Styles inside a React island need an agent');
  const model = projectModel(files);
  const narrowed = narrowToObserved(ctxFor(model, file.rel, el), el, observed);
  if (narrowed.problem) throw new EditRefused(narrowed.problem);
  const ctx = narrowed.ctx;
  const sources = withChainStyles(cssSourcesFor(files, file, index), model, ctx);
  const t = targetsFor(files, model, file, index, el, sources, ctx, property);
  if (t.ambiguity) throw new EditRefused(t.ambiguity);
  const problem = disagreement(property, t.analysis, observed, observedFileToRel(files.root));
  if (problem) throw new EditRefused(problem);
  const overriddenAt = mediaOverrides(sources, ctx, property);
  const winner = t.analysis.winner;

  if (mediaNorm === null) {
    const level = levelKey ? t.levels.find((l) => l.key === levelKey) : t.levels[0];
    if (!level) throw new EditRefused(levelKey ? `That level (${levelKey}) isn't available for ${property} on this element.` : 'Studio found no safe place to make this change.');
    if (level.key === 'token') {
      // Edits the definition that applies to this element. Other definitions (other selectors or
      // breakpoints) are listed in the impact and left unchanged.
      const impact = tokenImpact(model, level.prop, { file: level.file, line: level.line, selector: level.selector, media: null, prop: level.prop, value: level.currentValue ?? '', kind: 'file' });
      const note = otherDefinitionsNote(model, level.prop, level.file, level.line);
      if (note) impact.notes.push(note);
      withOverrides(impact, overriddenAt, null);
      return { file: level.file, kind: 'token', summary: `Token ${level.prop} in ${level.file}:${level.line}`, splices: [shift(spliceDeclValue(level.decl!, v), level.src.base)], impact };
    }
    if (level.key === 'variant') {
      const loc = locationOf(level.src, level.ruleLoc!, level.decl!.start, level.prop, level.decl!.value);
      const impact = ruleImpact(model, level.src, level.ruleLoc!, loc, `Sets ${level.prop} to ${v} for "${level.selector}" only; the global palette is not changed.`);
      impact.scope = 'rule';
      const note = otherDefinitionsNote(model, level.prop, level.file, level.line);
      if (note) impact.notes.push(note);
      withOverrides(impact, overriddenAt, null);
      return { file: level.file, kind: 'declaration', summary: `${level.prop} in "${level.selector}" (${level.file}:${level.line})`, splices: [shift(spliceDeclValue(level.decl!, v), level.src.base)], impact };
    }
    if (level.key === 'rule' && level.decl) {
      const loc = locationOf(level.src, level.ruleLoc!, level.decl.start, level.decl.prop, level.decl.value);
      const tokenNote = singleTokenRef(level.decl.value) ? ` (replaces ${level.decl.value} in this rule; the token itself is not changed)` : '';
      const impact = withOverrides(ruleImpact(model, level.src, level.ruleLoc!, loc, `Changes ${property} from ${level.decl.value} to ${v}${tokenNote}.`), overriddenAt, null);
      return { file: level.file, kind: 'declaration', summary: `${property} in "${level.selector}" (${loc.file}:${loc.line})`, splices: [shift(spliceDeclValue(level.decl, v), level.src.base)], impact };
    }
    if (level.key === 'rule' && level.addAfter) {
      const loc = locationOf(level.src, level.ruleLoc!, level.addAfter.start, level.addAfter.prop, level.addAfter.value);
      const impact = withOverrides(ruleImpact(model, level.src, level.ruleLoc!, loc, `Adds ${property}: ${v} after the ${level.addAfter.prop} shorthand.`), overriddenAt, null);
      return { file: level.file, kind: 'declaration', summary: `Add ${property} after ${level.addAfter.prop} in "${level.selector}" (${level.file})`, splices: [shift(spliceAddDecl(level.src.css, level.ruleLoc!, property, v, level.addAfter), level.src.base)], impact };
    }
    // Add to an existing rule for this element, or create a new one (shown in the diff).
    const sel = level.selector;
    const existing = level.ruleLoc;
    const splice = existing ? spliceAddDecl(level.src.css, existing, property, v) : spliceAppendRule(level.src.css, sel, property, v, null);
    const loc: SourceLocation = { file: level.file, line: lineOf(level.src.fileContent, level.src.base + splice.start), selector: sel, media: null, prop: property, value: v, kind: level.src.kind };
    const impact = withOverrides(ruleImpact(model, level.src, existing ?? virtualRule(sel, null), loc, existing ? `Adds ${property}: ${v} to the existing rule.` : `Creates a new rule "${sel} { ${property}: ${v} }".`), overriddenAt, null);
    if (t.inheritedFrom) impact.notes.push(`Currently ${t.inheritedFrom}. The new declaration overrides that only for elements matching "${sel}".`);
    return { file: level.file, kind: 'declaration', summary: existing ? `${property} added to "${sel}" (${level.file})` : `New rule "${sel}" with ${property} (${level.file})`, splices: [shift(splice, level.src.base)], impact };
  }

  // Breakpoint override: same selector as the base rule, inside @media, in the same stylesheet.
  const fallback = t.levels.find((l) => l.key === 'new-rule' || (l.key === 'rule' && !l.decl && !l.addAfter));
  const selector = winner && winner.rule.selectors.length === 1 ? winner.selector : fallback ? fallback.selector : null;
  if (!selector) throw new EditRefused('No selector to target for a breakpoint override');
  // The override lives in the same stylesheet as the base rule, so it sits after it in the cascade.
  const src: CssSource | undefined = winner ? winner.src : fallback?.src;
  if (!src) throw new EditRefused('No style block or CSS file to hold the breakpoint override');
  const existing = listRules(src.css).find((r) => r.media === mediaNorm && !r.unsupportedNesting && r.selectors.length === 1 && r.selector === selector);
  let splice: Splice;
  if (existing) {
    const decl = existing.decls.filter((d) => d.prop === property).pop();
    splice = decl ? spliceDeclValue(decl, v) : spliceAddDecl(src.css, existing, property, v);
  } else {
    splice = spliceAddRuleInMedia(src.css, mediaNorm, selector, property, v) ?? spliceAppendRule(src.css, selector, property, v, mediaNorm);
  }
  const loc: SourceLocation = { file: src.file, line: lineOf(src.fileContent, src.base + splice.start), selector, media: mediaNorm, prop: property, value: v, kind: src.kind };
  const impact = ruleImpact(model, src, existing ?? virtualRule(selector, mediaNorm), loc, `Sets ${property}: ${v} only at screen widths matching ${mediaNorm}.`);
  impact.notes.push(`Wider or narrower screens outside ${mediaNorm} are not affected.`);
  return { file: src.file, kind: 'declaration', summary: `${property} on "${selector}" at @media ${mediaNorm} (${src.file})`, splices: [shift(splice, src.base)], impact };
}

function planProp(files: ProjectFiles, id: string, prop: string, value: unknown): PlannedOp {
  const { file, index, el } = loadElement(files, id);
  if (!el.isIsland) throw new EditRefused('Prop edits are only for React island usages');
  if (el.context !== 'static') throw new EditRefused('This island is inside a loop or condition; prop edits need an agent');
  const attr = el.attrs.find((a) => a.name === prop);
  if (!attr) throw new EditRefused(`No prop "${prop}" on <${el.tag}>. Adding props needs an agent.`);
  if (attr.kind !== 'string' || attr.valueStart == null || attr.valueEnd == null) throw new EditRefused(`Prop "${prop}" is an expression ({...}); only plain string props are editable`);
  if (typeof value !== 'string' || value.length > 300 || /["'{}<>&\\\u0000-\u001f]/.test(value)) throw new EditRefused('Prop text cannot contain quotes, braces, < > & or backslashes');
  return { file: file.rel, kind: 'prop', summary: `Prop ${prop} of <${el.tag}> at ${file.rel}:${el.line}`, splices: [{ start: attr.valueStart, end: attr.valueEnd, text: value }], impact: elementImpact(file, index, el, `Changes the ${prop} prop passed to this ${el.tag} island only.`) };
}

/** Source locations whose value uses a token (directly or via another token). */
export function tokenUsage(files: ProjectFiles, name: string): { token: string; locations: Located[] } {
  validateTokenName(name);
  const { uses } = tokenUsers(projectModel(files), name);
  return { token: name, locations: uses.map((u) => ({ ...locationOf(u.src, u.rule, u.declStart, u.prop, u.value), kind: u.src.kind })) };
}
