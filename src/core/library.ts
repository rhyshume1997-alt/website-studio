// The owner's library (D-034): colours, fonts, header styles, components, animations and shaders
// the owner saved from their own sites or asked an agent to make, with every version kept.
//
// Originals only (owner decision, 7 Dec 2026): a piece is the owner's own (saved from their site or
// written by them) or made new by an agent "in the style of" something the owner pointed at. Nothing
// is copied from another site, and the library stores no third-party code.
//
// Plain files in one folder in Studio's data folder (.studio-data by default, git-ignored), outside every project:
//   pieces/<id>/piece.json         name, kind, where it came from, versions (no content)
//   pieces/<id>/versions/<n>.json  one version's content; written once, never changed
//   requests/<id>.json             "make me one like this": what the owner pointed at and asked for
//   log.jsonl                      who did what (ids, kinds, version numbers; never content)
//
// Nothing in the library runs. Code is stored as text; using a component goes through the reviewed
// drop-in (insert.ts), which checks it and shows every file, package and warning before approval.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { secretIn } from './safety-scan.ts';
import { checkScreenshot, ScreenshotRefused, SHOT_LIMITS, type ShotType } from './screenshots.ts';
import { CATEGORIES, defaultCategory, type Category } from './library-search.ts';
import { STARTER_PIECES } from './starter-pieces.ts';
import { checkStudioPiece, resolveValues, PieceRefused, type StudioPieceContent } from './studio-piece.ts';

export { CATEGORIES, defaultCategory, searchPieces, type Category } from './library-search.ts';

// Format 2 (Stage 2a, D-035) adds category, tags, licence and variants. Format 1 pieces are read with
// defaults and written as format 2 the next time they change.
export const FORMAT_VERSION = 2;
export const KINDS = ['colour', 'font', 'header', 'component', 'animation', 'shader', 'piece'] as const;
export type Kind = (typeof KINDS)[number];
/** Kinds whose content is code, used through the reviewed drop-in. */
export const CODE_KINDS: readonly Kind[] = ['component', 'animation', 'shader'];
export type Who = 'owner' | 'agent';

export const LIMITS = { author: 80, dependencies: 40, name: 80, reference: 1000, prompt: 4000, note: 500, code: 100_000, pieces: 5000, requests: 1000, tags: 12, tag: 30, licence: 120, variants: 50, variantValues: 40 };

/** The licence a piece gets when nobody wrote one: the library only holds originals (D-034). */
export const defaultLicence = (by: Who) => (by === 'agent' ? 'Original, made for you by an agent' : 'Your own work');

/** Style properties a header or font piece may hold, each checked as a plain CSS value. */
export const STYLE_PROPS = ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-transform', 'color', 'background-color'] as const;

export type Content =
  | { kind: 'colour'; value: string }
  | { kind: 'font'; styles: Record<string, string>; sample: string }
  | { kind: 'header'; styles: Record<string, string>; sample: string }
  | { kind: 'component' | 'animation' | 'shader'; code: string }
  | StudioPieceContent;

export interface PieceVersion { n: number; made: string; by: Who; note: string; hash: string }
/**
 * A named set of parameter values for one version of a piece (for example "Soft" with --radius: 20px).
 * Parameters are CSS custom properties; each value is a plain value, checked like other library styles.
 * Stored only: nothing applies a variant until the Stage 3 renderer, which declares each piece's parameters.
 */
export interface Variant { id: string; name: string; version: number; values: Record<string, string>; made: string }
export interface Piece {
  formatVersion: number;
  id: string;
  name: string;
  kind: Kind;
  origin: 'original';
  /** What the owner pointed at ("in the style of"), or where on their own site it was saved from. */
  madeFrom: string | null;
  by: Who;
  made: string;
  favourite: boolean;
  retired: boolean;
  requestId: string | null;
  versions: PieceVersion[];
  category: Category | null;
  tags: string[];
  /** Plain words, for example "Your own work" or "MIT". Shown on the piece; never used to fetch anything. */
  licence: string;
  variants: Variant[];
  /** Stage 4 (D-040): who wrote it, as the owner gives it. Missing on older pieces. */
  author?: string;
  /** Stage 4 (D-040): packages the code needs, recorded when it was imported. Missing on older pieces. */
  dependencies?: string[];
}
export interface Request {
  formatVersion: number;
  id: string;
  kind: Kind;
  /** A link, or words describing what the owner saw. Only a pointer: nothing is fetched or copied. */
  reference: string;
  prompt: string;
  made: string;
  status: 'open' | 'done' | 'cancelled';
  pieceId: string | null;
  /** Stage 4 (D-040): screenshots the owner attached. Missing on older requests. */
  screenshots?: Screenshot[];
}
export interface Screenshot { n: number; type: ShotType; width: number; height: number; bytes: number; sha256: string; added: string }
export type LogEntry = { time: string; who: Who; action: string; id: string; kind?: Kind; version?: number };

export class LibraryRefused extends Error {}

const ID_RE = /^[a-z]-[0-9a-f]{12}$/;
const VARIANT_ID_RE = /^v-[0-9a-f]{8}$/;
const now = () => new Date().toISOString();
const newId = (prefix: 'p' | 'r') => `${prefix}-${randomBytes(6).toString('hex')}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function text(v: unknown, field: string, max: number, required = true): string {
  if (v === undefined || v === null || v === '') { if (required) throw new LibraryRefused(`${field} is missing`); return ''; }
  if (typeof v !== 'string') throw new LibraryRefused(`${field} must be text`);
  const s = v.trim();
  if (required && !s) throw new LibraryRefused(`${field} is missing`);
  if (s.length > max) throw new LibraryRefused(`${field} is too long (at most ${max} characters)`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)) throw new LibraryRefused(`${field} has control characters`);
  return s;
}

/** A CSS colour Studio can show and write safely: hex, or a colour function with plain arguments, or a name. */
export function cssColour(v: unknown): string {
  const s = text(v, 'Colour', 100);
  if (/^#[0-9a-f]{3,8}$/i.test(s) || /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(\s*[0-9.,%\s/+-]*(deg|turn|rad)?[0-9.,%\s/+-]*\)$/i.test(s) || /^[a-z]{3,30}$/i.test(s)) return s;
  throw new LibraryRefused('That is not a colour Studio can use (try a value like #1a2b3c or rgb(26 43 60))');
}

/** A plain CSS value for one of STYLE_PROPS: no declarations, rules, URLs, comments or escapes. */
export function cssValue(prop: string, v: unknown): string {
  if (!(STYLE_PROPS as readonly string[]).includes(prop)) throw new LibraryRefused(`${prop} is not a style the library keeps`);
  const s = text(v, prop, 300);
  if (prop === 'color' || prop === 'background-color') return cssColour(s);
  if (/[;{}<>\\]|\/\*|url\s*\(|expression\s*\(|@import/i.test(s) || !/^[\w\s"',.%#()+\-/]+$/.test(s)) throw new LibraryRefused(`${prop}: "${s.slice(0, 60)}" is not a plain value`);
  return s;
}

function styles(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new LibraryRefused('styles must be a list of properties');
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (val === '' || val === null || val === undefined) continue;
    out[k] = cssValue(k, val);
  }
  if (!Object.keys(out).length) throw new LibraryRefused('There are no styles to keep');
  return out;
}

/** Checks a piece's content for its kind. Code is kept as text; secrets are refused. */
export function checkContent(kind: Kind, raw: unknown): Content {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  let out: Content;
  if (kind === 'colour') out = { kind, value: cssColour(c.value) };
  else if (kind === 'font' || kind === 'header') {
    const st = styles(c.styles);
    if (kind === 'font' && !st['font-family']) throw new LibraryRefused('A font needs a font-family');
    out = { kind, styles: st, sample: text(c.sample, 'Sample text', 200, false) || (kind === 'font' ? 'The quick brown fox jumps over the lazy dog' : 'A heading in this style') };
  } else if (kind === 'piece') {
    try { out = checkStudioPiece(c); } catch (e) { if (e instanceof PieceRefused) throw new LibraryRefused(e.message); throw e; }
  } else if ((CODE_KINDS as readonly string[]).includes(kind)) {
    const code = typeof c.code === 'string' ? c.code : '';
    if (!code.trim()) throw new LibraryRefused('The code is missing');
    if (code.length > LIMITS.code) throw new LibraryRefused(`The code is too long (at most ${LIMITS.code} characters)`);
    out = { kind: kind as 'component', code };
  } else throw new LibraryRefused('Unknown kind');
  const secret = secretIn(JSON.stringify(out));
  if (secret) throw new LibraryRefused(`It looks like it holds a secret (${secret}), so it was not saved`);
  return out;
}

/**
 * Shader pieces carry GLSL that Studio's fixed runner compiles, so for now only
 * the owner (and Studio's own starters) may save them (D-039). Agents can still
 * make static pieces.
 */
function refuseAgentShader(c: Content, by: Who): void {
  if (by === 'agent' && c.kind === 'piece' && c.shader) throw new LibraryRefused('Agents cannot save shader pieces yet; only the owner can');
}

function kindOf(v: unknown): Kind {
  if (typeof v !== 'string' || !(KINDS as readonly string[]).includes(v)) throw new LibraryRefused(`kind must be one of ${KINDS.join(', ')}`);
  return v as Kind;
}

/** A category id, or null for none. */
export function categoryOf(v: unknown): Category | null {
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !CATEGORIES.some((c) => c.id === v)) throw new LibraryRefused(`category must be one of ${CATEGORIES.map((c) => c.id).join(', ')}`);
  return v as Category;
}

/** Tags: short lower-case words, letters, digits, spaces and hyphens; duplicates dropped. */
/** Package names a piece needs (Stage 4): npm names only, at most LIMITS.dependencies. */
export function dependenciesOf(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new LibraryRefused('dependencies must be a list of package names');
  const out = [...new Set(v.map((d) => (typeof d === 'string' ? d.trim() : '')))].filter(Boolean);
  for (const d of out) if (!/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(d) || d.length > 214) throw new LibraryRefused(`"${d.slice(0, 60)}" is not a package name`);
  if (out.length > LIMITS.dependencies) throw new LibraryRefused(`At most ${LIMITS.dependencies} dependencies`);
  return out.sort();
}

export function tagsOf(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  const list = typeof v === 'string' ? v.split(',') : v;
  if (!Array.isArray(list)) throw new LibraryRefused('tags must be a list of words');
  const out: string[] = [];
  for (const t of list) {
    if (typeof t !== 'string') throw new LibraryRefused('tags must be text');
    const s = t.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!s) continue;
    if (s.length > LIMITS.tag || !/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(s)) throw new LibraryRefused(`"${s.slice(0, 40)}" is not a tag Studio keeps (letters, digits, spaces and hyphens, at most ${LIMITS.tag})`);
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > LIMITS.tags) throw new LibraryRefused(`At most ${LIMITS.tags} tags`);
  return out;
}

/** One parameter value in a variant: a plain CSS value, as for other library styles (no rules, URLs or escapes). */
export function parameterValue(name: string, v: unknown): string {
  if (!/^--[a-z][a-z0-9-]{0,39}$/.test(name)) throw new LibraryRefused(`${name.slice(0, 50)} is not a parameter name (like --radius)`);
  const s = text(v, name, 200);
  if (/[;{}<>\\]|\/\*|url\s*\(|expression\s*\(|@import|var\s*\(/i.test(s) || !/^[\w\s"',.%#()+\-/]+$/.test(s)) throw new LibraryRefused(`${name}: "${s.slice(0, 60)}" is not a plain value`);
  return s;
}

/** Fills in the fields format 2 added, for a piece saved by format 1. */
function migrate(p: Piece): Piece {
  if (p.formatVersion >= 2) return p;
  return { ...p, category: defaultCategory(p.kind), tags: [], licence: defaultLicence(p.by), variants: [] };
}

export class Library {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    for (const d of ['pieces', 'requests', 'request-shots']) mkdirSync(join(dir, d), { recursive: true });
  }

  // ------------------------------------------------------------------ files
  /** Writes through a temporary file and a rename, so a crash never leaves half a file. */
  private put(path: string, value: unknown, once = false) {
    const body = JSON.stringify(value, null, 2) + '\n';
    if (once) { writeFileSync(path, body, { flag: 'wx' }); return; }
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, body, { flag: 'wx' });
    renameSync(tmp, path);
  }
  private read<T>(path: string): T | null {
    try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; }
  }
  private log(who: Who, action: string, id: string, kind?: Kind, version?: number) {
    const e: LogEntry = { time: now(), who, action, id, ...(kind ? { kind } : {}), ...(version ? { version } : {}) };
    appendFileSync(join(this.dir, 'log.jsonl'), JSON.stringify(e) + '\n');
  }
  private pieceDir(id: string) {
    if (!ID_RE.test(id) || !id.startsWith('p-')) throw new LibraryRefused('Unknown piece');
    return join(this.dir, 'pieces', id);
  }
  private requestFile(id: string) {
    if (!ID_RE.test(id) || !id.startsWith('r-')) throw new LibraryRefused('Unknown request');
    return join(this.dir, 'requests', `${id}.json`);
  }
  /** Reads a piece and migrates older formats. Unknown newer formats are refused, never overwritten. */
  private loadPiece(id: string): Piece {
    const p = this.read<Piece>(join(this.pieceDir(id), 'piece.json'));
    if (!p || p.id !== id) throw new LibraryRefused('Unknown piece');
    if (p.formatVersion > FORMAT_VERSION) throw new LibraryRefused('This piece was saved by a newer Studio');
    return migrate(p);
  }

  // ------------------------------------------------------------------ reading
  pieces(opts: { includeRetired?: boolean } = {}): Piece[] {
    const out: Piece[] = [];
    for (const id of readdirSync(join(this.dir, 'pieces'))) {
      if (!ID_RE.test(id)) continue;
      try { const p = this.loadPiece(id); if (opts.includeRetired || !p.retired) out.push(p); } catch { /* unreadable entries are skipped */ }
    }
    return out.sort((a, b) => (b.versions.at(-1)?.made ?? b.made).localeCompare(a.versions.at(-1)?.made ?? a.made));
  }
  piece(id: string): Piece { return this.loadPiece(id); }
  /** One version's content, checked against the hash recorded when it was saved. */
  version(id: string, n: number): Content {
    const p = this.loadPiece(id);
    const v = p.versions.find((x) => x.n === n);
    if (!v) throw new LibraryRefused('Unknown version');
    let raw: string;
    try { raw = readFileSync(join(this.pieceDir(id), 'versions', `${n}.json`), 'utf8'); } catch { throw new LibraryRefused('That version\'s file is missing'); }
    if (sha(raw) !== v.hash) throw new LibraryRefused('That version\'s file was changed outside Studio, so it is not used');
    return JSON.parse(raw) as Content;
  }
  requests(): Request[] {
    const out: Request[] = [];
    for (const f of readdirSync(join(this.dir, 'requests'))) {
      const r = f.endsWith('.json') ? this.read<Request>(join(this.dir, 'requests', f)) : null;
      if (r && ID_RE.test(r.id) && r.formatVersion <= FORMAT_VERSION) out.push(r);
    }
    return out.sort((a, b) => b.made.localeCompare(a.made));
  }
  request(id: string): Request {
    const r = this.read<Request>(this.requestFile(id));
    if (!r || r.id !== id) throw new LibraryRefused('Unknown request');
    return r;
  }
  history(limit = 200): LogEntry[] {
    let lines: string[];
    try { lines = readFileSync(join(this.dir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { return []; }
    return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l) as LogEntry; } catch { return null; } }).filter((x): x is LogEntry => !!x);
  }

  // ------------------------------------------------------------------ writing
  /** Saves piece.json in the current format. */
  private savePiece(p: Piece) { p.formatVersion = FORMAT_VERSION; this.put(join(this.pieceDir(p.id), 'piece.json'), p); }

  private writeVersion(p: Piece, content: Content, by: Who, note: string): PieceVersion {
    const n = (p.versions.at(-1)?.n ?? 0) + 1;
    const body = JSON.stringify(content, null, 2) + '\n';
    mkdirSync(join(this.pieceDir(p.id), 'versions'), { recursive: true });
    writeFileSync(join(this.pieceDir(p.id), 'versions', `${n}.json`), body, { flag: 'wx' });
    const v: PieceVersion = { n, made: now(), by, note, hash: sha(body) };
    p.versions.push(v);
    return v;
  }

  /** Adds a new piece with its first version. */
  add(input: { name: unknown; kind: unknown; content: unknown; madeFrom?: unknown; note?: unknown; category?: unknown; tags?: unknown; licence?: unknown; author?: unknown; dependencies?: unknown }, by: Who, requestId: string | null = null): Piece {
    const kind = kindOf(input.kind);
    const content = checkContent(kind, input.content);
    refuseAgentShader(content, by);
    const category = input.category === undefined ? defaultCategory(kind) : categoryOf(input.category);
    const tags = tagsOf(input.tags);
    const licence = text(input.licence, 'Licence', LIMITS.licence, false) || defaultLicence(by);
    if (readdirSync(join(this.dir, 'pieces')).length >= LIMITS.pieces) throw new LibraryRefused('The library is full');
    const p: Piece = {
      formatVersion: FORMAT_VERSION, id: newId('p'), name: text(input.name, 'Name', LIMITS.name), kind, origin: 'original',
      madeFrom: text(input.madeFrom, 'Made from', LIMITS.reference, false) || null, by, made: now(), favourite: false, retired: false, requestId, versions: [],
      category, tags, licence, variants: [],
    };
    const author = text(input.author, 'Author', LIMITS.author, false);
    const dependencies = dependenciesOf(input.dependencies);
    if (author) p.author = author;
    if (dependencies.length) p.dependencies = dependencies;
    const secret = secretIn(`${p.name}\n${p.madeFrom ?? ''}\n${tags.join(' ')}\n${licence}\n${author}`);
    if (secret) throw new LibraryRefused(`It looks like it holds a secret (${secret}), so it was not saved`);
    mkdirSync(this.pieceDir(p.id), { recursive: false });
    this.writeVersion(p, content, by, text(input.note, 'Note', LIMITS.note, false));
    this.savePiece(p);
    this.log(by, 'add', p.id, kind, 1);
    return p;
  }

  /** A new version of a piece. Earlier versions are kept as they were. An agent may only add to its own pieces. */
  addVersion(id: string, content: unknown, by: Who, note?: unknown): Piece {
    const p = this.loadPiece(id);
    if (by === 'agent' && p.by !== 'agent') throw new LibraryRefused('Agents can only add versions to pieces an agent made');
    if (p.retired) throw new LibraryRefused('This piece was removed from the library');
    const c = checkContent(p.kind, content);
    refuseAgentShader(c, by);
    const v = this.writeVersion(p, c, by, text(note, 'Note', LIMITS.note, false));
    this.savePiece(p);
    this.log(by, 'version', id, p.kind, v.n);
    return p;
  }

  /** Owner only: rename, favourite, file under a category, tag, set the licence, or remove from the library (kept on disk with its history; can be restored). */
  update(id: string, change: { name?: unknown; favourite?: unknown; retired?: unknown; category?: unknown; tags?: unknown; licence?: unknown; madeFrom?: unknown; author?: unknown }): Piece {
    const p = this.loadPiece(id);
    if (change.name !== undefined) p.name = text(change.name, 'Name', LIMITS.name);
    if (change.favourite !== undefined) p.favourite = change.favourite === true;
    if (change.retired !== undefined) p.retired = change.retired === true;
    if (change.category !== undefined) p.category = categoryOf(change.category);
    if (change.tags !== undefined) p.tags = tagsOf(change.tags);
    if (change.licence !== undefined) p.licence = text(change.licence, 'Licence', LIMITS.licence, false) || defaultLicence(p.by);
    if (change.madeFrom !== undefined) p.madeFrom = text(change.madeFrom, 'Source', LIMITS.reference, false) || null;
    if (change.author !== undefined) { const a = text(change.author, 'Author', LIMITS.author, false); if (a) p.author = a; else delete p.author; }
    const secret = secretIn(`${p.name}\n${p.madeFrom ?? ''}\n${p.tags.join(' ')}\n${p.licence}\n${p.author ?? ''}`);
    if (secret) throw new LibraryRefused(`It looks like it holds a secret (${secret}), so it was not saved`);
    this.savePiece(p);
    this.log('owner', change.retired === true ? 'remove' : change.retired === false ? 'restore' : 'update', id, p.kind);
    return p;
  }

  /** Owner only: saves a named set of parameter values for one version of a piece. */
  addVariant(id: string, input: { name: unknown; version: unknown; values: unknown }): Piece {
    const p = this.loadPiece(id);
    if (p.retired) throw new LibraryRefused('This piece was removed from the library');
    const version = typeof input.version === 'number' ? input.version : Number.NaN;
    if (!p.versions.some((v) => v.n === version)) throw new LibraryRefused('Unknown version');
    const raw = input.values;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new LibraryRefused('values must be a list of parameters');
    const entries = Object.entries(raw as Record<string, unknown>);
    if (!entries.length) throw new LibraryRefused('A variant needs at least one value');
    if (entries.length > LIMITS.variantValues) throw new LibraryRefused(`At most ${LIMITS.variantValues} values in a variant`);
    let values = Object.fromEntries(entries.map(([k, v]) => [k, parameterValue(k, v)]));
    // A Studio piece declares its parameters: a variant may only set those, each checked for its type.
    if (p.kind === 'piece') {
      const content = this.version(id, version) as StudioPieceContent;
      try { const all = resolveValues(content, values); values = Object.fromEntries(Object.keys(values).map((k) => [k, all[k]])); } catch (e) { if (e instanceof PieceRefused) throw new LibraryRefused(e.message); throw e; }
    }
    const name = text(input.name, 'Variant name', LIMITS.name);
    if (p.variants.some((v) => v.name.toLowerCase() === name.toLowerCase() && v.version === version)) throw new LibraryRefused(`There is already a variant called "${name}" for v${version}`);
    if (p.variants.length >= LIMITS.variants) throw new LibraryRefused(`At most ${LIMITS.variants} variants for a piece`);
    const secret = secretIn(`${name}\n${JSON.stringify(values)}`);
    if (secret) throw new LibraryRefused(`It looks like it holds a secret (${secret}), so it was not saved`);
    p.variants.push({ id: `v-${randomBytes(4).toString('hex')}`, name, version, values, made: now() });
    this.savePiece(p);
    this.log('owner', 'variant', id, p.kind, version);
    return p;
  }

  /** Owner only: deletes a variant. Variants are settings, not versions, so they are not kept once removed. */
  removeVariant(id: string, variantId: string): Piece {
    const p = this.loadPiece(id);
    if (!VARIANT_ID_RE.test(variantId) || !p.variants.some((v) => v.id === variantId)) throw new LibraryRefused('Unknown variant');
    const gone = p.variants.find((v) => v.id === variantId)!;
    p.variants = p.variants.filter((v) => v.id !== variantId);
    this.savePiece(p);
    this.log('owner', 'variant-remove', id, p.kind, gone.version);
    return p;
  }

  /**
   * Adds Studio's own starter pieces (Stage 3a) that are not in the library yet, matched by name, so
   * pressing it twice adds nothing. Pieces the owner removed stay removed. An untouched starter
   * (no saved variants) is brought up to date when its source changes; a piece with variants is left alone.
   */
  addStarters(): Piece[] {
    const added: Piece[] = [];
    const known = new Map(this.pieces({ includeRetired: true }).map((p) => [p.name, p]));
    for (const s of STARTER_PIECES) {
      const content = checkStudioPiece({ html: s.html, css: s.css, params: s.params, ...(s.shader ? { shader: s.shader } : {}) });
      const existing = known.get(s.name);
      if (!existing) {
        const p = this.add({ name: s.name, kind: 'piece', category: s.category, tags: s.tags, licence: 'Studio original (written for Website Studio)', madeFrom: 'Website Studio starter piece', content }, 'owner');
        added.push(p);
        known.set(s.name, p);
        continue;
      }
      if (existing.retired || existing.variants.length || existing.madeFrom !== 'Website Studio starter piece') continue;
      const latest = existing.versions.at(-1);
      if (!latest) continue;
      if (JSON.stringify(this.version(existing.id, latest.n)) === JSON.stringify(content)) continue;
      known.set(s.name, this.addVersion(existing.id, content, 'owner', 'Starter piece brought up to date'));
    }
    return added;
  }

  /** Owner: "make me one like this". */
  ask(input: { kind: unknown; reference: unknown; prompt: unknown }): Request {
    if (this.requests().length >= LIMITS.requests) throw new LibraryRefused('There are too many requests; cancel some first');
    const r: Request = {
      formatVersion: FORMAT_VERSION, id: newId('r'), kind: kindOf(input.kind), reference: text(input.reference, 'What you saw', LIMITS.reference),
      prompt: text(input.prompt, 'What you want', LIMITS.prompt, false), made: now(), status: 'open', pieceId: null,
    };
    const secret = secretIn(`${r.reference}\n${r.prompt}`);
    if (secret) throw new LibraryRefused(`It looks like it holds a secret (${secret}), so it was not saved`);
    this.put(this.requestFile(r.id), r, true);
    this.log('owner', 'ask', r.id, r.kind);
    return r;
  }

  cancel(id: string): Request {
    const r = this.request(id);
    if (r.status !== 'cancelled') { r.status = 'cancelled'; this.put(this.requestFile(id), r); this.log('owner', 'cancel', id, r.kind); }
    return r;
  }

  /**
   * An agent answers a request with an original piece. The first answer makes the piece; a later one
   * (the owner asked again) adds a version to it. The piece is the request's kind, whatever is sent.
   */
  fulfil(id: string, input: { name: unknown; content: unknown; note?: unknown }, by: Who): { request: Request; piece: Piece } {
    const r = this.request(id);
    if (r.status === 'cancelled') throw new LibraryRefused('The owner cancelled this request');
    let piece: Piece;
    if (r.pieceId) piece = this.addVersion(r.pieceId, input.content, by, input.note);
    else piece = this.add({ name: input.name, kind: r.kind, content: input.content, madeFrom: r.reference, note: input.note }, by, r.id);
    r.status = 'done';
    r.pieceId = piece.id;
    this.put(this.requestFile(id), r);
    this.log(by, 'fulfil', id, r.kind, piece.versions.at(-1)!.n);
    return { request: r, piece };
  }

  /** Owner: not quite right; ask again with a note. The next answer becomes a new version. */
  reopen(id: string, prompt: unknown): Request {
    const r = this.request(id);
    if (r.status === 'cancelled') throw new LibraryRefused('This request was cancelled');
    r.status = 'open';
    const extra = text(prompt, 'What to change', LIMITS.prompt, false);
    if (extra) r.prompt = `${r.prompt}\n\nThen: ${extra}`.slice(0, LIMITS.prompt);
    this.put(this.requestFile(id), r);
    this.log('owner', 'reopen', id, r.kind);
    return r;
  }

  // ------------------------------------------------------------------ screenshots (Stage 4, D-040)
  private shotFile(id: string, s: Pick<Screenshot, 'n' | 'type'>) {
    this.requestFile(id); // checks the id
    return join(this.dir, 'request-shots', id, `${s.n}.${s.type === 'jpeg' ? 'jpg' : s.type}`);
  }

  /** Owner: attach a screenshot (already re-encoded by the browser) to a request. */
  addScreenshot(id: string, image: Buffer): Request {
    const r = this.request(id);
    if (r.status === 'cancelled') throw new LibraryRefused('This request was cancelled');
    const shots = r.screenshots ?? [];
    if (shots.length >= SHOT_LIMITS.perRequest) throw new LibraryRefused(`At most ${SHOT_LIMITS.perRequest} screenshots on a request`);
    let info;
    try { info = checkScreenshot(image); } catch (e) { if (e instanceof ScreenshotRefused) throw new LibraryRefused(e.message); throw e; }
    const s: Screenshot = { n: Math.max(0, ...shots.map((x) => x.n)) + 1, ...info, sha256: createHash('sha256').update(image).digest('hex'), added: now() };
    mkdirSync(join(this.dir, 'request-shots', id), { recursive: true });
    writeFileSync(this.shotFile(id, s), image, { flag: 'wx' });
    r.screenshots = [...shots, s];
    this.put(this.requestFile(id), r);
    this.log('owner', 'screenshot', id, r.kind);
    return r;
  }

  /** Owner: take a screenshot off a request (the file is deleted). */
  removeScreenshot(id: string, n: number): Request {
    const r = this.request(id);
    const s = (r.screenshots ?? []).find((x) => x.n === n);
    if (!s) throw new LibraryRefused('Unknown screenshot');
    r.screenshots = (r.screenshots ?? []).filter((x) => x.n !== n);
    this.put(this.requestFile(id), r);
    rmSync(this.shotFile(id, s), { force: true });
    this.log('owner', 'screenshot-remove', id, r.kind);
    return r;
  }

  /** A screenshot's bytes, checked again against what was recorded. */
  screenshot(id: string, n: number): { info: Screenshot; image: Buffer } {
    const r = this.request(id);
    const s = (r.screenshots ?? []).find((x) => x.n === n);
    if (!s) throw new LibraryRefused('Unknown screenshot');
    const image = readFileSync(this.shotFile(id, s));
    if (createHash('sha256').update(image).digest('hex') !== s.sha256) throw new LibraryRefused('That screenshot changed on disk since it was attached');
    return { info: s, image };
  }

  /** Text an owner can paste into any agent to fulfil a request by hand (no agent key needed to read it). */
  handoff(id: string): string {
    const r = this.request(id);
    return [
      `Make an ORIGINAL ${r.kind} for my website library. Do not copy code, text, images or other assets from anywhere; write it new, in the style described.`,
      '',
      `What I saw: ${r.reference}`,
      r.prompt ? `What I want: ${r.prompt}` : '',
      r.screenshots?.length ? `Screenshots: ${r.screenshots.length} (${r.screenshots.map((s) => `${s.width}x${s.height}`).join(', ')}). With an agent key, GET /api/library/requests/${r.id}/screenshots/<n> for n = ${r.screenshots.map((s) => s.n).join(', ')} returns each as a data URL. Use them for the look only: do not copy text, logos, photos or other assets from them.` : '',
      '',
      CODE_KINDS.includes(r.kind)
        ? 'Reply with one React component file (.tsx), default export, plain CSS or inline styles in the file, no packages other than react, no network requests, and props with sensible defaults. Respect prefers-reduced-motion.'
        : r.kind === 'piece' ? 'Reply with one JSON object { "html": static markup with classes (no scripts, inline styles, event handlers or outside links), "css": scoped CSS for those classes (no @import, @font-face or outside URLs), "params": [{ "name": "--radius", "label": "Corner radius", "type": "length", "group": "radius", "default": "12px", "min": 0, "max": 48 }] }. Every parameter must be used in the CSS as var(--name). Types: length, colour, number, time, easing, select, shadow. Respect prefers-reduced-motion.'
        : r.kind === 'colour' ? 'Reply with one CSS colour value.' : 'Reply with CSS values for font-family, font-size, font-weight, line-height and letter-spacing.',
      '',
      `Studio request ${r.id}.`,
    ].filter((l, i, a) => l || a[i - 1]).join('\n');
  }

  existsOnDisk(): boolean { return existsSync(this.dir); }
}
