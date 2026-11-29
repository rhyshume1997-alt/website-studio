// Inspection and edit planning. Given an element ID from the preview, works out what the
// element is, whether it can be edited, and where each style value really comes from.
// Edit target order (approved): CSS token first, then the component's scoped <style> block,
// then a named CSS file. Never inline style="".
import {
  listRules, findTokenDefs, singleTokenRef, selectorMatches, specificity, compareSpecificity,
  validateCssValue, validateProperty, validateTokenName, spliceDeclValue, spliceAddDecl,
  spliceAppendRule, spliceAddRuleInMedia, normaliseMedia, SHORTHANDS, INHERITED, tokenRefs,
  type ElementDesc, type RuleLoc, type DeclLoc, type Splice,
} from './css.ts';
import { parseId, lineOf, escapeAstroText, type ElementInfo, type AstroIndex } from './astro-source.ts';
import type { ProjectFiles, SourceFile } from './project.ts';
import { projectModel, tokenDefinitions, tokenImpact, tokenUsers, ruleImpact, elementImpact, locationOf, hasDynamicClass, type Impact, type ProjectModel, type SourceLocation } from './impact.ts';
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

function desc(el: ElementInfo): ElementDesc { return { tag: el.tag, classes: el.classes, id: el.idAttr }; }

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

function findCandidates(sources: CssSource[], el: ElementInfo, ancestors: ElementInfo[], property: string, media: string | null): { matched: Candidate[]; uncertain: Candidate[] } {
  const props = [property, ...(SHORTHANDS[property] ?? [])];
  const matched: Candidate[] = [];
  const uncertain: Candidate[] = [];
  for (const src of sources) {
    for (const rule of listRules(src.css)) {
      if (rule.unsupportedNesting || rule.media !== media) continue;
      for (const selector of rule.selectors) {
        // Scoped styles only reach elements of the same component, and the file is complete.
        const complete = src.kind === 'scoped';
        const m = selectorMatches(selector, desc(el), ancestors.map(desc), complete);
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

interface Analysis {
  matched: Candidate[];
  uncertain: Candidate[];
  winner: Candidate | null;
  ambiguity: string | null;
  tokenRef: string | null;
  tokenDef: SourceLocation | null;
}

const at = (c: Candidate) => `${c.src.file}:${lineOf(c.src.fileContent, c.src.base + c.decl.start)}`;

/** Breakpoint rules that set the property on this element. */
function mediaOverrides(sources: CssSource[], el: ElementInfo, ancestors: ElementInfo[], property: string): Located[] {
  const medias = new Set<string>();
  for (const src of sources) for (const r of listRules(src.css)) if (r.media) medias.add(r.media);
  return [...medias].flatMap((m) => findCandidates(sources, el, ancestors, property, m).matched.map(locate));
}

/**
 * Works out where a property's value comes from, and whether that is certain. Studio refuses to
 * edit when it is not: computed classes, rules it cannot evaluate that might win, equal-priority
 * rules in different stylesheets, and tokens defined in more than one place (or not on :root).
 */
function analyse(model: ProjectModel, sources: CssSource[], index: AstroIndex, el: ElementInfo, property: string): Analysis {
  const ancestors = el.ancestors.map((o) => index.byOffset.get(o)!).filter(Boolean);
  const { matched, uncertain } = findCandidates(sources, el, ancestors, property, null);
  const winner = matched[matched.length - 1] ?? null;
  const out: Analysis = { matched, uncertain, winner, ambiguity: null, tokenRef: null, tokenDef: null };
  if (hasDynamicClass(el)) {
    out.ambiguity = 'This element\'s classes or attributes are computed by code (class={...}, class:list or a spread), so Studio cannot tell which rules apply. Use an agent handoff.';
    return out;
  }
  const risky = uncertain.filter((u) => !winner || u.decl.important || compareSpecificity(u.spec, winner.spec) >= 0);
  if (risky.length) {
    out.ambiguity = `A rule Studio cannot fully evaluate may also set ${property}: "${risky[0].selector}" (${at(risky[0])}). Studio will not guess which rule wins.`;
    return out;
  }
  if (matched.length >= 2) {
    const a = matched[matched.length - 1];
    const b = matched[matched.length - 2];
    if (a.decl.important === b.decl.important && compareSpecificity(a.spec, b.spec) === 0 && (a.src.file !== b.src.file || a.src.base !== b.src.base)) {
      out.ambiguity = `Two rules with equal priority set ${property} in different stylesheets: "${b.selector}" (${at(b)}) and "${a.selector}" (${at(a)}). Which one wins depends on load order, so Studio will not guess.`;
      return out;
    }
  }
  const ref = winner ? singleTokenRef(winner.decl.value) : null;
  if (ref) {
    out.tokenRef = ref;
    const defs = tokenDefinitions(model, ref);
    if (defs.length === 0) out.ambiguity = `${ref} is not defined in any stylesheet Studio can read.`;
    else if (defs.length > 1) out.ambiguity = `${ref} is defined in ${defs.length} places (${defs.map((d) => `"${d.selector}"${d.media ? ` @media ${d.media}` : ''} at ${d.file}:${d.line}`).join('; ')}). Studio will not guess which one to change.`;
    else if (defs[0].media || !(defs[0].selector === ':root' || defs[0].selector === 'html') || defs[0].kind !== 'file') out.ambiguity = `${ref} is defined on "${defs[0].selector}"${defs[0].media ? ` inside @media ${defs[0].media}` : ''} at ${defs[0].file}:${defs[0].line}, not on :root in a CSS file. Editing it there is not supported yet.`;
    else out.tokenDef = defs[0];
  }
  return out;
}

function inheritedSource(model: ProjectModel, sources: CssSource[], index: AstroIndex, el: ElementInfo, property: string): string {
  for (let i = 0; i < el.ancestors.length; i++) {
    const anc = index.byOffset.get(el.ancestors[i]);
    if (!anc) continue;
    const ancAncestors = el.ancestors.slice(i + 1).map((o) => index.byOffset.get(o)!).filter(Boolean);
    const w = findCandidates(sources, anc, ancAncestors, property, null).matched.pop();
    if (w) return `inherited from <${anc.tag}${anc.classes.length ? '.' + anc.classes[0] : ''}> via "${w.selector}" (${at(w)})`;
  }
  const props = [property, ...(SHORTHANDS[property] ?? [])];
  let found: string | null = null;
  for (const src of model.sources) {
    if (src.kind !== 'file') continue;
    for (const r of listRules(src.css)) {
      if (r.media || !r.selectors.some((x) => x === 'body' || x === 'html' || x === ':root')) continue;
      for (const d of r.decls) if (props.includes(d.prop)) found = `inherited from "${r.selector}" (${src.file}:${lineOf(src.fileContent, src.base + d.start)})`;
    }
  }
  return found ?? `not set by any stylesheet Studio can read for this element: it may be the browser's default for <${el.tag}>, or set on a parent element in another component`;
}

export function resolveProperty(files: ProjectFiles, file: SourceFile, index: AstroIndex, el: ElementInfo, property: string, sources = cssSourcesFor(files, file, index), model: ProjectModel = projectModel(files)): ResolvedProp {
  const ancestors = el.ancestors.map((o) => index.byOffset.get(o)!).filter(Boolean);
  const a = analyse(model, sources, index, el, property);
  const winner = a.winner;
  const base: ResolvedProp = {
    property, declared: winner ? locate(winner) : null, token: null, inherited: false, target: '', editable: true,
    overriddenAt: mediaOverrides(sources, el, ancestors, property),
    others: a.matched.slice(0, -1).map(locate), uncertain: a.uncertain.map(locate),
  };
  if (a.tokenRef && a.tokenDef) base.token = { name: a.tokenRef, file: a.tokenDef.file, line: a.tokenDef.line, value: a.tokenDef.value };
  if (a.ambiguity) {
    base.ambiguity = a.ambiguity;
    base.editable = false;
    base.reason = a.ambiguity;
    base.target = 'not editable: source is ambiguous';
    return base;
  }
  if (winner) {
    if (base.token) base.target = `global design token ${base.token.name} in ${base.token.file} (every rule using it changes)`;
    else if (winner.decl.prop !== property) base.target = `shared CSS rule "${winner.selector}" (${winner.src.file}): adds ${property} after the ${winner.decl.prop} shorthand`;
    else base.target = `shared CSS rule "${winner.selector}" in ${winner.src.kind === 'scoped' ? 'the component style block of ' : ''}${winner.src.file}`;
    return base;
  }
  if (INHERITED.has(property)) { base.inherited = true; base.inheritedFrom = inheritedSource(model, sources, index, el, property); }
  const cls = el.classes[0];
  const scoped = index.styles.find((s) => !s.isGlobal && (!s.lang || s.lang === 'css'));
  if (cls && scoped) {
    base.target = `CSS rule ".${cls}" in the component style block of ${file.rel} (new declaration)`;
  } else {
    base.editable = false;
    base.reason = cls ? 'No scoped <style> block in this component to hold the change' : 'Element has no class to target, and Studio will not add inline styles';
    base.target = 'needs agent';
  }
  return base;
}

export function inspect(files: ProjectFiles, id: string): Inspection {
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
    for (const p of INSPECTED_PROPERTIES) styles[p] = resolveProperty(files, file, index, el, p, sources, model);
  }
  return { id, file: file.rel, line: el.line, column: el.column, tag: el.tag, classes: el.classes, label, labelReason, context: el.context, text, island, styles };
}

// ---------------------------------------------------------------------------------------------
// Typed edit operations. Each produces splices against one file. Nothing is written here.

export interface PlannedOp { file: string; splices: Splice[]; summary: string; kind: 'text' | 'token' | 'declaration' | 'prop'; impact: Impact }

export type EditRequest =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'style'; id: string; property: string; value: string; media?: string | null }
  | { kind: 'token'; file: string; name: string; value: string }
  | { kind: 'prop'; id: string; prop: string; value: string };

export function planEdit(files: ProjectFiles, req: EditRequest): PlannedOp {
  if (!req || typeof req !== 'object') throw new EditRefused('Malformed edit');
  switch (req.kind) {
    case 'text': return planText(files, req.id, req.text);
    case 'style': return planStyle(files, req.id, req.property, req.value, req.media ?? null);
    case 'token': return planToken(files, req.file, req.name, req.value);
    case 'prop': return planProp(files, req.id, req.prop, req.value);
    default: throw new EditRefused('Unknown edit kind');
  }
}

function planText(files: ProjectFiles, id: string, text: unknown): PlannedOp {
  if (typeof text !== 'string' || text.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new EditRefused('Text must be under 2000 characters with no control characters');
  if (!text.trim()) throw new EditRefused('Text cannot be empty (removing content needs explicit confirmation, not supported yet)');
  const insp = inspect(files, id);
  if (!insp.text.editable) throw new EditRefused(`This text is ${insp.label}: ${insp.labelReason}`);
  const { file, index, el } = loadElement(files, id);
  if (el.text.kind !== 'static') throw new EditRefused('Not static text');
  const escaped = escapeAstroText(text.replace(/\r?\n/g, ' '));
  return { file: file.rel, kind: 'text', summary: `Text of <${el.tag}> at ${file.rel}:${el.line}`, splices: [{ start: el.text.start, end: el.text.end, text: escaped }], impact: elementImpact(file, index, el, 'Changes its text.') };
}

export function planToken(files: ProjectFiles, rel: string, name: string, value: string, model: ProjectModel = projectModel(files)): PlannedOp {
  validateTokenName(name);
  const v = validateCssValue(value);
  const f = files.read(rel);
  const all = tokenDefinitions(model, name);
  if (all.length !== 1) throw new EditRefused(`${name} is defined in ${all.length} places${all.length ? ` (${all.map((d) => `${d.file}:${d.line}`).join(', ')})` : ''}. Studio only edits a token with exactly one definition.`);
  const defs = findTokenDefs(f.content, name);
  if (defs.length !== 1 || all[0].file !== f.rel) throw new EditRefused(`${name} is not defined on :root in ${rel}`);
  return { file: f.rel, kind: 'token', summary: `Token ${name} in ${f.rel}`, splices: [spliceDeclValue(defs[0].decl, v)], impact: tokenImpact(model, name, all[0]) };
}

function shift(s: Splice, base: number): Splice { return { start: s.start + base, end: s.end + base, text: s.text }; }

function ruleLocation(src: CssSource, rule: RuleLoc, declStart: number, prop: string, value: string): SourceLocation {
  return locationOf(src, rule, declStart, prop, value);
}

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

function planStyle(files: ProjectFiles, id: string, property: string, value: string, media: string | null): PlannedOp {
  validateProperty(property);
  const v = validateCssValue(value);
  const mediaNorm = media == null ? null : normaliseMedia(String(media));
  if (mediaNorm !== null && !/^\((max|min)-width: \d{3,4}px\)$/.test(mediaNorm)) throw new EditRefused('Only (max-width: Npx) or (min-width: Npx) breakpoints are supported');
  const { file, index, el } = loadElement(files, id);
  if (el.isIsland) throw new EditRefused('Styles inside a React island need an agent');
  const model = projectModel(files);
  const sources = cssSourcesFor(files, file, index);
  const ancestors = el.ancestors.map((o) => index.byOffset.get(o)!).filter(Boolean);
  const a = analyse(model, sources, index, el, property);
  if (a.ambiguity) throw new EditRefused(a.ambiguity);
  const overriddenAt = mediaOverrides(sources, el, ancestors, property);
  const winner = a.winner;

  if (mediaNorm === null) {
    if (winner && a.tokenRef && a.tokenDef) {
      const op = planToken(files, a.tokenDef.file, a.tokenRef, v, model);
      withOverrides(op.impact, overriddenAt, null);
      return op;
    }
    if (winner) {
      const loc = ruleLocation(winner.src, winner.rule, winner.decl.start, winner.decl.prop, winner.decl.value);
      if (winner.decl.prop !== property) {
        const impact = withOverrides(ruleImpact(model, winner.src, winner.rule, loc, `Adds ${property}: ${v} after the ${winner.decl.prop} shorthand.`), overriddenAt, null);
        return { file: winner.src.file, kind: 'declaration', summary: `Add ${property} after ${winner.decl.prop} in "${winner.selector}" (${winner.src.file})`, splices: [shift(spliceAddDecl(winner.src.css, winner.rule, property, v, winner.decl), winner.src.base)], impact };
      }
      const impact = withOverrides(ruleImpact(model, winner.src, winner.rule, loc, `Changes ${property} from ${winner.decl.value} to ${v}.`), overriddenAt, null);
      return { file: winner.src.file, kind: 'declaration', summary: `${property} in "${winner.selector}" (${loc.file}:${loc.line})`, splices: [shift(spliceDeclValue(winner.decl, v), winner.src.base)], impact };
    }
    const resolved = resolveProperty(files, file, index, el, property, sources, model);
    if (!resolved.editable) throw new EditRefused(resolved.reason ?? 'Not editable');
    const cls = el.classes[0];
    const block = sources.find((s) => s.kind === 'scoped' && s.file === file.rel)!;
    const rule = listRules(block.css).find((r) => !r.media && !r.unsupportedNesting && r.selectors.length === 1 && r.selector === `.${cls}`);
    const splice = rule ? spliceAddDecl(block.css, rule, property, v) : spliceAppendRule(block.css, `.${cls}`, property, v, null);
    const loc: SourceLocation = { file: file.rel, line: lineOf(file.content, splice.start), selector: `.${cls}`, media: null, prop: property, value: v, kind: 'scoped' };
    const impact = withOverrides(ruleImpact(model, block, rule ?? virtualRule(`.${cls}`, null), loc, `Adds ${property}: ${v}${rule ? '' : ' in a new rule'}.`), overriddenAt, null);
    if (resolved.inherited) impact.notes.push(`Currently ${resolved.inheritedFrom}. The new declaration overrides that only for elements matching ".${cls}" in this component.`);
    return { file: file.rel, kind: 'declaration', summary: `${property} on ".${cls}" in the component style block of ${file.rel}`, splices: [shift(splice, block.base)], impact };
  }

  // Breakpoint override: same selector as the base rule, inside @media, in the same stylesheet.
  const cls = el.classes[0];
  const selector = winner && winner.rule.selectors.length === 1 ? winner.selector : cls ? `.${cls}` : null;
  if (!selector) throw new EditRefused('No selector to target for a breakpoint override');
  // The override lives in the same stylesheet as the base rule, so it sits after it in the cascade.
  const src: CssSource | undefined = winner ? winner.src : sources.find((s) => s.kind === 'scoped' && s.file === file.rel);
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
