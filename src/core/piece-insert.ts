// Insert a Studio piece into an .astro page (Stage 3b, D-037).
//
// A Studio piece (D-036) becomes one ordinary Astro component: the piece's markup, and a scoped
// <style> block with the piece's CSS and its parameter values. Nothing else is written:
//   - no script, so no JavaScript is sent to visitors and nothing needs a client: directive. The one
//     exception is a shader piece (Stage 3c, D-039): it also gets Studio's fixed WebGL2 runner as one
//     <script is:inline>, which makes no requests and loads nothing, and the review flags it;
//   - no packages;
//   - no Studio code or attributes, only a one-line provenance comment, as with pasted components (C3).
// The page edit (import line and usage) is the same as for pasted components, re-parsed with Astro's
// parser before it is proposed, and it then goes through the same review, approval, check after
// reload and revert (insertions.ts).
import { indexAstro, makeId } from './astro-source.ts';
import type { ProjectFiles } from './project.ts';
import { EditRefused, loadElement } from './styles.ts';
import { placeUsage, type InsertPlan, type Position } from './insert.ts';
import { PieceRefused, checkStudioPiece, resolveValues, shaderUniforms, type StudioPieceContent } from './studio-piece.ts';
import { shaderScript } from './shader-runtime.ts';

export interface PieceInsertRequest {
  /** The piece's name in the library, like "Soft card". */
  name: string;
  version: number;
  /** The variant's name, when the values come from a saved variant. */
  variant: string | null;
  licence: string;
  content: StudioPieceContent;
  /** Parameter values; any not given take the piece's defaults. */
  values: Record<string, unknown>;
  targetId: string;
  position: Position;
  /** Date for the provenance comment (YYYY-MM-DD). Defaults to today. */
  date?: string;
}

/** "Soft card" + "Warm" -> "SoftCardWarm". Only letters and digits, starting with a capital letter. */
export function componentNameFor(name: string, variant: string | null): string {
  const words = `${name} ${variant ?? ''}`.normalize('NFKD').replace(/[^A-Za-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  let out = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('').slice(0, 60);
  if (!/^[A-Z]/.test(out)) out = `Piece${out}`.slice(0, 60);
  return out;
}

/** The class on the piece's one outer element: its parameter values are set there, so they reach every part of the piece. */
export function rootClassOf(html: string): string {
  let index;
  try { index = indexAstro(html); } catch (e) { throw new EditRefused(`The piece's markup does not parse: ${(e as Error).message.slice(0, 200)}`); }
  const top = index.elements.filter((e) => e.ancestors.length === 0 && !e.isComponent);
  if (top.length !== 1) throw new EditRefused(`Studio adds pieces with exactly one outer element; this one has ${top.length}`);
  const cls = top[0].classes[0];
  if (!cls || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(cls)) throw new EditRefused('The piece\'s outer element needs a plain class name, so Studio can set its values there');
  return cls;
}

/** The new component file: provenance comment, markup, and the scoped style with the values. */
export function pieceComponentSource(req: Pick<PieceInsertRequest, 'name' | 'version' | 'variant' | 'licence' | 'content' | 'values' | 'date'>): string {
  let content: StudioPieceContent;
  let values: Record<string, string>;
  try {
    content = checkStudioPiece(req.content);
    values = resolveValues(content, req.values);
  } catch (e) {
    if (e instanceof PieceRefused) throw new EditRefused(e.message);
    throw e;
  }
  // Astro reads { and } in markup as code. Studio pieces are static, so refuse rather than escape.
  if (/[{}]/.test(content.html)) throw new EditRefused('The piece\'s markup has { or }, which Astro would read as code, so Studio will not add it');
  const root = rootClassOf(content.html);
  const date = req.date && /^\d{4}-\d{2}-\d{2}$/.test(req.date) ? req.date : new Date().toISOString().slice(0, 10);
  const plain = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/\*\//g, '* /').replace(/-->/g, '- ->').slice(0, 200);
  const what = `${plain(req.name)} v${req.version}${req.variant ? `, variant "${plain(req.variant)}"` : ''}`;
  const vars = content.params.map((p) => `    ${p.name}: ${values[p.name]};`).join('\n');
  return [
    '---',
    `// ${what}. Licence: ${plain(req.licence)}. Added ${date}.`,
    '---',
    content.html.trim(),
    '',
    '<style>',
    `  .${root} {`,
    vars,
    '  }',
    content.css.trim().split('\n').map((l) => (l ? `  ${l}` : l)).join('\n'),
    '</style>',
    '',
    // Astro leaves an is:inline script as it is: no bundling, no imports, nothing hoisted.
    ...(content.shader ? ['<script is:inline>', shaderScript(root, content.shader.fragment, shaderUniforms(content)), '</script>', ''] : []),
  ].join('\n');
}

export function planPieceInsert(files: ProjectFiles, req: PieceInsertRequest): InsertPlan {
  if (!['before', 'after', 'inside'].includes(req.position)) throw new EditRefused('Choose above, below or inside the selected element');
  const { file: page, index, el } = loadElement(files, req.targetId);
  if (!page.rel.startsWith('src/')) throw new EditRefused('Studio inserts components only into pages and components under src/');
  if (el.context !== 'static') throw new EditRefused('The selected element is inside a loop, a condition or an expression. Select an element that is rendered once.');

  const name = componentNameFor(req.name, req.variant);
  const rel = `src/components/${name}.astro`;
  const source = pieceComponentSource(req);
  const shader = !!checkStudioPiece(req.content).shader;
  // The generated file must parse as Astro before anything is proposed.
  let compIndex;
  try { compIndex = indexAstro(source); } catch (e) { throw new EditRefused(`The component would not parse, so it was not proposed: ${(e as Error).message.slice(0, 200)}`); }
  // An .astro component's usage is not marked in the preview, but its own elements are (in its own
  // file). The check after reload looks for the piece's outer element there.
  const outer = compIndex.elements.find((e) => e.ancestors.length === 0 && !e.isComponent);
  if (!outer) throw new EditRefused('Studio could not find the piece\'s outer element in the new component, so it was not proposed');
  let exists = false;
  if (files.exists(rel)) {
    if (files.read(rel).content !== source) throw new EditRefused(`${rel} already exists with different content. Studio will not overwrite it. Rename or move that file first, or save this as a variant with another name.`);
    exists = true;
  }

  const spec = `${'../'.repeat(page.rel.split('/').length - 2)}components/${name}.astro`.replace(/^(?!\.)/, './');
  const placed = placeUsage(page, index, el, { name, spec, isDefault: true, directive: null, text: '', position: req.position });
  return {
    componentName: name,
    files: [{ rel, content: source, role: `The ${name} component: the "${req.name}" Studio piece${req.variant ? ` with the "${req.variant}" variant` : ''}, as markup and a scoped style${shader ? ', plus Studio\'s WebGL2 shader runner' : ''}`, exists }],
    page: { rel: page.rel, baseHash: page.hash, newContent: placed.newContent },
    importLine: placed.importLine,
    usage: placed.usage,
    usageId: makeId(rel, outer.offset, compIndex.hash8),
    hydration: shader
      ? { directive: null, reason: 'An Astro component with markup, CSS and one inline script (Studio\'s WebGL2 shader runner). No framework code is sent to visitors.' }
      : { directive: null, reason: 'An Astro component with only markup and CSS: no JavaScript is sent to visitors.' },
    packages: [],
    existingPackages: [],
    findings: shader ? [{ severity: 'warn', file: rel, line: source.split('\n').indexOf('<script is:inline>') + 1, detail: 'runs a small script in visitors\' browsers: Studio\'s WebGL2 shader runner draws the piece\'s shader into its <canvas>. It makes no requests and loads nothing; with reduced motion it draws one still frame; without WebGL2 the CSS background shows instead. A site with a strict Content Security Policy may need to allow it.' }] : [],
    notes: [shader ? 'No packages. One inline script: Studio\'s shader runner.' : 'No packages, no scripts.', 'The values are set on the piece\'s outer element in its scoped <style>, so they apply only to this component.', 'After it is added, Studio reloads the preview and looks for the piece\'s outer element in it.'],
  };
}
