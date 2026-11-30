// Declaration-level undo for Studio's own CSS edits, used by revert when the line-based revert
// can't be applied (for example, another Studio change was made later on the same one-line rule).
// It changes only what Studio wrote: it restores a value Studio set, removes a declaration Studio
// added, and removes a rule (or @media block) Studio created once it is empty. Anything it can't
// identify exactly once is refused. Unrelated CSS is never reformatted: PostCSS reproduces untouched
// text byte for byte, and Studio checks that before changing anything.
import type { AtRule, Root, Rule } from 'postcss';
import { indexAstro } from './astro-source.ts';
import { parseCss, normaliseSelector, normaliseMedia } from './css.ts';
import { EditRefused, type CssOp } from './styles.ts';

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/** Applies fn to the CSS of one stylesheet: the whole .css file, or one <style> block of an .astro file. */
function withBlock(content: string, rel: string, styleIndex: number | null, fn: (css: string) => string): string {
  if (styleIndex === null || !rel.endsWith('.astro')) return fn(content);
  const block = indexAstro(content).styles.find((s) => s.index === styleIndex);
  if (!block) throw new EditRefused('Cannot revert: the style block Studio changed is no longer there');
  return content.slice(0, block.contentStart) + fn(content.slice(block.contentStart, block.contentEnd)) + content.slice(block.contentEnd);
}

function parseExact(css: string): Root {
  const root = parseCss(css);
  if (root.toString() !== css) throw new EditRefused('Cannot revert: Studio could not read this stylesheet without changing its layout, so it will not touch it');
  return root;
}

/** Top-level rules (or rules directly inside a top-level @media) with this selector and media. */
function rulesFor(root: Root, selector: string, media: string | null): Rule[] {
  const out: Rule[] = [];
  root.walkRules((r) => {
    if (normaliseSelector(r.selector) !== selector) return;
    const p = r.parent;
    if (media === null ? p?.type === 'root' : p?.type === 'atrule' && (p as AtRule).name === 'media' && normaliseMedia((p as AtRule).params) === media && p.parent?.type === 'root') out.push(r);
  });
  return out;
}

/** Undoes Studio's CSS operations (latest first). Throws EditRefused if any can't be found exactly once. */
export function semanticRevert(content: string, rel: string, ops: CssOp[]): string {
  let out = content;
  for (const op of [...ops].reverse()) {
    out = withBlock(out, rel, op.styleIndex, (css) => {
      const root = parseExact(css);
      const decls = rulesFor(root, op.selector, op.media).flatMap((r) => (r.nodes ?? []).filter((n) => n.type === 'decl' && n.prop === op.prop && same(n.value, op.value)));
      if (decls.length !== 1) throw new EditRefused(`Cannot revert: Studio can't find exactly one "${op.prop}: ${op.value}" in "${op.selector}"${op.media ? ` @media ${op.media}` : ''} any more`);
      const d = decls[0] as import('postcss').Declaration;
      if (op.kind === 'set') {
        if (op.from === undefined) throw new EditRefused('Cannot revert: the earlier value was not recorded');
        d.value = op.from;
      } else {
        d.remove();
      }
      return root.toString();
    });
  }
  return out;
}

export interface CreatedRule { styleIndex: number | null; selector: string; media: string | null; createdMedia?: boolean }

const emptyRules = (root: Root, c: CreatedRule) => rulesFor(root, c.selector, c.media).filter((r) => !r.nodes || r.nodes.length === 0);

/**
 * After a revert: rules that Studio created (and @media blocks it created for them) and that the
 * revert has just left empty are removed. Empty rules that were already empty are left alone.
 */
export function removeEmptyCreated(before: string, after: string, rel: string, created: CreatedRule[]): { content: string; removed: string[] } {
  const removed: string[] = [];
  let out = after;
  const seen = new Set<string>();
  for (const c of created) {
    const k = `${c.styleIndex}|${c.selector}|${c.media}`;
    if (seen.has(k)) continue;
    seen.add(k);
    let wasEmpty = 0;
    try { withBlock(before, rel, c.styleIndex, (css) => { wasEmpty = emptyRules(parseCss(css), c).length; return css; }); } catch { continue; }
    out = withBlock(out, rel, c.styleIndex, (css) => {
      const root = parseExact(css);
      const empties = emptyRules(root, c);
      const extra = empties.length - wasEmpty;
      if (extra <= 0) return css;
      for (const r of empties.slice(-extra)) {
        const parent = r.parent;
        r.remove();
        removed.push(`${c.selector}${c.media ? ` @media ${c.media}` : ''}`);
        if (c.createdMedia && parent && parent.type === 'atrule' && (!parent.nodes || parent.nodes.length === 0)) parent.remove();
      }
      return root.toString();
    });
  }
  return { content: out, removed };
}
