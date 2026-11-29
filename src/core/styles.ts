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

function findToken(sources: CssSource[], name: string): { src: CssSource; decl: DeclLoc } | null {
  let found: { src: CssSource; decl: DeclLoc } | null = null;
  for (const src of sources) for (const def of findTokenDefs(src.css, name)) found = { src, decl: def.decl };
  return found;
}

export function resolveProperty(files: ProjectFiles, file: SourceFile, index: AstroIndex, el: ElementInfo, property: string, sources = cssSourcesFor(files, file, index)): ResolvedProp {
  const ancestors = el.ancestors.map((o) => index.byOffset.get(o)!).filter(Boolean);
  const { matched, uncertain } = findCandidates(sources, el, ancestors, property, null);
  const winner = matched[matched.length - 1] ?? null;
  const base: ResolvedProp = {
    property, declared: winner ? locate(winner) : null, token: null, inherited: false, target: '', editable: true,
    others: matched.slice(0, -1).map(locate), uncertain: uncertain.map(locate),
  };
  if (winner) {
    const ref = singleTokenRef(winner.decl.value);
    const tok = ref ? findToken(sources, ref) : null;
    if (ref && tok) {
      base.token = { name: ref, file: tok.src.file, line: lineOf(tok.src.fileContent, tok.src.base + tok.decl.start), value: tok.decl.value };
      base.target = `token ${ref} in ${tok.src.file} (shared: every rule using ${ref} changes)`;
    } else if (winner.decl.prop !== property) {
      base.target = `adds ${property} after the ${winner.decl.prop} shorthand in "${winner.selector}" (${winner.src.file})`;
    } else {
      base.target = `"${winner.selector}" rule in ${winner.src.kind === 'scoped' ? 'the component style block of ' : ''}${winner.src.file}`;
    }
    return base;
  }
  if (INHERITED.has(property)) base.inherited = true;
  const cls = el.classes[0];
  const scoped = index.styles.find((s) => !s.isGlobal && (!s.lang || s.lang === 'css'));
  if (cls && scoped) {
    base.target = `new declaration for ".${cls}" in the component style block of ${file.rel}`;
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
    for (const p of INSPECTED_PROPERTIES) styles[p] = resolveProperty(files, file, index, el, p, sources);
  }
  return { id, file: file.rel, line: el.line, column: el.column, tag: el.tag, classes: el.classes, label, labelReason, context: el.context, text, island, styles };
}

// ---------------------------------------------------------------------------------------------
// Typed edit operations. Each produces splices against one file. Nothing is written here.

export interface PlannedOp { file: string; splices: Splice[]; summary: string; kind: 'text' | 'token' | 'declaration' | 'prop' }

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
  const { file, el } = loadElement(files, id);
  if (el.text.kind !== 'static') throw new EditRefused('Not static text');
  const escaped = escapeAstroText(text.replace(/\r?\n/g, ' '));
  return { file: file.rel, kind: 'text', summary: `Text of <${el.tag}> at ${file.rel}:${el.line}`, splices: [{ start: el.text.start, end: el.text.end, text: escaped }] };
}

export function planToken(files: ProjectFiles, rel: string, name: string, value: string): PlannedOp {
  validateTokenName(name);
  const v = validateCssValue(value);
  const f = files.read(rel);
  const defs = findTokenDefs(f.content, name);
  if (defs.length !== 1) throw new EditRefused(`Expected exactly one definition of ${name} in ${rel}, found ${defs.length}`);
  return { file: f.rel, kind: 'token', summary: `Token ${name} in ${f.rel}`, splices: [spliceDeclValue(defs[0].decl, v)] };
}

function shift(s: Splice, base: number): Splice { return { start: s.start + base, end: s.end + base, text: s.text }; }

function planStyle(files: ProjectFiles, id: string, property: string, value: string, media: string | null): PlannedOp {
  validateProperty(property);
  const v = validateCssValue(value);
  const mediaNorm = media == null ? null : normaliseMedia(String(media));
  if (mediaNorm !== null && !/^\((max|min)-width: \d{3,4}px\)$/.test(mediaNorm)) throw new EditRefused('Only (max-width: Npx) or (min-width: Npx) breakpoints are supported');
  const { file, index, el } = loadElement(files, id);
  if (el.isIsland) throw new EditRefused('Styles inside a React island need an agent');
  const sources = cssSourcesFor(files, file, index);
  const resolved = resolveProperty(files, file, index, el, property, sources);
  const ancestors = el.ancestors.map((o) => index.byOffset.get(o)!).filter(Boolean);

  if (mediaNorm === null) {
    const { matched } = findCandidates(sources, el, ancestors, property, null);
    const winner = matched[matched.length - 1];
    if (winner) {
      const ref = singleTokenRef(winner.decl.value);
      const tok = ref ? findToken(sources, ref) : null;
      if (ref && tok) {
        if (tok.src.kind !== 'file') throw new EditRefused(`Token ${ref} is defined inside a component style block; edit not supported yet`);
        return planToken(files, tok.src.file, ref, v);
      }
      if (winner.decl.prop !== property) {
        return { file: winner.src.file, kind: 'declaration', summary: `Add ${property} after ${winner.decl.prop} in "${winner.selector}" (${winner.src.file})`, splices: [shift(spliceAddDecl(winner.src.css, winner.rule, property, v, winner.decl), winner.src.base)] };
      }
      return { file: winner.src.file, kind: 'declaration', summary: `${property} in "${winner.selector}" (${winner.src.file}:${lineOf(winner.src.fileContent, winner.src.base + winner.decl.start)})`, splices: [shift(spliceDeclValue(winner.decl, v), winner.src.base)] };
    }
    if (!resolved.editable) throw new EditRefused(resolved.reason ?? 'Not editable');
    const cls = el.classes[0];
    const block = sources.find((s) => s.kind === 'scoped' && s.file === file.rel)!;
    const rule = listRules(block.css).find((r) => !r.media && !r.unsupportedNesting && r.selectors.length === 1 && r.selector === `.${cls}`);
    const splice = rule ? spliceAddDecl(block.css, rule, property, v) : spliceAppendRule(block.css, `.${cls}`, property, v, null);
    return { file: file.rel, kind: 'declaration', summary: `${property} on ".${cls}" in the component style block of ${file.rel}`, splices: [shift(splice, block.base)] };
  }

  // Breakpoint override: same selector as the base rule, inside @media, in the same stylesheet.
  const { matched } = findCandidates(sources, el, ancestors, property, null);
  const baseWinner = matched[matched.length - 1];
  const cls = el.classes[0];
  const selector = baseWinner && baseWinner.rule.selectors.length === 1 ? baseWinner.selector : cls ? `.${cls}` : null;
  if (!selector) throw new EditRefused('No selector to target for a breakpoint override');
  // The override lives in the same stylesheet as the base rule, so it sits after it in the cascade.
  const src: CssSource | undefined = baseWinner ? baseWinner.src : sources.find((s) => s.kind === 'scoped' && s.file === file.rel);
  if (!src) throw new EditRefused('No style block or CSS file to hold the breakpoint override');
  const existing = listRules(src.css).find((r) => r.media === mediaNorm && !r.unsupportedNesting && r.selectors.length === 1 && r.selector === selector);
  if (existing) {
    const decl = existing.decls.filter((d) => d.prop === property).pop();
    const splice = decl ? spliceDeclValue(decl, v) : spliceAddDecl(src.css, existing, property, v);
    return { file: src.file, kind: 'declaration', summary: `${property} on "${selector}" at @media ${mediaNorm} (${src.file})`, splices: [shift(splice, src.base)] };
  }
  const inMedia = spliceAddRuleInMedia(src.css, mediaNorm, selector, property, v);
  const splice = inMedia ?? spliceAppendRule(src.css, selector, property, v, mediaNorm);
  return { file: src.file, kind: 'declaration', summary: `${property} on "${selector}" at @media ${mediaNorm} (${src.file})`, splices: [shift(splice, src.base)] };
}

function planProp(files: ProjectFiles, id: string, prop: string, value: unknown): PlannedOp {
  const { file, el } = loadElement(files, id);
  if (!el.isIsland) throw new EditRefused('Prop edits are only for React island usages');
  if (el.context !== 'static') throw new EditRefused('This island is inside a loop or condition; prop edits need an agent');
  const attr = el.attrs.find((a) => a.name === prop);
  if (!attr) throw new EditRefused(`No prop "${prop}" on <${el.tag}>. Adding props needs an agent.`);
  if (attr.kind !== 'string' || attr.valueStart == null || attr.valueEnd == null) throw new EditRefused(`Prop "${prop}" is an expression ({...}); only plain string props are editable`);
  if (typeof value !== 'string' || value.length > 300 || /["'{}<>&\\\u0000-\u001f]/.test(value)) throw new EditRefused('Prop text cannot contain quotes, braces, < > & or backslashes');
  return { file: file.rel, kind: 'prop', summary: `Prop ${prop} of <${el.tag}> at ${file.rel}:${el.line}`, splices: [{ start: attr.valueStart, end: attr.valueEnd, text: value }] };
}

/** Source locations whose value uses a token (directly or via another token). */
export function tokenUsage(files: ProjectFiles, name: string): { token: string; locations: Located[] } {
  validateTokenName(name);
  const sources: CssSource[] = [];
  let order = 0;
  for (const rel of files.globalCss()) { const f = files.read(rel); sources.push({ file: f.rel, kind: 'file', base: 0, css: f.content, fileContent: f.content, order: order++ }); }
  for (const rel of files.listAstro()) {
    const { file, index } = files.index(rel);
    for (const s of index.styles) sources.push({ file: file.rel, kind: s.isGlobal ? 'file' : 'scoped', base: s.contentStart, css: file.content.slice(s.contentStart, s.contentEnd), fileContent: file.content, order: order++ });
  }
  const names = new Set([name]);
  // Follow tokens defined in terms of this token (one level is typical; loop until stable).
  for (let changed = true; changed;) {
    changed = false;
    for (const src of sources) for (const r of listRules(src.css)) for (const d of r.decls) {
      if (d.prop.startsWith('--') && !names.has(d.prop) && tokenRefs(d.value).some((t) => names.has(t))) { names.add(d.prop); changed = true; }
    }
  }
  const locations: Located[] = [];
  for (const src of sources) for (const r of listRules(src.css)) for (const d of r.decls) {
    if (tokenRefs(d.value).some((t) => names.has(t))) {
      locations.push({ file: src.file, line: lineOf(src.fileContent, src.base + d.start), selector: r.selector, media: r.media, prop: d.prop, value: d.value, kind: src.kind });
    }
  }
  return { token: name, locations };
}
