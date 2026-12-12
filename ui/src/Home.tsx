// The design homepage. Projects, import, the library, prompts and inspiration. The technical
// editor stays one step behind this screen.
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { projectLabel, type ProjectName } from './project-label.ts';
import { requestState } from './request-state.ts';
import { DesignLibrary, type OpenPiece } from './DesignLibrary.tsx';
import { PromptLibraryView } from './PromptLibraryView.tsx';
import type { ProjectContextMeta } from '../../src/core/prompt-vars.ts';

interface Project extends ProjectName { approvedAt: string; astroVersion: string }
interface Req { id: string; reference: string; prompt: string; status: 'open' | 'done' | 'cancelled'; pieceId: string | null }

type HomeView = 'sites' | 'library' | 'prompts' | 'inspiration';

export function Home({ projects, agentsOn, online, onOpen, onImport, onConcept, onEditor, onOpenPiece, projectId, projectName, projectContext, onProjectUpdated, onNotice }: {
  projects: Project[];
  agentsOn: boolean;
  online: boolean;
  onOpen: (id: string) => void;
  onImport: () => void;
  onConcept: (id: string) => void;
  onEditor: () => void;
  onOpenPiece: (piece: OpenPiece) => void;
  projectId: string;
  projectName: string | null;
  projectContext: ProjectContextMeta | null;
  onProjectUpdated: () => Promise<unknown>;
  onNotice: (n: { kind: 'ok' | 'error' | 'info'; text: string } | null) => void;
}) {
  const [view, setView] = useState<HomeView>('sites');
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [requests, setRequests] = useState<Req[]>([]);
  const [prompt, setPrompt] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState('');
  const recent = [...projects].sort((a, b) => b.approvedAt.localeCompare(a.approvedAt)).slice(0, 4);

  useEffect(() => {
    let live = true;
    void (async () => {
      await Promise.all(projects.map(async (p) => {
        try {
          const r = await api.get<{ dataUrl: string | null }>(`/api/projects/${p.id}/thumbnail`);
          if (live && r.dataUrl) setThumbs((t) => ({ ...t, [p.id]: r.dataUrl! }));
        } catch { /* a missing thumbnail is an empty card */ }
      }));
    })();
    return () => { live = false; };
  }, [projects]);

  const loadRequests = async () => {
    const r = await api.get<{ requests: Req[] }>('/api/library/requests');
    setRequests(r.requests);
  };
  useEffect(() => { if (view === 'inspiration') void loadRequests().catch((e: Error) => onNotice({ kind: 'error', text: e.message })); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async () => {
    setBusy('Saving the request...');
    try {
      await api.post('/api/library/requests', { kind: 'component', reference: reference.trim() || prompt.slice(0, 180), prompt });
      setPrompt(''); setReference('');
      await loadRequests();
      onNotice({ kind: 'info', text: 'Request saved. It stays waiting until an agent answers. Studio does not generate it.' });
    } catch (e) { onNotice({ kind: 'error', text: (e as Error).message }); }
    finally { setBusy(''); }
  };

  return (
    <div className="home" data-face="home">
      <header className="home-top">
        <strong>Website Studio</strong>
        <span className="spacer" />
        {!online && <span className="home-offline" role="status">Offline. Local projects, the library and edits on this computer still work. Importing from the web needs a connection.</span>}
        <button type="button" onClick={onEditor}>Technical editor</button>
      </header>
      <div className="home-body">
        <nav className="home-nav" aria-label="Studio">
          <button type="button" aria-pressed={view === 'sites'} onClick={() => setView('sites')}>My websites</button>
          <button type="button" onClick={onImport} title={online ? 'Import a folder, a GitHub repository, or a site you own' : 'A folder on this computer works offline. A web address needs a connection.'}>Import a website</button>
          <button type="button" aria-pressed={view === 'library'} onClick={() => setView('library')}>Component library</button>
          <button type="button" aria-pressed={view === 'inspiration'} onClick={() => setView('inspiration')}>Design inspiration</button>
          <button type="button" aria-pressed={view === 'prompts'} onClick={() => setView('prompts')}>Prompt library</button>
        </nav>

        {view === 'sites' && (
          <div className="home-main">
            <section>
              <h1>My websites</h1>
              <p className="home-lead">Open a site to design on the live page. A new concept is a separate copy, so the original project stays as it is.</p>
              {projects.length === 0 && <p className="hint">No sites yet. Import one to begin.</p>}
              <div className="home-grid">
                {projects.map((p) => (
                  <article key={p.id} className="home-card">
                    <button type="button" className="home-shot" onClick={() => onOpen(p.id)}>
                      {thumbs[p.id] ? <img src={thumbs[p.id]} alt="" /> : <span className="home-shot-empty">No thumbnail yet</span>}
                    </button>
                    <div className="home-card-body">
                      <strong>{projectLabel(p, projects)}</strong>
                      <small>Astro {p.astroVersion}</small>
                      <div className="row-actions">
                        <button type="button" className="primary" onClick={() => onOpen(p.id)}>Open</button>
                        <button type="button" onClick={() => onConcept(p.id)} title="Copies the site into StudioWork without its installed packages. The original is not changed.">New concept</button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
            {recent.length > 0 && (
              <section>
                <h2>Recent</h2>
                <ul className="home-recent">
                  {recent.map((p) => (
                    <li key={p.id}><button type="button" onClick={() => onOpen(p.id)}>{projectLabel(p, projects)} <small>{new Date(p.approvedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small></button></li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {view === 'library' && (
          <div className="home-main home-lib">
            <h1>Component library</h1>
            <p className="home-lead">Studio’s own pieces are here in every project, including variants you save. Open a website to apply one.</p>
            <DesignLibrary activeId={null} pages={[]} route="/" onGoto={() => undefined} onOpen={(piece) => { onOpenPiece(piece); }} />
          </div>
        )}

        {view === 'prompts' && (
          <div className="home-main home-prompts">
            <PromptLibraryView projectId={projectId} projectName={projectName} projectContext={projectContext} selectionContext={null} onProjectUpdated={onProjectUpdated} onNotice={onNotice} />
          </div>
        )}

        {view === 'inspiration' && (
          <div className="home-main">
            <h1>Design inspiration</h1>
            <p className="home-lead">Describe what you want, or paste a reference. Studio stores the words and does not fetch the page. An agent makes an original component. A prompt on its own is not a component.</p>
            <label className="stack">What should it be?
              <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="A brass button with a soft shadow and a press" aria-label="Design request" />
            </label>
            <label className="stack">Reference link, kept as text
              <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="https://example.com" aria-label="Reference link" />
            </label>
            <button type="button" className="primary" disabled={!prompt.trim() || !!busy} onClick={() => void ask()}>{busy || 'Create request'}</button>
            <ul className="home-requests">
              {requests.map((r) => {
                const state = requestState(r.status, r.pieceId, agentsOn);
                return (
                  <li key={r.id}>
                    <strong>{state.label}</strong>
                    <p>{r.prompt.slice(0, 180)}</p>
                    <small>{state.detail}</small>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
