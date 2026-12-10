// Phase 2 Prompt Library workspace (P2-1).
// Plain-file prompt storage, revisions with immutable approved versions, comparison, search,
// categories, tags, favourites, duplication, Markdown import/export, project scope, and backup/restore.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from './api.ts';
import { PromptFillPane } from './PromptFillPane.tsx';
import type {
  PromptRecord,
  PromptVariableSpec,
  PromptScope,
  RevisionComparison,
  LibraryBackup,
  CollectionExportResult,
  VariableSource,
  RestoreMode,
  RestoreConflictPolicy,
  RestoreResult,
} from '../../src/core/prompt-library.ts';
import type { ProjectContextMeta, SelectionContextInput } from '../../src/core/prompt-vars.ts';

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

const CATEGORIES = [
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
];

const PROVIDERS = ['Any', 'Claude Code', 'ChatGPT', 'Codex', 'Ollama'];
const ROLES = [
  'General',
  'Creative Director',
  'Builder',
  'Motion Specialist',
  'Copy Reviewer',
  'SEO Reviewer',
  'Accessibility Reviewer',
  'Security Reviewer',
  'Independent Tester',
];

const VAR_SOURCES: { value: VariableSource; label: string }[] = [
  { value: 'manual', label: 'Manual input' },
  { value: 'project.name', label: 'Project: name' },
  { value: 'project.businessType', label: 'Project: business type' },
  { value: 'project.websiteUrl', label: 'Project: website URL' },
  { value: 'project.repository', label: 'Project: repository' },
  { value: 'project.framework', label: 'Project: framework' },
  { value: 'project.brandColours', label: 'Project: brand colours' },
  { value: 'project.fontSystem', label: 'Project: font system' },
  { value: 'project.approvedRequirements', label: 'Project: approved requirements' },
  { value: 'project.testResults', label: 'Project: test results' },
  { value: 'selection.element', label: 'Selection: element summary' },
  { value: 'selection.sourceCode', label: 'Selection: source excerpt' },
  { value: 'selection.viewport', label: 'Selection: viewport' },
  { value: 'selection.screenshotReference', label: 'Selection: screenshot reference' },
];

export interface PromptLibraryViewProps {
  projectId: string;
  projectName: string | null;
  projectContext: ProjectContextMeta | null;
  selectionContext: SelectionContextInput | null;
  onProjectUpdated: () => Promise<unknown>;
  onNotice: (n: { kind: 'ok' | 'error' | 'info'; text: string } | null) => void;
}

interface LibraryInfo {
  libraryDir: string;
  defaultLibraryDir: string;
  formatVersion: number;
  promptCount: number;
  categories: string[];
  tags: string[];
}

type PromptTab = 'use' | 'edit' | 'compare' | 'metadata';

function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function detectVarsClient(body: string): string[] {
  const re = /\{\{(!?)([A-Z][A-Z0-9_]*)\}\}/g;
  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m[1] === '!') continue;
    if (!seen.has(m[2])) { seen.add(m[2]); out.push(m[2]); }
  }
  return out;
}

function defaultSourceClient(name: string): VariableSource {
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

function scopeLabel(scope: PromptScope, projectName: string | null): string {
  if (scope.kind === 'global') return 'Global';
  return projectName ? `Project: ${projectName}` : `Project (${scope.projectId})`;
}

export function PromptLibraryView({
  projectId,
  projectName,
  projectContext,
  selectionContext,
  onProjectUpdated,
  onNotice,
}: PromptLibraryViewProps) {
  const [info, setInfo] = useState<LibraryInfo | null>(null);
  const [prompts, setPrompts] = useState<PromptRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Filters
  const [q, setQ] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'global' | 'project'>('all');
  const [favOnly, setFavOnly] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | 'draft' | 'approved'>('all');

  // Active prompt & revision
  const [selectedId, setSelectedId] = useState<string>('');
  const [activePrompt, setActivePrompt] = useState<PromptRecord | null>(null);
  const [viewRevision, setViewRevision] = useState<number>(1);
  const [viewBody, setViewBody] = useState('');
  const [viewIntegrity, setViewIntegrity] = useState<{ status: 'ok' | 'tampered' | 'missing'; detail: string | null }>({ status: 'ok', detail: null });
  const [draftBody, setDraftBody] = useState('');
  const [revNote, setRevNote] = useState('');
  const [subTab, setSubTab] = useState<PromptTab>('edit');
  const [saving, setSaving] = useState(false);

  // Revision comparison
  const [compareFrom, setCompareFrom] = useState<number>(1);
  const [compareTo, setCompareTo] = useState<number>(1);
  const [comparison, setComparison] = useState<RevisionComparison | null>(null);
  const [compareError, setCompareError] = useState('');

  // Metadata editor state
  const [metaName, setMetaName] = useState('');
  const [metaDesc, setMetaDesc] = useState('');
  const [metaCat, setMetaCat] = useState('General');
  const [metaTags, setMetaTags] = useState('');
  const [metaScope, setMetaScope] = useState<'global' | 'project'>('global');
  const [metaProvider, setMetaProvider] = useState('Any');
  const [metaRole, setMetaRole] = useState('General');
  const [metaOutput, setMetaOutput] = useState('');
  const [metaCriteria, setMetaCriteria] = useState('');
  const [metaComponents, setMetaComponents] = useState('');
  const [metaSources, setMetaSources] = useState('');
  const [metaNotes, setMetaNotes] = useState('');
  const [metaVars, setMetaVars] = useState<PromptVariableSpec[]>([]);
  const [confirmGlobalPromote, setConfirmGlobalPromote] = useState(false);

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exportColOpen, setExportColOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [exportPreview, setExportPreview] = useState<{ filename: string; markdown: string; title: string } | null>(null);
  const [exportCopyStatus, setExportCopyStatus] = useState<{ kind: 'ok' | 'manual'; text: string } | null>(null);

  // Async race guards bound to the active project identity
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const openSeqRef = useRef(0);
  const openAbortRef = useRef<AbortController | null>(null);
  const revSeqRef = useRef(0);
  const revAbortRef = useRef<AbortController | null>(null);
  const compareSeqRef = useRef(0);
  const compareAbortRef = useRef<AbortController | null>(null);

  const qs = useCallback((extra: Record<string, string | undefined> = {}) => {
    const sp = new URLSearchParams();
    if (projectId) sp.set('projectId', projectId);
    for (const [k, v] of Object.entries(extra)) {
      if (v) sp.set(k, v);
    }
    const s = sp.toString();
    return s ? `?${s}` : '';
  }, [projectId]);

  const loadList = useCallback(async () => {
    listAbortRef.current?.abort();
    const ctrl = new AbortController();
    listAbortRef.current = ctrl;
    const seq = ++listSeqRef.current;
    const capturedProject = projectId;
    setLoadError('');
    try {
      const [infoRes, listRes] = await Promise.all([
        api.get<LibraryInfo>(`/api/prompt-library/info${qs()}`, { signal: ctrl.signal }),
        api.get<{ prompts: PromptRecord[] }>(`/api/prompts${qs({
          q: q.trim() || undefined,
          scope: scopeFilter !== 'all' ? scopeFilter : undefined,
          favourite: favOnly ? 'true' : undefined,
          category: categoryFilter || undefined,
          tag: tagFilter || undefined,
          state: stateFilter !== 'all' ? stateFilter : undefined,
        })}`, { signal: ctrl.signal }),
      ]);
      if (seq !== listSeqRef.current || activeProjectRef.current !== capturedProject) return [];
      setInfo(infoRes);
      setPrompts(listRes.prompts);
      return listRes.prompts;
    } catch (e) {
      if (isAbortError(e) || seq !== listSeqRef.current || activeProjectRef.current !== capturedProject) return [];
      setLoadError((e as Error).message);
      return [];
    } finally {
      if (seq === listSeqRef.current && activeProjectRef.current === capturedProject) {
        setLoading(false);
      }
    }
  }, [projectId, qs, q, scopeFilter, favOnly, categoryFilter, tagFilter, stateFilter]);

  const syncMetaForm = useCallback((p: PromptRecord) => {
    setMetaName(p.name);
    setMetaDesc(p.description);
    setMetaCat(p.category);
    setMetaTags(p.tags.join(', '));
    setMetaScope(p.scope.kind);
    setMetaProvider(p.targetProvider);
    setMetaRole(p.targetRole);
    setMetaOutput(p.outputContract);
    setMetaCriteria(p.acceptanceCriteria.join('\n'));
    setMetaComponents(p.linkedComponents.join(', '));
    setMetaSources(p.linkedSources.join(', '));
    setMetaNotes(p.notes);
    setMetaVars(p.variables.map((v) => ({ ...v })));
    setConfirmGlobalPromote(false);
  }, []);

  const openPrompt = useCallback(async (id: string) => {
    openAbortRef.current?.abort();
    revAbortRef.current?.abort();
    compareAbortRef.current?.abort();
    const seq = ++openSeqRef.current;
    const capturedProject = projectId;
    if (!id) {
      setActivePrompt(null);
      return;
    }
    const ctrl = new AbortController();
    openAbortRef.current = ctrl;
    try {
      const r = await api.get<{ prompt: PromptRecord }>(`/api/prompts/${id}${qs()}`, { signal: ctrl.signal });
      if (seq !== openSeqRef.current || activeProjectRef.current !== capturedProject) return;
      const p = r.prompt;
      setSelectedId(p.id);
      setActivePrompt(p);
      setViewRevision(p.currentRevision);
      setViewBody(p.body);
      setDraftBody(p.body);
      setRevNote('');
      setViewIntegrity({ status: p.revisionIntegrity, detail: p.integrityDetail });
      syncMetaForm(p);
      const revNums = p.revisions.map((x) => x.revision);
      setCompareFrom(revNums.length > 1 ? revNums[revNums.length - 2] : revNums[0] ?? 1);
      setCompareTo(revNums[revNums.length - 1] ?? 1);
      setComparison(null);
      setCompareError('');
    } catch (e) {
      if (isAbortError(e) || seq !== openSeqRef.current || activeProjectRef.current !== capturedProject) return;
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
        setSelectedId('');
        setActivePrompt(null);
      }
      onNotice({ kind: 'error', text: (e as Error).message });
    }
  }, [projectId, qs, syncMetaForm, onNotice]);

  // Immediately invalidate all in-flight prompt requests whenever the active project changes.
  useEffect(() => {
    listAbortRef.current?.abort();
    openAbortRef.current?.abort();
    revAbortRef.current?.abort();
    compareAbortRef.current?.abort();
    listSeqRef.current++;
    openSeqRef.current++;
    revSeqRef.current++;
    compareSeqRef.current++;
    setLoading(true);
    setPrompts([]);
    setComparison(null);
    setCompareError('');
    setActivePrompt((cur) => {
      if (cur && cur.scope.kind === 'project' && cur.scope.projectId !== projectId) {
        setSelectedId('');
        return null;
      }
      return cur;
    });
  }, [projectId]);

  // Reload list whenever filters or projectId change.
  useEffect(() => {
    void loadList();
  }, [loadList]);

  // Abort any in-flight requests on unmount.
  useEffect(() => () => {
    listAbortRef.current?.abort();
    openAbortRef.current?.abort();
    revAbortRef.current?.abort();
    compareAbortRef.current?.abort();
  }, []);

  // Load selected revision when user switches revision dropdown
  const selectRevision = async (revNum: number) => {
    if (!activePrompt) return;
    revAbortRef.current?.abort();
    const ctrl = new AbortController();
    revAbortRef.current = ctrl;
    const seq = ++revSeqRef.current;
    const capturedProject = projectId;
    setViewRevision(revNum);
    try {
      const r = await api.get<{ revision: { body: string; integrity: 'ok' | 'tampered' | 'missing'; integrityDetail: string | null } }>(
        `/api/prompts/${activePrompt.id}/revisions/${revNum}${qs()}`,
        { signal: ctrl.signal },
      );
      if (seq !== revSeqRef.current || activeProjectRef.current !== capturedProject) return;
      setViewBody(r.revision.body);
      setDraftBody(r.revision.body);
      setViewIntegrity({ status: r.revision.integrity, detail: r.revision.integrityDetail });
    } catch (e) {
      if (isAbortError(e) || seq !== revSeqRef.current || activeProjectRef.current !== capturedProject) return;
      onNotice({ kind: 'error', text: (e as Error).message });
    }
  };

  // Load comparison when Compare tab active or revision selection changes
  useEffect(() => {
    compareAbortRef.current?.abort();
    if (subTab !== 'compare' || !activePrompt) return;
    if (activePrompt.revisions.length < 2) {
      setComparison(null);
      setCompareError('');
      return;
    }
    const ctrl = new AbortController();
    compareAbortRef.current = ctrl;
    const seq = ++compareSeqRef.current;
    const capturedProject = projectId;
    setCompareError('');
    void api
      .get<{ comparison: RevisionComparison }>(
        `/api/prompts/${activePrompt.id}/compare${qs({ from: String(compareFrom), to: String(compareTo) })}`,
        { signal: ctrl.signal },
      )
      .then((r) => {
        if (seq !== compareSeqRef.current || activeProjectRef.current !== capturedProject) return;
        setComparison(r.comparison);
      })
      .catch((e) => {
        if (isAbortError(e) || seq !== compareSeqRef.current || activeProjectRef.current !== capturedProject) return;
        setComparison(null);
        setCompareError((e as Error).message);
      });
    return () => ctrl.abort();
  }, [subTab, activePrompt, compareFrom, compareTo, projectId, qs]);

  const currentRevMeta = useMemo(
    () => activePrompt?.revisions.find((r) => r.revision === activePrompt.currentRevision) ?? null,
    [activePrompt],
  );
  const viewingRevMeta = useMemo(
    () => activePrompt?.revisions.find((r) => r.revision === viewRevision) ?? null,
    [activePrompt, viewRevision],
  );
  const isPromotingToGlobal = Boolean(activePrompt && activePrompt.scope.kind === 'project' && metaScope === 'global');

  const toggleFavourite = async (p: PromptRecord) => {
    try {
      const r = await api.post<{ prompt: PromptRecord }>(`/api/prompts/${p.id}/update`, {
        projectId: projectId || undefined,
        favourite: !p.favourite,
        expectedHash: p.metadataHash,
      });
      await loadList();
      if (activePrompt?.id === p.id) setActivePrompt(r.prompt);
    } catch (e) {
      onNotice({ kind: 'error', text: (e as Error).message });
    }
  };

  const saveBody = async () => {
    if (!activePrompt) return;
    setSaving(true);
    try {
      const r = await api.post<{ prompt: PromptRecord }>(`/api/prompts/${activePrompt.id}/update`, {
        projectId: projectId || undefined,
        body: draftBody,
        revisionNote: revNote.trim() || undefined,
        expectedHash: activePrompt.metadataHash,
        expectedRevisionHash: currentRevMeta?.sha256,
      });
      const updated = r.prompt;
      const createdNewRev = updated.currentRevision > activePrompt.currentRevision;
      setActivePrompt(updated);
      setViewRevision(updated.currentRevision);
      setViewBody(updated.body);
      setDraftBody(updated.body);
      setRevNote('');
      setViewIntegrity({ status: updated.revisionIntegrity, detail: updated.integrityDetail });
      syncMetaForm(updated);
      if (createdNewRev) {
        setCompareFrom(activePrompt.currentRevision);
        setCompareTo(updated.currentRevision);
      }
      await loadList();
      onNotice({
        kind: 'ok',
        text: createdNewRev
          ? `Approved revision r${activePrompt.currentRevision} left untouched. Saved new draft revision r${updated.currentRevision}.`
          : `Saved draft revision r${updated.currentRevision}.`,
      });
    } catch (e) {
      onNotice({ kind: 'error', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const approveCurrentRevision = async () => {
    if (!activePrompt || !viewingRevMeta) return;
    setSaving(true);
    try {
      const r = await api.post<{ prompt: PromptRecord }>(`/api/prompts/${activePrompt.id}/approve`, {
        projectId: projectId || undefined,
        revision: viewingRevMeta.revision,
        expectedHash: activePrompt.metadataHash,
        expectedRevisionHash: viewingRevMeta.sha256,
      });
      setActivePrompt(r.prompt);
      syncMetaForm(r.prompt);
      await loadList();
      onNotice({ kind: 'ok', text: `Revision r${viewingRevMeta.revision} is now approved and hash-locked.` });
    } catch (e) {
      onNotice({ kind: 'error', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const saveMetadata = async () => {
    if (!activePrompt) return;
    setSaving(true);
    try {
      const scope: PromptScope = metaScope === 'project' && projectId
        ? { kind: 'project', projectId }
        : { kind: 'global' };
      const r = await api.post<{ prompt: PromptRecord }>(`/api/prompts/${activePrompt.id}/update`, {
        projectId: projectId || undefined,
        name: metaName,
        description: metaDesc,
        category: metaCat,
        tags: metaTags.split(',').map((t) => t.trim()).filter(Boolean),
        scope,
        targetProvider: metaProvider,
        targetRole: metaRole,
        outputContract: metaOutput,
        acceptanceCriteria: metaCriteria.split('\n').map((l) => l.trim()).filter(Boolean),
        linkedComponents: metaComponents.split(',').map((l) => l.trim()).filter(Boolean),
        linkedSources: metaSources.split(',').map((l) => l.trim()).filter(Boolean),
        notes: metaNotes,
        variables: metaVars,
        expectedHash: activePrompt.metadataHash,
        expectedRevisionHash: currentRevMeta?.sha256,
        ...(isPromotingToGlobal ? { confirmMakeGlobal: confirmGlobalPromote, expectedBodyHash: currentRevMeta?.sha256 } : {}),
      });
      const updated = r.prompt;
      const createdNewRev = updated.currentRevision > activePrompt.currentRevision;
      setActivePrompt(updated);
      if (createdNewRev) {
        setViewRevision(updated.currentRevision);
        setViewBody(updated.body);
        setDraftBody(updated.body);
        setCompareFrom(activePrompt.currentRevision);
        setCompareTo(updated.currentRevision);
      }
      syncMetaForm(updated);
      await loadList();
      onNotice({
        kind: 'ok',
        text: createdNewRev
          ? `Approved revision r${activePrompt.currentRevision} and its variable definitions were left untouched. Saved new draft revision r${updated.currentRevision}.`
          : 'Prompt metadata saved.',
      });
    } catch (e) {
      onNotice({ kind: 'error', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const duplicateActive = async () => {
    if (!activePrompt) return;
    try {
      const r = await api.post<{ prompt: PromptRecord }>(`/api/prompts/${activePrompt.id}/duplicate`, {
        projectId: projectId || undefined,
        revision: viewRevision,
      });
      await loadList();
      await openPrompt(r.prompt.id);
      onNotice({ kind: 'ok', text: `Duplicated as "${r.prompt.name}" (draft r1).` });
    } catch (e) {
      onNotice({ kind: 'error', text: (e as Error).message });
    }
  };

  const exportActive = async () => {
    if (!activePrompt) return;
    try {
      const r = await api.get<{ markdown: string; filename: string }>(`/api/prompts/${activePrompt.id}/export${qs({ revision: String(viewRevision) })}`);
      setExportCopyStatus(null);
      setExportPreview({ filename: r.filename, markdown: r.markdown, title: `Export "${activePrompt.name}" (r${viewRevision})` });
    } catch (e) {
      onNotice({ kind: 'error', text: (e as Error).message });
    }
  };

  const syncDetectedVariables = () => {
    const names = detectVarsClient(viewBody);
    setMetaVars((prev) => {
      const existing = new Set(prev.map((v) => v.name));
      const added: PromptVariableSpec[] = names
        .filter((n) => !existing.has(n))
        .map((name) => ({ name, required: false, description: '', defaultSource: defaultSourceClient(name) }));
      return [...prev, ...added];
    });
  };

  const allCategories = info?.categories ?? CATEGORIES;
  const allTags = info?.tags ?? [];
  const bodyDirty = draftBody !== viewBody;

  return (
    <div className="prompt-workspace" aria-label="Prompt library">
      <aside className="prompt-sidebar" aria-label="Prompt list and filters">
        <div className="prompt-sidebar-actions">
          <button type="button" className="primary" onClick={() => setCreateOpen(true)}>New prompt</button>
          <button type="button" onClick={() => setImportOpen(true)}>Import Markdown</button>
          <button type="button" onClick={() => setExportColOpen(true)} disabled={prompts.length === 0}>Export collection</button>
          <button type="button" onClick={() => setBackupOpen(true)}>Library &amp; backup</button>
        </div>

        <div className="prompt-filters">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search prompts, tags, body..."
            aria-label="Search prompts"
          />
          <div className="seg" role="group" aria-label="Scope filter">
            <button type="button" aria-pressed={scopeFilter === 'all' && !favOnly} onClick={() => { setScopeFilter('all'); setFavOnly(false); }}>All</button>
            <button type="button" aria-pressed={favOnly} onClick={() => setFavOnly((f) => !f)}>★ Favourites</button>
            <button type="button" aria-pressed={scopeFilter === 'global'} onClick={() => setScopeFilter(scopeFilter === 'global' ? 'all' : 'global')}>Global</button>
            {projectId && (
              <button type="button" aria-pressed={scopeFilter === 'project'} onClick={() => setScopeFilter(scopeFilter === 'project' ? 'all' : 'project')}>This project</button>
            )}
          </div>
          <div className="prompt-filter-row">
            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} aria-label="Filter by category">
              <option value="">All categories</option>
              {allCategories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value as 'all' | 'draft' | 'approved')} aria-label="Filter by revision state">
              <option value="all">All states</option>
              <option value="approved">Approved</option>
              <option value="draft">Draft</option>
            </select>
          </div>
          {allTags.length > 0 && (
            <div className="tag-bar" aria-label="Filter by tag">
              {allTags.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={tagFilter === t ? 'tag-chip active' : 'tag-chip'}
                  onClick={() => setTagFilter(tagFilter === t ? '' : t)}
                >
                  #{t}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="prompt-list-wrap">
          {loadError && <p className="error-text" role="alert">{loadError}</p>}
          {loading ? (
            <p className="hint">Loading prompt library...</p>
          ) : prompts.length === 0 ? (
            <div className="prompt-empty">
              <p>No prompts match the current view.</p>
              <p className="hint">Create a prompt or import a Markdown file. Prompts are stored as plain files in your local library folder outside this repository.</p>
            </div>
          ) : (
            <ul className="prompt-list">
              {prompts.map((p) => {
                const cur = p.revisions.find((r) => r.revision === p.currentRevision);
                return (
                  <li key={p.id} className={selectedId === p.id ? 'prompt-row active' : 'prompt-row'}>
                    <button
                      type="button"
                      className="prompt-row-btn"
                      onClick={() => void openPrompt(p.id)}
                    >
                      <span className="prompt-row-title">{p.name}</span>
                      <span className="prompt-row-meta">
                        <span className="badge badge-muted">{p.category}</span>
                        <span className={`badge ${p.scope.kind === 'project' ? 'badge-warn' : 'badge-muted'}`}>
                          {p.scope.kind === 'global' ? 'Global' : 'Project'}
                        </span>
                        <span className={`badge ${cur?.state === 'approved' ? 'badge-ok' : 'badge-muted'}`}>
                          {cur?.state === 'approved' ? `Approved r${p.currentRevision}` : `Draft r${p.currentRevision}`}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="fav-btn"
                      aria-label={p.favourite ? `Remove ${p.name} from favourites` : `Add ${p.name} to favourites`}
                      aria-pressed={p.favourite}
                      onClick={() => void toggleFavourite(p)}
                      title={p.favourite ? 'Remove from favourites' : 'Mark as favourite'}
                    >
                      {p.favourite ? '★' : '☆'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {info && (
          <div className="prompt-sidebar-foot">
            <small title={info.libraryDir}>
              Library: <code>{info.libraryDir}</code> · {info.promptCount} visible
            </small>
          </div>
        )}
      </aside>

      <section className="prompt-main" aria-label="Prompt editor and revisions">
        {!activePrompt ? (
          <div className="empty">
            <h3>Prompt library</h3>
            <p>Select a prompt from the left, create a new one, or import a Markdown prompt.</p>
            <p className="hint">
              Stored locally as plain Markdown and JSON files outside client projects and this repository.
              Imported prompts are inert text and are never executed.
            </p>
            <div className="row-actions" style={{ justifyContent: 'center' }}>
              <button type="button" className="primary" onClick={() => setCreateOpen(true)}>New prompt</button>
              <button type="button" onClick={() => setImportOpen(true)}>Import Markdown</button>
            </div>
          </div>
        ) : (
          <>
            <div className="prompt-head">
              <div className="prompt-head-title">
                <h3>{activePrompt.name}</h3>
                <span className={`badge ${activePrompt.scope.kind === 'project' ? 'badge-warn' : 'badge-muted'}`}>
                  {scopeLabel(activePrompt.scope, projectName)}
                </span>
                <span className={`badge ${viewingRevMeta?.state === 'approved' ? 'badge-ok' : 'badge-warn'}`}>
                  {viewingRevMeta?.state === 'approved' ? `Approved r${viewRevision} (immutable)` : `Draft r${viewRevision}`}
                </span>
                <span className={`badge ${viewIntegrity.status === 'ok' ? 'badge-ok' : 'badge-err'}`}>
                  {viewIntegrity.status === 'ok' ? 'Hash verified' : 'Integrity error'}
                </span>
              </div>
              <div className="row-actions">
                <label className="field-inline">Revision
                  <select
                    value={viewRevision}
                    onChange={(e) => void selectRevision(Number(e.target.value))}
                    aria-label="Prompt revision"
                  >
                    {activePrompt.revisions.slice().reverse().map((r) => (
                      <option key={r.revision} value={r.revision}>
                        r{r.revision} · {r.state}{r.revision === activePrompt.currentRevision ? ' (current)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" onClick={() => void toggleFavourite(activePrompt)}>
                  {activePrompt.favourite ? '★ Favourited' : '☆ Favourite'}
                </button>
                {viewingRevMeta?.state === 'draft' && viewIntegrity.status === 'ok' && (
                  <button type="button" className="primary" onClick={() => void approveCurrentRevision()} disabled={saving || bodyDirty} title={bodyDirty ? 'Save your draft changes first' : 'Lock this revision as approved'}>
                    Approve revision
                  </button>
                )}
                <button type="button" onClick={() => void duplicateActive()}>Duplicate</button>
                <button type="button" onClick={() => void exportActive()}>Export Markdown</button>
              </div>
            </div>

            {viewIntegrity.status !== 'ok' && (
              <div className="prompt-banner prompt-banner-err" role="alert">
                <strong>Integrity check failed:</strong> {viewIntegrity.detail}
              </div>
            )}

            <div className="tabs" role="tablist" aria-label="Prompt views">
              <button type="button" role="tab" aria-selected={subTab === 'edit'} onClick={() => setSubTab('edit')}>Edit</button>
              <button type="button" role="tab" aria-selected={subTab === 'use'} onClick={() => setSubTab('use')}>Use &amp; fill</button>
              <button type="button" role="tab" aria-selected={subTab === 'compare'} onClick={() => setSubTab('compare')}>
                Compare revisions ({activePrompt.revisions.length})
              </button>
              <button type="button" role="tab" aria-selected={subTab === 'metadata'} onClick={() => setSubTab('metadata')}>
                Metadata &amp; variables ({activePrompt.variables.length})
              </button>
            </div>

            <div className="prompt-body-area">
              {subTab === 'use' && (
                <PromptFillPane
                  key={`${projectId}-${activePrompt.id}-${viewRevision}`}
                  prompt={activePrompt}
                  revision={viewRevision}
                  projectId={projectId}
                  projectName={projectName}
                  projectContext={projectContext}
                  selectionContext={selectionContext}
                  onProjectUpdated={onProjectUpdated}
                  onNotice={onNotice}
                />
              )}
              {subTab === 'edit' && (
                <div className="prompt-editor-pane">
                  {viewingRevMeta?.state === 'approved' && (
                    <div className="prompt-banner">
                      Revision <code>r{viewingRevMeta.revision}</code> is approved and immutable (SHA-256 <code>{viewingRevMeta.sha256.slice(0, 12)}...</code>).
                      Saving body changes will keep <code>r{viewingRevMeta.revision}</code> untouched and create a new draft revision <code>r{Math.max(...activePrompt.revisions.map((r) => r.revision)) + 1}</code>.
                    </div>
                  )}
                  {viewRevision !== activePrompt.currentRevision && currentRevMeta?.state === 'draft' && (
                    <div className="prompt-banner">
                      You are viewing older revision <code>r{viewRevision}</code>. Switch to current draft <code>r{activePrompt.currentRevision}</code> to edit in place, or duplicate from this revision.
                    </div>
                  )}
                  <textarea
                    className="prompt-textarea mono"
                    value={draftBody}
                    onChange={(e) => setDraftBody(e.target.value)}
                    readOnly={viewRevision !== activePrompt.currentRevision && currentRevMeta?.state === 'draft'}
                    aria-label="Prompt Markdown body"
                    spellCheck={false}
                  />
                  <div className="prompt-editor-foot">
                    <input
                      value={revNote}
                      onChange={(e) => setRevNote(e.target.value)}
                      placeholder="Revision note (optional)"
                      aria-label="Revision note"
                    />
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void saveBody()}
                      disabled={saving || !bodyDirty || (viewRevision !== activePrompt.currentRevision && currentRevMeta?.state === 'draft')}
                    >
                      {currentRevMeta?.state === 'approved' ? 'Save as new revision' : 'Save changes'}
                    </button>
                    <button type="button" onClick={() => setDraftBody(viewBody)} disabled={!bodyDirty}>Reset</button>
                    <span className="spacer" />
                    <small>Inert text only · never executed · SHA-256 {viewingRevMeta?.sha256.slice(0, 12)}...</small>
                  </div>
                </div>
              )}

              {subTab === 'compare' && (
                <div className="prompt-compare-pane">
                  {activePrompt.revisions.length < 2 ? (
                    <p className="hint">This prompt only has one revision so far. Approve it and save an edit to create a second revision to compare.</p>
                  ) : (
                    <>
                      <div className="row-actions">
                        <label className="field-inline">From
                          <select value={compareFrom} onChange={(e) => setCompareFrom(Number(e.target.value))} aria-label="Compare from revision">
                            {activePrompt.revisions.map((r) => (
                              <option key={r.revision} value={r.revision}>r{r.revision} ({r.state})</option>
                            ))}
                          </select>
                        </label>
                        <label className="field-inline">To
                          <select value={compareTo} onChange={(e) => setCompareTo(Number(e.target.value))} aria-label="Compare to revision">
                            {activePrompt.revisions.map((r) => (
                              <option key={r.revision} value={r.revision}>r{r.revision} ({r.state})</option>
                            ))}
                          </select>
                        </label>
                        {comparison && (
                          <small>
                            <span className="ok-text">+{comparison.added}</span>{' '}
                            <span className="error-text">-{comparison.removed}</span>
                          </small>
                        )}
                      </div>
                      {compareError && <p className="error-text" role="alert">{compareError}</p>}
                      {comparison && (
                        <pre className="diff compare-diff">
                          {comparison.rows.map((row, idx) => (
                            <span key={idx} className={row.type === 'add' ? 'add' : row.type === 'del' ? 'del' : ''}>
                              {String(row.oldLine ?? '').padStart(4)} {String(row.newLine ?? '').padStart(4)} {row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '} {row.text}{'\n'}
                            </span>
                          ))}
                        </pre>
                      )}
                    </>
                  )}
                </div>
              )}

              {subTab === 'metadata' && (
                <div className="prompt-meta-pane">
                  <div className="meta-grid">
                    <label className="stack">Name
                      <input value={metaName} onChange={(e) => setMetaName(e.target.value)} />
                    </label>
                    <label className="stack">Category
                      <input list="ws-prompt-categories" value={metaCat} onChange={(e) => setMetaCat(e.target.value)} />
                      <datalist id="ws-prompt-categories">
                        {allCategories.map((c) => <option key={c} value={c} />)}
                      </datalist>
                    </label>
                    <label className="stack">Scope
                      <select
                        value={metaScope}
                        onChange={(e) => {
                          setMetaScope(e.target.value as 'global' | 'project');
                          setConfirmGlobalPromote(false);
                        }}
                        aria-label="Prompt scope"
                      >
                        <option value="global">Global (available in all projects)</option>
                        {projectId && <option value="project">This project only ({projectName ?? projectId})</option>}
                      </select>
                    </label>
                    <label className="stack">Tags (comma-separated)
                      <input value={metaTags} onChange={(e) => setMetaTags(e.target.value)} placeholder="seo, audit, hero" />
                    </label>
                    <label className="stack">Target provider
                      <select value={metaProvider} onChange={(e) => setMetaProvider(e.target.value)}>
                        {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
                      </select>
                    </label>
                    <label className="stack">Target role
                      <select value={metaRole} onChange={(e) => setMetaRole(e.target.value)}>
                        {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </label>
                  </div>

                  {isPromotingToGlobal && (
                    <div className="prompt-banner prompt-banner-warn" role="alert">
                      <strong>Making a private project prompt globally visible:</strong>{' '}
                      Changing scope from <em>This project only</em> to <em>Global</em> will make this prompt&apos;s text, notes and variables visible across all projects.
                      <label className="check" style={{ marginTop: 8 }}>
                        <input
                          type="checkbox"
                          checked={confirmGlobalPromote}
                          onChange={(e) => setConfirmGlobalPromote(e.target.checked)}
                        />
                        <span>I have reviewed the exact prompt body (SHA-256 <code>{currentRevMeta?.sha256.slice(0, 12)}...</code>) and confirm it contains no private client details and may become Global.</span>
                      </label>
                    </div>
                  )}

                  <label className="stack">Description
                    <textarea rows={2} value={metaDesc} onChange={(e) => setMetaDesc(e.target.value)} />
                  </label>
                  <label className="stack">Output contract
                    <textarea rows={2} value={metaOutput} onChange={(e) => setMetaOutput(e.target.value)} placeholder="Expected format, files or deliverables" />
                  </label>
                  <label className="stack">Acceptance criteria (one per line)
                    <textarea rows={3} value={metaCriteria} onChange={(e) => setMetaCriteria(e.target.value)} />
                  </label>
                  <div className="meta-grid">
                    <label className="stack">Linked components (comma-separated)
                      <input value={metaComponents} onChange={(e) => setMetaComponents(e.target.value)} />
                    </label>
                    <label className="stack">Linked sources (comma-separated)
                      <input value={metaSources} onChange={(e) => setMetaSources(e.target.value)} />
                    </label>
                  </div>
                  <label className="stack">Notes
                    <textarea rows={2} value={metaNotes} onChange={(e) => setMetaNotes(e.target.value)} />
                  </label>

                  <div className="group">
                    <div className="row-actions">
                      <h3>Declared variables</h3>
                      <button type="button" onClick={syncDetectedVariables}>Detect from body</button>
                      <button
                        type="button"
                        onClick={() => setMetaVars((v) => [...v, { name: 'NEW_VARIABLE', required: false, description: '', defaultSource: 'manual' }])}
                      >
                        Add variable
                      </button>
                    </div>
                    {currentRevMeta?.state === 'approved' && (
                      <p className="hint">
                        Revision <code>r{currentRevMeta.revision}</code> is approved and its variable definitions are immutable. Changing variables will leave <code>r{currentRevMeta.revision}</code> untouched and create a new draft revision.
                      </p>
                    )}
                    {metaVars.length === 0 ? (
                      <p className="hint">No variables declared yet. Use <code>{'{{UPPER_SNAKE_CASE}}'}</code> placeholders in the body.</p>
                    ) : (
                      <table className="log">
                        <thead>
                          <tr><th>Name</th><th>Required</th><th>Default source</th><th>Description</th><th /></tr>
                        </thead>
                        <tbody>
                          {metaVars.map((v, i) => (
                            <tr key={i}>
                              <td>
                                <input
                                  value={v.name}
                                  onChange={(e) => setMetaVars((list) => list.map((x, idx) => (idx === i ? { ...x, name: e.target.value.toUpperCase() } : x)))}
                                  aria-label={`Variable ${i + 1} name`}
                                />
                              </td>
                              <td>
                                <input
                                  type="checkbox"
                                  checked={v.required}
                                  onChange={(e) => setMetaVars((list) => list.map((x, idx) => (idx === i ? { ...x, required: e.target.checked } : x)))}
                                  aria-label={`Variable ${v.name} required`}
                                />
                              </td>
                              <td>
                                <select
                                  value={v.defaultSource}
                                  onChange={(e) => setMetaVars((list) => list.map((x, idx) => (idx === i ? { ...x, defaultSource: e.target.value as VariableSource } : x)))}
                                  aria-label={`Variable ${v.name} source`}
                                >
                                  {VAR_SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                                </select>
                              </td>
                              <td>
                                <input
                                  value={v.description}
                                  onChange={(e) => setMetaVars((list) => list.map((x, idx) => (idx === i ? { ...x, description: e.target.value } : x)))}
                                  aria-label={`Variable ${v.name} description`}
                                />
                              </td>
                              <td>
                                <button type="button" onClick={() => setMetaVars((list) => list.filter((_, idx) => idx !== i))}>Remove</button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  <div className="row-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void saveMetadata()}
                      disabled={saving || (isPromotingToGlobal && !confirmGlobalPromote)}
                    >
                      Save metadata
                    </button>
                    <small>Provenance: <code>{activePrompt.provenance}</code> · Format v{activePrompt.formatVersion}</small>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {createOpen && (
        <CreatePromptModal
          projectId={projectId}
          projectName={projectName}
          categories={allCategories}
          onClose={() => setCreateOpen(false)}
          onCreated={async (p) => {
            setCreateOpen(false);
            await loadList();
            await openPrompt(p.id);
            onNotice({ kind: 'ok', text: `Created prompt "${p.name}" (draft r1).` });
          }}
        />
      )}

      {importOpen && (
        <ImportPromptModal
          projectId={projectId}
          projectName={projectName}
          categories={allCategories}
          onClose={() => setImportOpen(false)}
          onImported={async (list) => {
            setImportOpen(false);
            await loadList();
            if (list.length > 0) await openPrompt(list[0].id);
            onNotice({ kind: 'ok', text: `Imported ${list.length} prompt(s) as inert text.` });
          }}
        />
      )}

      {exportColOpen && (
        <ExportCollectionModal
          prompts={prompts}
          projectId={projectId}
          projectName={projectName}
          onClose={() => setExportColOpen(false)}
          onExported={(res) => {
            setExportColOpen(false);
            setExportCopyStatus(null);
            setExportPreview({
              filename: res.filename,
              markdown: res.markdown,
              title: `Exported collection (${res.count} prompts)`,
            });
          }}
        />
      )}

      {backupOpen && info && (
        <LibraryBackupModal
          info={info}
          projectId={projectId}
          onClose={() => setBackupOpen(false)}
          onUpdated={async (msg) => {
            await loadList();
            setActivePrompt(null);
            setSelectedId('');
            onNotice({ kind: 'ok', text: msg });
          }}
        />
      )}

      {exportPreview && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="export-title">
          <div className="modal-body">
            <h2 id="export-title">{exportPreview.title}</h2>
            <p className="hint">Plain Markdown with a fenced <code>studio-prompt</code> metadata block for lossless round-trip import.</p>
            <div className="row-actions">
              <button type="button" className="primary" onClick={() => downloadTextFile(exportPreview.filename, exportPreview.markdown)}>
                Download {exportPreview.filename}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
                    setExportCopyStatus({ kind: 'manual', text: 'Automatic clipboard access is unavailable. Select the text below and copy it manually (Ctrl+C / Cmd+C).' });
                    return;
                  }
                  navigator.clipboard.writeText(exportPreview.markdown).then(
                    () => setExportCopyStatus({ kind: 'ok', text: 'Copied Markdown to clipboard.' }),
                    () => setExportCopyStatus({ kind: 'manual', text: 'Clipboard copy was blocked. Select the text below and copy it manually (Ctrl+C / Cmd+C).' }),
                  );
                }}
              >
                Copy Markdown
              </button>
              <button type="button" onClick={() => { setExportPreview(null); setExportCopyStatus(null); }}>Close</button>
            </div>
            {exportCopyStatus && (
              <p className={exportCopyStatus.kind === 'ok' ? 'ok-text' : 'error-text'} role="status">
                {exportCopyStatus.text}
              </p>
            )}
            <textarea className="mono" readOnly rows={18} value={exportPreview.markdown} aria-label="Exported Markdown" />
          </div>
        </div>
      )}
    </div>
  );
}

function CreatePromptModal({
  projectId,
  projectName,
  categories,
  onClose,
  onCreated,
}: {
  projectId: string;
  projectName: string | null;
  categories: string[];
  onClose: () => void;
  onCreated: (p: PromptRecord) => void;
}) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('General');
  const [scopeKind, setScopeKind] = useState<'global' | 'project'>('global');
  const [tags, setTags] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError('');
    setBusy(true);
    try {
      const scope: PromptScope = scopeKind === 'project' && projectId ? { kind: 'project', projectId } : { kind: 'global' };
      const detected = detectVarsClient(body).map((n) => ({ name: n, required: false, description: '', defaultSource: defaultSourceClient(n) }));
      const r = await api.post<{ prompt: PromptRecord }>('/api/prompts', {
        projectId: projectId || undefined,
        name,
        category,
        scope,
        tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
        description,
        body,
        variables: detected,
      });
      onCreated(r.prompt);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="create-prompt-title">
      <div className="modal-body">
        <h2 id="create-prompt-title">New prompt</h2>
        <div className="meta-grid">
          <label className="stack">Name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Accessibility review brief" />
          </label>
          <label className="stack">Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="stack">Scope
            <select value={scopeKind} onChange={(e) => setScopeKind(e.target.value as 'global' | 'project')}>
              <option value="global">Global</option>
              {projectId && <option value="project">This project only ({projectName ?? projectId})</option>}
            </select>
          </label>
          <label className="stack">Tags (comma-separated)
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="review, copy, accessibility" />
          </label>
        </div>
        <label className="stack">Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="stack">Markdown body
          <textarea className="mono" rows={10} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write prompt instructions here. Use {{UPPER_SNAKE_CASE}} for variables." />
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="row-actions">
          <button type="button" className="primary" onClick={() => void submit()} disabled={busy || !name.trim()}>Create prompt</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function ImportPromptModal({
  projectId,
  projectName,
  categories,
  onClose,
  onImported,
}: {
  projectId: string;
  projectName: string | null;
  categories: string[];
  onClose: () => void;
  onImported: (prompts: PromptRecord[]) => void;
}) {
  const [markdown, setMarkdown] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [scopeChoice, setScopeChoice] = useState<'auto' | 'global' | 'project'>('auto');
  const [provenance, setProvenance] = useState('imported:markdown');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const onFilePick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const f = files[0];
    const text = await f.text();
    setMarkdown(text);
    if (!name) setName(f.name.replace(/\.(md|markdown|txt)$/i, ''));
    setProvenance(`imported:file:${f.name}`);
  };

  const submit = async () => {
    setError('');
    setBusy(true);
    try {
      const scope: PromptScope | undefined =
        scopeChoice === 'global'
          ? { kind: 'global' }
          : scopeChoice === 'project' && projectId
            ? { kind: 'project', projectId }
            : undefined;
      const r = await api.post<{ prompts: PromptRecord[] }>('/api/prompts/import', {
        projectId: projectId || undefined,
        markdown,
        name: name.trim() || undefined,
        category: category || undefined,
        scope,
        provenance: provenance.trim() || 'imported:markdown',
      });
      onImported(r.prompts);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="import-prompt-title">
      <div className="modal-body">
        <h2 id="import-prompt-title">Import Markdown prompt</h2>
        <p className="hint">
          Accepts Website Studio exported Markdown (single or collection) and plain Markdown documents.
          All imported content is stored verbatim as inert text — Studio never executes instructions inside a prompt.
        </p>
        <label className="stack">Choose local Markdown file
          <input type="file" accept=".md,.markdown,.txt" onChange={(e) => void onFilePick(e.target.files)} />
        </label>
        <div className="meta-grid">
          <label className="stack">Override name (optional)
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Inferred from heading or header" />
          </label>
          <label className="stack">Category (optional)
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Use header or General</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="stack">Scope
            <select value={scopeChoice} onChange={(e) => setScopeChoice(e.target.value as 'auto' | 'global' | 'project')}>
              <option value="auto">From file header (or Global)</option>
              <option value="global">Global</option>
              {projectId && <option value="project">This project only ({projectName ?? projectId})</option>}
            </select>
          </label>
          <label className="stack">Provenance
            <input value={provenance} onChange={(e) => setProvenance(e.target.value)} />
          </label>
        </div>
        <label className="stack">Markdown content
          <textarea className="mono" rows={10} value={markdown} onChange={(e) => setMarkdown(e.target.value)} placeholder="Paste Markdown here or choose a local file above" />
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="row-actions">
          <button type="button" className="primary" onClick={() => void submit()} disabled={busy || !markdown.length}>Import as inert text</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function ExportCollectionModal({
  prompts,
  projectId,
  projectName,
  onClose,
  onExported,
}: {
  prompts: PromptRecord[];
  projectId: string;
  projectName: string | null;
  onClose: () => void;
  onExported: (res: CollectionExportResult) => void;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const toggle = (id: string) => {
    setChosen((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runExport = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await api.post<CollectionExportResult>('/api/prompts/export-collection', {
        projectId: projectId || undefined,
        ids: chosen,
      });
      onExported(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="export-col-title">
      <div className="modal-body">
        <h2 id="export-col-title">Project-scoped prompt collection export</h2>
        <p className="hint">
          Exports ONLY the prompts you select below from this view ({projectName ? `project "${projectName}" + global` : 'global only'}) as portable Markdown.
          Unlike a full-library backup, prompts from other projects are never included. Check each prompt&apos;s scope before sharing.
        </p>
        <div className="row-actions">
          <button type="button" onClick={() => setChosen(prompts.filter((p) => p.scope.kind === 'global').map((p) => p.id))}>Select global only</button>
          <button type="button" onClick={() => setChosen(prompts.map((p) => p.id))}>Select all visible</button>
          <button type="button" onClick={() => setChosen([])}>Clear</button>
        </div>
        <ul className="collection-pick">
          {prompts.map((p) => (
            <li key={p.id}>
              <label className="collection-pick-row">
                <input type="checkbox" checked={chosen.includes(p.id)} onChange={() => toggle(p.id)} />
                <span>{p.name}</span>
                <span className={`badge ${p.scope.kind === 'project' ? 'badge-warn' : 'badge-muted'}`}>
                  {scopeLabel(p.scope, projectName)}
                </span>
                <small>r{p.currentRevision}</small>
              </label>
            </li>
          ))}
        </ul>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="row-actions">
          <button type="button" className="primary" onClick={() => void runExport()} disabled={busy || chosen.length === 0}>
            Export {chosen.length} selected prompt(s)
          </button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function LibraryBackupModal({
  info,
  projectId,
  onClose,
  onUpdated,
}: {
  info: LibraryInfo;
  projectId: string;
  onClose: () => void;
  onUpdated: (msg: string) => void;
}) {
  const [folderPath, setFolderPath] = useState(info.libraryDir);
  const [ackFullBackupPrivacy, setAckFullBackupPrivacy] = useState(false);
  const [restoreText, setRestoreText] = useState('');
  const [restoreOption, setRestoreOption] = useState<'empty-only' | 'merge-fail' | 'merge-keep'>('empty-only');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const changeLocation = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await api.post<LibraryInfo>('/api/prompt-library/location', {
        path: folderPath,
        projectId: projectId || undefined,
      });
      onUpdated(`Library folder switched to ${res.libraryDir}`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const downloadBackup = async () => {
    setError('');
    setBusy(true);
    try {
      const r = await api.post<{ backup: LibraryBackup }>('/api/prompt-library/backup');
      const json = JSON.stringify(r.backup, null, 2) + '\n';
      const filename = `website-studio-library-backup-${new Date().toISOString().slice(0, 10)}.json`;
      downloadTextFile(filename, json, 'application/json;charset=utf-8');
      const sum = r.backup.scopeSummary;
      setStatus(
        `Full-library backup ready (${sum.totalPrompts} prompt(s): ${sum.globalPrompts} global, ${sum.projectScopedPrompts} project-scoped across ${sum.projectIds.length} project(s); hash ${r.backup.backupHash.slice(0, 12)}...).`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onPickBackupFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setRestoreText(await files[0].text());
  };

  const runRestore = async () => {
    setError('');
    setBusy(true);
    try {
      const parsed = JSON.parse(restoreText);
      const mode: RestoreMode = restoreOption === 'empty-only' ? 'empty-only' : 'merge';
      const onConflict: RestoreConflictPolicy = restoreOption === 'merge-keep' ? 'keep-existing' : 'fail';
      const r = await api.post<{ restored: RestoreResult }>('/api/prompt-library/restore', {
        backup: parsed,
        mode,
        onConflict,
      });
      const res = r.restored;
      const parts = [`Restored ${res.restoredPrompts} prompt(s) and ${res.restoredRevisions} revision(s)`];
      if (res.skippedIdenticalPrompts > 0) parts.push(`${res.skippedIdenticalPrompts} identical prompt(s) recognised without rewriting`);
      if (res.skippedConflictPrompts > 0) parts.push(`${res.skippedConflictPrompts} conflicting prompt(s) kept untouched`);
      onUpdated(`${parts.join('; ')} — integrity verified.`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="backup-title">
      <div className="modal-body">
        <h2 id="backup-title">Private library folder, full-library backup &amp; restore</h2>

        <section className="group">
          <h3>Private library folder (outside client projects and this repository)</h3>
          <p className="hint">Plain Markdown and JSON files (format v{info.formatVersion}). Studio refuses folders overlapping this repository or any approved project.</p>
          <div className="row">
            <input className="value" value={folderPath} onChange={(e) => setFolderPath(e.target.value)} aria-label="Library folder path" />
            <button type="button" onClick={() => void changeLocation()} disabled={busy || !folderPath.trim() || folderPath === info.libraryDir}>
              Use folder
            </button>
          </div>
          <small>Default user folder: <code>{info.defaultLibraryDir}</code></small>
        </section>

        <section className="group">
          <h3>Full-library backup (private archive — all projects)</h3>
          <div className="prompt-banner prompt-banner-warn" role="note">
            <strong>Multi-project privacy warning:</strong> A full-library backup contains ALL prompts across every project, including private project-specific instructions and metadata. Keep it private and never share it with clients or commit it to a public repository. For sharing prompts from one project, use <em>Export collection</em> instead.
          </div>
          <label className="check" style={{ margin: '8px 0' }}>
            <input
              type="checkbox"
              checked={ackFullBackupPrivacy}
              onChange={(e) => setAckFullBackupPrivacy(e.target.checked)}
            />
            <span>I understand this full-library backup contains private prompts from multiple projects and will store it privately.</span>
          </label>
          <button type="button" className="primary" onClick={() => void downloadBackup()} disabled={busy || !ackFullBackupPrivacy}>
            Download full-library backup
          </button>
          {status && <p className="ok-text">{status}</p>}
        </section>

        <section className="group">
          <h3>Restore from backup</h3>
          <p className="hint">
            Recommended: switch to a new empty library folder above before restoring. Studio validates every path, schema location and SHA-256 hash in a staging area first, never silently overwrites existing approved revisions, and never executes restored text.
          </p>
          <label className="stack">Restore mode
            <select
              value={restoreOption}
              onChange={(e) => setRestoreOption(e.target.value as 'empty-only' | 'merge-fail' | 'merge-keep')}
              aria-label="Restore mode"
            >
              <option value="empty-only">Empty library folder only (recommended)</option>
              <option value="merge-fail">Merge into current library — fail on any conflict</option>
              <option value="merge-keep">Merge into current library — keep existing on conflict (never overwrite)</option>
            </select>
          </label>
          <label className="stack">Choose backup JSON file
            <input type="file" accept=".json" onChange={(e) => void onPickBackupFile(e.target.files)} />
          </label>
          <label className="stack">Or paste backup JSON
            <textarea className="mono" rows={6} value={restoreText} onChange={(e) => setRestoreText(e.target.value)} aria-label="Backup JSON" />
          </label>
          <button type="button" onClick={() => void runRestore()} disabled={busy || !restoreText.trim()}>
            Restore backup
          </button>
        </section>

        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="row-actions">
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
