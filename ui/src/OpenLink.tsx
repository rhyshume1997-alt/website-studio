// "Open from a link" (D-032): paste a GitHub repository or a live website address. Studio makes a
// new, isolated copy (or rebuilds the live pages as an Astro project), then hands the folder to the
// normal check-and-approve step.
import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';

interface Source { kind: 'repo'; label: string; branch: string | null; subdir: string | null }
interface Site { kind: 'website'; url: string; host: string }
interface Resolved { source: Source | Site; linkedRepo?: string | null }
interface Job {
  id: string; kind: 'repo' | 'website'; label: string; folder: string;
  status: 'running' | 'needs-choice' | 'done' | 'failed';
  steps: { name: string; state: 'waiting' | 'running' | 'done' | 'failed' | 'skipped'; detail: string }[];
  choices: string[]; root: string | null; notes: string[]; error: string | null;
}

const MARK: Record<Job['steps'][number]['state'], string> = { waiting: '·', running: '…', done: '✓', failed: '✗', skipped: '–' };

export function OpenLink({ onReady, agent = false }: { onReady: (root: string) => void; agent?: boolean }) {
  const [link, setLink] = useState('');
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [parent, setParent] = useState('');
  const [repo, setRepo] = useState('');
  const [pages, setPages] = useState('10');
  const [owns, setOwns] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState('');
  const timer = useRef<number | null>(null);

  useEffect(() => { void api.get<{ parent: string }>('/api/imports/settings').then((r) => setParent(r.parent)).catch(() => undefined); }, []);
  useEffect(() => () => { if (timer.current) window.clearInterval(timer.current); }, []);

  const follow = (j: Job) => {
    setJob(j);
    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(async () => {
      try {
        const r = await api.get<{ job: Job }>(`/api/imports/${j.id}`);
        setJob(r.job);
        if (r.job.status !== 'running') {
          if (timer.current) window.clearInterval(timer.current);
          timer.current = null;
          if (r.job.status === 'done' && r.job.root) onReady(r.job.root);
        }
      } catch (e) { setError((e as Error).message); }
    }, 1000);
  };

  const check = async () => {
    setError(''); setResolved(null); setJob(null); setOwns(false);
    try { const r = await api.post<Resolved>('/api/imports/resolve', { link }); setResolved(r); setRepo(''); } catch (e) { setError((e as Error).message); }
  };
  const start = async (mode: 'repo' | 'rebuild') => {
    setError('');
    try { const r = await api.post<{ job: Job }>('/api/imports/start', { link, mode, ...(mode === 'rebuild' ? { maxPages: Number(pages), confirmOwnership: owns } : {}) }); follow(r.job); } catch (e) { setError((e as Error).message); }
  };
  const linkRepo = async (value: string | null) => {
    setError('');
    if (!resolved || resolved.source.kind !== 'website') return;
    try {
      const r = await api.post<{ linkedRepo: string | null }>('/api/imports/link', { site: link, repo: value });
      setResolved({ ...resolved, linkedRepo: r.linkedRepo });
      return true;
    } catch (e) { setError((e as Error).message); return false; }
  };
  const choose = async (app: string) => {
    if (!job) return;
    try { const r = await api.post<{ job: Job }>(`/api/imports/${job.id}/choose`, { app }); follow(r.job); } catch (e) { setError((e as Error).message); }
  };

  const busy = job?.status === 'running';
  const src = resolved?.source;
  return (
    <div className="open-link">
      <p className="hint">Paste a GitHub repository (for example <code>https://github.com/you/your-site</code>) or the address of a live website. Studio makes a new copy in <code>{parent || 'your StudioWork folder'}</code> and never changes the original.</p>
      <label className="stack">Link
        <input value={link} onChange={(e) => { setLink(e.target.value); setResolved(null); }} placeholder="https://github.com/you/your-site or https://yoursite.co.uk" aria-label="Link" disabled={busy} />
      </label>
      <div className="row-actions">
        <button type="button" className="primary" onClick={() => void check()} disabled={!link.trim() || busy}>Check link</button>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}

      {src?.kind === 'repo' && !job && (
        <div className="approve">
          <p>GitHub repository <code>{src.label}</code>{src.branch ? <> on branch <code>{src.branch}</code></> : ''}{src.subdir ? <>, site in <code>{src.subdir}</code></> : ''}.</p>
          <ul>
            <li>{agent ? "Copies the latest version only, without the owner's GitHub sign-in, so only public repositories work." : 'Copies the latest version only, with git and your normal GitHub sign-in.'}</li>
            <li>Removes the push link, so nothing can be pushed from the copy by mistake.</li>
            <li>Leaves out <code>.env</code> files, keys, credential files and deployment links.</li>
            <li>Installs packages with <code>--ignore-scripts</code>: package scripts never run.{agent ? " If the repository is not on the owner's list, this waits until the owner allows the copy." : ''}</li>
          </ul>
          <button type="button" className="primary" onClick={() => void start('repo')}>Copy and set up</button>
        </div>
      )}

      {src?.kind === 'website' && !job && (
        <div className="approve">
          <p>Website <code>{src.host}</code>.</p>
          {resolved?.linkedRepo ? (
            <div className="choice">
              <p><strong>Built from</strong> <code>{resolved.linkedRepo}</code></p>
              <div className="row-actions">
                <button type="button" className="primary" onClick={() => void start('repo')}>Copy this repository and set up</button>
                <button type="button" onClick={() => void linkRepo(null)}>Forget this link</button>
              </div>
            </div>
          ) : agent ? null : (
            <div className="choice">
              <p><strong>Is it built from a GitHub repository?</strong> Studio edits the real code, so this is the best option. Studio remembers it for next time.</p>
              <label className="stack">Repository link
                <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/you/your-site" aria-label="Repository link" />
              </label>
              <button type="button" className="primary" disabled={!repo.trim()} onClick={() => void (async () => { if (await linkRepo(repo.trim())) await start('repo'); })()}>Remember and copy it</button>
            </div>
          )}
          <div className="choice">
            <p><strong>No code? Rebuild it from the live pages.</strong> Studio reads the public pages in a browser and turns them into a new Astro project you can edit. Scripts are left out, so menus, sliders and forms will need rebuilding. Analytics and posts are refused while reading.</p>
            <label className="stack">Pages to rebuild (1 to 30)
              <input type="number" min={1} max={30} value={pages} onChange={(e) => setPages(e.target.value)} aria-label="Pages to rebuild" />
            </label>
            <label className="ack"><input type="checkbox" checked={owns} onChange={(e) => setOwns(e.target.checked)} /> I own this site, or have the owner's permission to copy its content.</label>
            <button type="button" onClick={() => void start('rebuild')} disabled={!owns}>Rebuild as an Astro project</button>
          </div>
        </div>
      )}

      {job && (
        <div className="import-job" role="status">
          <p><strong>{job.kind === 'repo' ? 'Copying' : 'Rebuilding'} {job.label}</strong> into <code>{job.folder}</code></p>
          <ol className="steps">
            {job.steps.map((s) => <li key={s.name} className={`step-${s.state}`}><span aria-hidden="true">{MARK[s.state]}</span> {s.name}{s.detail ? <small> {s.detail}</small> : null}</li>)}
          </ol>
          {job.status === 'needs-choice' && (
            <div className="choice">
              <p>This repository has more than one Astro site. Which one?</p>
              <div className="row-actions">{job.choices.map((c) => <button key={c} type="button" onClick={() => void choose(c)}>{c || 'The top folder'}</button>)}</div>
            </div>
          )}
          {job.notes.map((n, i) => <p key={i} className="hint">{n}</p>)}
          {job.status === 'failed' && <p className="error-text" role="alert">{job.error}</p>}
          {job.status === 'done' && <p className="ok-text">Ready. Check the folder below, then approve it.</p>}
        </div>
      )}
    </div>
  );
}
