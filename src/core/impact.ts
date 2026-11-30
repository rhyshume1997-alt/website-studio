// Impact of an edit, worked out from source before approval: does it change one element, a shared
// CSS rule, or a global design token; which elements and source locations are known to be affected;
// and what Studio could NOT determine. Unknowns are stated, never silently ignored.
import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { listRules, tokenRefs, type RuleLoc } from './css.ts';
import { contextOf, matchIn, withClasses, type Ctx } from './context.ts';
import { lineOf, makeId, type ElementInfo, type AstroIndex } from './astro-source.ts';
import { toRel } from './paths.ts';
import type { ProjectFiles, SourceFile } from './project.ts';

export type ImpactScope = 'element' | 'rule' | 'token';

export interface AffectedElement {
  id: string; file: string; line: number; tag: string; classes: string[]; note?: string;
  /** For a loop where only some copies are affected: the class sets that are (has) and the classes they lack (not). */
  onlyCopies?: { has: string[]; not: string[] }[];
}
export interface SourceLocation { file: string; line: number; selector: string; media: string | null; prop: string; value: string; kind: 'scoped' | 'file' }

export interface Impact {
  scope: ImpactScope;
  summary: string;
  /** Source locations whose meaning changes (the edited rule, or every rule using the token). */
  rules: SourceLocation[];
  /** Elements Studio can show are affected. */
  elements: AffectedElement[];
  /** 'partial' when anything below is listed under unknowns. */
  certainty: 'known' | 'partial';
  unknowns: string[];
  /** Breakpoint rules that override this edit for the selected element at some widths. */
  overriddenAt: SourceLocation[];
  notes: string[];
}

/** styleIndex: which <style> block of an .astro file (null for a .css file). */
export interface ProjectSource { file: string; kind: 'scoped' | 'file'; base: number; css: string; fileContent: string; order: number; styleIndex: number | null }

export interface ProjectModel {
  root: string;
  sources: ProjectSource[];
  /** Style blocks Studio cannot read (lang="scss" etc.), as file:line. */
  unreadableStyles: string[];
  astro: { file: SourceFile; index: AstroIndex }[];
  /** .tsx/.jsx/.ts/.js/.vue/.svelte files under src: not analysed for element matching. */
  scriptFiles: string[];
}

export function projectModel(files: ProjectFiles): ProjectModel {
  const sources: ProjectSource[] = [];
  const unreadableStyles: string[] = [];
  let order = 0;
  for (const rel of files.globalCss()) {
    const f = files.read(rel);
    sources.push({ file: f.rel, kind: 'file', base: 0, css: f.content, fileContent: f.content, order: order++, styleIndex: null });
  }
  const astro = files.listAstro().map((rel) => files.index(rel));
  for (const { file, index } of astro) {
    for (const s of index.styles) {
      if (s.lang && s.lang !== 'css') { unreadableStyles.push(`${file.rel}:${lineOf(file.content, s.contentStart)}`); continue; }
      sources.push({ file: file.rel, kind: s.isGlobal ? 'file' : 'scoped', base: s.contentStart, css: file.content.slice(s.contentStart, s.contentEnd), fileContent: file.content, order: order++, styleIndex: s.index });
    }
  }
  const scriptFiles: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const abs = join(dir, n);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(abs);
      else if (/\.(tsx|jsx|ts|js|mjs|vue|svelte)$/.test(n)) scriptFiles.push(toRel(files.root, abs));
    }
  };
  if (existsSync(join(files.root, 'src'))) walk(join(files.root, 'src'));
  return { root: files.root, sources, unreadableStyles, astro, scriptFiles: scriptFiles.sort() };
}

/** True when Studio can't work out the element's possible class lists (a variable, call or spread). */
export const hasDynamicClass = (el: ElementInfo) => el.classVariants === null;

const ctxCache = new WeakMap<ProjectModel, Map<string, Ctx>>();
export function ctxFor(model: ProjectModel, file: string, el: ElementInfo): Ctx {
  let m = ctxCache.get(model);
  if (!m) { m = new Map(); ctxCache.set(model, m); }
  const key = `${file}:${el.offset}`;
  let c = m.get(key);
  if (!c) { c = contextOf(model.astro, file, el); m.set(key, c); }
  return c;
}

function affected(file: SourceFile, index: AstroIndex, el: ElementInfo, note?: string): AffectedElement {
  return { id: makeId(file.rel, el.offset, index.hash8), file: file.rel, line: el.line, tag: el.tag, classes: el.classes, note: note ?? (el.context === 'repeated' ? 'repeated by a loop: every copy changes' : el.context === 'conditional' ? 'only shown when a condition is true' : undefined) };
}

export function locationOf(src: ProjectSource, rule: RuleLoc, declStart: number, prop: string, value: string): SourceLocation {
  return { file: src.file, line: lineOf(src.fileContent, src.base + declStart), selector: rule.selector, media: rule.media, prop, value, kind: src.kind };
}

/** Elements a rule applies to, judged from source (through layouts and class variants). Unknowns are explained. */
export function elementsForRule(model: ProjectModel, src: ProjectSource, rule: RuleLoc): { elements: AffectedElement[]; unknowns: string[] } {
  const elements: AffectedElement[] = [];
  const unknowns: string[] = [];
  const scopes = src.kind === 'scoped' ? model.astro.filter((a) => a.file.rel === src.file) : model.astro;
  const unsure: string[] = [];
  const anyOf = (ctx: Ctx) => {
    const rs = rule.selectors.map((s) => matchIn(s, src.kind, src.file, ctx));
    return rs.includes('yes') ? 'yes' : rs.includes('unknown') ? 'unknown' : 'no';
  };
  for (const { file, index } of scopes) {
    for (const el of index.elements) {
      if (el.isComponent || !el.taggable) continue;
      const ctx = ctxFor(model, file.rel, el);
      const r = anyOf(ctx);
      if (r === 'yes') { elements.push(affected(file, index, el)); continue; }
      if (r === 'no') continue;
      // Class-list variants: some copies may match and others not.
      if (el.classVariants && el.classVariants.length > 1) {
        const per = el.classVariants.map((v) => ({ v, r: anyOf(withClasses(ctx, v)) }));
        if (per.every((p) => p.r === 'yes' || p.r === 'no') && per.some((p) => p.r === 'yes')) {
          const yes = per.filter((p) => p.r === 'yes').map((p) => p.v);
          const all = [...new Set(el.classVariants.flat())];
          const which = yes.map((v) => `"${v.join(' ')}"`).join(' or ');
          elements.push({ ...affected(file, index, el, `only copies with class ${which}`), onlyCopies: yes.map((v) => ({ has: v, not: all.filter((c) => !v.includes(c)) })) });
          continue;
        }
      }
      unsure.push(`<${el.tag}${el.classes[0] ? '.' + el.classes[0] : ''}> at ${file.rel}:${el.line}${hasDynamicClass(el) ? ' (classes come from code)' : ''}`);
    }
  }
  if (unsure.length) unknowns.push(`May also apply to ${unsure.length} element(s) Studio cannot evaluate fully: ${unsure.slice(0, 6).join(', ')}${unsure.length > 6 ? ', ...' : ''}`);
  if (src.kind === 'file' && model.scriptFiles.some((f) => /\.(tsx|jsx|vue|svelte)$/.test(f))) {
    const comps = model.scriptFiles.filter((f) => /\.(tsx|jsx|vue|svelte)$/.test(f));
    unknowns.push(`This stylesheet is global, so it can also style elements rendered by ${comps.length} component file(s) Studio does not analyse: ${comps.slice(0, 4).join(', ')}`);
  }
  return { elements, unknowns };
}

/** Every rule that uses a token, directly or through another token defined from it. */
export function tokenUsers(model: ProjectModel, name: string): { names: string[]; uses: { src: ProjectSource; rule: RuleLoc; prop: string; value: string; declStart: number }[] } {
  const names = new Set([name]);
  for (let changed = true; changed;) {
    changed = false;
    for (const src of model.sources) for (const r of listRules(src.css)) for (const d of r.decls) {
      if (d.prop.startsWith('--') && !names.has(d.prop) && tokenRefs(d.value).some((t) => names.has(t))) { names.add(d.prop); changed = true; }
    }
  }
  const uses: { src: ProjectSource; rule: RuleLoc; prop: string; value: string; declStart: number }[] = [];
  for (const src of model.sources) for (const r of listRules(src.css)) for (const d of r.decls) {
    if (tokenRefs(d.value).some((t) => names.has(t))) uses.push({ src, rule: r, prop: d.prop, value: d.value, declStart: d.start });
  }
  return { names: [...names], uses };
}

/** Every definition of a custom property anywhere Studio can read, with its selector and media. */
export function tokenDefinitions(model: ProjectModel, name: string): SourceLocation[] {
  const out: SourceLocation[] = [];
  for (const src of model.sources) for (const r of listRules(src.css)) for (const d of r.decls) {
    if (d.prop === name) out.push(locationOf(src, r, d.start, d.prop, d.value));
  }
  return out;
}

export function tokenImpact(model: ProjectModel, name: string, def: SourceLocation): Impact {
  const { names, uses } = tokenUsers(model, name);
  const elements = new Map<string, AffectedElement>();
  const unknowns: string[] = [];
  const rules: SourceLocation[] = [];
  for (const u of uses) {
    rules.push(locationOf(u.src, u.rule, u.declStart, u.prop, u.value));
    if (u.prop.startsWith('--')) continue; // a token defined from this token; its users are listed too
    const r = elementsForRule(model, u.src, u.rule);
    for (const e of r.elements) elements.set(e.id, e);
    for (const x of r.unknowns) if (!unknowns.includes(x)) unknowns.push(x);
  }
  const pattern = new RegExp(names.map((n) => n.replace(/[-]/g, '\\-')).join('|'));
  for (const { file, index } of model.astro) {
    for (const el of index.elements) {
      const style = el.attrs.find((a) => a.name === 'style');
      if (style && style.value && pattern.test(style.value)) unknowns.push(`Inline style attribute on <${el.tag}> at ${file.rel}:${el.line} uses it (not edited by Studio)`);
    }
  }
  const mentioning = model.scriptFiles.filter((f) => { try { return pattern.test(readFileSync(join(model.root, f), 'utf8')); } catch { return false; } });
  if (mentioning.length) unknowns.push(`Mentioned in ${mentioning.length} script or component file(s) Studio does not analyse: ${mentioning.slice(0, 4).join(', ')}`);
  for (const loc of model.unreadableStyles) unknowns.push(`A style block Studio cannot read (non-CSS language) at ${loc} may use it`);
  const list = [...elements.values()];
  return {
    scope: 'token',
    summary: `Global design token ${name} (${def.file}:${def.line}). Changes every place that uses it: ${rules.length} rule(s)${names.length > 1 ? ` (including tokens built from it: ${names.slice(1).join(', ')})` : ''}, ${list.length} known element(s).`,
    rules, elements: list, certainty: unknowns.length ? 'partial' : 'known', unknowns, overriddenAt: [], notes: [],
  };
}

export function ruleImpact(model: ProjectModel, src: ProjectSource, rule: RuleLoc, loc: SourceLocation, what: string): Impact {
  const r = elementsForRule(model, src, rule);
  const n = r.elements.length;
  return {
    scope: 'rule',
    summary: `Shared CSS rule "${rule.selector}"${rule.media ? ` at @media ${rule.media}` : ''} in ${src.kind === 'scoped' ? 'the component style block of ' : ''}${src.file}:${loc.line}. ${what} ${n === 1 ? 'One known element uses this rule.' : `${n} known elements use this rule.`}`,
    rules: [loc], elements: r.elements, certainty: r.unknowns.length ? 'partial' : 'known', unknowns: r.unknowns, overriddenAt: [], notes: [],
  };
}

export function elementImpact(file: SourceFile, index: AstroIndex, el: ElementInfo, what: string): Impact {
  return {
    scope: 'element',
    summary: `Only this element: <${el.tag}> at ${file.rel}:${el.line}. ${what}`,
    rules: [], elements: [affected(file, index, el)], certainty: 'known', unknowns: [], overriddenAt: [], notes: el.context === 'conditional' ? ['It only shows when its condition is true.'] : [],
  };
}
