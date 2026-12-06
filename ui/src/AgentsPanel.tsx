// Agent access settings for the owner (D-033): the list of sources whose code agents may run
// without asking, and the copies Studio made, with who may use each one.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';

interface Copy {
  path: string; by: 'owner' | 'agent'; kind: 'repo' | 'website'; source: string; made: string; agents: 'no' | 'waiting' | 'yes'; present: boolean;
  allowedBy: 'source' | 'owner' | 'rebuilt' | null; packagesWaiting: boolean; installing: boolean; installError: string | null;
}
interface Access { on: boolean; workFolder: string; sources: string[]; copies: Copy[] }

const STATE: Record<Copy['agents'], string> = {
  yes: 'Agents can use and run it',
  waiting: 'Waiting for you: an agent made it from a source not on your list',
  no: 'Yours only',
};

export function AgentsPanel({ onClose }: { onClose: () => void }) {
  const [access, setAccess] = useState<Access | null>(null);
  const [sources, setSources] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api.get<Access>('/api/agent-access');
      setAccess(r);
      setSources(r.sources.join('\n'));
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // While packages are being installed for a copy the owner allowed, check every second until it is ready.
  const installing = (access?.copies ?? []).some((c) => c.installing);
  useEffect(() => {
    if (!installing) return;
    const t = window.setInterval(() => void load(), 1000);
    return () => window.clearInterval(t);
  }, [installing, load]);

  const saveSources = async () => {
    setError(''); setSaved('');
    try {
      const r = await api.post<{ sources: string[]; backToWaiting: string[] }>('/api/agent-access/sources', { sources: sources.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) });
      setSources(r.sources.join('\n'));
      setSaved(`${r.sources.length ? `Saved ${r.sources.length} source(s).` : 'Saved: no sources, so every agent import of a repository waits for you.'}${r.backToWaiting.length ? ` ${r.backToWaiting.length} copy(ies) from removed sources now wait for you again, and were stopped.` : ''}`);
      await load();
    } catch (e) { setError((e as Error).message); }
  };
  const setCopy = async (path: string, agents: 'yes' | 'no') => {
    setError(''); setSaved('');
    try { await api.post('/api/agent-access/copy', { path, agents }); await load(); } catch (e) { setError((e as Error).message); }
  };

  const copies = access?.copies ?? [];
  const waiting = copies.filter((c) => c.agents === 'waiting' && c.present);
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="agents-title">
      <div className="modal-body agents-panel">
        <h2 id="agents-title">Agents</h2>
        <p className="hint">Agents can open sites from a link into <code>{access?.workFolder ?? 'StudioWork'}</code>, edit those copies and approve their own changes. Starting a copy runs that site's own code on this computer, so a copy only installs its packages and runs if it came from a source on your list, or once you allow it here. A site an agent rebuilds from its live pages runs if Studio's check finds only Studio's own generated code.</p>
        {error && <p className="error-text" role="alert">{error}</p>}

        <section>
          <h3>Sources agents may run without asking</h3>
          <p className="hint">One per line: a GitHub account (<code>your-name</code>) or one repository (<code>your-name/your-site</code>). Agent copies from anywhere else wait for you.</p>
          <textarea className="value" rows={4} value={sources} onChange={(e) => setSources(e.target.value)} aria-label="Sources agents may run without asking" />
          <div className="row-actions">
            <button type="button" className="primary" onClick={() => void saveSources()}>Save sources</button>
            {saved && <span className="ok-text" role="status">{saved}</span>}
          </div>
        </section>

        <section>
          <h3>Copies {waiting.length > 0 && <span className="badge badge-warn">{waiting.length} waiting</span>}</h3>
          {copies.length === 0 ? <p className="hint">No copies yet.</p> : (
            <ul className="list agent-copies">
              {copies.map((c) => (
                <li key={c.path} className={`agent-copy agent-copy-${c.agents}`}>
                  <div><code>{c.path}</code></div>
                  <div><small>{c.kind === 'repo' ? 'Repository' : 'Rebuilt site'} <code>{c.source}</code>, made by {c.by === 'agent' ? 'an agent' : 'you'}.</small></div>
                  {c.installError && <div className="error-text">Installing its packages failed: {c.installError}</div>}
                  {c.present ? c.installing ? <div className="row-actions"><span role="status">Installing its packages (scripts never run)…</span></div> : <div className="row-actions">
                    <span>{STATE[c.agents]}{c.agents === 'yes' && c.allowedBy === 'source' ? ' (its source is on your list)' : ''}{c.agents === 'yes' && c.allowedBy === 'rebuilt' ? ' (Studio generated its code)' : ''}{c.agents === 'waiting' && c.packagesWaiting ? '. Its packages are installed when you allow it.' : ''}</span>
                    {c.agents === 'waiting' && <button type="button" className="primary" onClick={() => void setCopy(c.path, 'yes')}>Allow its code to run</button>}
                    {c.agents === 'no' && <button type="button" onClick={() => void setCopy(c.path, 'yes')}>Let agents use it</button>}
                    {c.agents === 'yes' && <button type="button" onClick={() => void setCopy(c.path, 'no')}>{c.by === 'owner' ? 'Stop agents using it' : 'Withdraw (stops its preview)'}</button>}
                  </div> : <div className="hint">This folder has been removed or replaced since Studio made it, so agents cannot use it.</div>}
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="row-actions">
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
