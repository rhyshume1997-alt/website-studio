// Prompt variables, project/selection context extraction and reproducible context manifests
// (Phase 2, slice P2-2).
//
// Rules (docs/PHASE2-PLAN.md §5, §12 A2; docs/MASTER-PROMPT.md §18):
//  - Syntax: {{UPPER_SNAKE_CASE}} only. {{!NAME}} outputs literal {{NAME}}.
//  - Everything else stays literal: { }, ${...}, {{lowercase}}, {{ spaced }}, {{constructor}}.
//  - Single-pass substitution only: no eval, no template engine, no recursive expansion.
//  - Every value (manual or auto-populated) is checked against secret patterns; matches are refused
//    without repeating the secret value.
//  - Whole project files are never included automatically: source code and approved requirements
//    are bounded excerpts that require explicit review before copying.
//  - Context manifests and logs record only IDs, revisions, source names, line ranges and hashes —
//    never prompt bodies or filled variable values.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import postcss from 'postcss';
import type { AtRule, Declaration, Rule } from 'postcss';
import { canonicalRoot } from './paths.ts';
import { ProjectFiles } from './project.ts';
import { inspect } from './styles.ts';
import { scanTextForSecrets } from './safety-scan.ts';
import {
  defaultSourceForVariable,
  detectVariableNames,
  sha256Text,
  PromptScopeError,
  PromptValidationError,
  type PromptRecord,
  type PromptVariableSpec,
  type VariableSource,
} from './prompt-library.ts';

export class SecretValueRefusedError extends Error {
  readonly code = 'secret_refused';
  readonly variable: string;
  readonly detail: string;
  constructor(variable: string, detail: string) {
    super(`Variable ${variable} looks like a secret (${detail}) and was refused. Remove secrets before filling a prompt.`);
    this.variable = variable;
    this.detail = detail;
  }
}

export class ReviewRequiredError extends Error {
  readonly code = 'review_required';
}

export interface ProjectContextMeta {
  businessType?: string;
  websiteUrl?: string;
  repository?: string;
  approvedRequirementsFile?: string;
}

export interface ContextExcerpt {
  id: string;
  variable: string;
  source: VariableSource;
  file: string;
  lineRange: string;
  totalLines: number;
  truncated: boolean;
  charCount: number;
  sha256: string;
  preview: string;
}

export interface ExtractedContext {
  projectId: string | null;
  projectName: string | null;
  values: Partial<Record<VariableSource, string>>;
  excerpts: Partial<Record<VariableSource, Omit<ContextExcerpt, 'id' | 'variable'>>>;
  warnings: string[];
}

export interface FilledField {
  name: string;
  required: boolean;
  description: string;
  source: VariableSource | 'default' | 'empty';
  defaultSource: VariableSource;
  value: string;
  isExcerpt: boolean;
  excerpt: ContextExcerpt | null;
}

export interface ContextManifestEntry {
  name: string;
  source: string;
  valueHash: string | null;
  charCount: number;
  isExcerpt: boolean;
  file?: string;
  lineRange?: string;
}

export interface ContextManifest {
  manifestId: string;
  time: string;
  promptId: string;
  promptRevision: number;
  promptRevisionHash: string;
  projectId: string | null;
  variables: ContextManifestEntry[];
  reviewedOutgoing: boolean;
  reviewedExcerptHashes: string[];
  outgoingHash: string;
  manifestHash: string;
}

export interface FillPromptResult {
  promptId: string;
  revision: number;
  revisionHash: string;
  projectId: string | null;
  rendered: string;
  outgoingHash: string;
  fields: FilledField[];
  excerpts: ContextExcerpt[];
  missingRequired: string[];
  canCopy: boolean;
  warnings: string[];
  manifestPreview: Omit<ContextManifest, 'manifestId' | 'time' | 'reviewedOutgoing' | 'reviewedExcerptHashes' | 'manifestHash'>;
}

const TOKEN_RE = /\{\{(!?)([A-Z][A-Z0-9_]*)\}\}/g;
const COLOUR_PROP_RE = /(color|colour|bg|background|surface|ink|brand|accent|border|text)/i;
const COLOUR_VAL_RE = /^(#[0-9a-f]{3,8}\b|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color-mix)\s*\()/i;
const FONT_PROP_RE = /(font|size|leading|line-height|tracking|letter-spacing|weight|type)/i;
const MAX_SOURCE_EXCERPT_LINES = 15;
const MAX_SOURCE_EXCERPT_CHARS = 2000;
const MAX_REQ_EXCERPT_LINES = 40;
const MAX_REQ_EXCERPT_CHARS = 2500;
const MAX_MANUAL_VALUE_CHARS = 20_000;

/**
 * Single-pass substitution for {{UPPER_SNAKE_CASE}} placeholders and {{!NAME}} escapes.
 * - Uses a Map so prototype keys (constructor, toString, __proto__) can never resolve.
 * - Substituted values are never re-parsed (no second-order expansion, no eval, no template engine).
 * - Anything outside {{UPPER_SNAKE_CASE}} / {{!UPPER_SNAKE_CASE}} stays completely literal.
 */
export function substitutePromptVariables(
  body: string,
  values: ReadonlyMap<string, string>,
): string {
  TOKEN_RE.lastIndex = 0;
  return body.replace(TOKEN_RE, (full, bang: string, name: string) => {
    if (bang === '!') return `{{${name}}}`;
    if (!values.has(name)) return full;
    const val = values.get(name)!;
    return val.length > 0 ? val : full;
  });
}

function lineOfOffset(text: string, offset: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

function extractCssDesignTokens(files: ProjectFiles): { brandColours: string; fontSystem: string } {
  const colours: string[] = [];
  const fonts: string[] = [];
  const seenColours = new Set<string>();
  const seenFonts = new Set<string>();

  for (const rel of files.globalCss()) {
    let content: string;
    try { content = files.read(rel).content; } catch { continue; }
    let root;
    try { root = postcss.parse(content, { from: rel }); } catch { continue; }

    root.walkAtRules('font-face', (atRule: AtRule) => {
      let family = '';
      let weight = '';
      let style = '';
      atRule.walkDecls((d: Declaration) => {
        if (d.prop === 'font-family') family = d.value.trim();
        else if (d.prop === 'font-weight') weight = d.value.trim();
        else if (d.prop === 'font-style') style = d.value.trim();
      });
      if (family) {
        const line = atRule.source?.start?.offset !== undefined ? lineOfOffset(content, atRule.source.start.offset) : 1;
        const details = [weight ? `weight ${weight}` : '', style ? `style ${style}` : ''].filter(Boolean).join(', ');
        const entry = `- @font-face ${family}${details ? ` (${details})` : ''} · ${rel}:${line}`;
        if (!seenFonts.has(entry)) { seenFonts.add(entry); fonts.push(entry); }
      }
    });

    root.walkRules((rule: Rule) => {
      if (!rule.selector.split(',').some((s) => s.trim() === ':root')) return;
      rule.walkDecls((d: Declaration) => {
        if (!d.prop.startsWith('--')) return;
        const val = d.value.trim();
        const line = d.source?.start?.offset !== undefined ? lineOfOffset(content, d.source.start.offset) : 1;
        if (COLOUR_PROP_RE.test(d.prop) || COLOUR_VAL_RE.test(val)) {
          const entry = `- ${d.prop}: ${val} (${rel}:${line})`;
          if (!seenColours.has(entry)) { seenColours.add(entry); colours.push(entry); }
        } else if (FONT_PROP_RE.test(d.prop)) {
          const entry = `- ${d.prop}: ${val} (${rel}:${line})`;
          if (!seenFonts.has(entry)) { seenFonts.add(entry); fonts.push(entry); }
        }
      });
    });
  }

  return {
    brandColours: colours.join('\n'),
    fontSystem: fonts.join('\n'),
  };
}

function buildBoundedExcerpt(
  content: string,
  file: string,
  source: VariableSource,
  startLine: number,
  maxLines: number,
  maxChars: number,
): { text: string; excerpt: Omit<ContextExcerpt, 'id' | 'variable'> } {
  const allLines = content.split(/\r?\n/);
  const totalLines = allLines.length;
  const from = Math.max(1, Math.min(startLine, totalLines));
  const slice = allLines.slice(from - 1, Math.min(totalLines, from - 1 + maxLines));
  let endLine = from + slice.length - 1;
  let numbered = slice.map((l, i) => `${String(from + i).padStart(4)} | ${l}`).join('\n');
  let truncated = from > 1 || endLine < totalLines;
  if (numbered.length > maxChars) {
    numbered = numbered.slice(0, maxChars);
    truncated = true;
    endLine = from + numbered.split('\n').length - 1;
  }
  const lineRange = `${from}-${endLine}`;
  const header = `[Excerpt from ${file}, lines ${lineRange} of ${totalLines}${truncated ? ' — bounded excerpt, not whole file' : ''}]`;
  const text = `${header}\n${numbered}`;
  return {
    text,
    excerpt: {
      source,
      file,
      lineRange,
      totalLines,
      truncated,
      charCount: text.length,
      sha256: sha256Text(text),
      preview: text,
    },
  };
}

export interface SelectionContextInput {
  projectId?: string | null;
  id?: string | null;
  route?: string | null;
  viewport?: { width?: number; height?: number } | null;
  screenshotReference?: string | null;
  domSummary?: { tag?: string; text?: string; count?: number } | null;
}

export function extractProjectContext(opts: {
  project: { id: string; name: string; astroVersion: string; root: string; context?: ProjectContextMeta } | null;
  previewOrigin?: string | null;
  recentVerifications?: { time: string; ok: boolean; detail: string }[];
  selection?: SelectionContextInput | null;
}): ExtractedContext {
  const values: Partial<Record<VariableSource, string>> = {};
  const excerpts: Partial<Record<VariableSource, Omit<ContextExcerpt, 'id' | 'variable'>>> = {};
  const warnings: string[] = [];

  if (!opts.project) {
    if (opts.selection?.projectId) {
      throw new PromptScopeError('Selection context belongs to a project, but no project is active.');
    }
    return { projectId: null, projectName: null, values, excerpts, warnings };
  }

  const p = opts.project;
  if (opts.selection?.projectId && opts.selection.projectId !== p.id) {
    throw new PromptScopeError('Selection context belongs to another project and was refused.');
  }
  const files = new ProjectFiles(canonicalRoot(p.root));

  values['project.name'] = p.name;
  values['project.framework'] = `Astro ${p.astroVersion}`;
  if (p.context?.businessType) values['project.businessType'] = p.context.businessType;
  if (p.context?.websiteUrl || opts.previewOrigin) {
    values['project.websiteUrl'] = p.context?.websiteUrl || opts.previewOrigin || '';
  }
  if (p.context?.repository) values['project.repository'] = p.context.repository;

  const { brandColours, fontSystem } = extractCssDesignTokens(files);
  if (brandColours) values['project.brandColours'] = brandColours;
  if (fontSystem) values['project.fontSystem'] = fontSystem;

  // Approved requirements: ONLY from an explicitly configured project-relative file, bounded as an excerpt.
  if (p.context?.approvedRequirementsFile) {
    try {
      const reqFile = files.read(p.context.approvedRequirementsFile);
      const bounded = buildBoundedExcerpt(
        reqFile.content,
        reqFile.rel,
        'project.approvedRequirements',
        1,
        MAX_REQ_EXCERPT_LINES,
        MAX_REQ_EXCERPT_CHARS,
      );
      const secretHits = scanTextForSecrets(bounded.text);
      if (secretHits.length > 0) {
        warnings.push(`Approved requirements file ${reqFile.rel} was skipped because it matched a secret pattern (${secretHits[0].detail}).`);
      } else {
        values['project.approvedRequirements'] = bounded.text;
        excerpts['project.approvedRequirements'] = bounded.excerpt;
      }
    } catch {
      warnings.push(`Approved requirements file "${p.context.approvedRequirementsFile}" could not be read inside the project root.`);
    }
  }

  if (opts.recentVerifications && opts.recentVerifications.length > 0) {
    const summary = opts.recentVerifications
      .slice(-5)
      .map((v) => `- ${v.time.slice(0, 19)}Z: ${v.ok ? 'PASS' : 'MISMATCH'}`)
      .join('\n');
    values['project.testResults'] = summary;
  }

  // Selected element context (re-derived from project files on disk; never trusts browser claims blindly).
  const sel = opts.selection;
  if (sel) {
    if (sel.viewport && Number(sel.viewport.width) > 0) {
      const w = Math.min(4000, Math.max(200, Math.round(Number(sel.viewport.width))));
      const h = Math.min(4000, Math.max(200, Math.round(Number(sel.viewport.height) || 900)));
      const band = w <= 480 ? 'mobile' : w <= 1024 ? 'tablet' : 'desktop';
      values['selection.viewport'] = `${w}×${h}px (${band})`;
    }
    if (typeof sel.screenshotReference === 'string' && sel.screenshotReference.trim()) {
      const ref = sel.screenshotReference.trim();
      if (!ref.includes('..') && !ref.includes('\0') && !/^https?:\/\//i.test(ref) && ref.length <= 300) {
        values['selection.screenshotReference'] = ref;
      }
    }
    const route = typeof sel.route === 'string' && sel.route.startsWith('/') ? sel.route : '/';
    if (typeof sel.id === 'string' && sel.id.trim()) {
      try {
        const insp = inspect(files, sel.id.trim());
        const cls = insp.classes.length ? ` class="${insp.classes.join(' ')}"` : '';
        values['selection.element'] = `<${insp.tag}${cls}> at ${insp.file}:${insp.line} (${insp.label}, route ${route})`;
        const srcFile = files.read(insp.file);
        const startLine = Math.max(1, insp.line - 3);
        const bounded = buildBoundedExcerpt(
          srcFile.content,
          srcFile.rel,
          'selection.sourceCode',
          startLine,
          Math.min(8, MAX_SOURCE_EXCERPT_LINES),
          MAX_SOURCE_EXCERPT_CHARS,
        );
        const secretHits = scanTextForSecrets(bounded.text);
        if (secretHits.length > 0) {
          warnings.push(`Source excerpt from ${srcFile.rel} was skipped because it matched a secret pattern (${secretHits[0].detail}).`);
        } else {
          values['selection.sourceCode'] = bounded.text;
          excerpts['selection.sourceCode'] = bounded.excerpt;
        }
      } catch {
        warnings.push('Selected element could not be confirmed in the active project files.');
      }
    } else if (sel.domSummary?.tag) {
      const tag = String(sel.domSummary.tag).slice(0, 40);
      const text = String(sel.domSummary.text ?? '').slice(0, 160);
      values['selection.element'] = `<${tag}> "${text}" (route ${route}, unmapped in source)`;
    }
  }

  return { projectId: p.id, projectName: p.name, values, excerpts, warnings };
}

export function validateProjectContextMeta(raw: unknown, projectRoot: string): ProjectContextMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PromptValidationError('Project context must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const cleanField = (key: string, max: number): string | undefined => {
    const v = obj[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string') throw new PromptValidationError(`${key} must be text`);
    const t = v.trim();
    if (!t) return undefined;
    if (t.length > max) throw new PromptValidationError(`${key} must be at most ${max} characters`);
    const hits = scanTextForSecrets(t);
    if (hits.length > 0) throw new SecretValueRefusedError(key.toUpperCase(), hits[0].detail);
    return t;
  };
  const approvedRequirementsFile = cleanField('approvedRequirementsFile', 300);
  if (approvedRequirementsFile) {
    // Validate the path sits safely inside the approved project root (refuses .., symlinks, absolute paths).
    const files = new ProjectFiles(projectRoot);
    if (!files.exists(approvedRequirementsFile)) {
      throw new PromptValidationError(`Approved requirements file not found inside project: ${approvedRequirementsFile}`);
    }
  }
  return {
    businessType: cleanField('businessType', 200),
    websiteUrl: cleanField('websiteUrl', 300),
    repository: cleanField('repository', 300),
    approvedRequirementsFile,
  };
}

/**
 * Fills a prompt revision using active project/selection context and manual overrides.
 * Checks every resolved value for secrets and flags missing required fields.
 */
export function fillPrompt(opts: {
  prompt: PromptRecord;
  revision: number;
  revisionBody: string;
  revisionHash: string;
  revisionVariables?: PromptVariableSpec[];
  context: ExtractedContext;
  manualValues?: Record<string, string>;
}): FillPromptResult {
  const { prompt, revision, revisionBody, revisionHash, context } = opts;
  const manualValues = opts.manualValues ?? {};

  // Build ordered list of variables: target revision's frozen declared specs first, then any additional {{VARS}} found in the body.
  const revMeta = prompt.revisions.find((r) => r.revision === revision);
  const declaredVars = opts.revisionVariables ?? revMeta?.variables ?? prompt.variables;
  const specMap = new Map<string, PromptVariableSpec>();
  for (const v of declaredVars) specMap.set(v.name, v);
  for (const detected of detectVariableNames(revisionBody)) {
    if (!specMap.has(detected)) {
      specMap.set(detected, {
        name: detected,
        required: false,
        description: '',
        defaultSource: defaultSourceForVariable(detected),
      });
    }
  }

  const resolvedMap = new Map<string, string>();
  const fields: FilledField[] = [];
  const excerpts: ContextExcerpt[] = [];
  const missingRequired: string[] = [];

  for (const spec of specMap.values()) {
    const hasManual = Object.hasOwn(manualValues, spec.name) && typeof manualValues[spec.name] === 'string';
    let value = '';
    let source: FilledField['source'] = 'empty';
    let excerpt: ContextExcerpt | null = null;

    if (hasManual) {
      value = manualValues[spec.name];
      if (value.length > MAX_MANUAL_VALUE_CHARS) {
        throw new PromptValidationError(`Manual value for ${spec.name} exceeds ${MAX_MANUAL_VALUE_CHARS} characters`);
      }
      source = value.length > 0 ? 'manual' : 'empty';
    } else if (spec.defaultSource !== 'manual' && context.values[spec.defaultSource]) {
      value = context.values[spec.defaultSource]!;
      source = spec.defaultSource;
      const rawEx = context.excerpts[spec.defaultSource];
      if (rawEx) {
        excerpt = {
          id: `${spec.name}:${rawEx.sha256.slice(0, 12)}`,
          variable: spec.name,
          ...rawEx,
        };
        excerpts.push(excerpt);
      }
    } else if (spec.defaultValue) {
      value = spec.defaultValue;
      source = 'default';
    }

    if (value.length > 0) {
      const secrets = scanTextForSecrets(value);
      if (secrets.length > 0) {
        throw new SecretValueRefusedError(spec.name, secrets[0].detail);
      }
    }

    if (spec.required && value.trim().length === 0) {
      missingRequired.push(spec.name);
    }

    resolvedMap.set(spec.name, value);
    fields.push({
      name: spec.name,
      required: spec.required,
      description: spec.description,
      source,
      defaultSource: spec.defaultSource,
      value,
      isExcerpt: excerpt !== null,
      excerpt,
    });
  }

  const rendered = substitutePromptVariables(revisionBody, resolvedMap);
  const outgoingHash = sha256Text(rendered);

  const manifestEntries: ContextManifestEntry[] = fields.map((f) => ({
    name: f.name,
    source: f.source,
    valueHash: f.value.length > 0 ? sha256Text(f.value) : null,
    charCount: f.value.length,
    isExcerpt: f.isExcerpt,
    ...(f.excerpt ? { file: f.excerpt.file, lineRange: f.excerpt.lineRange } : {}),
  }));

  return {
    promptId: prompt.id,
    revision,
    revisionHash,
    projectId: context.projectId,
    rendered,
    outgoingHash,
    fields,
    excerpts,
    missingRequired,
    canCopy: missingRequired.length === 0,
    warnings: [...context.warnings],
    manifestPreview: {
      promptId: prompt.id,
      promptRevision: revision,
      promptRevisionHash: revisionHash,
      projectId: context.projectId,
      variables: manifestEntries,
      outgoingHash,
    },
  };
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * Verifies explicit user review of the exact outgoing prompt (via required expectedOutgoingHash)
 * and every included excerpt, re-verifies the server-computed outgoing hash, then appends a
 * metadata-only ContextManifest to library/manifests.jsonl (never storing bodies or values).
 */
export function recordContextManifest(opts: {
  libraryRoot: string;
  fill: FillPromptResult;
  reviewedOutgoing: boolean;
  reviewedExcerptHashes: string[];
  expectedOutgoingHash?: string;
}): ContextManifest {
  const { fill, reviewedOutgoing, reviewedExcerptHashes, expectedOutgoingHash } = opts;

  if (fill.missingRequired.length > 0) {
    throw new PromptValidationError(`Cannot copy: missing required variable(s): ${fill.missingRequired.join(', ')}`);
  }
  if (!reviewedOutgoing) {
    throw new ReviewRequiredError('Review the exact outgoing prompt and tick the confirmation box before copying.');
  }
  if (typeof expectedOutgoingHash !== 'string' || !SHA256_HEX_RE.test(expectedOutgoingHash)) {
    throw new ReviewRequiredError('expectedOutgoingHash (SHA-256 of the reviewed outgoing prompt) is required before copying.');
  }
  const recomputedHash = sha256Text(fill.rendered);
  if (recomputedHash !== fill.outgoingHash || expectedOutgoingHash !== recomputedHash) {
    throw new ReviewRequiredError('The outgoing prompt changed since you reviewed it. Review the updated text before copying.');
  }
  const reviewedSet = new Set(reviewedExcerptHashes);
  for (const ex of fill.excerpts) {
    if (!reviewedSet.has(ex.sha256)) {
      throw new ReviewRequiredError(`Review the excerpt from ${ex.file} (${ex.lineRange}) for {{${ex.variable}}} before copying.`);
    }
  }

  const base = {
    manifestId: randomUUID(),
    time: new Date().toISOString(),
    ...fill.manifestPreview,
    reviewedOutgoing: true,
    reviewedExcerptHashes: fill.excerpts.map((e) => e.sha256),
  };
  const manifestHash = sha256Text(JSON.stringify(base));
  const manifest: ContextManifest = { ...base, manifestHash };

  appendFileSync(join(opts.libraryRoot, 'manifests.jsonl'), JSON.stringify(manifest) + '\n', 'utf8');
  return manifest;
}

/**
 * Lists metadata-only context manifests for a prompt, scoped strictly to `activeProjectId`.
 * When `activeProjectId` is a project ID, only manifests for that project (or projectless global
 * copies where `projectId === null`) are returned. When `activeProjectId` is null, only
 * projectless manifests are returned. Another project's manifests and file paths are never exposed.
 */
export function listContextManifests(
  libraryRoot: string,
  promptId?: string,
  activeProjectId: string | null = null,
  limit = 50,
): ContextManifest[] {
  const file = join(libraryRoot, 'manifests.jsonl');
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const out: ContextManifest[] = [];
  for (const line of lines) {
    try {
      const m = JSON.parse(line) as ContextManifest;
      if (promptId && m.promptId !== promptId) continue;
      if (m.projectId !== null && m.projectId !== activeProjectId) continue;
      out.push(m);
    } catch { /* ignore corrupted line */ }
  }
  return out.slice(-limit).reverse();
}
