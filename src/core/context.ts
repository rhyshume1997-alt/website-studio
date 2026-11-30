// Where an element really sits in the page. In Astro, a page's markup is placed inside a layout's
// <slot />, and a component's markup is placed wherever the component is used. So the elements
// above a heading may live in other files. This module follows those links:
//   - an enclosing component usage (e.g. <Base>) -> that component's <slot> (named or default)
//     -> the slot's own ancestors in the layout, then back out to the usage's ancestors;
//   - the top of a component file -> every place the component is used in the project.
// Each result is a chain of ancestors (nearest first) and whether it reaches <html>. Anything Studio
// can't follow (a component from outside the project, a missing slot) leaves the chain incomplete,
// so rules that depend on it stay 'unknown' and edits stay refused.
import { posix } from 'node:path';
import type { AstroIndex, ElementInfo } from './astro-source.ts';
import type { SourceFile } from './project.ts';
import { selectorMatches, type ElementDesc, type MatchResult } from './css.ts';

export interface AstroDoc { file: SourceFile; index: AstroIndex }
export type ElemDesc = ElementDesc & { file: string };
export interface Chain { ancestors: ElemDesc[]; complete: boolean }
export interface Ctx { desc: ElemDesc; file: string; chains: Chain[] }

const MAX_DEPTH = 8;
const MAX_CHAINS = 24;

export function describe(el: ElementInfo, file: string): ElemDesc {
  return { tag: el.tag, classes: el.classes, classVariants: el.classVariants, id: el.idAttr, attrs: el.attrMap, dynamicAttrs: el.dynamicAttrs, hasSpread: el.hasSpread, emptiness: el.emptiness, file };
}

function resolveAstroImport(fromRel: string, spec: string | undefined, docs: Map<string, AstroDoc>): AstroDoc | null {
  if (!spec || !spec.startsWith('.') || !spec.endsWith('.astro')) return null;
  const rel = posix.normalize(posix.join(posix.dirname(fromRel), spec));
  return docs.get(rel) ?? null;
}

function usagesOf(target: AstroDoc, docs: Map<string, AstroDoc>): { doc: AstroDoc; el: ElementInfo }[] {
  const out: { doc: AstroDoc; el: ElementInfo }[] = [];
  for (const doc of docs.values()) {
    for (const el of doc.index.elements) {
      if (!el.isComponent) continue;
      if (resolveAstroImport(doc.file.rel, doc.index.imports.get(el.tag), docs) === target) out.push({ doc, el });
    }
  }
  return out;
}

/**
 * Chains from the element at the start of `outer` (offsets nearest first) up to the top.
 * `resolveUsages` is false while walking inside a layout reached through a slot: the layout's
 * top is then connected to the usage site by the caller.
 */
function up(doc: AstroDoc, outer: number[], firstChild: ElementInfo | null, docs: Map<string, AstroDoc>, resolveUsages: boolean, depth: number): Chain[] {
  if (depth > MAX_DEPTH) return [{ ancestors: [], complete: false }];
  let chains: Chain[] = [{ ancestors: [], complete: false }];
  let child = firstChild;
  for (let i = 0; i < outer.length; i++) {
    const e = doc.index.byOffset.get(outer[i]);
    if (!e) return chains.map((c) => ({ ...c, complete: false }));
    if (!e.isComponent) {
      for (const c of chains) c.ancestors.push(describe(e, doc.file.rel));
      child = e;
      continue;
    }
    // Content placed inside a component usage goes into that component's slot.
    const layout = resolveAstroImport(doc.file.rel, doc.index.imports.get(e.tag), docs);
    if (!layout) return chains.map((c) => ({ ...c, complete: false }));
    const slotName = child?.attrMap.slot ?? null;
    const slots = layout.index.elements.filter((s) => s.tag === 'slot' && ((slotName === null && !('name' in s.attrMap)) || s.attrMap.name === slotName));
    if (slots.length === 0) return chains.map((c) => ({ ...c, complete: false }));
    const inside = slots.flatMap((s) => up(layout, s.outer, s, docs, false, depth + 1));
    const after = up(doc, outer.slice(i + 1), e, docs, resolveUsages, depth + 1);
    const next: Chain[] = [];
    for (const c of chains) for (const a of inside) for (const b of after) {
      next.push({ ancestors: [...c.ancestors, ...a.ancestors, ...b.ancestors], complete: a.complete || b.complete });
      if (next.length > MAX_CHAINS) return next.map((x) => ({ ...x, complete: false }));
    }
    return next;
  }
  // Reached the top of this file.
  const reachesHtml = (c: Chain) => c.ancestors.some((a) => a.tag === 'html');
  if (chains.every(reachesHtml)) return chains.map((c) => ({ ...c, complete: true }));
  if (!resolveUsages || doc.file.rel.startsWith('src/pages/')) return chains;
  const uses = usagesOf(doc, docs);
  if (uses.length === 0) return chains;
  const next: Chain[] = [];
  for (const u of uses) {
    for (const tail of up(u.doc, u.el.outer, u.el, docs, true, depth + 1)) {
      for (const c of chains) next.push({ ancestors: [...c.ancestors, ...tail.ancestors], complete: tail.complete });
      if (next.length > MAX_CHAINS) return next.map((x) => ({ ...x, complete: false }));
    }
  }
  return next;
}

export function contextOf(docs: AstroDoc[], file: string, el: ElementInfo): Ctx {
  const map = new Map(docs.map((d) => [d.file.rel, d]));
  const doc = map.get(file);
  const chains = doc ? up(doc, el.outer, el, map, true, 0) : [{ ancestors: [], complete: false }];
  return { desc: describe(el, file), file, chains };
}

/** The same element, narrowed to one class set (e.g. the copy of a loop item the browser shows). */
export function withClasses(ctx: Ctx, classes: string[]): Ctx {
  return { ...ctx, desc: { ...ctx.desc, classes, classVariants: undefined } };
}

/** The ancestor at position k of chain i, as an element in its own right (for inherited values). */
export function ancestorCtx(ctx: Ctx, i: number, k: number): Ctx {
  const chain = ctx.chains[i];
  const a = chain.ancestors[k];
  return { desc: a, file: a.file, chains: [{ ancestors: chain.ancestors.slice(k + 1), complete: chain.complete }] };
}

/**
 * Does a rule's selector match this element? Scoped (component) styles only reach elements of the
 * same component, so they're judged on same-file ancestors, which are complete for that purpose.
 * Global rules must give the same answer in every chain; if chains disagree, the answer depends on
 * where the component is used, which is 'unknown'.
 */
export function matchIn(selector: string, kind: 'scoped' | 'file', srcFile: string, ctx: Ctx): MatchResult {
  if (kind === 'scoped') {
    if (srcFile !== ctx.file) return 'no';
    const local: ElementDesc[] = [];
    for (const a of ctx.chains[0]?.ancestors ?? []) { if (a.file !== ctx.file) break; local.push(a); }
    return selectorMatches(selector, ctx.desc, local, true);
  }
  const rs = ctx.chains.map((c) => selectorMatches(selector, ctx.desc, c.ancestors, c.complete));
  if (rs.length === 0) return 'unknown';
  if (rs.every((r) => r === rs[0])) return rs[0];
  if (rs.every((r) => r === 'no' || r === 'state')) return 'no';
  return 'unknown';
}
