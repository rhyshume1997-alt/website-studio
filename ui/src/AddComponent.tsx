// "Add a component" (slice C3): paste a component, check it, review every file, package and
// warning, approve, and see it in the preview. Also shows the review for reverting an insertion.
import { useState } from 'react';
import { api } from './api.ts';

export interface InsertionReview {
  id: string;
  kind: 'insert' | 'revert';
  summary: string;
  componentName: string;
  usageId: string | null;
  page: string;
  pageDiff: string;
  files: { rel: string; role: string; action: 'create' | 'delete'; content: string | null }[];
  unchangedFiles: string[];
  packages: { name: string; version: string; licence: string; reason: string; warning: string | null }[];
  packageAction: 'install' | 'remove' | 'none';
  existingPackages: string[];
  importLine: string | null;
  usage: string | null;
  hydration: { directive: string | null; reason: string } | null;
  findings: { severity: string; file: string; line: number; detail: string }[];
  notes: string[];
  /** Stage 4 (D-040): what the owner must confirm about their right to use the code. */
  rightsToConfirm?: string[];
}

export interface InsertionEntry {
  id: string; time: string; kind: 'insert' | 'revert'; revertOf: string | null; summary: string; componentName: string; page: string; usageId: string | null;
  status: string; statusDetail: string; packages: { name: string; version: string }[];
}

/** A Studio piece from the library (Stage 3b): added as an Astro component, through the same review. */
export interface PieceToAdd { pieceId: string; name: string; version: number; variantId: string | null; values: Record<string, string> }

interface Props {
  projectId: string;
  /** The selected element the component goes next to; null when reviewing a revert. */
  target: { id: string; label: string } | null;
  /** A revert review to show straight away. */
  initial: InsertionReview | null;
  /** Code to start with, from the owner's library (D-034). */
  prefill?: { code: string; source: string; licence: string };
  /** A Studio piece to add instead of pasted code. */
  piece?: PieceToAdd;
  onClose: () => void;
  /** Called after the files were written, with the saved entry. */
  onApplied: (entry: InsertionEntry, review: InsertionReview) => Promise<void>;
}

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="diff">{diff.split('\n').filter((l) => !l.startsWith('===') && !l.startsWith('Index:')).map((l, i) => (
      <span key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>{l}{'\n'}</span>
    ))}</pre>
  );
}

export function AddComponent({ projectId, target, initial, prefill, piece, onClose, onApplied }: Props) {
  const [code, setCode] = useState(prefill?.code ?? '');
  const [source, setSource] = useState(prefill?.source ?? '');
  const [licence, setLicence] = useState(prefill?.licence ?? '');
  const [position, setPosition] = useState<'before' | 'after' | 'inside'>('after');
  const [text, setText] = useState('');
  const [review, setReview] = useState<InsertionReview | null>(initial);
  const [okFiles, setOkFiles] = useState(false);
  const [okPackages, setOkPackages] = useState(false);
  const [okRights, setOkRights] = useState(false);
  const [author, setAuthor] = useState('');
  const [saveToLibrary, setSaveToLibrary] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const check = async () => {
    if (!target) return;
    setBusy('Checking the code with the site\'s own parser...'); setError(''); setReview(null); setOkFiles(false); setOkPackages(false); setOkRights(false);
    try {
      const r = piece
        ? await api.post<{ insertion: InsertionReview }>(`/api/projects/${projectId}/insert/piece`, {
          pieceId: piece.pieceId, version: piece.version, variantId: piece.variantId, values: piece.values, targetId: target.id, position,
        })
        : await api.post<{ insertion: InsertionReview }>(`/api/projects/${projectId}/insert/plan`, {
          code, targetId: target.id, position, ...(source.trim() ? { source: source.trim() } : {}), ...(licence.trim() ? { licence: licence.trim() } : {}), ...(text.trim() ? { text: text.trim() } : {}),
        });
      setReview(r.insertion);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };

  const cancel = async () => {
    if (review) await api.post(`/api/projects/${projectId}/insertions/${review.id}/discard`).catch(() => undefined);
    onClose();
  };

  const approve = async () => {
    if (!review) return;
    setBusy(review.packageAction === 'install' ? 'Installing packages with npm, then writing the files...' : review.packageAction === 'remove' ? 'Writing the files, then removing packages with npm...' : 'Writing the files...');
    setError('');
    try {
      const r = await api.post<{ insertion: InsertionEntry }>(`/api/projects/${projectId}/insertions/${review.id}/apply`, { approveFiles: okFiles, approvePackages: okPackages, ...(needsRights ? { confirmRights: okRights } : {}) });
      // Stage 4 (D-040): keep the pasted code in the library with where it came from, its licence,
      // its author and the packages it needs. The page change is already saved either way.
      if (saveToLibrary && !piece && review.kind === 'insert') {
        setBusy('Saved. Keeping a copy in your library...');
        try {
          await api.post('/api/library/pieces', {
            name: review.componentName, kind: 'component', content: { code }, madeFrom: source.trim() || undefined, licence: licence.trim() || undefined,
            author: author.trim() || undefined, dependencies: [...review.packages.map((p) => p.name), ...review.existingPackages],
          });
        } catch (e) { setError(`Added to the page, but not saved to the library: ${(e as Error).message}`); }
      }
      setBusy('Saved. Reloading the preview to check it...');
      await onApplied(r.insertion, review);
    } catch (e) { setError((e as Error).message); setBusy(''); }
  };

  const needsPackages = review ? review.packageAction !== 'none' : false;
  const needsRights = !!review && review.kind === 'insert' && (review.rightsToConfirm?.length ?? 0) > 0;
  const warnings = review ? review.findings.filter((f) => f.severity === 'warn') : [];
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="add-title">
      <div className="modal-body wide">
        <h2 id="add-title">{initial?.kind === 'revert' ? `Revert: remove ${initial.componentName}` : piece ? `Add ${piece.name} to the page` : 'Add a component'}</h2>
        {!initial && (
          <>
            {piece ? (
              <p className="hint">Adds the Studio piece <strong>{piece.name}</strong> (v{piece.version}{piece.variantId ? ', your saved variant' : Object.keys(piece.values).length ? `, with ${Object.keys(piece.values).length} changed ${Object.keys(piece.values).length === 1 ? 'value' : 'values'}` : ''}) as an Astro component: its markup and a scoped style (a shader piece also gets Studio's small drawing script, flagged below). No packages. You see every change before anything is written.</p>
            ) : (<>
              <p className="hint">Paste a React component (one <code>.tsx</code> file), or a whole shadcn-style registry item (JSON with a <code>files</code> list). Studio reads it as text and runs nothing until you approve. Code from 21st.dev: open it while signed in, copy it, and paste it here.</p>
              <label className="stack">Component code
                <textarea className="mono" rows={10} value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} aria-label="Component code" />
              </label>
              <div className="row-fields">
                <label className="stack">Where it came from <small>(optional)</small><input value={source} onChange={(e) => setSource(e.target.value)} aria-label="Where it came from" /></label>
                <label className="stack">Licence <small>(optional)</small><input value={licence} onChange={(e) => setLicence(e.target.value)} aria-label="Licence" /></label>
                <label className="stack">Author <small>(optional)</small><input value={author} onChange={(e) => setAuthor(e.target.value)} aria-label="Author" /></label>
              </div>
              <label className="ack"><input type="checkbox" checked={saveToLibrary} onChange={(e) => setSaveToLibrary(e.target.checked)} aria-label="Also keep it in my library" aria-describedby="keep-details" /> Also keep it in my library <small id="keep-details">(with where it came from, its licence, author and the packages it needs)</small></label>
            </>)}
            <fieldset className="row-fields">
              <legend>Put it {target ? <>next to <code>{target.label}</code></> : ''}</legend>
              {(['before', 'after', 'inside'] as const).map((p) => (
                <label key={p}><input type="radio" name="position" checked={position === p} onChange={() => setPosition(p)} /> {p === 'before' ? 'Above' : p === 'after' ? 'Below' : 'Inside, at the end'}</label>
              ))}
            </fieldset>
            {!piece && <label className="stack">Text between its tags <small>(optional)</small><input value={text} onChange={(e) => setText(e.target.value)} aria-label="Text between its tags" /></label>}
            <div className="row-actions">
              <button type="button" className="primary" onClick={() => void check()} disabled={(!piece && !code.trim()) || !!busy || !target}>Check</button>
              <button type="button" onClick={() => void cancel()}>Close</button>
            </div>
          </>
        )}
        {busy && <p className="busy" role="status">{busy}</p>}
        {error && <p className="error-text" role="alert">{error}</p>}

        {review && (
          <div className="insert-review">
            <h3>{review.summary}</h3>
            {review.notes.map((n, i) => <p key={i} className="hint">{n}</p>)}
            {warnings.length > 0 && (
              <div className="warn-box">
                <strong>Check these before approving</strong>
                <ul>{warnings.map((f, i) => <li key={i}><code>{f.file}:{f.line}</code> {f.detail}</li>)}</ul>
              </div>
            )}
            {review.files.map((f) => (
              <div key={f.rel} className="diff-file">
                <div className="diff-head"><code>{f.rel}</code> <span className={f.action === 'create' ? 'ok-text' : 'error-text'}>{f.action === 'create' ? 'new file' : 'deleted'}</span> <small>{f.role}</small></div>
                {f.content !== null && <pre className="code new-file">{f.content}</pre>}
              </div>
            ))}
            {review.unchangedFiles.length > 0 && <p className="hint">Already in the project with the same content, so not written again: {review.unchangedFiles.join(', ')}</p>}
            <div className="diff-file">
              <div className="diff-head"><code>{review.page}</code> <small>{review.kind === 'insert' ? `import and usage: ${review.usage ?? ''}` : 'remove the usage and its import'}</small></div>
              <DiffView diff={review.pageDiff} />
            </div>
            {needsPackages && (
              <div className="diff-file">
                <div className="diff-head"><strong>{review.packageAction === 'install' ? 'Packages to install' : 'Packages to remove'}</strong> <small>{review.packageAction === 'install' ? 'npm install --save-exact --ignore-scripts: package scripts never run' : 'package.json and the lockfile go back to how they were'}</small></div>
                <table className="log">
                  <thead><tr><th>Package</th><th>Exact version</th><th>Licence</th><th>Why</th></tr></thead>
                  <tbody>{review.packages.map((p) => <tr key={p.name}><td><code>{p.name}</code></td><td>{p.version}</td><td className={p.warning ? 'warn-text' : ''} title={p.warning ?? ''}>{p.licence}{p.warning ? ' (check)' : ''}</td><td>{p.reason}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {review.existingPackages.length > 0 && <p className="hint">Uses packages the project already has: {review.existingPackages.join(', ')}</p>}
            <label className="ack"><input type="checkbox" checked={okFiles} onChange={(e) => setOkFiles(e.target.checked)} /> I have read {review.kind === 'insert' ? 'every new file' : 'every file change'} and the page change above.</label>
            {needsRights && <label className="ack"><input type="checkbox" checked={okRights} onChange={(e) => setOkRights(e.target.checked)} /> I have the right to use this code on this site ({review.rightsToConfirm!.length === 1 ? 'see the note above' : 'see the notes above'}).</label>}
            {needsPackages && <label className="ack"><input type="checkbox" checked={okPackages} onChange={(e) => setOkPackages(e.target.checked)} /> {review.packageAction === 'install' ? `Install ${review.packages.map((p) => `${p.name}@${p.version}`).join(', ')} with npm.` : `Remove ${review.packages.map((p) => p.name).join(', ')} and put package.json and the lockfile back.`}</label>}
            <div className="row-actions">
              <button type="button" className="primary" onClick={() => void approve()} disabled={!okFiles || (needsPackages && !okPackages) || (needsRights && !okRights) || !!busy}>{review.kind === 'insert' ? 'Approve and add' : 'Approve revert'}</button>
              <button type="button" onClick={() => void cancel()} disabled={!!busy}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
