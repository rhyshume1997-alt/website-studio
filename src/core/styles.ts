// Inspection and edit planning. Given an element ID from the preview, works out what the
// element is, whether it can be edited, and where each style value really comes from.
// Edit target order (approved): CSS token first, then the component's scoped <style> block,
// then a named CSS file. Never inline style="".
import {
  listRules, findTokenDefs, singleTokenRef, selectorMatches, specificity, compareSpecificity,
  validateCssValue, validateProperty, validateTokenName, spliceDeclValue, spliceAddDecl,
  spliceAppendRule, spliceAddRuleInMedia, normaliseMedia, normaliseSelector, SHORTHANDS, INHERITED, tokenRefs,
  spliceAddDecls, spliceAppendRuleDecls, spliceAddRuleInMediaDecls,
  type ElementDesc, type RuleLoc, type DeclLoc, type Splice, type DeclPair,
} from './css.ts';
import { createHash } from 'node:crypto';
import { parseId, lineOf, escapeAstroText, type ElementInfo, type AstroIndex } from './astro-source.ts';
import type { ProjectFiles, SourceFile } from './project.ts';
import { projectModel, tokenDefinitions, tokenImpact, tokenUsers, ruleImpact, elementImpact, locationOf, hasDynamicClass, ctxFor, elementsForRule, type Impact, type ProjectModel, type SourceLocation } from './impact.ts';
import { matchIn, ancestorCtx, withClasses, type Ctx } from './context.ts';
import { PathRefused } from './paths.ts';
import { detectTailwind, isKnownUtility, classTokens } from './tailwind.ts';

export class EditRefused extends Error {
  readonly reason: string;
  constructor(reason: string) { super(reason); this.reason = reason; }
}

export type Label = 'editable text' | 'style only' | 'shared' | 'read only' | 'needs agent' | 'island' | 'component';

export interface CssSource { file: string; kind: 'scoped' | 'file'; base: number; css: string; fileContent: string; order: number; styleIndex: number | null }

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
  /** A component usage: a React island (hydrated) or a marked usage rendered on the server only. */
  island: null | { component: string; importFrom: string | null; hydrated: boolean; props: { name: string; kind: string; value: string | null; editable: boolean }[] };
  styles: Record<string, ResolvedProp>;
  /**
   * Tailwind class editing (slice C2): present when the project uses Tailwind and the element
   * (or component usage) has a class or className attribute.
   */
  tailwind: null | { version: string | null; attr: string; value: string | null; editable: boolean; reason: string };
}

export const INSPECTED_PROPERTIES = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'padding', 'margin', 'gap', 'display', 'width', 'max-width', 'border-radius', 'box-shadow', 'opacity'];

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
    out.push({ file: f.rel, kind: 'file', base: 0, css: f.content, fileContent: f.content, order: order++, styleIndex: null });
  }
  for (const s of index.styles) {
    if (s.lang && s.lang !== 'css') continue;
    out.push({ file: file.rel, kind: s.isGlobal ? 'file' : 'scoped', base: s.contentStart, css: file.content.slice(s.contentStart, s.contentEnd), fileContent: file.content, order: order++, styleIndex: s.index });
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

export type LevelKey = 'token' | 'variant' | 'rule' | 'new-rule' | 'shared';
export const LEVEL_KEYS: LevelKey[] = ['token', 'variant', 'rule', 'new-rule', 'shared'];
export interface EditLevel { key: LevelKey; label: string; file: string; line: number; selector: string; prop: string; currentValue: string | null }
interface Level extends EditLevel { src: CssSource; ruleLoc: RuleLoc | null; decl: DeclLoc | null; addAfter?: DeclLoc; newSelector?: string }

/** CSS files imported by a file (resolved, project-relative). */
function importsOf(files: ProjectFiles, model: ProjectModel, rel: string): string[] {
  const doc = model.astro.find((d) => d.file.rel === rel);
  return (doc?.index.cssImports ?? []).map((spec) => files.resolveImport(rel, spec)).filter((x): x is string => !!x);
}

/**
 * Stylesheets Studio may add to for this element: its own component's style blocks, and CSS files
 * that are imported on every route to the element (by its file or the layouts around it). A file
 * imported on only some routes is left out, so a new rule can't silently miss some pages.
 */
function writableSheets(files: ProjectFiles, model: ProjectModel, file: SourceFile, sources: CssSource[], ctx: Ctx): CssSource[] {
  const own = sources.filter((s) => s.kind === 'scoped' && s.file === file.rel);
  const perChain = (ctx.chains.length ? ctx.chains : [{ ancestors: [], complete: false }]).map((c) => {
    const fs = [file.rel, ...new Set(c.ancestors.map((x) => x.file))];
    return new Set(fs.flatMap((f) => importsOf(files, model, f)));
  });
  const common = [...perChain[0]].filter((rel) => perChain.every((set) => set.has(rel)));
  const css = common.map((rel) => sources.find((s) => s.kind === 'file' && s.file === rel && s.styleIndex === null)).filter((x): x is CssSource => !!x);
  return [...own, ...css];
}

/** Where a brand-new rule goes: the component's own style block, else the nearest stylesheet imported on every route. */
function newRuleSheet(files: ProjectFiles, model: ProjectModel, file: SourceFile, writable: CssSource[], ctx: Ctx): CssSource | null {
  const scoped = writable.find((s) => s.kind === 'scoped');
  if (scoped) return scoped;
  const order = [file.rel, ...new Set((ctx.chains[0]?.ancestors ?? []).map((a) => a.file))];
  for (const f of order) {
    for (const rel of [...importsOf(files, model, f)].reverse()) {
      const src = writable.find((s) => s.kind === 'file' && s.file === rel);
      if (src) return src;
    }
  }
  return null;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join(' ') === [...b].sort().join(' ');

/**
 * For an element repeated by a loop with different class lists: the class lists of the OTHER
 * copies. Unknown (null) when Studio doesn't know which copy was selected.
 */
function otherCopies(ctx: Ctx, el: ElementInfo): string[][] | null {
  if (!el.classVariants || el.classVariants.length < 2) return [];
  if (ctx.desc.classVariants !== undefined) return null;
  return el.classVariants.filter((v) => !sameSet(v, ctx.desc.classes));
}

/** A selector for a new rule that reaches this element (and, for a loop, only copies like it). */
function newRuleSelector(ctx: Ctx, el: ElementInfo, others: string[][] | null): string | null {
  if (others === null) return null;
  if (others.length) {
    const own = ctx.desc.classes.filter((c) => others.every((o) => !o.includes(c)));
    return own.length ? `.${own[0]}` : null;
  }
  if (el.classes.length) return `.${el.classes[0]}`;
  if (el.idAttr && /^[A-Za-z][\w-]*$/.test(el.idAttr)) return `#${el.idAttr}`;
  for (const a of ctx.chains[0]?.ancestors ?? []) {
    if (a.file !== ctx.file) break;
    if (a.classes.length) return `.${a.classes[0]} ${el.tag}`;
    if (a.id && /^[A-Za-z][\w-]*$/.test(a.id)) return `#${a.id} ${el.tag}`;
  }
  return null;
}

/** True when the selector's last part names the element by class or id (not `*`, `p` or `main h1`). */
function namesElement(selector: string): boolean {
  const flat = selector.replace(/\([^()]*\)/g, '()').replace(/\[[^\]]*\]/g, '[]');
  const subject = flat.split(/\s*[\s>+~]\s*/).filter(Boolean).pop() ?? '';
  return /[.#][\w-]/.test(subject);
}

interface AddCandidate { src: CssSource; rule: RuleLoc; count: number; spec: [number, number, number]; shared: boolean }

/** Existing rules that certainly reach this element and could hold a new declaration. */
function addCandidates(model: ProjectModel, writable: CssSource[], ctx: Ctx, others: string[][] | null): AddCandidate[] {
  const out: AddCandidate[] = [];
  for (const src of writable) {
    for (const rule of listRules(src.css)) {
      if (rule.media || rule.unsupportedNesting || rule.selectors.length !== 1 || !namesElement(rule.selector)) continue;
      if (matchIn(rule.selector, src.kind, src.file, ctx) !== 'yes') continue;
      const shared = others === null ? true : others.some((v) => matchIn(rule.selector, src.kind, src.file, withClasses(ctx, v)) !== 'no');
      out.push({ src, rule, count: elementsForRule(model, src, rule).elements.length, spec: specificity(rule.selector), shared });
    }
  }
  // Narrowest first: fewest elements, then most specific, then latest.
  return out.sort((x, y) => x.count - y.count || compareSpecificity(y.spec, x.spec) || (y.src.order - x.src.order) || (y.rule.start - x.rule.start));
}

interface Targets { analysis: Analysis; levels: Level[]; defaultKey: LevelKey | null; ambiguity: string | null; inheritedFrom?: string; notes: string[] }

function targetsFor(files: ProjectFiles, model: ProjectModel, file: SourceFile, index: AstroIndex, el: ElementInfo, sources: CssSource[], ctx: Ctx, property: string): Targets {
  const a = analyse(model, sources, ctx, el, property);
  const notes: string[] = [];
  if (a.ambiguity) return { analysis: a, levels: [], defaultKey: null, ambiguity: a.ambiguity, notes };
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
    return { analysis: a, levels, defaultKey: levels[0].key, ambiguity: null, notes };
  }
  // Nothing sets the property on the element. Prefer the narrowest existing rule that certainly
  // reaches it (and, for a loop, only copies like the selected one); else a new narrow rule. A rule
  // that also reaches the other copies is offered separately as "shared", never as the default.
  const inheritedFrom = INHERITED.has(property) ? inheritedSource(model, sources, ctx, el, property) : undefined;
  const writable = writableSheets(files, model, file, sources, ctx);
  const others = otherCopies(ctx, el);
  const cands = addCandidates(model, writable, ctx, others);
  const narrow = cands.filter((c) => !c.shared);
  const shared = cands.filter((c) => c.shared);
  const lineAt = (src: CssSource, off: number) => lineOf(src.fileContent, src.base + off);
  const reasons: string[] = [];
  if (narrow.length) {
    const [best, next] = narrow;
    if (next && next.count === best.count && compareSpecificity(next.spec, best.spec) === 0 && next.rule.selector !== best.rule.selector) {
      reasons.push(`Two existing rules fit equally well ("${best.rule.selector}" and "${next.rule.selector}"), so Studio will not choose one for you.`);
    } else {
      levels.push({ key: 'rule', label: `Add ${property} to "${best.rule.selector}" (${best.count === 1 ? 'only this element' : `${best.count} elements`})`, file: best.src.file, line: lineAt(best.src, best.rule.start), selector: best.rule.selector, prop: property, currentValue: null, src: best.src, ruleLoc: best.rule, decl: null });
    }
  } else {
    const selector = newRuleSelector(ctx, el, others);
    const sheet = newRuleSheet(files, model, file, writable, ctx);
    if (selector && sheet) {
      levels.push({ key: 'new-rule', label: `Create a new rule "${selector} { ${property}: … }" in ${sheet.file}`, file: sheet.file, line: lineAt(sheet, sheet.css.length), selector, prop: property, currentValue: null, src: sheet, ruleLoc: null, decl: null, newSelector: selector });
    } else if (!sheet) {
      reasons.push('No stylesheet is loaded on every page that shows this element (no style block of its own), so Studio won\'t guess where a new rule would take effect.');
    } else if (others === null) {
      reasons.push('This element is repeated by a loop with different classes, and Studio doesn\'t know which copy was selected.');
    } else if (others.length) {
      reasons.push('This copy has no class of its own that the other copies lack, so a new rule would change them too.');
    } else {
      reasons.push('Studio can\'t name this element in a new rule (no class, id, or classed parent in this file) and will not add inline styles.');
    }
  }
  if (shared.length && others !== null && others.length) {
    const sc = shared[0];
    levels.push({ key: 'shared', label: `Shared: add to "${sc.rule.selector}", which also changes the other copies of this element (${sc.count} element${sc.count === 1 ? '' : 's'})`, file: sc.src.file, line: lineAt(sc.src, sc.rule.start), selector: sc.rule.selector, prop: property, currentValue: null, src: sc.src, ruleLoc: sc.rule, decl: null });
  }
  if (!levels.length) return { analysis: a, levels, defaultKey: null, ambiguity: reasons[0] ?? 'Studio found no safe place to add this.', inheritedFrom, notes };
  const defaultKey = levels.find((l) => l.key !== 'shared')?.key ?? null;
  if (!defaultKey) notes.push(reasons[0] ?? 'Only a shared rule can hold this change.', 'Choose the shared option explicitly if you want every copy to change.');
  return { analysis: a, levels, defaultKey, ambiguity: null, inheritedFrom, notes };
}

const publicLevel = (l: Level): EditLevel => ({ key: l.key, label: l.label, file: l.file, line: l.line, selector: l.selector, prop: l.prop, currentValue: l.currentValue });

// ---------------------------------------------------------------------------------------------
// Browser confirmation: the rules the real browser matched for the selected element.

export interface ObservedRule { file: string | null; selector: string; media: string | null; prop: string; value: string; important: boolean; state?: boolean }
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
  if (!observed) return null;
  const seen = observed.rules?.[property];
  if (!seen) return `The browser's report doesn't cover ${property}, so Studio can't confirm which rules apply. Select the element again.`;
  const props = [property, ...(SHORTHANDS[property] ?? [])];
  const browser = new Set(seen.filter((r) => r.media === null && !r.state && props.includes(r.prop)).map((r) => `${toRel(r.file) ?? '(inline or unknown stylesheet)'}|${canonicalSelector(r.selector)}`));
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
    levels: t.levels.map(publicLevel), defaultLevel: t.defaultKey, notes: t.notes,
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
  base.target = t.levels.find((l) => l.key === t.defaultKey)?.label ?? 'Choose where the change goes: only a shared rule can hold it.';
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
  } else if (el.usage) {
    label = 'component';
    labelReason = 'Component usage, rendered on the server. Plain string props and plain text between the tags can be edited here; anything inside the component needs an agent.';
    if (el.text.kind === 'static') { text.editable = true; text.reason = 'Plain text passed to the component'; }
    else text.reason = el.text.kind === 'none' ? 'No text between the tags' : 'Text between the tags is not plain text';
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
  if (el.isIsland || el.usage) {
    island = {
      component: el.tag,
      importFrom: index.imports.get(el.tag) ?? null,
      hydrated: el.isIsland,
      props: el.attrs.filter((a) => a.kind !== 'spread' && !a.name.includes(':') && a.name !== 'slot').map((a) => ({ name: a.name, kind: a.kind, value: a.value, editable: a.kind === 'string' && el.context === 'static' })),
    };
  }

  const styles: Record<string, ResolvedProp> = {};
  if (!el.isIsland && !el.usage) {
    const sources = cssSourcesFor(files, file, index);
    const model = projectModel(files);
    for (const p of INSPECTED_PROPERTIES) styles[p] = resolveProperty(files, file, index, el, p, sources, model, observed);
  }
  return { id, file: file.rel, line: el.line, column: el.column, tag: el.tag, classes: el.classes, label, labelReason, context: el.context, text, island, styles, tailwind: tailwindFor(files, el) };
}

/** Where an element's classes are written: class on elements, className or class on components. */
function classAttrOf(el: ElementInfo) {
  const names = el.isComponent ? ['className', 'class'] : ['class'];
  return el.attrs.find((a) => names.includes(a.name)) ?? null;
}

function tailwindFor(files: ProjectFiles, el: ElementInfo): Inspection['tailwind'] {
  const attr = classAttrOf(el);
  if (!attr) return null;
  const tw = detectTailwind(files);
  if (!tw) return null;
  const base = { version: tw.version, attr: attr.name, value: attr.kind === 'string' ? attr.value : null };
  if (el.isIsland) return { ...base, editable: false, reason: 'React island: change its className in Component props.' };
  if (el.isComponent && !el.usage) return { ...base, editable: false, reason: 'This component usage is not selectable for edits (see the label).' };
  if (attr.kind !== 'string') return { ...base, editable: false, reason: `The ${attr.name} is an expression ({...}); class edits need an agent.` };
  if (el.context !== 'static') return { ...base, editable: false, reason: 'Inside a loop or condition: one class string makes every copy, so class edits need an agent for now.' };
  if (el.attrs.some((a) => a.name === 'class:list')) return { ...base, editable: false, reason: 'Classes also come from class:list; class edits need an agent.' };
  // Studio can't tell whether every page that shows this element loads Tailwind's CSS, so it only
  // edits class strings that already use Tailwind utilities.
  if (!classTokens(attr.value ?? '').some(isKnownUtility)) return { ...base, editable: false, reason: 'No Tailwind utilities on this element yet. Adding the first one needs an agent: Studio cannot tell whether this page loads Tailwind.' };
  return { ...base, editable: true, reason: `Tailwind ${tw.version ?? '(version unknown)'} found (${tw.cssFile}). Classes are changed as whole words in the ${attr.name} string; no CSS is written.` };
}

/**
 * C2: replace the class string of an element or component usage in a Tailwind project. Classes
 * can be removed freely; every added class must be a Tailwind utility from Studio's known list.
 */
function planClasses(files: ProjectFiles, id: string, value: unknown): PlannedOp {
  const { file, index, el } = loadElement(files, id);
  if (typeof value !== 'string' || value.length > 500 || /["'`{}<>&\\\u0000-\u001f]/.test(value)) throw new EditRefused('Classes cannot contain quotes, braces, < > & or backslashes (500 characters at most)');
  const tw = tailwindFor(files, el);
  if (!tw) throw new EditRefused('Class edits are only for Tailwind projects, on elements with a class or className attribute');
  if (!tw.editable) throw new EditRefused(tw.reason);
  const attr = classAttrOf(el)!;
  const before = classTokens(attr.value ?? '');
  const after = classTokens(value);
  if (!after.length) throw new EditRefused('Removing every class needs an agent');
  const added = after.filter((c) => !before.includes(c));
  const unknown = added.filter((c) => !isKnownUtility(c));
  if (unknown.length) throw new EditRefused(`Not a Tailwind utility Studio knows: ${unknown.slice(0, 5).join(', ')}. Studio adds spacing, sizing, radius, colour, font size and weight, border, shadow and layout utilities.`);
  const removed = before.filter((c) => !after.includes(c));
  if (!added.length && !removed.length && before.join(' ') === after.join(' ')) throw new EditRefused('No change');
  const what = [removed.length ? `removes ${removed.join(' ')}` : '', added.length ? `adds ${added.join(' ')}` : ''].filter(Boolean).join(', ') || 'reorders the classes';
  return { file: file.rel, kind: 'classes', summary: `Classes of <${el.tag}> at ${file.rel}:${el.line}`, splices: [{ start: attr.valueStart!, end: attr.valueEnd!, text: after.join(' ') }], impact: elementImpact(file, index, el, `Changes the ${attr.name} of this ${el.isComponent ? `${el.tag} usage` : 'element'} only: ${what}.`) };
}

// ---------------------------------------------------------------------------------------------
// Typed edit operations. Each produces splices against one file. Nothing is written here.

/**
 * What a CSS edit does, in terms Studio can undo without line positions: set an existing
 * declaration, add one to an existing rule, or create a rule. `ordinal` tells same-selector rules apart.
 */
export interface CssOp { file: string; styleIndex: number | null; kind: 'set' | 'add' | 'new-rule'; selector: string; media: string | null; ordinal: number; prop: string; value: string; from?: string; createdMedia?: boolean }

/** A pending insertion; several for the same place are written as one (see planEdits). */
interface InsertPlan { key: string; base: number; css: string; mode: 'add' | 'new' | 'media-rule'; rule?: RuleLoc; after?: DeclLoc; selector: string; media: string | null; decls: DeclPair[] }

/**
 * The exact declaration an edit will change, for the browser check (probe): the bridge sets a test
 * value there and confirms the element really changes. `key` ties the check to the file contents.
 */
export interface EditTarget {
  key: string; file: string; styleIndex: number | null; action: 'set' | 'add' | 'new-rule';
  selector: string; media: string | null; ordinal: number; prop: string; expected: string | null;
  /** The element's property that should change (e.g. background-color when --card-bg is edited). */
  property: string; inMedia: boolean;
  /** A component-scoped style block (Astro adds a scope attribute to its selectors). */
  scoped: boolean;
  /** The declaration is added after a shorthand in the same rule (e.g. background-color after background). */
  afterShorthand: boolean;
}

export interface PlannedOp {
  file: string; splices: Splice[]; summary: string; kind: 'text' | 'token' | 'declaration' | 'prop' | 'classes'; impact: Impact;
  impacts?: Impact[]; cssOps?: CssOp[]; insert?: InsertPlan; target?: EditTarget;
}

export type EditRequest =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'style'; id: string; property: string; value: string; media?: string | null; level?: LevelKey; observed?: Observed; confirm?: Confirmation }
  | { kind: 'token'; file: string; name: string; value: string }
  | { kind: 'prop'; id: string; prop: string; value: string }
  | { kind: 'classes'; id: string; value: string };

/** The browser's answer for one EditTarget (bridge.js probe). */
export interface Confirmation { key: string; result: 'wins' | 'loses' | 'not-found' | 'stale' | 'error'; detail?: string }

/**
 * 'propose': a browser-backed style edit (one with `observed`) must carry a confirmation for exactly
 * the planned target, or it is refused. 'impact': planning only, to show impact and get the target.
 */
export type PlanMode = 'propose' | 'impact';

export function planEdit(files: ProjectFiles, req: EditRequest, mode: PlanMode = 'propose'): PlannedOp {
  if (!req || typeof req !== 'object') throw new EditRefused('Malformed edit');
  switch (req.kind) {
    case 'text': return planText(files, req.id, req.text);
    case 'style': {
      const observed = validObserved(req.observed);
      const op = planStyle(files, req.id, req.property, req.value, req.media ?? null, req.level, observed);
      if (observed && mode === 'propose') checkConfirmation(op, req.confirm);
      return op;
    }
    case 'token': return planToken(files, req.file, req.name, req.value);
    case 'prop': return planProp(files, req.id, req.prop, req.value);
    case 'classes': return planClasses(files, req.id, req.value);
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
      return { file: (y.file as string | null)?.slice(0, 600) ?? null, selector: (y.selector as string).slice(0, 600), media: (y.media as string | null)?.slice(0, 200) ?? null, prop: (y.prop as string).slice(0, 60), value: (y.value as string).slice(0, 300), important: y.important === true, state: y.state === true };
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

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** Position of a rule among rules with the same selector and media in its stylesheet. */
function ordinalOf(css: string, rule: RuleLoc): number {
  return listRules(css).filter((r) => r.selector === rule.selector && r.media === rule.media).findIndex((r) => r.start === rule.start);
}
const countSame = (css: string, selector: string, media: string | null) => listRules(css).filter((r) => r.selector === selector && r.media === media).length;

function makeTarget(src: CssSource, t: Omit<EditTarget, 'key' | 'file' | 'styleIndex' | 'scoped' | 'afterShorthand'> & { afterShorthand?: boolean }): EditTarget {
  const body = { file: src.file, styleIndex: src.styleIndex, scoped: src.kind === 'scoped', ...t, afterShorthand: t.afterShorthand ?? false };
  return { key: sha(JSON.stringify([sha(src.fileContent), body])), ...body };
}

const COLOUR_PROPS = new Set(['color', 'background-color', 'border-color']);
function normValue(v: string): string {
  let x = v.trim().toLowerCase().replace(/\s+/g, ' ');
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(x);
  if (m) x = `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`;
  return x;
}

/**
 * Prefer the site's own design tokens: if the new value is exactly the value of one global token
 * of the right kind (a colour, a spacing or a radius token), write var(--token) instead of repeating it.
 */
function preferToken(model: ProjectModel, property: string, v: string): { value: string; note: string | null } {
  if (/var\(/i.test(v)) return { value: v, note: null };
  const want = normValue(v);
  const kind = COLOUR_PROPS.has(property) ? 'colour' : /^(padding|margin|gap|row-gap|column-gap)(-|$)/.test(property) ? 'spacing' : property === 'border-radius' ? 'radius' : null;
  if (!kind) return { value: v, note: null };
  if (kind === 'colour' && !/^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|[a-z]+$)/.test(want)) return { value: v, note: null };
  const nameOk = (n: string) => kind === 'colour' || (kind === 'spacing' ? /space|spacing|gap|gutter|pad/i.test(n) : /radius|round|corner/i.test(n));
  const hits = new Set<string>();
  for (const src of model.sources) {
    if (src.kind !== 'file') continue;
    for (const r of listRules(src.css)) {
      if (r.media || !isRootSelector(r.selector)) continue;
      for (const d of r.decls) if (d.prop.startsWith('--') && normValue(d.value) === want && nameOk(d.prop)) hits.add(d.prop);
    }
  }
  if (hits.size !== 1) return { value: v, note: null };
  const name = [...hits][0];
  if (tokenDefinitions(model, name).length !== 1) return { value: v, note: null };
  return { value: `var(${name})`, note: `${v} is the value of the existing token ${name}, so Studio writes var(${name}) instead of repeating it.` };
}

function buildInsert(ins: InsertPlan): Splice {
  if (ins.mode === 'add') return spliceAddDecls(ins.css, ins.rule!, ins.decls, ins.after);
  if (ins.mode === 'media-rule') return spliceAddRuleInMediaDecls(ins.css, ins.media!, ins.selector, ins.decls)!;
  return spliceAppendRuleDecls(ins.css, ins.selector, ins.decls, ins.media);
}

function insertOp(src: CssSource, ins: Omit<InsertPlan, 'key' | 'base' | 'css'>, rest: Omit<PlannedOp, 'splices' | 'insert' | 'file' | 'kind'>): PlannedOp {
  const plan: InsertPlan = { key: [src.file, src.base, ins.mode, ins.selector, ins.media, ins.rule?.start ?? -1, ins.after?.start ?? -1].join('|'), base: src.base, css: src.css, ...ins };
  return { file: src.file, kind: 'declaration', splices: [shift(buildInsert(plan), src.base)], insert: plan, ...rest };
}

/**
 * Plans several edits together. Declarations added to the same rule, or to the same new rule, in
 * one batch are written as one rule with several declarations (not one rule each).
 */
export function planEdits(files: ProjectFiles, reqs: EditRequest[], mode: PlanMode = 'propose'): PlannedOp[] {
  const ops = reqs.map((r) => planEdit(files, r, mode));
  const out: PlannedOp[] = [];
  const groups = new Map<string, PlannedOp[]>();
  for (const op of ops) {
    if (!op.insert) { out.push(op); continue; }
    const g = groups.get(op.insert.key);
    if (g) g.push(op); else { groups.set(op.insert.key, [op]); out.push(op); }
  }
  return out.map((op) => {
    const g = op.insert ? groups.get(op.insert.key)! : null;
    if (!g || g.length === 1) return op;
    const decls = new Map<string, string>();
    for (const o of g) for (const [p, v] of o.insert!.decls) { decls.delete(p); decls.set(p, v); }
    const plan = { ...op.insert!, decls: [...decls.entries()] as DeclPair[] };
    return {
      ...op, insert: plan, splices: [shift(buildInsert(plan), plan.base)],
      summary: g.map((o) => o.summary).join('; '), impacts: g.map((o) => o.impact),
      cssOps: g.flatMap((o) => o.cssOps ?? []).map((c, i) => (i > 0 && c.kind === 'new-rule' ? { ...c, kind: 'add' as const } : c)),
    };
  });
}

/** A browser-backed edit is written only if the browser confirmed exactly this target, against these file contents. */
function checkConfirmation(op: PlannedOp, confirm: Confirmation | undefined): void {
  if (!op.target) return;
  if (!confirm || typeof confirm !== 'object' || typeof confirm.key !== 'string') throw new EditRefused('The browser has not confirmed which declaration this edit changes. Select the element and make the change again.');
  if (confirm.key !== op.target.key) throw new EditRefused('The browser confirmed a different declaration, or the stylesheet changed since it was checked. Select the element and make the change again.');
  if (confirm.result !== 'wins') throw new EditRefused(`The browser could not confirm this declaration takes effect on the element (${String(confirm.result).slice(0, 20)}${confirm.detail ? `: ${String(confirm.detail).slice(0, 200)}` : ''}). Studio won't edit it.`);
}

function planStyle(files: ProjectFiles, id: string, property: string, value: string, media: string | null, levelKey?: LevelKey, observed?: Observed): PlannedOp {
  validateProperty(property);
  const v = validateCssValue(value);
  const mediaNorm = media == null ? null : normaliseMedia(String(media));
  if (mediaNorm !== null && !/^\((max|min)-width: \d{3,4}px\)$/.test(mediaNorm)) throw new EditRefused('Only (max-width: Npx) or (min-width: Npx) breakpoints are supported');
  if (levelKey !== undefined && !LEVEL_KEYS.includes(levelKey)) throw new EditRefused('Unknown edit level');
  const { file, index, el } = loadElement(files, id);
  if (el.isIsland) throw new EditRefused('Styles inside a React island need an agent');
  if (el.usage) throw new EditRefused(`<${el.tag}> is a component: change its look through its props or class names, or ask an agent to edit the component`);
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
  const key = levelKey ?? t.defaultKey;
  const level = key ? t.levels.find((l) => l.key === key) : undefined;
  const opOf = (src: CssSource, rule: RuleLoc, k: CssOp['kind'], prop: string, val: string, extra: Partial<CssOp> = {}): CssOp => ({ file: src.file, styleIndex: src.styleIndex, kind: k, selector: rule.selector, media: rule.media, ordinal: ordinalOf(src.css, rule), prop, value: val, ...extra });

  if (mediaNorm === null) {
    if (!key) throw new EditRefused(`${t.notes.join(' ')} Choose where the change goes.`.trim());
    if (!level) throw new EditRefused(`That level (${key}) isn't available for ${property} on this element.`);
    if (level.key === 'token' || level.key === 'variant' || (level.key === 'rule' && level.decl)) {
      const d = level.decl!;
      const rule = level.ruleLoc!;
      const pref = level.key === 'token' ? { value: v, note: null } : preferToken(model, property, v);
      const target = makeTarget(level.src, { action: 'set', selector: rule.selector, media: null, ordinal: ordinalOf(level.src.css, rule), prop: d.prop, expected: d.value, property, inMedia: false });
      const cssOps = [opOf(level.src, rule, 'set', d.prop, pref.value, { from: d.value })];
      const splices = [shift(spliceDeclValue(d, pref.value), level.src.base)];
      let impact: Impact;
      if (level.key === 'token') {
        impact = tokenImpact(model, level.prop, { file: level.file, line: level.line, selector: level.selector, media: null, prop: level.prop, value: level.currentValue ?? '', kind: 'file' });
      } else if (level.key === 'variant') {
        impact = ruleImpact(model, level.src, rule, locationOf(level.src, rule, d.start, level.prop, d.value), `Sets ${level.prop} to ${pref.value} for "${level.selector}" only; the global palette is not changed.`);
      } else {
        const tokenNote = singleTokenRef(d.value) ? ` (replaces ${d.value} in this rule; the token itself is not changed)` : '';
        impact = ruleImpact(model, level.src, rule, locationOf(level.src, rule, d.start, d.prop, d.value), `Changes ${property} from ${d.value} to ${pref.value}${tokenNote}.`);
      }
      if (level.key !== 'rule') { const note = otherDefinitionsNote(model, level.prop, level.file, level.line); if (note) impact.notes.push(note); }
      if (pref.note) impact.notes.push(pref.note);
      withOverrides(impact, overriddenAt, null);
      const summary = level.key === 'token' ? `Token ${level.prop} in ${level.file}:${level.line}` : `${d.prop} in "${level.selector}" (${level.file}:${level.line})`;
      return { file: level.file, kind: level.key === 'token' ? 'token' : 'declaration', summary, splices, impact, cssOps, target };
    }
    // Adding a declaration: to an existing rule (after a shorthand, the narrowest rule, or a chosen shared one), or a new rule.
    const pref = preferToken(model, property, v);
    const src = level.src;
    if (level.ruleLoc) {
      const rule = level.ruleLoc;
      const loc = locationOf(src, rule, level.addAfter?.start ?? rule.start, property, pref.value);
      const what = level.addAfter ? `Adds ${property}: ${pref.value} after the ${level.addAfter.prop} shorthand.` : `Adds ${property}: ${pref.value} to the existing rule "${rule.selector}".`;
      const impact = withOverrides(ruleImpact(model, src, rule, loc, what), overriddenAt, null);
      if (pref.note) impact.notes.push(pref.note);
      if (t.inheritedFrom) impact.notes.push(`Currently ${t.inheritedFrom}.`);
      if (level.key === 'shared') impact.notes.push('This is the shared option: it also changes the other copies of this element.');
      const target = makeTarget(src, { action: 'add', selector: rule.selector, media: null, ordinal: ordinalOf(src.css, rule), prop: property, expected: null, property, inMedia: false, afterShorthand: !!level.addAfter });
      return insertOp(src, { mode: 'add', rule, after: level.addAfter, selector: rule.selector, media: null, decls: [[property, pref.value]] },
        { summary: `${property} added to "${rule.selector}" (${src.file})`, impact, cssOps: [opOf(src, rule, 'add', property, pref.value)], target });
    }
    const sel = level.newSelector!;
    const loc: SourceLocation = { file: src.file, line: lineOf(src.fileContent, src.base + src.css.length), selector: sel, media: null, prop: property, value: pref.value, kind: src.kind };
    const impact = withOverrides(ruleImpact(model, src, virtualRule(sel, null), loc, `Creates a new rule "${sel} { ${property}: ${pref.value} }".`), overriddenAt, null);
    if (pref.note) impact.notes.push(pref.note);
    if (t.inheritedFrom) impact.notes.push(`Currently ${t.inheritedFrom}. The new declaration overrides that only for elements matching "${sel}".`);
    const ordinal = countSame(src.css, sel, null);
    const target = makeTarget(src, { action: 'new-rule', selector: sel, media: null, ordinal, prop: property, expected: null, property, inMedia: false });
    return insertOp(src, { mode: 'new', selector: sel, media: null, decls: [[property, pref.value]] },
      { summary: `New rule "${sel}" with ${property} (${src.file})`, impact, cssOps: [{ file: src.file, styleIndex: src.styleIndex, kind: 'new-rule', selector: sel, media: null, ordinal, prop: property, value: pref.value }], target });
  }

  // Breakpoint override: the base rule's selector inside @media, in the same stylesheet.
  let selector: string | null = null;
  let src: CssSource | undefined;
  if (winner && winner.rule.selectors.length === 1) { selector = winner.selector; src = winner.src; } else if (!winner && level && level.key !== 'token' && level.key !== 'variant') { selector = level.ruleLoc?.selector ?? level.newSelector ?? null; src = level.src; }
  if (!selector || !src) throw new EditRefused(!winner && !key ? `${t.notes.join(' ')} Choose where the change goes.`.trim() : 'No single selector to target for a breakpoint override');
  const pref = preferToken(model, property, v);
  const existing = listRules(src.css).filter((r) => r.media === mediaNorm && !r.unsupportedNesting && r.selectors.length === 1 && r.selector === selector).pop();
  const what = `Sets ${property}: ${pref.value} only at screen widths matching ${mediaNorm}.`;
  let op: PlannedOp;
  if (existing) {
    const decl = existing.decls.filter((d) => d.prop === property).pop();
    const loc = locationOf(src, existing, decl?.start ?? existing.start, property, pref.value);
    const impact = ruleImpact(model, src, existing, loc, what);
    const ordinal = ordinalOf(src.css, existing);
    if (decl) {
      op = { file: src.file, kind: 'declaration', summary: `${property} on "${selector}" at @media ${mediaNorm} (${src.file})`, splices: [shift(spliceDeclValue(decl, pref.value), src.base)], impact,
        cssOps: [opOf(src, existing, 'set', property, pref.value, { from: decl.value })], target: makeTarget(src, { action: 'set', selector, media: mediaNorm, ordinal, prop: property, expected: decl.value, property, inMedia: true }) };
    } else {
      op = insertOp(src, { mode: 'add', rule: existing, selector, media: mediaNorm, decls: [[property, pref.value]] },
        { summary: `${property} on "${selector}" at @media ${mediaNorm} (${src.file})`, impact, cssOps: [opOf(src, existing, 'add', property, pref.value)], target: makeTarget(src, { action: 'add', selector, media: mediaNorm, ordinal, prop: property, expected: null, property, inMedia: true }) });
    }
  } else {
    const inBlock = spliceAddRuleInMediaDecls(src.css, mediaNorm, selector, [[property, pref.value]]);
    const loc: SourceLocation = { file: src.file, line: lineOf(src.fileContent, src.base + (inBlock?.start ?? src.css.length)), selector, media: mediaNorm, prop: property, value: pref.value, kind: src.kind };
    const impact = ruleImpact(model, src, virtualRule(selector, mediaNorm), loc, what);
    const ordinal = countSame(src.css, selector, mediaNorm);
    op = insertOp(src, { mode: inBlock ? 'media-rule' : 'new', selector, media: mediaNorm, decls: [[property, pref.value]] },
      { summary: `${property} on "${selector}" at @media ${mediaNorm} (${src.file})`, impact,
        cssOps: [{ file: src.file, styleIndex: src.styleIndex, kind: 'new-rule', selector, media: mediaNorm, ordinal, prop: property, value: pref.value, createdMedia: !inBlock }],
        target: makeTarget(src, { action: 'new-rule', selector, media: mediaNorm, ordinal, prop: property, expected: null, property, inMedia: true }) });
  }
  op.impact.notes.push(`Wider or narrower screens outside ${mediaNorm} are not affected.`);
  if (pref.note) op.impact.notes.push(pref.note);
  return op;
}

function planProp(files: ProjectFiles, id: string, prop: string, value: unknown): PlannedOp {
  const { file, index, el } = loadElement(files, id);
  if (!el.isIsland && !el.usage) throw new EditRefused('Prop edits are only for component usages Studio can select');
  if (el.context !== 'static') throw new EditRefused('This component is inside a loop or condition; prop edits need an agent');
  if (typeof prop !== 'string' || prop.includes(':') || prop === 'slot') throw new EditRefused('Directives (name:value) and slot are not editable props');
  const attr = el.attrs.find((a) => a.name === prop);
  if (!attr) throw new EditRefused(`No prop "${prop}" on <${el.tag}>. Adding props needs an agent.`);
  if (attr.kind !== 'string' || attr.valueStart == null || attr.valueEnd == null) throw new EditRefused(`Prop "${prop}" is an expression ({...}); only plain string props are editable`);
  if (typeof value !== 'string' || value.length > 300 || /["'{}<>&\\\u0000-\u001f]/.test(value)) throw new EditRefused('Prop text cannot contain quotes, braces, < > & or backslashes');
  return { file: file.rel, kind: 'prop', summary: `Prop ${prop} of <${el.tag}> at ${file.rel}:${el.line}`, splices: [{ start: attr.valueStart, end: attr.valueEnd, text: value }], impact: elementImpact(file, index, el, `Changes the ${prop} prop passed to this ${el.tag} ${el.isIsland ? 'island' : 'usage'} only.`) };
}

/** Source locations whose value uses a token (directly or via another token). */
export function tokenUsage(files: ProjectFiles, name: string): { token: string; locations: Located[] } {
  validateTokenName(name);
  const { uses } = tokenUsers(projectModel(files), name);
  return { token: name, locations: uses.map((u) => ({ ...locationOf(u.src, u.rule, u.declStart, u.prop, u.value), kind: u.src.kind })) };
}
