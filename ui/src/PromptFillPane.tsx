// Phase 2 P2-2 Prompt Variables & Context workbench.
// Populates {{UPPER_SNAKE_CASE}} variables from the active project and selected element,
// shows missing required fields, refuses secret-looking values, enforces explicit review of every
// bounded source/requirements excerpt and the exact outgoing prompt, and records a metadata-only
// context manifest on copy.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import type { PromptRecord } from '../../src/core/prompt-library.ts';
import type {
  ContextManifest,
  FillPromptResult,
  ProjectContextMeta,
  SelectionContextInput,
} from '../../src/core/prompt-vars.ts';

export interface PromptFillPaneProps {
  prompt: PromptRecord;
  revision: number;
  projectId: string;
  projectName: string | null;
  projectContext: ProjectContextMeta | null;
  selectionContext: SelectionContextInput | null;
  onProjectUpdated: () => Promise<unknown>;
  onNotice: (n: { kind: 'ok' | 'error' | 'info'; text: string } | null) => void;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

type CopyOutcome =
  | { status: 'copied'; manifest: ContextManifest; outgoingHash: string }
  | { status: 'manifest-only'; manifest: ContextManifest; outgoingHash: string; rendered: string; reason: string };

export function PromptFillPane({
  prompt,
  revision,
  projectId,
  projectName,
  projectContext,
  selectionContext,
  onProjectUpdated,
  onNotice,
}: PromptFillPaneProps) {
  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [fill, setFill] = useState<FillPromptResult | null>(null);
  const [fillError, setFillError] = useState('');
  const [loading, setLoading] = useState(false);
  const [reviewedExcerpts, setReviewedExcerpts] = useState<Record<string, boolean>>({});
  const [reviewedOutgoing, setReviewedOutgoing] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyOutcome, setCopyOutcome] = useState<CopyOutcome | null>(null);
  const [manifests, setManifests] = useState<ContextManifest[]>([]);
  const [ctxModalOpen, setCtxModalOpen] = useState(false);
  const manualCopyRef = useRef<HTMLTextAreaElement>(null);

  // Only pass selectionContext when its projectId matches the active project.
  const boundSelection: SelectionContextInput | null = useMemo(() => {
    if (!projectId || !selectionContext) return null;
    if (selectionContext.projectId && selectionContext.projectId !== projectId) return null;
    return { ...selectionContext, projectId };
  }, [projectId, selectionContext]);

  const selectionKey = JSON.stringify(boundSelection ?? null);
  const activeTargetRef = useRef({ projectId, promptId: prompt.id, revision });
  activeTargetRef.current = { projectId, promptId: prompt.id, revision };

  const fillSeqRef = useRef(0);
  const fillAbortRef = useRef<AbortController | null>(null);
  const manifestSeqRef = useRef(0);
  const manifestAbortRef = useRef<AbortController | null>(null);
  const copyAbortRef = useRef<AbortController | null>(null);

  const isSameTarget = (p: string, id: string, rev: number) =>
    activeTargetRef.current.projectId === p
    && activeTargetRef.current.promptId === id
    && activeTargetRef.current.revision === rev;

  // Switching projects, prompt or revision IMMEDIATELY aborts pending requests and clears ALL state (L17 / Priority 3).
  useEffect(() => {
    fillAbortRef.current?.abort();
    manifestAbortRef.current?.abort();
    copyAbortRef.current?.abort();
    fillSeqRef.current++;
    manifestSeqRef.current++;
    setManualValues({});
    setFill(null);
    setFillError('');
    setReviewedExcerpts({});
    setReviewedOutgoing(false);
    setCopyOutcome(null);
    setManifests([]);
  }, [projectId, prompt.id, revision]);

  useEffect(() => () => {
    fillAbortRef.current?.abort();
    manifestAbortRef.current?.abort();
    copyAbortRef.current?.abort();
  }, []);

  const loadManifests = useCallback(async () => {
    manifestAbortRef.current?.abort();
    const ctrl = new AbortController();
    manifestAbortRef.current = ctrl;
    const seq = ++manifestSeqRef.current;
    const capturedProject = projectId;
    const capturedPromptId = prompt.id;
    const capturedRev = revision;
    try {
      const qs = capturedProject ? `?projectId=${encodeURIComponent(capturedProject)}` : '';
      const r = await api.get<{ manifests: ContextManifest[] }>(`/api/prompts/${capturedPromptId}/manifests${qs}`, { signal: ctrl.signal });
      if (seq !== manifestSeqRef.current || !isSameTarget(capturedProject, capturedPromptId, capturedRev)) return;
      setManifests(r.manifests);
    } catch (e) {
      if (isAbortError(e) || seq !== manifestSeqRef.current || !isSameTarget(capturedProject, capturedPromptId, capturedRev)) return;
      setManifests([]);
    }
  }, [prompt.id, projectId, revision]);

  const runFill = useCallback(async (valuesToSend: Record<string, string>) => {
    fillAbortRef.current?.abort();
    const ctrl = new AbortController();
    fillAbortRef.current = ctrl;
    const seq = ++fillSeqRef.current;
    const capturedProject = projectId;
    const capturedPromptId = prompt.id;
    const capturedRev = revision;
    setLoading(true);
    setFillError('');
    try {
      const r = await api.post<{ fill: FillPromptResult }>(
        `/api/prompts/${capturedPromptId}/fill`,
        {
          projectId: capturedProject || undefined,
          revision: capturedRev,
          selection: boundSelection ?? undefined,
          values: valuesToSend,
        },
        { signal: ctrl.signal },
      );
      if (seq !== fillSeqRef.current || !isSameTarget(capturedProject, capturedPromptId, capturedRev)) return;
      // Extra defence: verify server response projectId matches our active project.
      if ((r.fill.projectId ?? '') !== (capturedProject || '')) return;
      setFill(r.fill);
    } catch (e) {
      if (isAbortError(e) || seq !== fillSeqRef.current || !isSameTarget(capturedProject, capturedPromptId, capturedRev)) return;
      setFillError((e as Error).message);
    } finally {
      if (seq === fillSeqRef.current && isSameTarget(capturedProject, capturedPromptId, capturedRev)) {
        setLoading(false);
      }
    }
  }, [prompt.id, projectId, revision, selectionKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setReviewedExcerpts({});
    setReviewedOutgoing(false);
    setCopyOutcome(null);
    const t = setTimeout(() => { void runFill(manualValues); }, 80);
    return () => {
      clearTimeout(t);
      fillAbortRef.current?.abort();
    };
  }, [manualValues, runFill, projectContext]);

  useEffect(() => {
    void loadManifests();
    return () => manifestAbortRef.current?.abort();
  }, [loadManifests]);

  const setManual = (name: string, value: string) => {
    setReviewedExcerpts({});
    setReviewedOutgoing(false);
    setCopyOutcome(null);
    setManualValues((prev) => ({ ...prev, [name]: value }));
  };

  const clearManual = (name: string) => {
    setReviewedExcerpts({});
    setReviewedOutgoing(false);
    setCopyOutcome(null);
    setManualValues((prev) => {
      const next = { ...prev };
      delete next[name];
      return next;
    });
  };

  const allExcerptsReviewed = useMemo(() => {
    if (!fill) return false;
    return fill.excerpts.every((ex) => reviewedExcerpts[ex.sha256] === true);
  }, [fill, reviewedExcerpts]);

  const canCopyNow = Boolean(
    fill &&
    !loading &&
    !fillError &&
    fill.canCopy &&
    allExcerptsReviewed &&
    reviewedOutgoing,
  );

  const copyOutgoing = async () => {
    if (!fill || !canCopyNow) return;
    copyAbortRef.current?.abort();
    const ctrl = new AbortController();
    copyAbortRef.current = ctrl;
    const capturedProject = projectId;
    const capturedPromptId = prompt.id;
    const capturedRev = revision;
    const reviewedHash = fill.outgoingHash;
    setCopyBusy(true);
    try {
      const r = await api.post<{ manifest: ContextManifest; rendered: string; outgoingHash: string }>(
        `/api/prompts/${capturedPromptId}/copy-record`,
        {
          projectId: capturedProject || undefined,
          revision: capturedRev,
          selection: boundSelection ?? undefined,
          values: manualValues,
          reviewedOutgoing: true,
          reviewedExcerptHashes: fill.excerpts.map((e) => e.sha256),
          expectedOutgoingHash: reviewedHash,
        },
        { signal: ctrl.signal },
      );
      if (!isSameTarget(capturedProject, capturedPromptId, capturedRev)) return;
      if (r.outgoingHash !== reviewedHash) {
        onNotice({ kind: 'error', text: 'Outgoing prompt hash mismatch. Please review the updated prompt before copying.' });
        return;
      }

      // Attempt clipboard write and report HONESTLY whether copying actually succeeded.
      let clipboardOk = false;
      let clipboardReason = '';
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        clipboardReason = 'Automatic clipboard access is unavailable in this browser context.';
      } else {
        try {
          await navigator.clipboard.writeText(r.rendered);
          clipboardOk = true;
        } catch (clipErr) {
          clipboardReason = `Clipboard access was blocked or unavailable (${(clipErr as Error)?.message || 'permission denied'}).`;
        }
      }

      if (!isSameTarget(capturedProject, capturedPromptId, capturedRev)) return;

      await loadManifests();
      if (clipboardOk) {
        setCopyOutcome({ status: 'copied', manifest: r.manifest, outgoingHash: r.outgoingHash });
        onNotice({
          kind: 'ok',
          text: `Context manifest recorded (${r.manifest.manifestHash.slice(0, 12)}...) and outgoing prompt copied to clipboard. Nothing was sent anywhere.`,
        });
      } else {
        setCopyOutcome({
          status: 'manifest-only',
          manifest: r.manifest,
          outgoingHash: r.outgoingHash,
          rendered: r.rendered,
          reason: clipboardReason,
        });
        onNotice({
          kind: 'info',
          text: `Context manifest recorded (${r.manifest.manifestHash.slice(0, 12)}...), but automatic clipboard copy did not succeed. Use the manual copy box below.`,
        });
      }
    } catch (e) {
      if (isAbortError(e) || !isSameTarget(capturedProject, capturedPromptId, capturedRev)) return;
      onNotice({ kind: 'error', text: (e as Error).message });
    } finally {
      if (isSameTarget(capturedProject, capturedPromptId, capturedRev)) setCopyBusy(false);
    }
  };

  return (
    <div className="fill-pane">
      <div className="fill-context-bar">
        <span>
          <strong>Active context:</strong>{' '}
          {projectId ? (projectName ?? projectId) : 'No project selected (manual values only)'}
        </span>
        {boundSelection?.id ? (
          <span className="badge badge-ok">Selected element attached</span>
        ) : (
          <span className="badge badge-muted">No element selected</span>
        )}
        {boundSelection?.viewport?.width && (
          <span className="badge badge-muted">{boundSelection.viewport.width}px viewport</span>
        )}
        <span className="spacer" />
        {projectId && (
          <button type="button" onClick={() => setCtxModalOpen(true)}>Project context</button>
        )}
        <button type="button" onClick={() => void runFill(manualValues)} disabled={loading}>
          Refresh context
        </button>
      </div>

      {fillError && (
        <div className="prompt-banner prompt-banner-err" role="alert">
          <strong>Refused:</strong> {fillError}
        </div>
      )}

      {fill && !fillError && fill.warnings.length > 0 && (
        <div className="prompt-banner" role="status">
          {fill.warnings.map((w, i) => <div key={i} className="warn-text">{w}</div>)}
        </div>
      )}

      <div className="fill-columns">
        <div className="fill-vars-col" aria-label="Prompt variables">
          <h3>Variables</h3>
          <p className="hint" style={{ margin: '0 0 8px' }}>
            Syntax: <code>{'{{UPPER_SNAKE_CASE}}'}</code> only. Escaped <code>{'{{!NAME}}'}</code>, code braces and <code>{'${...}'}</code> stay literal.
          </p>
          {fill && fill.fields.length === 0 && (
            <p className="hint">This prompt has no variables. Review the exact outgoing prompt on the right before copying.</p>
          )}
          {fill && fill.fields.map((f) => {
            const isOverridden = Object.hasOwn(manualValues, f.name);
            const isMissing = f.required && (isOverridden ? manualValues[f.name] : f.value).trim().length === 0;
            const multiline = f.value.includes('\n') || f.isExcerpt || f.name === 'BRAND_COLOURS' || f.name === 'FONT_SYSTEM' || f.name === 'REQUESTED_CHANGE' || f.name === 'APPROVED_REQUIREMENTS' || f.name === 'SOURCE_CODE';
            return (
              <div key={f.name} className={isMissing ? 'var-card var-card-missing' : 'var-card'}>
                <div className="var-card-head">
                  <code>{`{{${f.name}}}`}</code>
                  <span className={`badge ${f.required ? (isMissing ? 'badge-err' : 'badge-warn') : 'badge-muted'}`}>
                    {f.required ? 'Required' : 'Optional'}
                  </span>
                  <span className="badge badge-muted">{f.source}</span>
                  {isOverridden && f.defaultSource !== 'manual' && (
                    <button type="button" className="link" onClick={() => clearManual(f.name)}>
                      Reset to {f.defaultSource}
                    </button>
                  )}
                </div>
                {f.description && <small>{f.description}</small>}
                {multiline ? (
                  <textarea
                    className="mono"
                    rows={Math.min(7, Math.max(2, (isOverridden ? manualValues[f.name] : f.value).split('\n').length))}
                    value={isOverridden ? manualValues[f.name] : f.value}
                    onChange={(e) => setManual(f.name, e.target.value)}
                    aria-label={`Variable ${f.name}`}
                    placeholder={f.required ? 'Required value' : 'Optional value'}
                  />
                ) : (
                  <input
                    value={isOverridden ? manualValues[f.name] : f.value}
                    onChange={(e) => setManual(f.name, e.target.value)}
                    aria-label={`Variable ${f.name}`}
                    placeholder={f.required ? 'Required value' : 'Optional value'}
                  />
                )}
                {isMissing && <small className="error-text">Required — fill this field before copying.</small>}
              </div>
            );
          })}
        </div>

        <div className="fill-preview-col" aria-label="Outgoing prompt preview and review">
          <div className="row-actions">
            <h3>Exact outgoing prompt</h3>
            <span className="spacer" />
            {fill && !fillError && <small>SHA-256 <code>{fill.outgoingHash.slice(0, 12)}...</code></small>}
          </div>

          {fill && !fillError && fill.missingRequired.length > 0 && (
            <div className="prompt-banner prompt-banner-err" role="alert">
              Missing required field(s): <strong>{fill.missingRequired.join(', ')}</strong>. Copy is blocked until filled.
            </div>
          )}

          {fill && !fillError && fill.excerpts.length > 0 && (
            <div className="excerpt-review-list" aria-label="Included source excerpts">
              <strong>Review included excerpts ({fill.excerpts.length})</strong>
              <p className="hint" style={{ margin: '2px 0 6px' }}>
                Whole files are never attached automatically. Review each bounded excerpt below before copying.
              </p>
              {fill.excerpts.map((ex) => (
                <div key={ex.id} className="excerpt-card">
                  <div className="excerpt-head">
                    <code>{`{{${ex.variable}}}`}</code>
                    <span><code>{ex.file}</code> · lines {ex.lineRange} of {ex.totalLines}</span>
                    <small>SHA-256 {ex.sha256.slice(0, 10)}...</small>
                  </div>
                  <pre className="code excerpt-code">{ex.preview}</pre>
                  <label className="ack">
                    <input
                      type="checkbox"
                      checked={reviewedExcerpts[ex.sha256] === true}
                      onChange={(e) => setReviewedExcerpts((prev) => ({ ...prev, [ex.sha256]: e.target.checked }))}
                    />
                    I have reviewed this excerpt from <code>{ex.file}</code> (lines {ex.lineRange}).
                  </label>
                </div>
              ))}
            </div>
          )}

          <textarea
            className="mono outgoing-preview"
            readOnly
            rows={14}
            value={fillError ? '' : (fill?.rendered ?? '')}
            aria-label="Exact outgoing prompt"
          />

          <label className="ack">
            <input
              type="checkbox"
              checked={reviewedOutgoing}
              disabled={!fill || !!fillError || !fill.canCopy}
              onChange={(e) => setReviewedOutgoing(e.target.checked)}
            />
            I have reviewed the exact outgoing prompt above and confirmed it contains no secrets or private data from another client.
          </label>

          <div className="row-actions">
            <button
              type="button"
              className="primary"
              onClick={() => void copyOutgoing()}
              disabled={!canCopyNow || copyBusy}
            >
              {copyBusy ? 'Verifying & recording manifest...' : 'Copy outgoing prompt'}
            </button>
            <small>Manual copy handoff only · Studio sends nothing anywhere</small>
          </div>

          {copyOutcome?.status === 'copied' && (
            <div className="manifest-box" role="status">
              <div>
                <strong>Context manifest recorded</strong>{' '}
                <code>{copyOutcome.manifest.manifestHash.slice(0, 12)}...</code> · r{copyOutcome.manifest.promptRevision} · {copyOutcome.manifest.variables.length} variable(s)
              </div>
              <div className="ok-text">
                <strong>Clipboard confirmed:</strong> exact reviewed prompt (SHA-256 <code>{copyOutcome.outgoingHash.slice(0, 12)}...</code>) was copied to your clipboard.
              </div>
            </div>
          )}

          {copyOutcome?.status === 'manifest-only' && (
            <div className="prompt-banner prompt-banner-warn" role="alert">
              <div>
                <strong>Context manifest recorded (not copied to clipboard):</strong>{' '}
                manifest <code>{copyOutcome.manifest.manifestHash.slice(0, 12)}...</code> was saved, but automatic clipboard access failed. {copyOutcome.reason}
              </div>
              <p className="hint" style={{ margin: '6px 0' }}>
                Copy the verified text below manually (press <strong>Select all text</strong>, then Ctrl+C / Cmd+C):
              </p>
              <div className="row-actions" style={{ marginBottom: 6 }}>
                <button
                  type="button"
                  onClick={() => {
                    manualCopyRef.current?.focus();
                    manualCopyRef.current?.select();
                  }}
                >
                  Select all text
                </button>
                <small>Verified SHA-256 <code>{copyOutcome.outgoingHash.slice(0, 12)}...</code></small>
              </div>
              <textarea
                ref={manualCopyRef}
                className="mono"
                readOnly
                rows={8}
                value={copyOutcome.rendered}
                aria-label="Manual copy outgoing prompt"
              />
            </div>
          )}

          {manifests.length > 0 && (
            <details className="manifest-history">
              <summary>Recent copy manifests ({manifests.length}) — active project &amp; IDs/hashes only</summary>
              <table className="log">
                <thead>
                  <tr><th>When</th><th>Rev</th><th>Sources</th><th>Outgoing hash</th></tr>
                </thead>
                <tbody>
                  {manifests.slice(0, 10).map((m) => (
                    <tr key={m.manifestId}>
                      <td>{new Date(m.time).toLocaleString()}</td>
                      <td>r{m.promptRevision}</td>
                      <td>{m.variables.map((v) => `${v.name}:${v.source}`).join(', ') || 'none'}</td>
                      <td><code>{m.outgoingHash.slice(0, 12)}...</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </div>
      </div>

      {ctxModalOpen && projectId && (
        <ProjectContextModal
          projectId={projectId}
          projectName={projectName ?? projectId}
          initial={projectContext}
          onClose={() => setCtxModalOpen(false)}
          onSaved={async () => {
            setCtxModalOpen(false);
            await onProjectUpdated();
            void runFill(manualValues);
            onNotice({ kind: 'ok', text: 'Project prompt context saved.' });
          }}
        />
      )}
    </div>
  );
}

function ProjectContextModal({
  projectId,
  projectName,
  initial,
  onClose,
  onSaved,
}: {
  projectId: string;
  projectName: string;
  initial: ProjectContextMeta | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [businessType, setBusinessType] = useState(initial?.businessType ?? '');
  const [websiteUrl, setWebsiteUrl] = useState(initial?.websiteUrl ?? '');
  const [repository, setRepository] = useState(initial?.repository ?? '');
  const [approvedRequirementsFile, setApprovedRequirementsFile] = useState(initial?.approvedRequirementsFile ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError('');
    setBusy(true);
    try {
      await api.post(`/api/projects/${projectId}/context`, {
        businessType,
        websiteUrl,
        repository,
        approvedRequirementsFile,
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="proj-ctx-title">
      <div className="modal-body">
        <h2 id="proj-ctx-title">Project prompt context — {projectName}</h2>
        <p className="hint">
          Optional non-secret metadata used to pre-fill prompt variables for this project only. Brand colours and fonts are read automatically from the project&apos;s CSS tokens.
        </p>
        <label className="stack">Business type (<code>{'{{BUSINESS_TYPE}}'}</code>)
          <input value={businessType} onChange={(e) => setBusinessType(e.target.value)} placeholder="e.g. Local bakery, nursery, design studio" />
        </label>
        <label className="stack">Website URL (<code>{'{{WEBSITE_URL}}'}</code>)
          <input value={websiteUrl} onChange={(e) => setWebsiteUrl(e.target.value)} placeholder="https://example.invalid" />
        </label>
        <label className="stack">Repository reference (<code>{'{{REPOSITORY}}'}</code>)
          <input value={repository} onChange={(e) => setRepository(e.target.value)} placeholder="owner/repo (no tokens or credentials)" />
        </label>
        <label className="stack">Approved requirements file (relative path inside project, for <code>{'{{APPROVED_REQUIREMENTS}}'}</code>)
          <input value={approvedRequirementsFile} onChange={(e) => setApprovedRequirementsFile(e.target.value)} placeholder="docs/requirements.md" />
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="row-actions">
          <button type="button" className="primary" onClick={() => void save()} disabled={busy}>Save project context</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
