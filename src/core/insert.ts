// Insert a component into an .astro page (slice C3, COMPONENT-DROPIN-PLAN.md and D-031).
//
// Input is code the owner pastes: one React component file, or a shadcn-format registry item
// (JSON with a `files` list). Nothing here runs the code. Studio reads it as text and works out:
//   - the new files, at paths Studio chooses under src/ (the input never chooses a path);
//   - the imports, rewriting `@/...` aliases to relative paths so no project config changes;
//   - the packages the project doesn't have yet;
//   - risky patterns, shown before approval (outside URLs, fetch, eval, dangerouslySetInnerHTML...);
//   - whether the component needs a `client:` directive to work (D-031, decision 6);
//   - the page edit: an import line in the frontmatter and the usage next to the selected element.
// The page edit is re-parsed with Astro's parser before it is proposed. New code files are
// syntax-checked by the caller (the dev server's own parser), because Studio has no TSX parser.
import { builtinModules } from 'node:module';
import { importRights } from './import-rights.ts';
import { posix } from 'node:path';
import MagicString from 'magic-string';
import { escapeAstroText, indexAstro, makeId, type ElementInfo } from './astro-source.ts';
import type { ProjectFiles } from './project.ts';
import { EditRefused, loadElement } from './styles.ts';

export const LIMITS = { totalChars: 200_000, fileChars: 100_000, files: 12, packages: 20 };

export type Position = 'before' | 'after' | 'inside';

export interface InsertRequest {
  /** The pasted code: a component file, or a registry item as JSON. */
  code: string;
  /** Where the code came from (a URL or a name), as the owner gives it. Optional. */
  source?: string;
  /** The licence, as the owner gives it. Optional. */
  licence?: string;
  /** The selected element the component goes next to. */
  targetId: string;
  position: Position;
  /** Optional plain text to put between the component's tags. */
  text?: string;
  /** Date for the provenance comment (YYYY-MM-DD). Defaults to today. */
  date?: string;
}

export interface NewFile {
  rel: string;
  content: string;
  /** What the file is, in plain words, for the review. */
  role: string;
  /** True when the same file already exists with exactly this content, so nothing is written. */
  exists: boolean;
}

export interface PackageNeed {
  name: string;
  /** Version range the input asked for (registry items), or null for "latest". */
  range: string | null;
  /** Which new file imports it, or "registry item". */
  reason: string;
}

export interface Finding { severity: 'block' | 'warn'; file: string; line: number; detail: string }

export interface InsertPlan {
  componentName: string;
  files: NewFile[];
  page: { rel: string; baseHash: string; newContent: string };
  importLine: string | null;
  usage: string;
  /** Usage ID after the edit, so the preview can be checked after reload. */
  usageId: string;
  hydration: { directive: string | null; reason: string };
  packages: PackageNeed[];
  /** Packages the code imports that the project already has. */
  existingPackages: string[];
  findings: Finding[];
  /** Notes for the review that are not warnings. */
  notes: string[];
  /** Stage 4 (D-040): reasons the owner must confirm their right to use the code before it is added. */
  rights?: string[];
}

interface InputFile { name: string; kind: 'ui' | 'lib' | 'hook' | 'component'; content: string }

const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(tsx|ts|jsx|js|css)$/;
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]{0,60}$/;
/** Node's own modules (fs, net, the process modules...). Components run in the browser, so these are refused. */
const NODE_BUILTINS = new Set(builtinModules.map((m) => m.replace(/^node:/, '')));
/** Packages that come with React in an Astro project using @astrojs/react. */
const REACT_PACKAGES = new Set(['react', 'react-dom']);

/** The standard `cn` helper that shadcn-style components import from "@/lib/utils". */
export const CN_HELPER = `import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
`;

const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

// ---------------------------------------------------------------------------------------------
// Reading the input

export function readInput(code: unknown): InputFile[] {
  if (typeof code !== 'string' || !code.trim()) throw new EditRefused('Paste the component code first');
  if (code.length > LIMITS.totalChars) throw new EditRefused(`The pasted code is over ${LIMITS.totalChars / 1000} KB, which is more than Studio accepts in one go`);
  if (code.includes('\0')) throw new EditRefused('The pasted code contains a null character');
  const trimmed = code.trim();
  if (trimmed.startsWith('{')) return readRegistryItem(trimmed);
  if (code.length > LIMITS.fileChars) throw new EditRefused(`A single file is limited to ${LIMITS.fileChars / 1000} KB`);
  return [{ name: '', kind: 'component', content: code }];
}

function readRegistryItem(json: string): InputFile[] {
  let item: unknown;
  try { item = JSON.parse(json); } catch { throw new EditRefused('The pasted text starts with "{" but is not valid JSON. Paste a component file, or a whole registry item.'); }
  const files = (item as { files?: unknown })?.files;
  if (!Array.isArray(files) || files.length === 0) throw new EditRefused('This JSON has no "files" list, so it is not a registry item');
  if (files.length > LIMITS.files) throw new EditRefused(`A registry item may have at most ${LIMITS.files} files`);
  const out: InputFile[] = [];
  for (const f of files) {
    const path = (f as { path?: unknown })?.path;
    const content = (f as { content?: unknown })?.content;
    const type = String((f as { type?: unknown })?.type ?? '');
    if (typeof path !== 'string' || typeof content !== 'string') throw new EditRefused('Every file in the registry item needs a "path" and its "content" (items that only point to other URLs are not accepted)');
    if (content.length > LIMITS.fileChars) throw new EditRefused(`${path} is over ${LIMITS.fileChars / 1000} KB`);
    // Only the file name is used. The input never decides which folder a file is written to.
    const name = path.split(/[\\/]/).pop() ?? '';
    if (!FILE_NAME.test(name)) throw new EditRefused(`Unsupported file name in the registry item: ${path.slice(0, 120)}`);
    const kind = /registry:lib/.test(type) ? 'lib' : /registry:hook/.test(type) ? 'hook' : /registry:ui/.test(type) ? 'ui' : 'component';
    out.push({ name, kind, content });
  }
  const names = out.map((f) => `${f.kind}/${f.name}`);
  if (new Set(names).size !== names.length) throw new EditRefused('The registry item has two files with the same name');
  return out;
}

/** Package names (and optional ranges) a registry item lists under "dependencies". */
export function registryDependencies(code: string): { name: string; range: string | null }[] {
  const trimmed = code.trim();
  if (!trimmed.startsWith('{')) return [];
  const deps = (JSON.parse(trimmed) as { dependencies?: unknown }).dependencies;
  if (deps === undefined) return [];
  if (!Array.isArray(deps) || deps.length > LIMITS.packages) throw new EditRefused('The registry item\'s "dependencies" must be a short list of package names');
  return deps.map((d) => {
    if (typeof d !== 'string') throw new EditRefused('Registry dependencies must be package names');
    const at = d.lastIndexOf('@');
    const name = at > 0 ? d.slice(0, at) : d;
    const range = at > 0 ? d.slice(at + 1) : null;
    if (!PACKAGE_NAME.test(name) || name.length > 214) throw new EditRefused(`Not a valid package name: ${d.slice(0, 80)}`);
    if (range !== null && !/^[\w.^~<>=*| -]{1,40}$/.test(range)) throw new EditRefused(`Unsupported version range for ${name}: ${range.slice(0, 40)}`);
    return { name, range };
  });
}

// ---------------------------------------------------------------------------------------------
// Imports and exports

export interface ImportRef { spec: string; start: number; end: number; line: number; dynamic: boolean; require: boolean }

/** Module specifiers in static imports, re-exports, import() and require(). Offsets are of the text inside the quotes. */
export function findImports(code: string): ImportRef[] {
  const out: ImportRef[] = [];
  const add = (m: RegExpExecArray, group: number, dynamic: boolean, require: boolean) => {
    const spec = m[group];
    const start = m.index + m[0].lastIndexOf(spec);
    out.push({ spec, start, end: start + spec.length, line: lineAt(code, start), dynamic, require });
  };
  const stat = /(^|[;\n}])[ \t]*(?:import|export)[ \t]+(?:type[ \t]+)?(?:[\w$*{},\s]+?[ \t\n]+from[ \t]*)?(["'])([^"'\n]+)\2/g;
  for (let m = stat.exec(code); m; m = stat.exec(code)) add(m, 3, false, false);
  const dyn = /\bimport\s*\(\s*(["'`])([^"'`\n]+)\1\s*\)/g;
  for (let m = dyn.exec(code); m; m = dyn.exec(code)) add(m, 2, true, false);
  const req = /\brequire\s*\(\s*(["'`])([^"'`\n]+)\1\s*\)/g;
  for (let m = req.exec(code); m; m = req.exec(code)) add(m, 2, false, true);
  return out.sort((a, b) => a.start - b.start);
}

/** The package a bare specifier belongs to ("@scope/name/sub" -> "@scope/name"). */
export function packageOf(spec: string): string {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** Exported component names, in source order: `export default function X`, `export function X`, `export const X`. */
export function exportedComponents(code: string): { name: string; isDefault: boolean }[] {
  const out: { name: string; isDefault: boolean }[] = [];
  const re = /\bexport[ \t]+(default[ \t]+)?(?:async[ \t]+)?(?:function[ \t]*\*?[ \t]*|const[ \t]+|let[ \t]+|class[ \t]+)([A-Za-z_$][\w$]*)/g;
  for (let m = re.exec(code); m; m = re.exec(code)) if (COMPONENT_NAME.test(m[2])) out.push({ name: m[2], isDefault: !!m[1] });
  const list = /\bexport[ \t]*\{([^}]{1,500})\}(?![ \t]*from)/g;
  for (let m = list.exec(code); m; m = list.exec(code)) {
    for (const part of m[1].split(',')) {
      const [local, alias] = part.trim().split(/\s+as\s+/);
      const name = (alias ?? local)?.trim();
      if (name === 'default' && local && COMPONENT_NAME.test(local.trim())) out.push({ name: local.trim(), isDefault: true });
      else if (name && COMPONENT_NAME.test(name)) out.push({ name, isDefault: false });
    }
  }
  const def = /\bexport[ \t]+default[ \t]+([A-Z][A-Za-z0-9]*)[ \t]*;?[ \t]*$/m.exec(code);
  if (def && !out.some((o) => o.name === def[1])) out.push({ name: def[1], isDefault: true });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Static check and hydration

const RISKS: { re: RegExp; severity: 'block' | 'warn'; detail: string }[] = [
  { re: /\bfetch\s*\(/g, severity: 'warn', detail: 'calls fetch(), so it can send or load data over the network' },
  { re: /\b(XMLHttpRequest|WebSocket|EventSource)\b/g, severity: 'warn', detail: 'opens network connections ($1)' },
  { re: /\bnavigator\s*\.\s*sendBeacon\b/g, severity: 'warn', detail: 'sends data with navigator.sendBeacon' },
  { re: /\beval\s*\(/g, severity: 'warn', detail: 'uses eval(), which runs text as code' },
  { re: /\bnew\s+Function\s*\(/g, severity: 'warn', detail: 'uses new Function(), which runs text as code' },
  { re: /\bdangerouslySetInnerHTML\b/g, severity: 'warn', detail: 'uses dangerouslySetInnerHTML, which inserts raw HTML' },
  { re: /\bdocument\s*\.\s*cookie\b/g, severity: 'warn', detail: 'reads or writes cookies' },
  { re: /\b(localStorage|sessionStorage|indexedDB)\b/g, severity: 'warn', detail: 'stores data in the browser ($1)' },
  { re: /\bprocess\s*\.\s*env\b/g, severity: 'warn', detail: 'reads environment variables (process.env)' },
];
// SVG and XML namespaces are identifiers, not requests.
const NAMESPACE_URL = /^https?:\/\/www\.w3\.org\//;

export function staticCheck(file: string, code: string): Finding[] {
  const out: Finding[] = [];
  for (const r of RISKS) {
    r.re.lastIndex = 0;
    for (let m = r.re.exec(code); m; m = r.re.exec(code)) out.push({ severity: r.severity, file, line: lineAt(code, m.index), detail: r.detail.replace('$1', m[1] ?? '') });
  }
  const url = /\b(https?|wss?):\/\/[^\s"'`)<>{}]+/g;
  for (let m = url.exec(code); m; m = url.exec(code)) {
    if (NAMESPACE_URL.test(m[0])) continue;
    out.push({ severity: 'warn', file, line: lineAt(code, m.index), detail: `contains an outside address: ${m[0].slice(0, 120)}` });
  }
  return out;
}

const HOOK = /\buse(State|Effect|LayoutEffect|InsertionEffect|Reducer|Ref|Transition|Context|SyncExternalStore|ImperativeHandle|DeferredValue|Optimistic|ActionState|FormStatus)\s*[(<]/;
const HANDLER = /\son(Click|DoubleClick|Change|Input|Submit|Mouse\w*|Pointer\w*|Key\w*|Focus|Blur|Touch\w*|Scroll|Wheel|Drag\w*|Drop|Animation\w*|Transition\w*)\s*=\s*\{/;
const BROWSER_PACKAGES = /^(motion|framer-motion|@react-spring\/.+|react-use-measure|@use-gesture\/.+)$/;

/**
 * Whether the component needs to run in the visitor's browser (D-031, decision 6). Only plain
 * signs count: a "use client" line, React state or effect hooks, event handlers, or an animation
 * package. A CSS-only hover effect does not need it.
 */
export function hydrationFor(files: { rel: string; content: string }[], packages: string[]): { directive: string | null; reason: string } {
  for (const f of files) {
    if (/^\s*(\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use client["']/.test(f.content)) return { directive: 'client:load', reason: `${f.rel} starts with "use client", so it is written to run in the browser` };
    const hook = HOOK.exec(f.content);
    if (hook) return { directive: 'client:load', reason: `${f.rel} uses React's use${hook[1]}, which only works in the browser` };
    const handler = HANDLER.exec(f.content);
    if (handler) return { directive: 'client:load', reason: `${f.rel} has an on${handler[1]} handler, which only works in the browser` };
  }
  const anim = packages.find((p) => BROWSER_PACKAGES.test(p));
  if (anim) return { directive: 'client:load', reason: `it uses ${anim}, which animates in the browser` };
  return { directive: null, reason: 'No browser code found (no "use client", hooks or event handlers), so it is rendered as HTML only and ships no JavaScript to visitors' };
}

// ---------------------------------------------------------------------------------------------
// The plan

function projectPackages(files: ProjectFiles): Record<string, string> {
  try {
    const pkg = JSON.parse(files.read('package.json').content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return { ...(pkg.devDependencies ?? {}), ...(pkg.dependencies ?? {}) };
  } catch { throw new EditRefused('The project has no readable package.json'); }
}

function folderFor(kind: InputFile['kind']): string {
  return kind === 'lib' ? 'src/lib' : kind === 'hook' ? 'src/hooks' : kind === 'ui' ? 'src/components/ui' : 'src/components';
}

const stripExt = (p: string) => p.replace(/\.(tsx|ts|jsx|js)$/, '');

function relativeImport(fromRel: string, toRel: string, keepExt: boolean): string {
  let r = posix.relative(posix.dirname(fromRel), keepExt ? toRel : stripExt(toRel));
  if (!r.startsWith('.')) r = './' + r;
  return r;
}

function oneLine(v: unknown, name: string): string {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > 300 || /[\r\n\0]/.test(v) || v.includes('*/')) throw new EditRefused(`${name} must be one line of text, at most 300 characters`);
  return v.trim();
}

function provenance(date: string, source: string, licence: string, ext: string): string {
  const lines = [`Added on ${date} from code pasted by the site owner.`, `Source: ${source || 'not given'}. Licence: ${licence || 'not given'}.`];
  return ext === 'css' ? `/* ${lines.join(' ')} */\n` : lines.map((l) => `// ${l}`).join('\n') + '\n';
}

function lineIndent(source: string, offset: number): string | null {
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1;
  const before = source.slice(lineStart, offset);
  return /^[ \t]*$/.test(before) ? before : null;
}

export function planInsert(files: ProjectFiles, req: InsertRequest): InsertPlan {
  const inputs = readInput(req.code);
  const source = oneLine(req.source, 'Source');
  const licence = oneLine(req.licence, 'Licence');
  const date = req.date && /^\d{4}-\d{2}-\d{2}$/.test(req.date) ? req.date : new Date().toISOString().slice(0, 10);
  if (!['before', 'after', 'inside'].includes(req.position)) throw new EditRefused('Choose above, below or inside the selected element');
  const text = req.text === undefined || req.text === '' ? '' : oneLine(req.text, 'Text');

  const { file: page, index, el } = loadElement(files, req.targetId);
  if (!page.rel.startsWith('src/')) throw new EditRefused('Studio inserts components only into pages and components under src/');
  if (el.context !== 'static') throw new EditRefused('The selected element is inside a loop, a condition or an expression. Select an element that is rendered once.');

  // 1. The main component and where every file goes.
  const findings: Finding[] = [];
  const notes: string[] = [];
  let main: InputFile | null = null;
  let mainExport: { name: string; isDefault: boolean } | null = null;
  for (const kind of ['ui', 'component', 'hook', 'lib'] as const) {
    for (const f of inputs.filter((x) => x.kind === kind)) {
      if (/\.css$/.test(f.name)) continue;
      const exp = exportedComponents(f.content);
      const preferred = exp.find((e) => e.isDefault) ?? exp[0];
      if (preferred && !main) { main = f; mainExport = preferred; }
    }
  }
  if (!main || !mainExport) throw new EditRefused('No exported React component was found. Studio looks for "export default function Name", "export function Name" or "export const Name", with a name starting with a capital letter.');
  const name = mainExport.name;
  if (!main.name) main.name = `${name}.tsx`;
  if (!/\.(tsx|jsx)$/.test(main.name)) throw new EditRefused(`The component file must be .tsx or .jsx (found ${main.name})`);

  const placed = inputs.map((f) => ({ input: f, rel: `${folderFor(f.kind)}/${f.name}` }));
  const rels = placed.map((p) => p.rel.toLowerCase());
  if (new Set(rels).size !== rels.length) throw new EditRefused('Two pasted files would be written to the same place');

  // 2. Imports: rewrite aliases and relative paths, collect packages.
  const have = projectPackages(files);
  const needed = new Map<string, PackageNeed>();
  const existing = new Set<string>();
  const extra: NewFile[] = [];
  const outFiles: NewFile[] = [];
  const allImportedPackages: string[] = [];
  const byStem = new Map(placed.map((p) => [stripExt(p.rel), p]));
  const findPlaced = (stem: string) => byStem.get(stem) ?? null;
  const existingSource = (stem: string): string | null => {
    for (const ext of ['.tsx', '.ts', '.jsx', '.js']) if (files.exists(stem + ext)) return stem + ext;
    return null;
  };

  for (const p of placed) {
    const ms = new MagicString(p.input.content);
    const ext = p.rel.split('.').pop()!;
    if (ext !== 'css') {
      for (const imp of findImports(p.input.content)) {
        const spec = imp.spec;
        if (imp.require) findings.push({ severity: 'warn', file: p.rel, line: imp.line, detail: `uses require("${spec.slice(0, 80)}"), which browser components should not need` });
        if (imp.dynamic) findings.push({ severity: 'warn', file: p.rel, line: imp.line, detail: `loads "${spec.slice(0, 80)}" with import() while it runs` });
        const bare = spec.replace(/^node:/, '');
        if (spec.startsWith('node:') || NODE_BUILTINS.has(packageOf(bare))) {
          findings.push({ severity: 'block', file: p.rel, line: imp.line, detail: `imports Node's "${spec.slice(0, 60)}" module. Components run in the browser, so Studio will not add it.` });
          continue;
        }
        let target: string | null = null;
        if (spec.startsWith('./') || spec.startsWith('../')) {
          const stem = stripExt(posix.normalize(posix.join(posix.dirname(p.rel), spec)));
          const hit = findPlaced(stem) ?? placed.find((q) => posix.basename(stripExt(q.rel)) === posix.basename(stem)) ?? null;
          if (hit) target = hit.rel;
          else { findings.push({ severity: 'block', file: p.rel, line: imp.line, detail: `imports ${spec}, which is not in the pasted code` }); continue; }
        } else if (spec.startsWith('@/') || spec.startsWith('~/')) {
          const stem = 'src/' + stripExt(spec.slice(2));
          const hit = findPlaced(stem);
          if (hit) target = hit.rel;
          else {
            const onDisk = existingSource(stem);
            if (onDisk) target = onDisk;
            else if (stem === 'src/lib/utils') {
              // The standard shadcn helper. Studio adds it, with its two packages.
              target = 'src/lib/utils.ts';
              if (!extra.some((x) => x.rel === target)) extra.push({ rel: target, content: CN_HELPER, role: 'The standard "cn" class-name helper that shadcn-style components import', exists: false });
              for (const pkg of ['clsx', 'tailwind-merge']) {
                if (have[pkg]) existing.add(pkg);
                else if (!needed.has(pkg)) needed.set(pkg, { name: pkg, range: null, reason: 'src/lib/utils.ts (the "cn" helper)' });
              }
            } else { findings.push({ severity: 'block', file: p.rel, line: imp.line, detail: `imports ${spec}, which is neither in the pasted code nor in the project` }); continue; }
          }
        } else if (/^[a-z@]/i.test(spec)) {
          const pkg = packageOf(spec);
          if (!PACKAGE_NAME.test(pkg)) { findings.push({ severity: 'block', file: p.rel, line: imp.line, detail: `imports "${spec.slice(0, 80)}", which is not a valid package name` }); continue; }
          allImportedPackages.push(pkg);
          if (have[pkg]) existing.add(pkg);
          else if (REACT_PACKAGES.has(pkg)) findings.push({ severity: 'block', file: p.rel, line: imp.line, detail: `needs ${pkg}, but this project does not use React. Adding React to a project is not something Studio does yet.` });
          else if (!needed.has(pkg)) needed.set(pkg, { name: pkg, range: null, reason: p.rel });
          continue;
        } else {
          findings.push({ severity: 'block', file: p.rel, line: imp.line, detail: `imports "${spec.slice(0, 80)}", which Studio cannot resolve` });
          continue;
        }
        const rewritten = relativeImport(p.rel, target, /\.css$/.test(target) || /\.(tsx|ts|jsx|js)$/.test(spec));
        if (rewritten !== spec) ms.overwrite(imp.start, imp.end, rewritten);
      }
    }
    findings.push(...staticCheck(p.rel, p.input.content));
    const role = p.input === main ? `The ${name} component` : p.input.kind === 'lib' ? 'A helper the component imports' : p.input.kind === 'hook' ? 'A React hook the component imports' : 'A file the component imports';
    outFiles.push({ rel: p.rel, content: provenance(date, source, licence, ext) + ms.toString(), role, exists: false });
  }
  for (const d of registryDependencies(req.code)) {
    if (have[d.name]) existing.add(d.name);
    else if (!needed.has(d.name)) needed.set(d.name, { name: d.name, range: d.range, reason: 'listed in the registry item' });
    else if (d.range) needed.get(d.name)!.range = d.range;
    allImportedPackages.push(d.name);
  }
  if (needed.size > LIMITS.packages) throw new EditRefused(`The component needs ${needed.size} packages, more than Studio adds in one go (${LIMITS.packages})`);

  // 3. Files that already exist: identical content is reused, anything else is refused.
  for (const f of [...outFiles, ...extra]) {
    if (!files.exists(f.rel)) continue;
    const current = files.read(f.rel).content;
    if (current === f.content) { f.exists = true; continue; }
    throw new EditRefused(`${f.rel} already exists with different content. Studio will not overwrite it. Rename or move that file first.`);
  }

  // 4. Tailwind classes without Tailwind.
  const usesUtilities = outFiles.some((f) => /className=["'`{][^"'`]*\b(flex|grid|p[xy]?-\d|m[xy]?-\d|rounded(-\w+)?|bg-\w+|text-(xs|sm|lg|xl|\w+-\d{2,3}))\b/.test(f.content));
  if (usesUtilities && !have.tailwindcss && !have['@tailwindcss/vite']) findings.push({ severity: 'warn', file: main.name ? `${folderFor(main.kind)}/${main.name}` : name, line: 1, detail: 'is styled with Tailwind classes, but this project does not have Tailwind, so it will look unstyled. Setting up Tailwind is a separate step Studio does not do yet.' });

  // 5. May the owner use it (Stage 4, D-040)? A licence that forbids passing the code on blocks it; an
  // unknown licence or a paid-looking source needs the owner's confirmation before it is applied.
  const rights = importRights({ licence, source, code: req.code });
  for (const reason of rights.reasons) findings.push({ severity: rights.level === 'refuse' ? 'block' : 'warn', file: main.name ? `${folderFor(main.kind)}/${main.name}` : name, line: 1, detail: reason });

  const blocking = findings.filter((f) => f.severity === 'block');
  if (blocking.length) throw new EditRefused(`Studio will not add this component: ${blocking.map((b) => `${b.file}:${b.line} ${b.detail}`).join('; ')}`);

  // 5. The page edit.
  const mainRel = placed.find((p) => p.input === main)!.rel;
  const hydration = hydrationFor(outFiles.map((f) => ({ rel: f.rel, content: f.content })), [...new Set(allImportedPackages)]);
  const spec = relativeImport(page.rel, mainRel, true);
  const placed2 = placeUsage(page, index, el, { name, spec, isDefault: mainExport.isDefault, directive: hydration.directive, text, position: req.position });
  const { newContent, importLine, usage, usageId } = placed2;
  notes.push(...placed2.notes);

  if (hydration.directive) notes.push(`Adds ${hydration.directive} because ${hydration.reason}. This sends the component's JavaScript to visitors.`);
  else notes.push(hydration.reason);

  return {
    componentName: name,
    files: [...outFiles, ...extra],
    page: { rel: page.rel, baseHash: page.hash, newContent },
    importLine,
    usage,
    usageId,
    hydration,
    packages: [...needed.values()].sort((a, b) => a.name.localeCompare(b.name)),
    existingPackages: [...existing].sort(),
    findings,
    notes,
    rights: rights.level === 'confirm' ? rights.reasons : [],
  };
}

/**
 * The page edit for a new component usage: the import line at the end of the frontmatter (when the page
 * does not import it yet) and the usage above, below or inside the selected element. The result is
 * re-parsed with Astro's parser and checked to be exactly what was planned before it is returned.
 * Shared by pasted components (C3) and Studio pieces (Stage 3b).
 */
export function placeUsage(page: { rel: string; content: string }, index: { imports: Map<string, string> }, el: ElementInfo,
  o: { name: string; spec: string; isDefault: boolean; directive: string | null; text: string; position: Position }): { newContent: string; importLine: string | null; usage: string; usageId: string; notes: string[] } {
  const { name, spec } = o;
  const eol = page.content.includes('\r\n') ? '\r\n' : '\n';
  const known = index.imports.get(name);
  if (known !== undefined && known !== spec) throw new EditRefused(`This page already imports something called ${name} (from ${known}). Rename one of them first.`);
  const importLine = known === undefined ? (o.isDefault ? `import ${name} from '${spec}';` : `import { ${name} } from '${spec}';`) : null;
  const usage = `<${name}${o.directive ? ' ' + o.directive : ''}${o.text ? `>${escapeAstroText(o.text)}</${name}>` : ' />'}`;

  const s = new MagicString(page.content);
  let usageOffset: number;
  const indent = lineIndent(page.content, el.offset) ?? '';
  if (o.position === 'before') {
    s.appendLeft(el.offset, `${usage}${eol}${indent}`);
    usageOffset = el.offset;
  } else if (o.position === 'after') {
    s.appendLeft(el.end, `${eol}${indent}${usage}`);
    usageOffset = el.end + eol.length + indent.length;
  } else {
    const selfClosing = page.content.slice(el.openStart, el.openEnd).trimEnd().endsWith('/>');
    if (selfClosing || el.openEnd === el.end) throw new EditRefused(`<${el.tag}> has no inside to put a component in. Choose above or below instead.`);
    const closeStart = page.content.lastIndexOf('</', el.end - 1);
    if (closeStart < el.openEnd) throw new EditRefused('Could not find the closing tag of the selected element');
    const closeIndent = lineIndent(page.content, closeStart);
    if (closeIndent !== null) {
      const lineStart = closeStart - closeIndent.length;
      const childIndent = `${closeIndent}${/\t/.test(closeIndent) ? '\t' : '  '}`;
      s.appendLeft(lineStart, `${childIndent}${usage}${eol}`);
      usageOffset = lineStart + childIndent.length;
    } else {
      s.appendLeft(closeStart, usage);
      usageOffset = closeStart;
    }
  }
  // The import goes at the end of the frontmatter, so it never shifts the usage offset computed above
  // unless the page has no frontmatter yet; both cases are accounted for below.
  let shift = 0;
  if (importLine) {
    // The closing fence is the first later line that is only "---".
    const open = /^﻿?[ \t]*---[ \t]*\r?\n/.exec(page.content);
    const close = open ? /^[ \t]*---[ \t]*$/m.exec(page.content.slice(open[0].length)) : null;
    if (open && close) {
      // After the last import line of the frontmatter, or at its start when it has none.
      const body = page.content.slice(open[0].length, open[0].length + close.index);
      const lastImport = findImports(body).filter((i) => !i.dynamic && !i.require).pop();
      let at = open[0].length;
      if (lastImport) {
        const nl = body.indexOf('\n', lastImport.end);
        at = nl === -1 ? open[0].length + close.index : open[0].length + nl + 1;
      }
      const insert = `${importLine}${eol}`;
      s.appendLeft(at, insert);
      if (at <= usageOffset) shift = insert.length;
    } else if (open) {
      throw new EditRefused('The page\'s frontmatter has no closing "---" line');
    } else {
      const block = `---${eol}${importLine}${eol}---${eol}`;
      s.prepend(block);
      shift = block.length;
    }
  }
  const newContent = s.toString();
  usageOffset += shift;

  // 6. Re-parse and confirm the result is exactly what was planned.
  let after;
  try { after = indexAstro(newContent); } catch (e) { throw new EditRefused(`The page would not parse after the insertion, so it was not proposed: ${(e as Error).message.slice(0, 200)}`); }
  const inserted: ElementInfo | undefined = after.byOffset.get(usageOffset);
  if (!inserted || inserted.tag !== name || !inserted.isComponent) throw new EditRefused('Studio could not confirm where the component ends up in the page, so it was not proposed');
  if (after.imports.get(name) !== spec) throw new EditRefused('Studio could not confirm the import line in the page, so it was not proposed');
  const notes: string[] = [];
  if (!inserted.isIsland && !inserted.usage) notes.push('Studio cannot select this usage in the preview after it is added (it sits at the top level of the page or next to a slot), so the check after reload only looks for errors.');
  return { newContent, importLine, usage, usageId: makeId(page.rel, usageOffset, after.hash8), notes };
}
