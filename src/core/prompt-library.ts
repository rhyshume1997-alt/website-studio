// Prompt library core engine (Phase 2, slice P2-1).
// Plain files on disk are the source of truth; no database. An in-memory search index is rebuilt
// from the library folder on startup and kept up to date on every write.
//
// Security and safety invariants:
//  - Every imported or created prompt is inert text (inert: true). Nothing executes or templates it.
//  - Project scope is enforced here in every list, read, write, duplicate, compare and export.
//  - Approved revisions are immutable and hash-locked; editing creates a new draft revision.
//  - Concurrent edits are serialised per prompt and checked against expected metadata hashes.
//  - Logs (library/log.jsonl) record only IDs, revision numbers, scope kinds and hashes — never
//    prompt bodies or filled variable values.
//  - Every metadata file carries formatVersion with deterministic migration and future-version refusal.
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { promises as fsp } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createTwoFilesPatch, diffLines } from 'diff';
import {
  canonicalRoot,
  resolveInside,
  replaceIfUnchanged,
  withFileLock,
  toRel,
  FileChangedError,
  FileLockedError,
  PathRefused,
} from './paths.ts';
import { scanTextForSecrets } from './safety-scan.ts';

export const LIBRARY_FORMAT_VERSION = 3;

export const PROMPT_CATEGORIES = [
  'Creative Direction',
  'Project Starter',
  'SEO & AEO',
  'Search & Discovery',
  'Client Discovery',
  'Component Integration',
  'Copy Review',
  'Animation',
  'Migration',
  'Performance',
  'Accessibility',
  'Security',
  'Acceptance',
  'General',
] as const;

export const PROMPT_PROVIDERS = [
  'Any',
  'Claude Code',
  'ChatGPT',
  'Codex',
  'Ollama',
] as const;

export const PROMPT_ROLES = [
  'General',
  'Creative Director',
  'Builder',
  'Motion Specialist',
  'Copy Reviewer',
  'SEO Reviewer',
  'Accessibility Reviewer',
  'Security Reviewer',
  'Independent Tester',
] as const;

export const VARIABLE_SOURCES = [
  'manual',
  'project.name',
  'project.businessType',
  'project.websiteUrl',
  'project.repository',
  'project.framework',
  'project.brandColours',
  'project.fontSystem',
  'project.approvedRequirements',
  'selection.element',
  'selection.sourceCode',
  'selection.viewport',
  'selection.screenshotReference',
  'project.testResults',
] as const;

export type VariableSource = (typeof VARIABLE_SOURCES)[number];

export type PromptScope =
  | { kind: 'global' }
  | { kind: 'project'; projectId: string };

export interface PromptVariableSpec {
  name: string;
  required: boolean;
  description: string;
  defaultSource: VariableSource;
  defaultValue?: string;
}

export interface PromptRevisionMeta {
  revision: number;
  state: 'draft' | 'approved';
  sha256: string;
  /** Variable definitions frozen for this revision. Approved revisions never mutate these. */
  variables: PromptVariableSpec[];
  createdAt: string;
  updatedAt: string;
  approvedAt: string | null;
  note: string;
  baseRevision: number | null;
}

export interface PromptMetadata {
  formatVersion: number;
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  favourite: boolean;
  scope: PromptScope;
  currentRevision: number;
  revisions: PromptRevisionMeta[];
  variables: PromptVariableSpec[];
  targetProvider: string;
  targetRole: string;
  outputContract: string;
  acceptanceCriteria: string[];
  linkedComponents: string[];
  linkedSources: string[];
  notes: string;
  provenance: string;
  /** Always true: prompts are inert data and are never executed or treated as commands. */
  inert: true;
  createdAt: string;
  updatedAt: string;
}

export interface PromptRecord extends PromptMetadata {
  body: string;
  metadataHash: string;
  revisionIntegrity: 'ok' | 'tampered' | 'missing';
  integrityDetail: string | null;
}

export interface PromptRevisionView {
  promptId: string;
  meta: PromptRevisionMeta;
  body: string;
  actualHash: string | null;
  integrity: 'ok' | 'tampered' | 'missing';
  integrityDetail: string | null;
}

export interface DiffRow {
  type: 'same' | 'add' | 'del';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface RevisionComparison {
  promptId: string;
  fromRevision: number;
  toRevision: number;
  unifiedDiff: string;
  rows: DiffRow[];
  added: number;
  removed: number;
}

export interface PromptQuery {
  q?: string;
  category?: string;
  tag?: string;
  favourite?: boolean;
  scope?: 'all' | 'global' | 'project';
  state?: 'all' | 'draft' | 'approved';
  provider?: string;
  role?: string;
}

export interface CreatePromptInput {
  id?: string;
  name: string;
  description?: string;
  category?: string;
  tags?: string[];
  favourite?: boolean;
  scope?: PromptScope;
  body: string;
  variables?: PromptVariableSpec[];
  targetProvider?: string;
  targetRole?: string;
  outputContract?: string;
  acceptanceCriteria?: string[];
  linkedComponents?: string[];
  linkedSources?: string[];
  notes?: string;
  provenance?: string;
  revisionNote?: string;
}

export interface UpdatePromptInput {
  name?: string;
  description?: string;
  category?: string;
  tags?: string[];
  favourite?: boolean;
  scope?: PromptScope;
  body?: string;
  variables?: PromptVariableSpec[];
  targetProvider?: string;
  targetRole?: string;
  outputContract?: string;
  acceptanceCriteria?: string[];
  linkedComponents?: string[];
  linkedSources?: string[];
  notes?: string;
  revisionNote?: string;
  /** Required metadata SHA-256 hash of the prompt being mutated. */
  expectedHash?: string;
  /** Optional expected SHA-256 hash of the current revision body. */
  expectedRevisionHash?: string;
  /** Required explicit confirmation when converting a project-scoped prompt to global. */
  confirmMakeGlobal?: boolean;
  /** Required SHA-256 of the exact reviewed body when converting a project-scoped prompt to global. */
  expectedBodyHash?: string;
}

export interface LibraryMeta {
  formatVersion: number;
  kind: 'website-studio-library';
  createdAt: string;
  updatedAt: string;
  migratedFrom?: number;
}

export interface LibraryBackupPrompt {
  metadata: PromptMetadata;
  revisions: { revision: number; sha256: string; body: string }[];
}

export interface LibraryBackupExtraFile {
  relPath: string;
  sha256: string;
  contentBase64: string;
}

export interface LibraryBackupScopeSummary {
  fullLibrary: true;
  warning: string;
  totalPrompts: number;
  globalPrompts: number;
  projectScopedPrompts: number;
  projectIds: string[];
}

export interface LibraryBackup {
  formatVersion: number;
  kind: 'website-studio-library-backup';
  createdAt: string;
  scopeSummary: LibraryBackupScopeSummary;
  libraryMeta: LibraryMeta;
  prompts: LibraryBackupPrompt[];
  extraFiles: LibraryBackupExtraFile[];
  backupHash: string;
}

export type RestoreMode = 'empty-only' | 'merge';
export type RestoreConflictPolicy = 'fail' | 'keep-existing';

export interface RestoreOptions {
  mode?: RestoreMode;
  onConflict?: RestoreConflictPolicy;
  /** Test seams only, for verifying staging and rollback on interrupted restoration. */
  hooks?: {
    beforeCommit?: () => Promise<void> | void;
    afterPromptMove?: (index: number, promptId: string) => Promise<void> | void;
  };
}

export interface RestoreResult {
  mode: RestoreMode;
  restoredPrompts: number;
  restoredRevisions: number;
  restoredExtraFiles: number;
  skippedIdenticalPrompts: number;
  skippedIdenticalExtraFiles: number;
  skippedConflictPrompts: number;
  skippedConflictExtraFiles: number;
  backupHash: string;
}

export interface CollectionExportResult {
  markdown: string;
  filename: string;
  count: number;
  scopes: { id: string; name: string; scope: PromptScope; revision: number; state: 'draft' | 'approved' }[];
}

// --------------------------------------------------------------------------- error types

export class PromptValidationError extends Error {
  readonly code = 'bad_input';
}

export class PromptNotFoundError extends Error {
  readonly code = 'not_found';
}

export class PromptScopeError extends Error {
  readonly code = 'scope_refused';
}

export class PromptConflictError extends Error {
  readonly code = 'conflict';
}

export class RestoreConflictError extends Error {
  readonly code = 'restore_conflict';
}

export class ApprovedRevisionImmutableError extends Error {
  readonly code = 'approved_immutable';
}

export class RevisionTamperedError extends Error {
  readonly code = 'revision_tampered';
}

export class FormatVersionError extends Error {
  readonly code = 'unsupported_format_version';
}

// --------------------------------------------------------------------------- helpers

const MAX_BODY_BYTES = 500_000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const RESERVED_WIN = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const VAR_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const VAR_SCAN_RE = /\{\{(!?)([A-Z][A-Z0-9_]*)\}\}/g;
const EXPORT_FENCE_START = '```studio-prompt\n';
const EXPORT_FENCE_END = '\n```\n\n';
const COLLECTION_HEADER_PREFIX = '<!-- website-studio-prompt-collection ';

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function validateId(id: unknown, label = 'Prompt ID'): string {
  if (typeof id !== 'string' || !ID_RE.test(id) || RESERVED_WIN.test(id)) {
    throw new PromptValidationError(`${label} must be 1 to 64 letters, numbers, hyphens or underscores`);
  }
  return id;
}

function cleanShortText(v: unknown, label: string, max: number, fallback = ''): string {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string') throw new PromptValidationError(`${label} must be text`);
  if (v.length > max) throw new PromptValidationError(`${label} must be at most ${max} characters`);
  return v.trim();
}

function cleanStringList(v: unknown, label: string, maxItems: number, maxItemLen: number): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new PromptValidationError(`${label} must be a list of text items`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== 'string') throw new PromptValidationError(`${label} entries must be text`);
    const t = item.trim();
    if (!t) continue;
    if (t.length > maxItemLen) throw new PromptValidationError(`${label} item exceeds ${maxItemLen} characters`);
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length > maxItems) throw new PromptValidationError(`${label} may have at most ${maxItems} items`);
  }
  return out;
}

export function normaliseScope(scope: unknown): PromptScope {
  if (scope === undefined || scope === null || scope === 'global') return { kind: 'global' };
  if (typeof scope === 'string') {
    if (scope.startsWith('project:')) {
      return { kind: 'project', projectId: validateId(scope.slice('project:'.length), 'Project ID') };
    }
    throw new PromptValidationError('Scope must be global or a project scope');
  }
  if (typeof scope === 'object' && !Array.isArray(scope)) {
    const s = scope as { kind?: unknown; projectId?: unknown };
    if (s.kind === 'global') return { kind: 'global' };
    if (s.kind === 'project') {
      return { kind: 'project', projectId: validateId(s.projectId, 'Project ID') };
    }
  }
  throw new PromptValidationError('Scope must be { kind: "global" } or { kind: "project", projectId }');
}

export function cleanVariables(v: unknown): PromptVariableSpec[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new PromptValidationError('variables must be a list');
  if (v.length > 60) throw new PromptValidationError('At most 60 variables may be declared on a prompt');
  const seen = new Set<string>();
  const out: PromptVariableSpec[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PromptValidationError('Each variable must be an object');
    const r = raw as Record<string, unknown>;
    if (typeof r.name !== 'string' || !VAR_NAME_RE.test(r.name)) {
      throw new PromptValidationError(`Variable name "${String(r.name ?? '')}" must be UPPER_SNAKE_CASE`);
    }
    if (seen.has(r.name)) continue;
    seen.add(r.name);
    const sourceRaw = typeof r.defaultSource === 'string' ? r.defaultSource : 'manual';
    if (!(VARIABLE_SOURCES as readonly string[]).includes(sourceRaw)) {
      throw new PromptValidationError(`Unknown variable source "${sourceRaw}" for ${r.name}`);
    }
    const spec: PromptVariableSpec = {
      name: r.name,
      required: r.required === true,
      description: cleanShortText(r.description, `Description for ${r.name}`, 300),
      defaultSource: sourceRaw as VariableSource,
    };
    if (typeof r.defaultValue === 'string' && r.defaultValue.length > 0) {
      if (r.defaultValue.length > 2000) throw new PromptValidationError(`Default value for ${r.name} is too long`);
      const secrets = scanTextForSecrets(r.defaultValue);
      if (secrets.length > 0) {
        throw new PromptValidationError(`Default value for ${r.name} looks like a secret (${secrets[0].detail}) and was refused`);
      }
      spec.defaultValue = r.defaultValue;
    }
    out.push(spec);
  }
  return out;
}

/**
 * Extracts unique {{UPPER_SNAKE_CASE}} variable names from a prompt body.
 * Escaped literals {{!NAME}}, lowercase braces and code syntax are ignored.
 * Never evaluates or modifies the body.
 */
export function detectVariableNames(body: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  VAR_SCAN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VAR_SCAN_RE.exec(body)) !== null) {
    if (m[1] === '!') continue;
    const name = m[2];
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** Suggests a default source for well-known Phase 2 variable names. */
export function defaultSourceForVariable(name: string): VariableSource {
  switch (name) {
    case 'CLIENT_NAME':
    case 'PROJECT_NAME': return 'project.name';
    case 'BUSINESS_TYPE': return 'project.businessType';
    case 'WEBSITE_URL': return 'project.websiteUrl';
    case 'REPOSITORY': return 'project.repository';
    case 'FRAMEWORK': return 'project.framework';
    case 'BRAND_COLOURS': return 'project.brandColours';
    case 'FONT_SYSTEM': return 'project.fontSystem';
    case 'APPROVED_REQUIREMENTS': return 'project.approvedRequirements';
    case 'SELECTED_ELEMENT': return 'selection.element';
    case 'SOURCE_CODE': return 'selection.sourceCode';
    case 'VIEWPORT': return 'selection.viewport';
    case 'SCREENSHOT_REFERENCE': return 'selection.screenshotReference';
    case 'TEST_RESULTS': return 'project.testResults';
    default: return 'manual';
  }
}

function validateBody(body: unknown): string {
  if (typeof body !== 'string') throw new PromptValidationError('Prompt body must be text');
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
    throw new PromptValidationError(`Prompt body exceeds ${MAX_BODY_BYTES} bytes`);
  }
  return body;
}

function slugFileName(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'prompt';
}

async function writeExclusiveFile(absPath: string, content: string): Promise<void> {
  mkdirSync(dirname(absPath), { recursive: true });
  const fh = await fsp.open(absPath, 'wx');
  try {
    await fh.writeFile(content, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const ALLOWED_COMPONENT_FILE_EXT = /\.(?:astro|css|html|js|mjs|ts|tsx|jsx|json|md|svg|txt)$/i;
const SAFE_FILE_SEG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const FULL_BACKUP_PRIVACY_WARNING =
  'This full library backup contains ALL prompts across all projects, including private client-specific instructions and metadata. Keep it private and never commit it to a public repository or share it across clients. To share prompts from one project, use Project-scoped Export collection instead.';

function cloneVariables(vars: PromptVariableSpec[]): PromptVariableSpec[] {
  return vars.map((v) => ({ ...v }));
}

function variablesEqual(a: PromptVariableSpec[], b: PromptVariableSpec[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.name !== y.name
      || x.required !== y.required
      || x.description !== y.description
      || x.defaultSource !== y.defaultSource
      || (x.defaultValue ?? '') !== (y.defaultValue ?? '')
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Validates that an extra file path in a library backup falls strictly inside the defined
 * Phase 2 library storage structure (components metadata, versions, variants, evidence).
 * Prevents arbitrary files outside the defined schema from being backed up or restored.
 */
export function isAllowedLibraryExtraPath(relPath: string): boolean {
  if (typeof relPath !== 'string' || !relPath || relPath.length > 300 || relPath.includes('\0') || relPath.includes(':') || relPath.includes('\\')) {
    return false;
  }
  if (relPath.startsWith('/') || relPath.endsWith('/')) return false;
  const segs = relPath.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || s.startsWith('.') || RESERVED_WIN.test(s.split('.')[0]) || /[. ]$/.test(s))) {
    return false;
  }
  // Allowed roots for extraFiles: strictly `components/<component-id>/...`
  if (segs[0] !== 'components' || segs.length < 3) return false;
  const compId = segs[1];
  if (!ID_RE.test(compId) || RESERVED_WIN.test(compId)) return false;

  // components/<id>/component.json
  if (segs.length === 3 && segs[2] === 'component.json') return true;
  // components/<id>/variants/<variant-id>.json
  if (segs.length === 4 && segs[2] === 'variants' && segs[3].endsWith('.json') && ID_RE.test(segs[3].slice(0, -5))) {
    return true;
  }
  // components/<id>/versions/<n>/version.json
  if (segs.length === 5 && segs[2] === 'versions' && /^[1-9][0-9]{0,5}$/.test(segs[3]) && segs[4] === 'version.json') {
    return true;
  }
  // components/<id>/versions/<n>/files/<safe-subpath>.<allowed-ext>
  if (segs.length >= 6 && segs[2] === 'versions' && /^[1-9][0-9]{0,5}$/.test(segs[3]) && segs[4] === 'files') {
    const fileSegs = segs.slice(5);
    if (fileSegs.some((s) => !SAFE_FILE_SEG_RE.test(s))) return false;
    return ALLOWED_COMPONENT_FILE_EXT.test(fileSegs[fileSegs.length - 1]);
  }
  // components/<id>/evidence/<n>/<shot>.png
  if (segs.length === 5 && segs[2] === 'evidence' && /^[1-9][0-9]{0,5}$/.test(segs[3]) && segs[4].endsWith('.png') && SAFE_FILE_SEG_RE.test(segs[4])) {
    return true;
  }
  return false;
}

// --------------------------------------------------------------------------- format versioning & migrations

export function migrateLibraryMeta(raw: unknown): { meta: LibraryMeta; migrated: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new FormatVersionError('Library metadata file is not a valid JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const ver = obj.formatVersion;
  if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 1) {
    throw new FormatVersionError(`Invalid library formatVersion: ${String(ver)}`);
  }
  if (ver > LIBRARY_FORMAT_VERSION) {
    throw new FormatVersionError(`Library uses formatVersion ${ver}, which is newer than this Studio supports (${LIBRARY_FORMAT_VERSION})`);
  }
  const now = new Date().toISOString();
  if (ver < LIBRARY_FORMAT_VERSION) {
    return {
      migrated: true,
      meta: {
        formatVersion: LIBRARY_FORMAT_VERSION,
        kind: 'website-studio-library',
        createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
        updatedAt: now,
        migratedFrom: typeof obj.migratedFrom === 'number' ? obj.migratedFrom : ver,
      },
    };
  }
  return {
    migrated: false,
    meta: {
      formatVersion: LIBRARY_FORMAT_VERSION,
      kind: 'website-studio-library',
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : now,
      ...(typeof obj.migratedFrom === 'number' ? { migratedFrom: obj.migratedFrom } : {}),
    },
  };
}

export function migratePromptMeta(raw: unknown): { meta: PromptMetadata; migrated: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new FormatVersionError('Prompt metadata is not a valid JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const ver = obj.formatVersion;
  if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 1) {
    throw new FormatVersionError(`Invalid prompt formatVersion: ${String(ver)}`);
  }
  if (ver > LIBRARY_FORMAT_VERSION) {
    throw new FormatVersionError(`Prompt uses formatVersion ${ver}, which is newer than this Studio supports (${LIBRARY_FORMAT_VERSION})`);
  }

  const now = new Date().toISOString();
  const id = validateId(obj.id);
  const name = cleanShortText(obj.name, 'Prompt name', 200);
  if (!name) throw new PromptValidationError('Prompt name is required');
  const scope = normaliseScope(obj.scope);
  if (!Array.isArray(obj.revisions) || obj.revisions.length === 0) {
    throw new PromptValidationError(`Prompt ${id} has no revisions`);
  }
  const topVariables = cleanVariables(obj.variables);
  const seenRevNums = new Set<number>();
  const revisions: PromptRevisionMeta[] = obj.revisions.map((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new PromptValidationError('Invalid revision entry');
    const rev = r as Record<string, unknown>;
    const num = Number(rev.revision);
    if (!Number.isInteger(num) || num < 1) throw new PromptValidationError('Invalid revision number');
    if (seenRevNums.has(num)) throw new PromptValidationError(`Duplicate revision number ${num} on prompt ${id}`);
    seenRevNums.add(num);
    const state = rev.state === 'approved' ? 'approved' : 'draft';
    const sha256 = typeof rev.sha256 === 'string' && SHA256_RE.test(rev.sha256) ? rev.sha256 : '';
    if (!sha256) throw new PromptValidationError(`Revision ${num} of ${id} is missing a valid sha256 hash`);
    const createdAt = typeof rev.createdAt === 'string' ? rev.createdAt : (typeof obj.createdAt === 'string' ? obj.createdAt : now);
    const revVars = Array.isArray(rev.variables) ? cleanVariables(rev.variables) : cloneVariables(topVariables);
    return {
      revision: num,
      state,
      sha256,
      variables: revVars,
      createdAt,
      updatedAt: typeof rev.updatedAt === 'string' ? rev.updatedAt : createdAt,
      approvedAt: state === 'approved' ? (typeof rev.approvedAt === 'string' ? rev.approvedAt : createdAt) : null,
      note: cleanShortText(rev.note, 'Revision note', 300),
      baseRevision: typeof rev.baseRevision === 'number' && Number.isInteger(rev.baseRevision) ? rev.baseRevision : (num > 1 ? num - 1 : null),
    };
  });
  revisions.sort((a, b) => a.revision - b.revision);
  const currentRevision = Number(obj.currentRevision);
  const curRev = revisions.find((r) => r.revision === currentRevision);
  if (!curRev) {
    throw new PromptValidationError(`Prompt ${id} currentRevision ${currentRevision} does not exist`);
  }

  const meta: PromptMetadata = {
    formatVersion: LIBRARY_FORMAT_VERSION,
    id,
    name,
    description: cleanShortText(obj.description, 'Description', 2000),
    category: cleanShortText(obj.category, 'Category', 80, 'General') || 'General',
    tags: cleanStringList(obj.tags, 'Tags', 30, 50),
    favourite: obj.favourite === true,
    scope,
    currentRevision,
    revisions,
    variables: cloneVariables(curRev.variables),
    targetProvider: cleanShortText(obj.targetProvider, 'Target provider', 80, 'Any') || 'Any',
    targetRole: cleanShortText(obj.targetRole, 'Target role', 80, 'General') || 'General',
    outputContract: cleanShortText(obj.outputContract, 'Output contract', 2000),
    acceptanceCriteria: cleanStringList(obj.acceptanceCriteria, 'Acceptance criteria', 40, 400),
    linkedComponents: cleanStringList(obj.linkedComponents, 'Linked components', 40, 120),
    linkedSources: cleanStringList(obj.linkedSources, 'Linked sources', 40, 300),
    notes: cleanShortText(obj.notes, 'Notes', 4000),
    provenance: cleanShortText(obj.provenance, 'Provenance', 500, 'created') || 'created',
    inert: true,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : now,
  };

  return { meta, migrated: ver < LIBRARY_FORMAT_VERSION };
}

// --------------------------------------------------------------------------- Markdown round-trip export / import

export interface ExportedPromptHeader {
  formatVersion: number;
  kind: 'website-studio-prompt';
  name: string;
  description: string;
  category: string;
  tags: string[];
  favourite: boolean;
  scope: PromptScope;
  revision: number;
  state: 'draft' | 'approved';
  sha256: string;
  variables: PromptVariableSpec[];
  targetProvider: string;
  targetRole: string;
  outputContract: string;
  acceptanceCriteria: string[];
  linkedComponents: string[];
  linkedSources: string[];
  notes: string;
  provenance: string;
  bodyLength?: number;
}

export function formatPromptMarkdown(meta: PromptMetadata, rev: PromptRevisionMeta, body: string, includeBodyLength = false): string {
  const header: ExportedPromptHeader = {
    formatVersion: LIBRARY_FORMAT_VERSION,
    kind: 'website-studio-prompt',
    name: meta.name,
    description: meta.description,
    category: meta.category,
    tags: meta.tags,
    favourite: meta.favourite,
    scope: meta.scope,
    revision: rev.revision,
    state: rev.state,
    sha256: rev.sha256,
    variables: cloneVariables(rev.variables ?? meta.variables),
    targetProvider: meta.targetProvider,
    targetRole: meta.targetRole,
    outputContract: meta.outputContract,
    acceptanceCriteria: meta.acceptanceCriteria,
    linkedComponents: meta.linkedComponents,
    linkedSources: meta.linkedSources,
    notes: meta.notes,
    provenance: meta.provenance,
    ...(includeBodyLength ? { bodyLength: body.length } : {}),
  };
  return `${EXPORT_FENCE_START}${JSON.stringify(header, null, 2)}${EXPORT_FENCE_END}${body}`;
}

export interface ParsedMarkdownPrompt {
  format: 'studio-prompt' | 'plain-markdown';
  input: CreatePromptInput;
  exportedHash?: string;
}

function headingFromMarkdown(md: string): string | null {
  const m = /^\s*#{1,3}\s+([^\r\n]{1,160})/m.exec(md);
  return m ? m[1].trim() : null;
}

export function parsePromptMarkdown(
  raw: string,
  defaults: { name?: string; category?: string; provenance?: string; scope?: PromptScope } = {},
): ParsedMarkdownPrompt {
  validateBody(raw);

  if (raw.startsWith(EXPORT_FENCE_START)) {
    const closeIdx = raw.indexOf(EXPORT_FENCE_END, EXPORT_FENCE_START.length);
    if (closeIdx === -1) {
      throw new PromptValidationError('Malformed studio-prompt header: missing closing fence');
    }
    const jsonText = raw.slice(EXPORT_FENCE_START.length, closeIdx);
    const body = raw.slice(closeIdx + EXPORT_FENCE_END.length);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(jsonText) as Record<string, unknown>;
    } catch {
      throw new PromptValidationError('Malformed studio-prompt header: invalid JSON');
    }
    if (parsed.kind !== 'website-studio-prompt') {
      throw new PromptValidationError('Header kind must be "website-studio-prompt"');
    }
    const ver = parsed.formatVersion;
    if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 1 || ver > LIBRARY_FORMAT_VERSION) {
      throw new FormatVersionError(`Unsupported exported prompt formatVersion: ${String(ver)}`);
    }
    const exportedHash = typeof parsed.sha256 === 'string' && SHA256_RE.test(parsed.sha256) ? parsed.sha256 : '';
    if (!exportedHash) {
      throw new PromptValidationError('Imported studio-prompt header is missing a valid sha256 hash');
    }
    if (sha256Text(body) !== exportedHash) {
      throw new PromptValidationError('Imported studio-prompt file failed hash check: the body was modified after export');
    }
    const name = cleanShortText(parsed.name ?? defaults.name, 'Prompt name', 200);
    if (!name) throw new PromptValidationError('Prompt name is required');
    return {
      format: 'studio-prompt',
      exportedHash,
      input: {
        name,
        description: cleanShortText(parsed.description, 'Description', 2000),
        category: cleanShortText(parsed.category ?? defaults.category, 'Category', 80, 'General') || 'General',
        tags: cleanStringList(parsed.tags, 'Tags', 30, 50),
        favourite: parsed.favourite === true,
        scope: defaults.scope ?? normaliseScope(parsed.scope),
        body,
        variables: cleanVariables(parsed.variables),
        targetProvider: cleanShortText(parsed.targetProvider, 'Target provider', 80, 'Any') || 'Any',
        targetRole: cleanShortText(parsed.targetRole, 'Target role', 80, 'General') || 'General',
        outputContract: cleanShortText(parsed.outputContract, 'Output contract', 2000),
        acceptanceCriteria: cleanStringList(parsed.acceptanceCriteria, 'Acceptance criteria', 40, 400),
        linkedComponents: cleanStringList(parsed.linkedComponents, 'Linked components', 40, 120),
        linkedSources: cleanStringList(parsed.linkedSources, 'Linked sources', 40, 300),
        notes: cleanShortText(parsed.notes, 'Notes', 4000),
        provenance: cleanShortText(parsed.provenance ?? defaults.provenance, 'Provenance', 500, 'imported:markdown') || 'imported:markdown',
      },
    };
  }

  // Plain Markdown import: body is preserved byte-for-byte as inert text.
  const inferredName = cleanShortText(defaults.name ?? headingFromMarkdown(raw) ?? 'Imported prompt', 'Prompt name', 200) || 'Imported prompt';
  const detectedVars = detectVariableNames(raw).map((name): PromptVariableSpec => ({
    name,
    required: false,
    description: '',
    defaultSource: defaultSourceForVariable(name),
  }));
  return {
    format: 'plain-markdown',
    input: {
      name: inferredName,
      description: '',
      category: cleanShortText(defaults.category, 'Category', 80, 'General') || 'General',
      tags: [],
      favourite: false,
      scope: defaults.scope ?? { kind: 'global' },
      body: raw,
      variables: detectedVars,
      targetProvider: 'Any',
      targetRole: 'General',
      outputContract: '',
      acceptanceCriteria: [],
      linkedComponents: [],
      linkedSources: [],
      notes: '',
      provenance: cleanShortText(defaults.provenance, 'Provenance', 500, 'imported:markdown') || 'imported:markdown',
    },
  };
}

export function formatCollectionMarkdown(entries: { meta: PromptMetadata; rev: PromptRevisionMeta; body: string }[]): string {
  const header = `${COLLECTION_HEADER_PREFIX}formatVersion=${LIBRARY_FORMAT_VERSION} count=${entries.length} -->\n\n`;
  const parts = entries.map(({ meta, rev, body }) => formatPromptMarkdown(meta, rev, body, true));
  return header + parts.join('\n\n');
}

export function parseCollectionMarkdown(
  raw: string,
  defaults: { scope?: PromptScope; provenance?: string } = {},
): ParsedMarkdownPrompt[] {
  if (!raw.startsWith(COLLECTION_HEADER_PREFIX)) {
    return [parsePromptMarkdown(raw, defaults)];
  }
  const headerEnd = raw.indexOf('-->\n\n');
  if (headerEnd === -1) throw new PromptValidationError('Malformed prompt collection header');
  const headerLine = raw.slice(COLLECTION_HEADER_PREFIX.length, headerEnd);
  const verMatch = /formatVersion=(\d+)/.exec(headerLine);
  const countMatch = /count=(\d+)/.exec(headerLine);
  if (!verMatch || !countMatch) throw new PromptValidationError('Malformed prompt collection metadata');
  const ver = Number(verMatch[1]);
  const expectedCount = Number(countMatch[1]);
  if (ver < 1 || ver > LIBRARY_FORMAT_VERSION) {
    throw new FormatVersionError(`Unsupported prompt collection formatVersion: ${ver}`);
  }
  if (expectedCount < 0 || expectedCount > 500) {
    throw new PromptValidationError('Collection count out of supported range (0 to 500)');
  }

  let cursor = headerEnd + '-->\n\n'.length;
  const results: ParsedMarkdownPrompt[] = [];
  for (let i = 0; i < expectedCount; i++) {
    if (!raw.startsWith(EXPORT_FENCE_START, cursor)) {
      throw new PromptValidationError(`Malformed collection entry ${i + 1}: expected studio-prompt block`);
    }
    const closeIdx = raw.indexOf(EXPORT_FENCE_END, cursor + EXPORT_FENCE_START.length);
    if (closeIdx === -1) {
      throw new PromptValidationError(`Malformed collection entry ${i + 1}: missing closing fence`);
    }
    const jsonText = raw.slice(cursor + EXPORT_FENCE_START.length, closeIdx);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(jsonText) as Record<string, unknown>;
    } catch {
      throw new PromptValidationError(`Malformed collection entry ${i + 1}: invalid JSON`);
    }
    const bodyLen = parsed.bodyLength;
    if (typeof bodyLen !== 'number' || !Number.isInteger(bodyLen) || bodyLen < 0) {
      throw new PromptValidationError(`Collection entry ${i + 1} is missing a valid bodyLength`);
    }
    const bodyStart = closeIdx + EXPORT_FENCE_END.length;
    const bodyEnd = bodyStart + bodyLen;
    if (bodyEnd > raw.length) {
      throw new PromptValidationError(`Collection entry ${i + 1} body is truncated`);
    }
    const entryBlock = raw.slice(cursor, bodyEnd);
    results.push(parsePromptMarkdown(entryBlock, defaults));
    cursor = bodyEnd;
    if (i < expectedCount - 1) {
      if (!raw.startsWith('\n\n', cursor)) {
        throw new PromptValidationError(`Malformed separator after collection entry ${i + 1}`);
      }
      cursor += 2;
    }
  }
  return results;
}

// --------------------------------------------------------------------------- PromptLibrary store

interface IndexEntry {
  meta: PromptMetadata;
  metadataHash: string;
  body: string;
  searchText: string;
  revisionIntegrity: 'ok' | 'tampered' | 'missing';
  integrityDetail: string | null;
}

export class PromptLibrary {
  readonly root: string;
  private readonly promptsDir: string;
  private readonly libraryMetaPath: string;
  private readonly logPath: string;
  private index = new Map<string, IndexEntry>();

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.root = canonicalRoot(dir);
    this.promptsDir = join(this.root, 'prompts');
    this.libraryMetaPath = join(this.root, 'library.json');
    this.logPath = join(this.root, 'log.jsonl');
    mkdirSync(this.promptsDir, { recursive: true });
    this.ensureLibraryMeta();
    this.reindex();
  }

  private ensureLibraryMeta(): void {
    if (!existsSync(this.libraryMetaPath)) {
      const now = new Date().toISOString();
      const meta: LibraryMeta = {
        formatVersion: LIBRARY_FORMAT_VERSION,
        kind: 'website-studio-library',
        createdAt: now,
        updatedAt: now,
      };
      this.writeSyncAtomic(this.libraryMetaPath, JSON.stringify(meta, null, 2) + '\n');
      return;
    }
    const raw = JSON.parse(readFileSync(this.libraryMetaPath, 'utf8'));
    const { meta, migrated } = migrateLibraryMeta(raw);
    if (migrated) {
      this.writeSyncAtomic(this.libraryMetaPath, JSON.stringify(meta, null, 2) + '\n');
      this.appendLog({ action: 'library-migrated', fromVersion: meta.migratedFrom, toVersion: LIBRARY_FORMAT_VERSION });
    }
  }

  private writeSyncAtomic(absPath: string, content: string): void {
    mkdirSync(dirname(absPath), { recursive: true });
    const tmp = join(dirname(absPath), `.ws-init-${randomBytes(6).toString('hex')}.tmp`);
    const fd = openSync(tmp, 'wx');
    try {
      writeSync(fd, content, 0, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      renameSync(tmp, absPath);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  /**
   * Appends a metadata-only entry to library/log.jsonl.
   * NEVER accepts or writes prompt bodies, notes, or filled variable values.
   */
  appendLog(entry: {
    action: string;
    promptId?: string;
    revision?: number;
    sha256?: string;
    scopeKind?: 'global' | 'project';
    scopeProjectId?: string | null;
    count?: number;
    fromVersion?: number;
    toVersion?: number;
    manifestHash?: string;
    backupHash?: string;
  }): void {
    const clean = {
      time: new Date().toISOString(),
      action: entry.action,
      ...(entry.promptId ? { promptId: entry.promptId } : {}),
      ...(entry.revision !== undefined ? { revision: entry.revision } : {}),
      ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
      ...(entry.scopeKind ? { scopeKind: entry.scopeKind } : {}),
      ...(entry.scopeProjectId ? { scopeProjectId: entry.scopeProjectId } : {}),
      ...(entry.count !== undefined ? { count: entry.count } : {}),
      ...(entry.fromVersion !== undefined ? { fromVersion: entry.fromVersion } : {}),
      ...(entry.toVersion !== undefined ? { toVersion: entry.toVersion } : {}),
      ...(entry.manifestHash ? { manifestHash: entry.manifestHash } : {}),
      ...(entry.backupHash ? { backupHash: entry.backupHash } : {}),
    };
    appendFileSync(this.logPath, JSON.stringify(clean) + '\n', 'utf8');
  }

  private promptMetaPath(id: string): string {
    const safeId = validateId(id);
    return resolveInside(this.root, `prompts/${safeId}/prompt.json`, { forWrite: true });
  }

  private revisionPath(id: string, revision: number): string {
    const safeId = validateId(id);
    if (!Number.isInteger(revision) || revision < 1) throw new PromptValidationError('Invalid revision number');
    return resolveInside(this.root, `prompts/${safeId}/revisions/${revision}.md`, { forWrite: true });
  }

  private checkScope(scope: PromptScope, activeProjectId: string | null, verb: string): void {
    if (scope.kind === 'global') return;
    if (!activeProjectId || scope.projectId !== activeProjectId) {
      throw new PromptScopeError(`Cannot ${verb}: this prompt is scoped to another project`);
    }
  }

  private readRevisionFromDisk(id: string, rev: PromptRevisionMeta): { body: string; actualHash: string | null; integrity: 'ok' | 'tampered' | 'missing'; detail: string | null } {
    const abs = this.revisionPath(id, rev.revision);
    if (!existsSync(abs)) {
      return { body: '', actualHash: null, integrity: 'missing', detail: `Revision file revisions/${rev.revision}.md is missing` };
    }
    const body = readFileSync(abs, 'utf8');
    const actualHash = sha256Text(body);
    if (actualHash !== rev.sha256) {
      return {
        body,
        actualHash,
        integrity: 'tampered',
        detail: `${rev.state === 'approved' ? 'Approved revision' : 'Revision'} ${rev.revision} hash mismatch: expected ${rev.sha256.slice(0, 12)}..., found ${actualHash.slice(0, 12)}...`,
      };
    }
    return { body, actualHash, integrity: 'ok', detail: null };
  }

  /**
   * Verifies every approved revision on disk for a prompt, not only the current revision.
   * Ensures tampering with an older approved revision is detected on read, update, duplicate,
   * export, backup and restore.
   */
  private verifyAllApprovedRevisions(meta: PromptMetadata): { ok: true } | { ok: false; integrity: 'tampered' | 'missing'; revision: number; detail: string } {
    for (const rev of meta.revisions) {
      if (rev.state !== 'approved') continue;
      const read = this.readRevisionFromDisk(meta.id, rev);
      if (read.integrity !== 'ok') {
        return {
          ok: false,
          integrity: read.integrity,
          revision: rev.revision,
          detail: read.detail ?? `Approved revision ${rev.revision} failed integrity check`,
        };
      }
    }
    return { ok: true };
  }

  private assertApprovedRevisionsIntact(meta: PromptMetadata): void {
    const check = this.verifyAllApprovedRevisions(meta);
    if (!check.ok) {
      throw new RevisionTamperedError(check.detail);
    }
  }

  private requireExpectedHash(expectedHash: unknown, action: string): string {
    if (typeof expectedHash !== 'string' || !SHA256_RE.test(expectedHash)) {
      throw new PromptValidationError(`expectedHash (current prompt metadata SHA-256) is required to ${action}`);
    }
    return expectedHash;
  }

  private assertGlobalPromotionConfirmed(
    fromScope: PromptScope,
    toScope: PromptScope,
    opts: { confirmMakeGlobal?: boolean; expectedBodyHash?: string },
    actualBodyHash: string,
    verb: string,
  ): boolean {
    if (fromScope.kind !== 'project' || toScope.kind !== 'global') return false;
    if (opts.confirmMakeGlobal !== true || typeof opts.expectedBodyHash !== 'string' || opts.expectedBodyHash !== actualBodyHash) {
      throw new PromptScopeError(
        `Cannot ${verb} a project-specific prompt to Global without explicit confirmation and review of the exact prompt text (confirmMakeGlobal and matching expectedBodyHash are required).`,
      );
    }
    return true;
  }

  private loadEntryFromDisk(id: string): IndexEntry {
    const metaPath = this.promptMetaPath(id);
    if (!existsSync(metaPath)) throw new PromptNotFoundError(`Unknown prompt: ${id}`);
    const rawText = readFileSync(metaPath, 'utf8');
    const parsed = JSON.parse(rawText);
    const { meta, migrated } = migratePromptMeta(parsed);
    let finalText = rawText;
    if (migrated) {
      finalText = JSON.stringify(meta, null, 2) + '\n';
      this.writeSyncAtomic(metaPath, finalText);
      this.appendLog({
        action: 'prompt-migrated',
        promptId: meta.id,
        revision: meta.currentRevision,
        fromVersion: Number((parsed as Record<string, unknown>).formatVersion) || 1,
        toVersion: LIBRARY_FORMAT_VERSION,
      });
    }
    const curRev = meta.revisions.find((r) => r.revision === meta.currentRevision)!;
    const revRead = this.readRevisionFromDisk(meta.id, curRev);
    let integrity = revRead.integrity;
    let detail = revRead.detail;
    if (integrity === 'ok') {
      const approvedCheck = this.verifyAllApprovedRevisions(meta);
      if (!approvedCheck.ok) {
        integrity = approvedCheck.integrity;
        detail = approvedCheck.detail;
      }
    }
    const searchText = [
      meta.name,
      meta.description,
      meta.category,
      meta.tags.join(' '),
      meta.targetProvider,
      meta.targetRole,
      meta.notes,
      meta.variables.map((v) => `${v.name} ${v.description}`).join(' '),
      revRead.body,
    ].join('\n').toLowerCase();

    return {
      meta,
      metadataHash: sha256Text(finalText),
      body: revRead.body,
      searchText,
      revisionIntegrity: integrity,
      integrityDetail: detail,
    };
  }

  /** Rebuilds the in-memory search index from the files on disk. */
  reindex(): void {
    this.index.clear();
    if (!existsSync(this.promptsDir)) return;
    for (const name of readdirSync(this.promptsDir)) {
      if (!ID_RE.test(name)) continue;
      const dir = join(this.promptsDir, name);
      let st;
      try { st = lstatSync(dir); } catch { continue; }
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      const metaFile = join(dir, 'prompt.json');
      if (!existsSync(metaFile)) continue;
      const entry = this.loadEntryFromDisk(name);
      this.index.set(entry.meta.id, entry);
    }
  }

  private toRecord(e: IndexEntry): PromptRecord {
    return {
      ...e.meta,
      body: e.body,
      metadataHash: e.metadataHash,
      revisionIntegrity: e.revisionIntegrity,
      integrityDetail: e.integrityDetail,
    };
  }

  getInfo(activeProjectId: string | null): {
    libraryDir: string;
    formatVersion: number;
    promptCount: number;
    categories: string[];
    tags: string[];
  } {
    const visible = this.list({}, activeProjectId);
    const catSet = new Set<string>(PROMPT_CATEGORIES);
    const tagSet = new Set<string>();
    for (const p of visible) {
      if (p.category) catSet.add(p.category);
      for (const t of p.tags) tagSet.add(t);
    }
    return {
      libraryDir: this.root,
      formatVersion: LIBRARY_FORMAT_VERSION,
      promptCount: visible.length,
      categories: [...catSet].sort((a, b) => a.localeCompare(b)),
      tags: [...tagSet].sort((a, b) => a.localeCompare(b)),
    };
  }

  /** Lists prompts visible in the active project scope, matching optional search and filters. */
  list(query: PromptQuery = {}, activeProjectId: string | null = null): PromptRecord[] {
    const terms = (query.q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out: PromptRecord[] = [];
    for (const entry of this.index.values()) {
      const { meta } = entry;
      // Enforce project scope unconditionally.
      if (meta.scope.kind === 'project') {
        if (!activeProjectId || meta.scope.projectId !== activeProjectId) continue;
      }
      if (query.scope === 'global' && meta.scope.kind !== 'global') continue;
      if (query.scope === 'project' && meta.scope.kind !== 'project') continue;
      if (query.favourite === true && !meta.favourite) continue;
      if (query.category && meta.category.toLowerCase() !== query.category.toLowerCase()) continue;
      if (query.tag && !meta.tags.some((t) => t.toLowerCase() === query.tag!.toLowerCase())) continue;
      if (query.provider && meta.targetProvider.toLowerCase() !== query.provider.toLowerCase()) continue;
      if (query.role && meta.targetRole.toLowerCase() !== query.role.toLowerCase()) continue;
      const curRev = meta.revisions.find((r) => r.revision === meta.currentRevision);
      if (query.state && query.state !== 'all' && curRev?.state !== query.state) continue;
      if (terms.length > 0 && !terms.every((t) => entry.searchText.includes(t))) continue;
      out.push(this.toRecord(entry));
    }
    return out.sort((a, b) => {
      if (a.favourite !== b.favourite) return a.favourite ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name);
    });
  }

  /** Reads a prompt fresh from disk, enforcing project scope and verifying revision hash integrity. */
  get(id: string, activeProjectId: string | null): PromptRecord {
    const safeId = validateId(id);
    const entry = this.loadEntryFromDisk(safeId);
    this.checkScope(entry.meta.scope, activeProjectId, 'read this prompt');
    this.index.set(safeId, entry);
    return this.toRecord(entry);
  }

  getRevision(id: string, revision: number, activeProjectId: string | null): PromptRevisionView {
    const rec = this.get(id, activeProjectId);
    const revMeta = rec.revisions.find((r) => r.revision === revision);
    if (!revMeta) throw new PromptNotFoundError(`Revision ${revision} not found for prompt ${rec.id}`);
    const read = this.readRevisionFromDisk(rec.id, revMeta);
    return {
      promptId: rec.id,
      meta: revMeta,
      body: read.body,
      actualHash: read.actualHash,
      integrity: read.integrity,
      integrityDetail: read.detail,
    };
  }

  async create(input: CreatePromptInput, activeProjectId: string | null): Promise<PromptRecord> {
    const name = cleanShortText(input.name, 'Prompt name', 200);
    if (!name) throw new PromptValidationError('Prompt name must be 1 to 200 characters');
    const body = validateBody(input.body);
    const scope = normaliseScope(input.scope);
    this.checkScope(scope, activeProjectId, 'create a prompt in another project');
    const vars = cleanVariables(input.variables);

    const id = input.id ? validateId(input.id) : randomUUID();
    const promptDir = resolveInside(this.root, `prompts/${id}`, { forWrite: true });
    if (existsSync(join(promptDir, 'prompt.json'))) throw new PromptConflictError(`Prompt ${id} already exists`);
    const revDir = join(promptDir, 'revisions');
    mkdirSync(revDir, { recursive: true });
    const metaPath = this.promptMetaPath(id);
    const rev1Path = this.revisionPath(id, 1);

    const now = new Date().toISOString();
    const bodyHash = sha256Text(body);
    const meta: PromptMetadata = {
      formatVersion: LIBRARY_FORMAT_VERSION,
      id,
      name,
      description: cleanShortText(input.description, 'Description', 2000),
      category: cleanShortText(input.category, 'Category', 80, 'General') || 'General',
      tags: cleanStringList(input.tags, 'Tags', 30, 50),
      favourite: input.favourite === true,
      scope,
      currentRevision: 1,
      revisions: [
        {
          revision: 1,
          state: 'draft',
          sha256: bodyHash,
          variables: cloneVariables(vars),
          createdAt: now,
          updatedAt: now,
          approvedAt: null,
          note: cleanShortText(input.revisionNote, 'Revision note', 300, 'Initial revision'),
          baseRevision: null,
        },
      ],
      variables: cloneVariables(vars),
      targetProvider: cleanShortText(input.targetProvider, 'Target provider', 80, 'Any') || 'Any',
      targetRole: cleanShortText(input.targetRole, 'Target role', 80, 'General') || 'General',
      outputContract: cleanShortText(input.outputContract, 'Output contract', 2000),
      acceptanceCriteria: cleanStringList(input.acceptanceCriteria, 'Acceptance criteria', 40, 400),
      linkedComponents: cleanStringList(input.linkedComponents, 'Linked components', 40, 120),
      linkedSources: cleanStringList(input.linkedSources, 'Linked sources', 40, 300),
      notes: cleanShortText(input.notes, 'Notes', 4000),
      provenance: cleanShortText(input.provenance, 'Provenance', 500, 'created') || 'created',
      inert: true,
      createdAt: now,
      updatedAt: now,
    };

    await withFileLock(metaPath, async () => {
      try {
        await writeExclusiveFile(rev1Path, body);
        await writeExclusiveFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
      } catch (err) {
        rmSync(promptDir, { recursive: true, force: true });
        throw err;
      }
    });

    this.appendLog({
      action: 'prompt-created',
      promptId: id,
      revision: 1,
      sha256: bodyHash,
      scopeKind: scope.kind,
      scopeProjectId: scope.kind === 'project' ? scope.projectId : null,
    });

    const entry = this.loadEntryFromDisk(id);
    this.index.set(id, entry);
    return this.toRecord(entry);
  }

  /**
   * Updates metadata, variable definitions, and/or body.
   * - Serialised per prompt with withFileLock().
   * - Requires expectedHash (metadata SHA-256) and verifies on-disk hash before replacing prompt.json.
   * - Verifies all existing approved revisions on disk before allowing any write.
   * - If body OR variable definitions change while the current revision is approved, a new draft
   *   revision (n+1) is created and the approved revision file + variable snapshot are never mutated.
   * - Converting a project-scoped prompt to global requires explicit confirmMakeGlobal + expectedBodyHash.
   * - Cleans up newly written revision files (or rolls back draft body) if committing prompt.json fails.
   */
  async update(id: string, patch: UpdatePromptInput, activeProjectId: string | null): Promise<PromptRecord> {
    const safeId = validateId(id);
    const metaPath = this.promptMetaPath(safeId);

    return withFileLock(metaPath, async () => {
      const current = this.loadEntryFromDisk(safeId);
      this.checkScope(current.meta.scope, activeProjectId, 'edit this prompt');
      const expectedHash = this.requireExpectedHash(patch.expectedHash, 'update a prompt');
      this.assertApprovedRevisionsIntact(current.meta);

      if (expectedHash !== current.metadataHash) {
        throw new PromptConflictError('This prompt was modified since you loaded it. Reload it before saving again.');
      }

      const origCurRev = current.meta.revisions.find((r) => r.revision === current.meta.currentRevision)!;
      if (patch.expectedRevisionHash !== undefined && patch.expectedRevisionHash !== origCurRev.sha256) {
        throw new PromptConflictError('The current revision changed since you loaded it. Reload before saving again.');
      }

      const nextScope = patch.scope !== undefined ? normaliseScope(patch.scope) : current.meta.scope;
      this.checkScope(nextScope, activeProjectId, 'move this prompt to another project');

      const nextBody = patch.body !== undefined ? validateBody(patch.body) : current.body;
      const nextBodyHash = sha256Text(nextBody);
      const promotedToGlobal = this.assertGlobalPromotionConfirmed(
        current.meta.scope,
        nextScope,
        patch,
        nextBodyHash,
        'convert',
      );

      const nextVars = patch.variables !== undefined ? cleanVariables(patch.variables) : cloneVariables(origCurRev.variables);
      const now = new Date().toISOString();
      const nextMeta: PromptMetadata = {
        ...current.meta,
        name: patch.name !== undefined ? cleanShortText(patch.name, 'Prompt name', 200) : current.meta.name,
        description: patch.description !== undefined ? cleanShortText(patch.description, 'Description', 2000) : current.meta.description,
        category: patch.category !== undefined ? (cleanShortText(patch.category, 'Category', 80, 'General') || 'General') : current.meta.category,
        tags: patch.tags !== undefined ? cleanStringList(patch.tags, 'Tags', 30, 50) : current.meta.tags,
        favourite: patch.favourite !== undefined ? patch.favourite === true : current.meta.favourite,
        scope: nextScope,
        variables: cloneVariables(origCurRev.variables),
        targetProvider: patch.targetProvider !== undefined ? (cleanShortText(patch.targetProvider, 'Target provider', 80, 'Any') || 'Any') : current.meta.targetProvider,
        targetRole: patch.targetRole !== undefined ? (cleanShortText(patch.targetRole, 'Target role', 80, 'General') || 'General') : current.meta.targetRole,
        outputContract: patch.outputContract !== undefined ? cleanShortText(patch.outputContract, 'Output contract', 2000) : current.meta.outputContract,
        acceptanceCriteria: patch.acceptanceCriteria !== undefined ? cleanStringList(patch.acceptanceCriteria, 'Acceptance criteria', 40, 400) : current.meta.acceptanceCriteria,
        linkedComponents: patch.linkedComponents !== undefined ? cleanStringList(patch.linkedComponents, 'Linked components', 40, 120) : current.meta.linkedComponents,
        linkedSources: patch.linkedSources !== undefined ? cleanStringList(patch.linkedSources, 'Linked sources', 40, 300) : current.meta.linkedSources,
        notes: patch.notes !== undefined ? cleanShortText(patch.notes, 'Notes', 4000) : current.meta.notes,
        revisions: current.meta.revisions.map((r) => ({ ...r, variables: cloneVariables(r.variables) })),
        updatedAt: now,
      };
      if (!nextMeta.name) throw new PromptValidationError('Prompt name must be 1 to 200 characters');

      const curRev = nextMeta.revisions.find((r) => r.revision === nextMeta.currentRevision)!;
      const bodyChanged = patch.body !== undefined && nextBodyHash !== curRev.sha256;
      const varsChanged = patch.variables !== undefined && !variablesEqual(nextVars, curRev.variables);

      let bodyHashForLog = curRev.sha256;
      let action = promotedToGlobal ? 'prompt-promoted-global' : 'prompt-updated';
      let createdRevPath: string | null = null;
      let replacedDraftRev: { path: string; prevBody: string; nextHash: string } | null = null;

      if (curRev.state === 'approved') {
        if (bodyChanged || varsChanged) {
          const newRevNum = Math.max(...nextMeta.revisions.map((r) => r.revision)) + 1;
          const newRevPath = this.revisionPath(safeId, newRevNum);
          await writeExclusiveFile(newRevPath, nextBody);
          createdRevPath = newRevPath;
          const defaultNote = bodyChanged && varsChanged
            ? `Revised content and variables from r${curRev.revision}`
            : varsChanged
              ? `Updated variable definitions from r${curRev.revision}`
              : `Revised from r${curRev.revision}`;
          nextMeta.revisions.push({
            revision: newRevNum,
            state: 'draft',
            sha256: nextBodyHash,
            variables: cloneVariables(nextVars),
            createdAt: now,
            updatedAt: now,
            approvedAt: null,
            note: cleanShortText(patch.revisionNote, 'Revision note', 300, defaultNote),
            baseRevision: curRev.revision,
          });
          nextMeta.currentRevision = newRevNum;
          nextMeta.variables = cloneVariables(nextVars);
          bodyHashForLog = nextBodyHash;
          action = 'revision-created';
        }
      } else if (bodyChanged || varsChanged || patch.revisionNote !== undefined) {
        if (bodyChanged) {
          const curRevPath = this.revisionPath(safeId, curRev.revision);
          try {
            await replaceIfUnchanged(curRevPath, nextBody, curRev.sha256);
          } catch (e) {
            if (e instanceof FileChangedError) throw new PromptConflictError('The draft revision changed on disk while Studio was saving. Nothing was written.');
            throw e;
          }
          replacedDraftRev = { path: curRevPath, prevBody: current.body, nextHash: nextBodyHash };
          curRev.sha256 = nextBodyHash;
          bodyHashForLog = nextBodyHash;
        }
        if (varsChanged) {
          curRev.variables = cloneVariables(nextVars);
          nextMeta.variables = cloneVariables(nextVars);
        }
        if (patch.revisionNote !== undefined) {
          curRev.note = cleanShortText(patch.revisionNote, 'Revision note', 300);
        }
        curRev.updatedAt = now;
      }

      try {
        await replaceIfUnchanged(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', current.metadataHash);
      } catch (e) {
        if (createdRevPath) {
          rmSync(createdRevPath, { force: true });
        } else if (replacedDraftRev) {
          try { await replaceIfUnchanged(replacedDraftRev.path, replacedDraftRev.prevBody, replacedDraftRev.nextHash); } catch { /* best-effort rollback */ }
        }
        if (e instanceof FileChangedError) {
          throw new PromptConflictError('Prompt metadata changed on disk while Studio was saving. Reload and try again.');
        }
        throw e;
      }

      this.appendLog({
        action,
        promptId: safeId,
        revision: nextMeta.currentRevision,
        sha256: bodyHashForLog,
        scopeKind: nextMeta.scope.kind,
        scopeProjectId: nextMeta.scope.kind === 'project' ? nextMeta.scope.projectId : null,
      });
      if (promotedToGlobal && action !== 'prompt-promoted-global') {
        this.appendLog({
          action: 'prompt-promoted-global',
          promptId: safeId,
          revision: nextMeta.currentRevision,
          sha256: bodyHashForLog,
          scopeKind: 'global',
          scopeProjectId: null,
        });
      }

      const updated = this.loadEntryFromDisk(safeId);
      this.index.set(safeId, updated);
      return this.toRecord(updated);
    });
  }

  /**
   * Explicitly attempts to overwrite a specific revision number.
   * Always refuses approved revisions (immutable) and requires expectedHash.
   */
  async overwriteRevision(
    id: string,
    revision: number,
    body: string,
    activeProjectId: string | null,
    expectedHash?: string,
    expectedRevisionHash?: string,
  ): Promise<PromptRecord> {
    const safeId = validateId(id);
    const metaPath = this.promptMetaPath(safeId);
    return withFileLock(metaPath, async () => {
      const current = this.loadEntryFromDisk(safeId);
      this.checkScope(current.meta.scope, activeProjectId, 'edit this revision');
      const rev = current.meta.revisions.find((r) => r.revision === revision);
      if (!rev) throw new PromptNotFoundError(`Revision ${revision} not found`);
      if (rev.state === 'approved') {
        throw new ApprovedRevisionImmutableError(`Revision ${revision} is approved and immutable. Edit the prompt to create a new draft revision instead.`);
      }
      this.assertApprovedRevisionsIntact(current.meta);
      if (revision !== current.meta.currentRevision) {
        throw new PromptValidationError('Only the current draft revision can be edited in place');
      }
      const reqHash = this.requireExpectedHash(expectedHash, 'overwrite a revision');
      if (reqHash !== current.metadataHash) {
        throw new PromptConflictError('This prompt was modified since you loaded it.');
      }
      if (expectedRevisionHash !== undefined && expectedRevisionHash !== rev.sha256) {
        throw new PromptConflictError('Revision content changed since you loaded it.');
      }
      const nextBody = validateBody(body);
      const nextHash = sha256Text(nextBody);
      const revPath = this.revisionPath(safeId, revision);
      try {
        await replaceIfUnchanged(revPath, nextBody, rev.sha256);
      } catch (e) {
        if (e instanceof FileChangedError) throw new PromptConflictError('Revision file changed on disk during save');
        throw e;
      }
      const now = new Date().toISOString();
      const nextMeta: PromptMetadata = {
        ...current.meta,
        revisions: current.meta.revisions.map((r) => (r.revision === revision ? { ...r, sha256: nextHash, updatedAt: now } : r)),
        updatedAt: now,
      };
      try {
        await replaceIfUnchanged(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', current.metadataHash);
      } catch (e) {
        try { await replaceIfUnchanged(revPath, current.body, nextHash); } catch { /* best-effort rollback */ }
        if (e instanceof FileChangedError) throw new PromptConflictError('Prompt metadata changed on disk during save');
        throw e;
      }
      this.appendLog({ action: 'revision-updated', promptId: safeId, revision, sha256: nextHash, scopeKind: nextMeta.scope.kind, scopeProjectId: nextMeta.scope.kind === 'project' ? nextMeta.scope.projectId : null });
      const updated = this.loadEntryFromDisk(safeId);
      this.index.set(safeId, updated);
      return this.toRecord(updated);
    });
  }

  async approveRevision(
    id: string,
    revision: number | undefined,
    activeProjectId: string | null,
    expectedHash?: string,
    expectedRevisionHash?: string,
  ): Promise<PromptRecord> {
    const safeId = validateId(id);
    const metaPath = this.promptMetaPath(safeId);

    return withFileLock(metaPath, async () => {
      const current = this.loadEntryFromDisk(safeId);
      this.checkScope(current.meta.scope, activeProjectId, 'approve this prompt');
      const reqHash = this.requireExpectedHash(expectedHash, 'approve a revision');
      this.assertApprovedRevisionsIntact(current.meta);
      if (reqHash !== current.metadataHash) {
        throw new PromptConflictError('This prompt was modified since you loaded it. Reload before approving.');
      }
      const targetNum = revision ?? current.meta.currentRevision;
      const rev = current.meta.revisions.find((r) => r.revision === targetNum);
      if (!rev) throw new PromptNotFoundError(`Revision ${targetNum} not found`);
      if (expectedRevisionHash !== undefined && expectedRevisionHash !== rev.sha256) {
        throw new PromptConflictError(`Revision ${targetNum} changed since you loaded it. Reload before approving.`);
      }

      const revRead = this.readRevisionFromDisk(safeId, rev);
      if (revRead.integrity !== 'ok') {
        throw new RevisionTamperedError(revRead.detail ?? `Revision ${targetNum} failed integrity check`);
      }
      if (rev.state === 'approved') {
        return this.toRecord(current);
      }

      const now = new Date().toISOString();
      const nextMeta: PromptMetadata = {
        ...current.meta,
        revisions: current.meta.revisions.map((r) => (r.revision === targetNum
          ? { ...r, state: 'approved', approvedAt: now, updatedAt: now }
          : r)),
        updatedAt: now,
      };

      try {
        await replaceIfUnchanged(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', current.metadataHash);
      } catch (e) {
        if (e instanceof FileChangedError) throw new PromptConflictError('Prompt metadata changed on disk while approving');
        throw e;
      }

      this.appendLog({
        action: 'revision-approved',
        promptId: safeId,
        revision: targetNum,
        sha256: rev.sha256,
        scopeKind: nextMeta.scope.kind,
        scopeProjectId: nextMeta.scope.kind === 'project' ? nextMeta.scope.projectId : null,
      });

      const updated = this.loadEntryFromDisk(safeId);
      this.index.set(safeId, updated);
      return this.toRecord(updated);
    });
  }

  async duplicate(
    id: string,
    opts: { name?: string; revision?: number; scope?: PromptScope; confirmMakeGlobal?: boolean; expectedBodyHash?: string },
    activeProjectId: string | null,
  ): Promise<PromptRecord> {
    const src = this.get(id, activeProjectId);
    this.assertApprovedRevisionsIntact(src);
    const revNum = opts.revision ?? src.currentRevision;
    const revView = this.getRevision(id, revNum, activeProjectId);
    if (revView.integrity !== 'ok') {
      throw new RevisionTamperedError(revView.integrityDetail ?? `Revision ${revNum} failed integrity check`);
    }
    const targetScope = opts.scope ? normaliseScope(opts.scope) : src.scope;
    this.checkScope(targetScope, activeProjectId, 'duplicate into another project');
    const promotedToGlobal = this.assertGlobalPromotionConfirmed(
      src.scope,
      targetScope,
      opts,
      revView.meta.sha256,
      'duplicate',
    );

    const newName = cleanShortText(opts.name ?? `${src.name} (copy)`, 'Prompt name', 200) || `${src.name} (copy)`;
    const created = await this.create({
      name: newName,
      description: src.description,
      category: src.category,
      tags: [...src.tags],
      favourite: false,
      scope: targetScope,
      body: revView.body,
      variables: cloneVariables(revView.meta.variables),
      targetProvider: src.targetProvider,
      targetRole: src.targetRole,
      outputContract: src.outputContract,
      acceptanceCriteria: [...src.acceptanceCriteria],
      linkedComponents: [...src.linkedComponents],
      linkedSources: [...src.linkedSources],
      notes: src.notes,
      provenance: `duplicated:${src.id}@r${revNum}`,
      revisionNote: `Duplicated from "${src.name}" (r${revNum})`,
    }, activeProjectId);
    if (promotedToGlobal) {
      this.appendLog({
        action: 'prompt-duplicated-global',
        promptId: created.id,
        revision: 1,
        sha256: revView.meta.sha256,
        scopeKind: 'global',
        scopeProjectId: null,
      });
    }
    return created;
  }

  compareRevisions(id: string, fromRev: number, toRev: number, activeProjectId: string | null): RevisionComparison {
    const rec = this.get(id, activeProjectId);
    this.assertApprovedRevisionsIntact(rec);
    const a = this.getRevision(id, fromRev, activeProjectId);
    const b = this.getRevision(id, toRev, activeProjectId);
    if (a.integrity !== 'ok') throw new RevisionTamperedError(a.integrityDetail ?? `Revision ${fromRev} failed integrity check`);
    if (b.integrity !== 'ok') throw new RevisionTamperedError(b.integrityDetail ?? `Revision ${toRev} failed integrity check`);

    const unifiedDiff = createTwoFilesPatch(`r${fromRev}.md`, `r${toRev}.md`, a.body, b.body, a.meta.state, b.meta.state);
    const parts = diffLines(a.body, b.body);
    const rows: DiffRow[] = [];
    let oldLine = 1;
    let newLine = 1;
    let added = 0;
    let removed = 0;
    for (const part of parts) {
      const lines = part.value.split('\n');
      if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      for (const text of lines) {
        if (part.added) {
          rows.push({ type: 'add', text, oldLine: null, newLine: newLine++ });
          added++;
        } else if (part.removed) {
          rows.push({ type: 'del', text, oldLine: oldLine++, newLine: null });
          removed++;
        } else {
          rows.push({ type: 'same', text, oldLine: oldLine++, newLine: newLine++ });
        }
      }
    }
    return { promptId: a.promptId, fromRevision: fromRev, toRevision: toRev, unifiedDiff, rows, added, removed };
  }

  exportMarkdown(id: string, revision: number | undefined, activeProjectId: string | null): { markdown: string; filename: string; scope: PromptScope; revision: number } {
    const rec = this.get(id, activeProjectId);
    this.assertApprovedRevisionsIntact(rec);
    const revNum = revision ?? rec.currentRevision;
    const revView = this.getRevision(id, revNum, activeProjectId);
    if (revView.integrity !== 'ok') {
      throw new RevisionTamperedError(revView.integrityDetail ?? `Revision ${revNum} failed integrity check`);
    }
    const markdown = formatPromptMarkdown(rec, revView.meta, revView.body, false);
    this.appendLog({
      action: 'prompt-exported',
      promptId: rec.id,
      revision: revNum,
      sha256: revView.meta.sha256,
      scopeKind: rec.scope.kind,
      scopeProjectId: rec.scope.kind === 'project' ? rec.scope.projectId : null,
    });
    return {
      markdown,
      filename: `${slugFileName(rec.name)}-r${revNum}.md`,
      scope: rec.scope,
      revision: revNum,
    };
  }

  exportCollection(ids: string[], activeProjectId: string | null): CollectionExportResult {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new PromptValidationError('Choose at least one prompt to export');
    }
    if (ids.length > 200) throw new PromptValidationError('At most 200 prompts can be exported in one collection');
    const uniqueIds = [...new Set(ids)];
    const entries: { meta: PromptMetadata; rev: PromptRevisionMeta; body: string }[] = [];
    const scopes: CollectionExportResult['scopes'] = [];

    for (const id of uniqueIds) {
      const rec = this.get(id, activeProjectId);
      this.assertApprovedRevisionsIntact(rec);
      const revView = this.getRevision(id, rec.currentRevision, activeProjectId);
      if (revView.integrity !== 'ok') {
        throw new RevisionTamperedError(revView.integrityDetail ?? `Prompt "${rec.name}" r${rec.currentRevision} failed integrity check`);
      }
      entries.push({ meta: rec, rev: revView.meta, body: revView.body });
      scopes.push({ id: rec.id, name: rec.name, scope: rec.scope, revision: revView.meta.revision, state: revView.meta.state });
    }

    const markdown = formatCollectionMarkdown(entries);
    this.appendLog({
      action: 'collection-exported',
      count: entries.length,
      sha256: sha256Text(markdown),
      scopeProjectId: activeProjectId,
    });
    return {
      markdown,
      filename: `website-studio-prompts-${new Date().toISOString().slice(0, 10)}.md`,
      count: entries.length,
      scopes,
    };
  }

  async importMarkdown(
    payload: { markdown?: string; name?: string; body?: string; category?: string; provenance?: string; scope?: PromptScope },
    activeProjectId: string | null,
  ): Promise<PromptRecord[]> {
    // Support legacy Phase 0 shape { name, body, provenance } (used by T15) cleanly.
    if (typeof payload.markdown !== 'string') {
      if (typeof payload.body !== 'string') throw new PromptValidationError('Provide either markdown or body text to import');
      const scope = payload.scope !== undefined ? normaliseScope(payload.scope) : { kind: 'global' as const };
      const created = await this.create({
        name: cleanShortText(payload.name, 'Prompt name', 200) || 'Imported prompt',
        body: payload.body,
        category: payload.category,
        provenance: payload.provenance ?? 'pasted',
        scope,
        variables: detectVariableNames(payload.body).map((name) => ({
          name,
          required: false,
          description: '',
          defaultSource: defaultSourceForVariable(name),
        })),
      }, activeProjectId);
      return [created];
    }

    const parsedList = parseCollectionMarkdown(payload.markdown, {
      scope: payload.scope ? normaliseScope(payload.scope) : undefined,
      provenance: payload.provenance,
    });

    const created: PromptRecord[] = [];
    for (const item of parsedList) {
      const input: CreatePromptInput = {
        ...item.input,
        name: payload.name && parsedList.length === 1 ? payload.name : item.input.name,
        category: payload.category ?? item.input.category,
        scope: payload.scope ? normaliseScope(payload.scope) : item.input.scope,
      };
      created.push(await this.create(input, activeProjectId));
    }
    return created;
  }

  private static promptsEquivalent(a: PromptMetadata, b: PromptMetadata): boolean {
    if (
      a.id !== b.id
      || a.name !== b.name
      || a.description !== b.description
      || a.category !== b.category
      || a.favourite !== b.favourite
      || a.currentRevision !== b.currentRevision
      || a.targetProvider !== b.targetProvider
      || a.targetRole !== b.targetRole
      || a.outputContract !== b.outputContract
      || a.notes !== b.notes
      || a.provenance !== b.provenance
      || JSON.stringify(a.scope) !== JSON.stringify(b.scope)
      || JSON.stringify(a.tags) !== JSON.stringify(b.tags)
      || JSON.stringify(a.acceptanceCriteria) !== JSON.stringify(b.acceptanceCriteria)
      || JSON.stringify(a.linkedComponents) !== JSON.stringify(b.linkedComponents)
      || JSON.stringify(a.linkedSources) !== JSON.stringify(b.linkedSources)
      || !variablesEqual(a.variables, b.variables)
      || a.revisions.length !== b.revisions.length
    ) {
      return false;
    }
    for (let i = 0; i < a.revisions.length; i++) {
      const ra = a.revisions[i];
      const rb = b.revisions[i];
      if (
        ra.revision !== rb.revision
        || ra.state !== rb.state
        || ra.sha256 !== rb.sha256
        || ra.approvedAt !== rb.approvedAt
        || ra.note !== rb.note
        || ra.baseRevision !== rb.baseRevision
        || !variablesEqual(ra.variables, rb.variables)
      ) {
        return false;
      }
    }
    return true;
  }

  private assertNoSymlinkAlongRel(relPath: string): void {
    let cur = this.root;
    for (const seg of relPath.split('/')) {
      const next = join(cur, seg);
      let st;
      try { st = lstatSync(next); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw new PathRefused(`Cannot inspect restore destination ${relPath}: ${(err as Error).message}`);
      }
      if (st.isSymbolicLink()) {
        throw new PathRefused(`Refusing to restore through symbolic link: ${relPath}`);
      }
      cur = next;
    }
  }

  private isLibraryEmpty(): boolean {
    if (existsSync(this.promptsDir)) {
      const entries = readdirSync(this.promptsDir).filter((n) => !n.startsWith('.ws-'));
      if (entries.length > 0) return false;
    }
    const compDir = join(this.root, 'components');
    if (existsSync(compDir)) {
      const entries = readdirSync(compDir).filter((n) => !n.startsWith('.ws-'));
      if (entries.length > 0) return false;
    }
    return true;
  }

  /**
   * Creates a verified, portable backup of the entire library folder (all global and project-scoped
   * prompts, all revisions and hashes, plus ONLY files inside the defined components/ structure).
   * Arbitrary files outside the defined library storage structure are excluded.
   * Refuses if any approved revision has been tampered with on disk.
   */
  createBackup(): LibraryBackup {
    this.reindex();
    const libMetaRaw = JSON.parse(readFileSync(this.libraryMetaPath, 'utf8'));
    const { meta: libraryMeta } = migrateLibraryMeta(libMetaRaw);

    const prompts: LibraryBackupPrompt[] = [];
    let globalPrompts = 0;
    let projectScopedPrompts = 0;
    const projectIdSet = new Set<string>();

    for (const entry of [...this.index.values()].sort((a, b) => a.meta.id.localeCompare(b.meta.id))) {
      const revisions: { revision: number; sha256: string; body: string }[] = [];
      for (const rev of entry.meta.revisions) {
        const read = this.readRevisionFromDisk(entry.meta.id, rev);
        if (read.integrity !== 'ok') {
          throw new RevisionTamperedError(read.detail ?? `Prompt ${entry.meta.id} r${rev.revision} failed integrity check`);
        }
        revisions.push({ revision: rev.revision, sha256: rev.sha256, body: read.body });
      }
      if (entry.meta.scope.kind === 'global') {
        globalPrompts++;
      } else {
        projectScopedPrompts++;
        projectIdSet.add(entry.meta.scope.projectId);
      }
      prompts.push({ metadata: entry.meta, revisions });
    }

    // Preserve ONLY files strictly inside the defined library storage structure (components/*),
    // skipping symlinks and arbitrary extra files outside that structure.
    const extraFiles: LibraryBackupExtraFile[] = [];
    const compRoot = join(this.root, 'components');
    const walkExtra = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir).sort()) {
        const abs = join(dir, name);
        let st;
        try { st = lstatSync(abs); } catch { continue; }
        if (st.isSymbolicLink() || name.startsWith('.ws-')) continue;
        const rel = toRel(this.root, abs);
        if (st.isDirectory()) {
          walkExtra(abs);
        } else if (st.isFile()) {
          if (!isAllowedLibraryExtraPath(rel)) continue;
          if (st.size > 5_000_000) throw new PromptValidationError(`Library file ${rel} exceeds 5 MB backup limit`);
          const buf = readFileSync(abs);
          extraFiles.push({
            relPath: rel,
            sha256: sha256Buffer(buf),
            contentBase64: buf.toString('base64'),
          });
        }
      }
    };
    if (existsSync(compRoot) && !lstatSync(compRoot).isSymbolicLink()) {
      walkExtra(compRoot);
    }

    const createdAt = new Date().toISOString();
    const scopeSummary: LibraryBackupScopeSummary = {
      fullLibrary: true,
      warning: FULL_BACKUP_PRIVACY_WARNING,
      totalPrompts: prompts.length,
      globalPrompts,
      projectScopedPrompts,
      projectIds: [...projectIdSet].sort(),
    };
    const payload = {
      formatVersion: LIBRARY_FORMAT_VERSION,
      kind: 'website-studio-library-backup' as const,
      createdAt,
      scopeSummary,
      libraryMeta,
      prompts,
      extraFiles,
    };
    const backupHash = sha256Text(JSON.stringify(payload));
    this.appendLog({ action: 'library-backup', count: prompts.length, backupHash });
    return { ...payload, backupHash };
  }

  /**
   * Restores a verified backup into this library folder.
   * - Defaults to `mode: 'empty-only'`, refusing non-empty destination libraries so existing data
   *   and approved revisions can never be overwritten silently.
   * - In `mode: 'merge'`, identical entries are recognised without rewriting them; differing
   *   entries are NEVER overwritten (existing approved revisions are always preserved) — either
   *   the entire restore fails (`onConflict: 'fail'`, default) or conflicting entries are skipped
   *   leaving existing files untouched (`onConflict: 'keep-existing'`).
   * - Rejects arbitrary extra files outside the defined library storage structure, duplicate
   *   case-insensitive paths/IDs, malformed payloads, and symlink escapes BEFORE writing.
   * - Writes all new entries into a staging folder first and rolls back on any failure so an
   *   interrupted restore cannot leave a partially restored library.
   */
  async restoreBackup(raw: unknown, opts: RestoreOptions = {}): Promise<RestoreResult> {
    const mode: RestoreMode = opts.mode ?? 'empty-only';
    const onConflict: RestoreConflictPolicy = opts.onConflict ?? 'fail';
    if (mode !== 'empty-only' && mode !== 'merge') {
      throw new PromptValidationError(`Unsupported restore mode: ${String(mode)}`);
    }
    if (onConflict !== 'fail' && onConflict !== 'keep-existing') {
      throw new PromptValidationError(`Unsupported conflict policy: ${String(onConflict)}`);
    }

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new PromptValidationError('Backup payload must be a JSON object');
    }
    const obj = raw as Record<string, unknown>;
    if (obj.kind !== 'website-studio-library-backup') {
      throw new PromptValidationError('Not a valid Website Studio library backup (wrong kind)');
    }
    const ver = obj.formatVersion;
    if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 1) {
      throw new FormatVersionError(`Invalid backup formatVersion: ${String(ver)}`);
    }
    if (ver > LIBRARY_FORMAT_VERSION) {
      throw new FormatVersionError(`Backup uses formatVersion ${ver}, which is newer than this Studio supports (${LIBRARY_FORMAT_VERSION})`);
    }
    if (!Array.isArray(obj.prompts)) throw new PromptValidationError('Backup prompts list is missing');
    if (obj.extraFiles !== undefined && !Array.isArray(obj.extraFiles)) throw new PromptValidationError('Backup extraFiles must be a list');

    const { meta: libMeta } = migrateLibraryMeta(obj.libraryMeta ?? { formatVersion: ver, kind: 'website-studio-library' });

    // 1. Validate every prompt, revision hash, case-insensitive ID uniqueness, and symlink safety.
    const validatedPrompts: { meta: PromptMetadata; revisions: { revision: number; sha256: string; body: string }[] }[] = [];
    const seenIdsLower = new Set<string>();

    for (const item of obj.prompts) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new PromptValidationError('Invalid prompt entry in backup');
      const rec = item as Record<string, unknown>;
      const { meta } = migratePromptMeta(rec.metadata);
      const idKey = meta.id.toLowerCase();
      if (seenIdsLower.has(idKey)) throw new PromptValidationError(`Duplicate prompt ID in backup (case-insensitive): ${meta.id}`);
      seenIdsLower.add(idKey);
      if (!Array.isArray(rec.revisions)) throw new PromptValidationError(`Backup prompt ${meta.id} is missing revisions`);

      const revMap = new Map<number, { revision: number; sha256: string; body: string }>();
      for (const r of rec.revisions) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) throw new PromptValidationError(`Invalid revision in backup prompt ${meta.id}`);
        const rr = r as Record<string, unknown>;
        const num = Number(rr.revision);
        if (!Number.isInteger(num) || num < 1) throw new PromptValidationError(`Invalid revision number in backup prompt ${meta.id}`);
        if (revMap.has(num)) throw new PromptValidationError(`Duplicate revision ${num} in backup prompt ${meta.id}`);
        const body = validateBody(rr.body);
        const actual = sha256Text(body);
        const expected = typeof rr.sha256 === 'string' ? rr.sha256 : '';
        if (actual !== expected) {
          throw new RevisionTamperedError(`Backup integrity check failed for prompt ${meta.id} r${num}`);
        }
        revMap.set(num, { revision: num, sha256: actual, body });
      }
      if (revMap.size !== meta.revisions.length) {
        throw new RevisionTamperedError(`Backup prompt ${meta.id} revision count does not match metadata`);
      }
      for (const metaRev of meta.revisions) {
        const match = revMap.get(metaRev.revision);
        if (!match || match.sha256 !== metaRev.sha256) {
          throw new RevisionTamperedError(`Backup revision ${metaRev.revision} for prompt ${meta.id} is missing or hash-mismatched`);
        }
      }
      this.assertNoSymlinkAlongRel(`prompts/${meta.id}/prompt.json`);
      validatedPrompts.push({ meta, revisions: [...revMap.values()].sort((a, b) => a.revision - b.revision) });
    }

    // 2. Validate every extra file strictly against the defined library structure allowlist.
    const validatedExtras: { relPath: string; buf: Buffer; sha256: string }[] = [];
    const seenExtraLower = new Set<string>();
    for (const ef of (obj.extraFiles as unknown[] | undefined) ?? []) {
      if (!ef || typeof ef !== 'object' || Array.isArray(ef)) throw new PromptValidationError('Invalid extra file entry in backup');
      const e = ef as Record<string, unknown>;
      if (typeof e.relPath !== 'string' || typeof e.contentBase64 !== 'string' || typeof e.sha256 !== 'string') {
        throw new PromptValidationError('Malformed extra file entry in backup');
      }
      const rawRel = e.relPath;
      if (!rawRel || rawRel.length > 300 || rawRel.includes('\0') || rawRel.includes(':') || rawRel.startsWith('/') || rawRel.startsWith('\\') || /^[a-zA-Z]:/.test(rawRel)) {
        throw new PathRefused(`Unsafe path in backup: ${rawRel}`);
      }
      const relClean = rawRel.replace(/\\/g, '/');
      if (!isAllowedLibraryExtraPath(relClean)) {
        throw new PathRefused(`Backup extra file is outside the defined library storage structure: ${relClean}`);
      }
      const relKey = relClean.toLowerCase();
      if (seenExtraLower.has(relKey)) {
        throw new PromptValidationError(`Duplicate file path in backup (case-insensitive): ${relClean}`);
      }
      seenExtraLower.add(relKey);
      this.assertNoSymlinkAlongRel(relClean);
      const buf = Buffer.from(e.contentBase64, 'base64');
      if (buf.length > 5_000_000) throw new PromptValidationError(`Backup extra file ${relClean} exceeds 5 MB limit`);
      if (sha256Buffer(buf) !== e.sha256) {
        throw new RevisionTamperedError(`Backup extra file ${relClean} failed integrity check`);
      }
      validatedExtras.push({ relPath: relClean, buf, sha256: e.sha256 });
    }

    // 3. Verify top-level backupHash (required on current formatVersion; verified when present on older versions).
    if (ver === LIBRARY_FORMAT_VERSION) {
      if (typeof obj.backupHash !== 'string' || !SHA256_RE.test(obj.backupHash)) {
        throw new PromptValidationError('Backup is missing a valid backupHash');
      }
      const payloadForHash = {
        formatVersion: obj.formatVersion,
        kind: obj.kind,
        createdAt: obj.createdAt,
        scopeSummary: obj.scopeSummary,
        libraryMeta: obj.libraryMeta,
        prompts: obj.prompts,
        extraFiles: obj.extraFiles ?? [],
      };
      if (sha256Text(JSON.stringify(payloadForHash)) !== obj.backupHash) {
        throw new RevisionTamperedError('Backup integrity check failed: backupHash does not match contents');
      }
    } else if (typeof obj.backupHash === 'string' && obj.backupHash.length > 0) {
      const payloadForHash = {
        formatVersion: obj.formatVersion,
        kind: obj.kind,
        createdAt: obj.createdAt,
        ...(obj.scopeSummary !== undefined ? { scopeSummary: obj.scopeSummary } : {}),
        libraryMeta: obj.libraryMeta,
        prompts: obj.prompts,
        extraFiles: obj.extraFiles ?? [],
      };
      if (sha256Text(JSON.stringify(payloadForHash)) !== obj.backupHash) {
        throw new RevisionTamperedError('Backup integrity check failed: backupHash does not match contents');
      }
    }

    // 4. Plan collision resolution and perform staged atomic commit inside the library lock.
    let restoredPrompts = 0;
    let restoredRevisions = 0;
    let restoredExtraFiles = 0;
    let skippedIdenticalPrompts = 0;
    let skippedIdenticalExtraFiles = 0;
    let skippedConflictPrompts = 0;
    let skippedConflictExtraFiles = 0;

    await withFileLock(this.libraryMetaPath, async () => {
      this.assertNoSymlinkAlongRel('prompts');
      this.assertNoSymlinkAlongRel('components');

      if (mode === 'empty-only' && !this.isLibraryEmpty()) {
        throw new RestoreConflictError(
          'Destination library folder is not empty. Restore into a new empty library folder, or choose merge mode with an explicit conflict policy.',
        );
      }

      // Map existing prompt folders case-insensitively to prevent cross-platform collisions.
      const existingPromptDirByLower = new Map<string, string>();
      if (existsSync(this.promptsDir)) {
        for (const name of readdirSync(this.promptsDir)) {
          if (name.startsWith('.ws-')) continue;
          existingPromptDirByLower.set(name.toLowerCase(), name);
        }
      }

      const promptsToWrite: typeof validatedPrompts = [];
      const conflicts: string[] = [];

      for (const bp of validatedPrompts) {
        const existingDirName = existingPromptDirByLower.get(bp.meta.id.toLowerCase());
        if (!existingDirName) {
          promptsToWrite.push(bp);
          continue;
        }
        // Existing prompt with same ID (or case-insensitive collision): NEVER overwrite.
        if (existingDirName !== bp.meta.id) {
          if (onConflict === 'fail') {
            conflicts.push(`Prompt ID "${bp.meta.id}" collides case-insensitively with existing "${existingDirName}"`);
          } else {
            skippedConflictPrompts++;
          }
          continue;
        }
        const existingEntry = this.loadEntryFromDisk(existingDirName);
        this.assertApprovedRevisionsIntact(existingEntry.meta);
        if (PromptLibrary.promptsEquivalent(existingEntry.meta, bp.meta)) {
          // Verify all revisions on disk also match the backup hashes before treating as identical.
          let allRevsMatch = true;
          for (const rev of existingEntry.meta.revisions) {
            const read = this.readRevisionFromDisk(existingEntry.meta.id, rev);
            if (read.integrity !== 'ok') { allRevsMatch = false; break; }
          }
          if (allRevsMatch) {
            skippedIdenticalPrompts++;
            continue;
          }
        }
        if (onConflict === 'fail') {
          const hasApproved = existingEntry.meta.revisions.some((r) => r.state === 'approved');
          conflicts.push(
            hasApproved
              ? `Prompt "${existingEntry.meta.name}" (${bp.meta.id}) already exists with approved revision(s) and cannot be overwritten`
              : `Prompt "${existingEntry.meta.name}" (${bp.meta.id}) already exists with different content or metadata`,
          );
        } else {
          skippedConflictPrompts++;
        }
      }

      // Check every extra file against existing files (including case-insensitive collisions).
      const existingExtraByLower = new Map<string, string>();
      const compDir = join(this.root, 'components');
      const scanExistingExtra = (dir: string) => {
        if (!existsSync(dir)) return;
        for (const name of readdirSync(dir)) {
          if (name.startsWith('.ws-')) continue;
          const abs = join(dir, name);
          let st;
          try { st = lstatSync(abs); } catch { continue; }
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) scanExistingExtra(abs);
          else if (st.isFile()) {
            const rel = toRel(this.root, abs);
            existingExtraByLower.set(rel.toLowerCase(), rel);
          }
        }
      };
      if (existsSync(compDir) && !lstatSync(compDir).isSymbolicLink()) {
        scanExistingExtra(compDir);
      }

      const extrasToWrite: typeof validatedExtras = [];
      for (const ef of validatedExtras) {
        const existingRel = existingExtraByLower.get(ef.relPath.toLowerCase());
        if (!existingRel) {
          extrasToWrite.push(ef);
          continue;
        }
        if (existingRel === ef.relPath) {
          const existingAbs = resolveInside(this.root, existingRel);
          if (sha256Buffer(readFileSync(existingAbs)) === ef.sha256) {
            skippedIdenticalExtraFiles++;
            continue;
          }
        }
        if (onConflict === 'fail') {
          conflicts.push(`Library file "${ef.relPath}" already exists with different content`);
        } else {
          skippedConflictExtraFiles++;
        }
      }

      if (conflicts.length > 0) {
        throw new RestoreConflictError(
          `Restore refused to protect existing library items (${conflicts.length} conflict(s)): ${conflicts.slice(0, 3).join('; ')}`,
        );
      }

      if (promptsToWrite.length === 0 && extrasToWrite.length === 0) {
        return;
      }

      // 5. Stage ALL writes inside a temporary staging directory before moving anything into place.
      const stageDir = join(this.root, `.ws-restore-stage-${randomBytes(8).toString('hex')}`);
      const movedTargets: string[] = [];
      const createdDirs: string[] = [];
      try {
        mkdirSync(stageDir, { recursive: true });

        for (const { meta, revisions } of promptsToWrite) {
          const stagedPromptDir = join(stageDir, 'prompts', meta.id);
          const stagedRevDir = join(stagedPromptDir, 'revisions');
          mkdirSync(stagedRevDir, { recursive: true });
          for (const r of revisions) {
            await writeExclusiveFile(join(stagedRevDir, `${r.revision}.md`), r.body);
          }
          await writeExclusiveFile(join(stagedPromptDir, 'prompt.json'), JSON.stringify(meta, null, 2) + '\n');
        }

        for (const ef of extrasToWrite) {
          const stagedFile = join(stageDir, 'extra', ...ef.relPath.split('/'));
          mkdirSync(dirname(stagedFile), { recursive: true });
          const fh = await fsp.open(stagedFile, 'wx');
          try {
            await fh.writeFile(ef.buf);
            await fh.sync();
          } finally {
            await fh.close();
          }
        }

        const updatedLibMeta: LibraryMeta = {
          ...libMeta,
          formatVersion: LIBRARY_FORMAT_VERSION,
          updatedAt: new Date().toISOString(),
        };
        const stagedLibMeta = join(stageDir, 'library.json');
        await writeExclusiveFile(stagedLibMeta, JSON.stringify(updatedLibMeta, null, 2) + '\n');

        await opts.hooks?.beforeCommit?.();

        // 6. Commit staged prompts and extra files atomically into live library.
        mkdirSync(this.promptsDir, { recursive: true });
        for (let i = 0; i < promptsToWrite.length; i++) {
          const { meta, revisions } = promptsToWrite[i];
          const srcDir = join(stageDir, 'prompts', meta.id);
          const dstDir = join(this.promptsDir, meta.id);
          if (existsSync(dstDir)) {
            throw new RestoreConflictError(`Destination prompt ${meta.id} appeared during restore`);
          }
          await fsp.rename(srcDir, dstDir);
          movedTargets.push(dstDir);
          restoredPrompts++;
          restoredRevisions += revisions.length;
          await opts.hooks?.afterPromptMove?.(i, meta.id);
        }

        for (const ef of extrasToWrite) {
          this.assertNoSymlinkAlongRel(ef.relPath);
          const parentRel = dirname(ef.relPath);
          if (parentRel && parentRel !== '.') {
            let cur = this.root;
            for (const seg of parentRel.split('/')) {
              const next = join(cur, seg);
              if (!existsSync(next)) {
                mkdirSync(next);
                createdDirs.push(next);
              } else if (lstatSync(next).isSymbolicLink()) {
                throw new PathRefused(`Refusing to restore through symbolic link: ${ef.relPath}`);
              }
              cur = next;
            }
          }
          const targetAbs = resolveInside(this.root, ef.relPath, { forWrite: true });
          if (existsSync(targetAbs)) {
            throw new RestoreConflictError(`Destination file ${ef.relPath} appeared during restore`);
          }
          const stagedFile = join(stageDir, 'extra', ...ef.relPath.split('/'));
          await fsp.rename(stagedFile, targetAbs);
          movedTargets.push(targetAbs);
          restoredExtraFiles++;
        }

        await fsp.rename(stagedLibMeta, this.libraryMetaPath);
      } catch (err) {
        // Roll back every file/folder already moved into the live library so no partial restore remains.
        for (let i = movedTargets.length - 1; i >= 0; i--) {
          try { rmSync(movedTargets[i], { recursive: true, force: true }); } catch { /* ignore */ }
        }
        for (let i = createdDirs.length - 1; i >= 0; i--) {
          try {
            if (existsSync(createdDirs[i]) && readdirSync(createdDirs[i]).length === 0) {
              rmSync(createdDirs[i], { recursive: true, force: true });
            }
          } catch { /* ignore */ }
        }
        throw err;
      } finally {
        rmSync(stageDir, { recursive: true, force: true });
      }
    });

    const backupHash = typeof obj.backupHash === 'string' && obj.backupHash.length > 0
      ? obj.backupHash
      : sha256Text(JSON.stringify(raw));
    this.appendLog({
      action: 'library-restored',
      count: restoredPrompts,
      backupHash,
    });
    this.reindex();
    return {
      mode,
      restoredPrompts,
      restoredRevisions,
      restoredExtraFiles,
      skippedIdenticalPrompts,
      skippedIdenticalExtraFiles,
      skippedConflictPrompts,
      skippedConflictExtraFiles,
      backupHash,
    };
  }
}

export { FileLockedError };
