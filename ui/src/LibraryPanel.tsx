// The owner's library (D-034): colours, fonts, heading styles, components, animations and shaders,
// saved from the owner's own sites or made new by an agent "in the style of" something the owner saw.
// Every version is kept. Nothing here runs: components go through the reviewed drop-in, and colours
// and fonts become ordinary edits on the selected element, which the owner approves as usual.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import { CATEGORIES, searchPieces, type Category } from '../../src/core/library-search.ts';
import type { StudioPieceContent } from '../../src/core/studio-piece.ts';
import { PiecePreview, Workshop } from './Workshop.tsx';
import { shrinkScreenshot } from './screenshot.ts';

type Kind = 'colour' | 'font' | 'header' | 'component' | 'animation' | 'shader' | 'piece';
type Content =
  | { kind: 'colour'; value: string }
  | { kind: 'font' | 'header'; styles: Record<string, string>; sample: string }
  | { kind: 'component' | 'animation' | 'shader'; code: string }
  | StudioPieceContent;
interface Version { n: number; made: string; by: 'owner' | 'agent'; note: string }
interface Variant { id: string; name: string; version: number; values: Record<string, string>; made: string }
interface Piece { id: string; name: string; kind: Kind; madeFrom: string | null; by: 'owner' | 'agent'; made: string; favourite: boolean; retired: boolean; requestId: string | null; versions: Version[]; category: Category | null; tags: string[]; licence: string; variants: Variant[]; author?: string; dependencies?: string[] }
interface Request { id: string; kind: Kind; reference: string; prompt: string; made: string; status: 'open' | 'done' | 'cancelled'; pieceId: string | null; screenshots?: { n: number; width: number; height: number }[] }
interface LogEntry { time: string; who: 'owner' | 'agent'; action: string; id: string; kind?: Kind; version?: number }
interface Lib { pieces: Piece[]; requests: Request[]; history: LogEntry[] }

export interface LibrarySelection { label: string; computed: Record<string, string>; text: string }

const KINDS: { kind: Kind; label: string }[] = [
  { kind: 'colour', label: 'Colours' }, { kind: 'font', label: 'Fonts' }, { kind: 'header', label: 'Headings' },
  { kind: 'component', label: 'Components' }, { kind: 'animation', label: 'Animations' }, { kind: 'shader', label: 'Shaders' },
  { kind: 'piece', label: 'Studio pieces' },
];
const ONE: Record<Kind, string> = { colour: 'colour', font: 'font', header: 'heading style', component: 'component', animation: 'animation', shader: 'shader', piece: 'Studio piece' };
type Tab = 'all' | Kind | 'favourites' | 'requests' | 'history';
const CODE: Kind[] = ['component', 'animation', 'shader'];
const ACTION: Record<string, string> = { add: 'saved', version: 'new version of', update: 'changed', remove: 'removed', restore: 'restored', ask: 'asked for', cancel: 'cancelled the request for', reopen: 'asked again for', fulfil: 'made', variant: 'saved a variant of', 'variant-remove': 'removed a variant of', screenshot: 'added a screenshot to the request for', 'screenshot-remove': 'removed a screenshot from the request for' };
const categoryLabel = (c: Category | null) => CATEGORIES.find((x) => x.id === c)?.label ?? 'No category';
const HEADING_PROPS = ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-transform', 'color'];
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const transparent = (c: string | undefined) => !c || c === 'transparent' || /^rgba\([^)]*,\s*0\)$/.test(c);
/** React style objects (never style="" text): values were checked by the service before they were saved. */
const cssObject = (styles: Record<string, string>) => Object.fromEntries(Object.entries(styles).map(([k, v]) => [k.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase()), v]));

interface Props {
  selection: LibrarySelection | null;
  canUseCode: boolean;
  onClose: () => void;
  /** Applies styles to the selected element as ordinary edits; resolves to a message for the owner. */
  onUseStyles: (styles: Record<string, string>, what: string) => Promise<string>;
  /** Opens the reviewed drop-in with this code. */
  onUseCode: (code: string, source: string) => void;
  /** Opens the prompt library (P2), the Library window's "Prompts" section. */
  onOpenPrompts: () => void;
  /** Opens the reviewed drop-in with a Studio piece (Stage 3b). Only usable when canUseCode is true. */
  onUsePiece: (p: { pieceId: string; name: string; version: number; variantId: string | null; values: Record<string, string> }) => void;
}

function Preview({ content }: { content: Content | null }) {
  if (!content) return <div className="lib-preview">Loading...</div>;
  if (content.kind === 'piece') return <div className="lib-preview lib-piece"><PiecePreview content={content} title="Preview" height={400} /></div>;
  if (content.kind === 'colour') return <div className="lib-preview lib-swatch" style={{ background: content.value }} aria-label={`Colour ${content.value}`}><span>{content.value}</span></div>;
  if ('styles' in content) return (
    <div className="lib-preview">
      <div className="lib-sample" style={cssObject(content.styles)}>{content.sample}</div>
      <small className="lib-values">{Object.entries(content.styles).map(([k, v]) => `${k}: ${v}`).join(' · ')}</small>
    </div>
  );
  return (
    <div className="lib-preview">
      <pre className="lib-code">{content.code.slice(0, 1200)}{content.code.length > 1200 ? '\n...' : ''}</pre>
    </div>
  );
}

function Card({ piece, selection, canUseCode, onUseStyles, onUseCode, onChanged, setMessage, onWorkshop }: { piece: Piece; onChanged: () => void; setMessage: (m: string) => void; onWorkshop: (piece: Piece, n: number, content: StudioPieceContent) => void } & Omit<Props, 'onClose'>) {
  const latest = piece.versions.at(-1)?.n ?? 1;
  const [n, setN] = useState(latest);
  const [content, setContent] = useState<Content | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [category, setCategory] = useState<string>(piece.category ?? '');
  const [tags, setTags] = useState(piece.tags.join(', '));
  const [licence, setLicence] = useState(piece.licence);
  const [source, setSource] = useState(piece.madeFrom ?? '');
  useEffect(() => { setN(piece.versions.at(-1)?.n ?? 1); }, [piece.versions]);
  useEffect(() => {
    let live = true;
    setContent(null);
    api.get<{ content: Content }>(`/api/library/pieces/${piece.id}/versions/${n}`).then((r) => { if (live) setContent(r.content); }).catch((e: Error) => { if (live) setMessage(e.message); });
    return () => { live = false; };
  }, [piece.id, n, setMessage]);

  const change = async (body: Record<string, unknown>): Promise<boolean> => { try { await api.post(`/api/library/pieces/${piece.id}`, body); onChanged(); return true; } catch (e) { setMessage((e as Error).message); return false; } };
  const startEdit = () => { setCategory(piece.category ?? ''); setTags(piece.tags.join(', ')); setLicence(piece.licence); setSource(piece.madeFrom ?? ''); setEditing(true); };
  const saveDetails = async () => { if (await change({ category: category || null, tags, licence, madeFrom: source })) { setEditing(false); setMessage(`Saved the details of ${piece.name}.`); } };
  const use = async (styles: Record<string, string>, what: string) => {
    if (!selection) { setMessage('Pick something in your page first, then press this again.'); return; }
    setBusy(true);
    try { setMessage(await onUseStyles(styles, what)); } finally { setBusy(false); }
  };
  const v = piece.versions.find((x) => x.n === n);
  return (
    <article className={`lib-card${piece.retired ? ' retired' : ''}`} aria-label={piece.name}>
      <Preview content={content} />
      <div className="lib-card-head">
        <strong>{piece.name}</strong>
        <button type="button" className="link" onClick={() => void change({ favourite: !piece.favourite })} aria-pressed={piece.favourite} aria-label={piece.favourite ? 'Remove from favourites' : 'Add to favourites'}>{piece.favourite ? '★' : '☆'}</button>
      </div>
      <small className="hint">
        {ONE[piece.kind]} · {piece.by === 'agent' ? 'made by an agent' : 'yours'}{piece.madeFrom ? ` · from: ${piece.madeFrom.slice(0, 80)}` : ''}
      </small>
      <small className="lib-meta" aria-label={`Details of ${piece.name}`}>
        <span>{categoryLabel(piece.category)}</span> · <span>Licence: {piece.licence}</span>
        {piece.author && <> · <span>By {piece.author}</span></>}
        {piece.dependencies && piece.dependencies.length > 0 && <> · <span>Needs: {piece.dependencies.join(', ')}</span></>}
        {piece.tags.length > 0 && <span className="lib-tags">{piece.tags.map((t) => <span key={t} className="lib-tag">{t}</span>)}</span>}
      </small>
      {editing && (
        <div className="lib-details" role="group" aria-label={`Edit details of ${piece.name}`}>
          <label className="stack">Category
            <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
              <option value="">No category</option>
              {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </label>
          <label className="stack">Tags <small>(commas between)</small><input value={tags} onChange={(e) => setTags(e.target.value)} aria-label="Tags" /></label>
          <label className="stack">Licence<input value={licence} onChange={(e) => setLicence(e.target.value)} aria-label="Licence" /></label>
          <label className="stack">Source <small>(where it came from)</small><input value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source" /></label>
          <div className="lib-actions">
            <button type="button" className="primary" onClick={() => void saveDetails()}>Save details</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}
      {piece.versions.length > 1 && (
        <label className="field-inline">Version
          <select value={n} onChange={(e) => setN(Number(e.target.value))} aria-label={`Version of ${piece.name}`}>
            {piece.versions.map((x) => <option key={x.n} value={x.n}>v{x.n} · {when(x.made)}{x.note ? ` · ${x.note.slice(0, 30)}` : ''}</option>)}
          </select>
        </label>
      )}
      {v?.note && piece.versions.length === 1 && <small className="hint">{v.note}</small>}
      {piece.kind === 'piece' && piece.variants.length > 0 && <small className="hint">{piece.variants.length} {piece.variants.length === 1 ? 'variant' : 'variants'}: {piece.variants.map((x) => x.name).join(', ').slice(0, 120)}</small>}
      {!piece.retired && content && (
        <div className="lib-actions">
          {content.kind === 'colour' && <>
            <button type="button" disabled={busy} onClick={() => void use({ color: content.value }, `${piece.name} as text colour`)}>Use as text colour</button>
            <button type="button" disabled={busy} onClick={() => void use({ 'background-color': content.value }, `${piece.name} as background`)}>Use as background</button>
          </>}
          {'styles' in content && <button type="button" disabled={busy} onClick={() => void use(content.styles, piece.name)}>Use on selected</button>}
          {content.kind === 'piece' && <button type="button" className="primary" onClick={() => onWorkshop(piece, n, content)}>Open in workshop</button>}
          {'code' in content && <>
            <button type="button" disabled={!canUseCode} title={canUseCode ? '' : 'Start the dev server and pick where it goes in your page first'} onClick={() => onUseCode(content.code, `Library: ${piece.name} v${n}`)}>See it in my page</button>
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(content.code); setMessage('Code copied.'); }}>Copy code</button>
          </>}
          {!editing && <button type="button" onClick={startEdit}>Edit details</button>}
          <button type="button" className="link" onClick={() => void change({ retired: true })}>Remove</button>
        </div>
      )}
      {piece.retired && <div className="lib-actions"><button type="button" onClick={() => void change({ retired: false })}>Put it back</button></div>}
    </article>
  );
}

export function LibraryPanel(props: Props) {
  const { selection, onClose } = props;
  const [lib, setLib] = useState<Lib | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [message, setMessage] = useState('');
  const [form, setForm] = useState<'' | 'ask' | 'own'>('');
  const [kind, setKind] = useState<Kind>('component');
  const [reference, setReference] = useState('');
  const [prompt, setPrompt] = useState('');
  const [shots, setShots] = useState<File[]>([]);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category | 'none' | ''>('');
  const [workshop, setWorkshop] = useState<{ piece: Piece; n: number; content: StudioPieceContent } | null>(null);

  const load = useCallback(async () => {
    try { setLib(await api.get<Lib>('/api/library')); } catch (e) { setMessage((e as Error).message); }
  }, []);
  // Reload on opening and whenever the section changes, so History and Requests show what happened since.
  useEffect(() => { void load(); }, [load, tab]);
  // While a request is open, look every few seconds for an agent's answer.
  const open = (lib?.requests ?? []).some((r) => r.status === 'open');
  useEffect(() => {
    if (!open) return;
    const t = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(t);
  }, [open, load]);

  const save = async (body: Record<string, unknown>, done: string) => {
    setMessage('');
    try { await api.post('/api/library/pieces', body); setMessage(done); await load(); } catch (e) { setMessage((e as Error).message); }
  };
  const saveFromSite = async (what: 'text' | 'background' | 'font' | 'heading') => {
    if (!selection) return;
    const c = selection.computed;
    const sample = selection.text.trim().slice(0, 120);
    const from = `My site: ${selection.label}${sample ? ` "${sample.slice(0, 40)}"` : ''}`;
    if (what === 'text') await save({ kind: 'colour', name: `Text colour ${c.color}`, content: { value: c.color }, madeFrom: from }, 'Saved the text colour.');
    if (what === 'background') await save({ kind: 'colour', name: `Background ${c['background-color']}`, content: { value: c['background-color'] }, madeFrom: from }, 'Saved the background colour.');
    if (what === 'font') await save({ kind: 'font', name: (c['font-family'] ?? 'Font').split(',')[0].replace(/["']/g, '').trim(), content: { styles: { 'font-family': c['font-family'], 'font-weight': c['font-weight'] }, sample: sample || undefined }, madeFrom: from }, 'Saved the font.');
    if (what === 'heading') {
      const styles = Object.fromEntries(HEADING_PROPS.filter((p) => c[p] && c[p] !== 'normal' && c[p] !== 'none').map((p) => [p, c[p]]));
      await save({ kind: 'header', name: `${selection.label} style`, content: { styles, sample: sample || undefined }, madeFrom: from }, 'Saved the heading style.');
    }
  };
  const ask = async () => {
    setMessage('');
    try {
      const r = await api.post<{ request: Request }>('/api/library/requests', { kind, reference, prompt });
      // Stage 4 (D-040): screenshots go up one at a time, re-encoded and shrunk by this browser first.
      const problems: string[] = [];
      for (const f of shots) {
        try { await api.post(`/api/library/requests/${r.request.id}/screenshots`, { image: await shrinkScreenshot(f) }); } catch (e) { problems.push((e as Error).message); }
      }
      setReference(''); setPrompt(''); setShots([]); setForm(''); setTab('requests');
      setMessage(`Asked${shots.length ? ` with ${shots.length - problems.length} of ${shots.length} screenshot${shots.length === 1 ? '' : 's'}` : ''}. An agent with access to Studio can answer it, or press "Copy for an agent" and paste it into any AI chat, then paste the answer back with "Add my own".${problems.length ? ` Not attached: ${problems.join('; ')}` : ''}`);
      await load();
    } catch (e) { setMessage((e as Error).message); }
  };
  const addStarters = async () => {
    setMessage('');
    try {
      const r = await api.post<{ added: string[] }>('/api/library/starters', {});
      setMessage(r.added.length ? `Added ${r.added.length} Studio ${r.added.length === 1 ? 'piece' : 'pieces'}: ${r.added.join(', ')}.` : 'You already have all the Studio starter pieces.');
      setTab('piece'); await load();
    } catch (e) { setMessage((e as Error).message); }
  };
  const addOwn = async () => {
    if (kind === 'piece') {
      let content: unknown;
      try { content = JSON.parse(value); } catch { setMessage('A Studio piece is one JSON object with html, css and params.'); return; }
      await save({ kind, name, content }, `Saved ${name}.`);
      setName(''); setValue(''); setForm('');
      return;
    }
    const content = kind === 'colour' ? { value } : kind === 'font' ? { styles: { 'font-family': value } } : kind === 'header' ? { styles: Object.fromEntries(value.split(';').map((d) => d.split(':').map((s) => s.trim())).filter((d) => d.length === 2 && d[0])) } : { code: value };
    await save({ kind, name, content }, `Saved ${name}.`);
    setName(''); setValue(''); setForm('');
  };
  const copyRequest = async (id: string) => {
    try {
      const r = await api.get<{ instructions: string }>(`/api/library/requests/${id}`);
      await navigator.clipboard?.writeText(r.instructions);
      setMessage('Copied. Paste it into any AI chat; when it answers, add the result here with "Add my own".');
    } catch (e) { setMessage((e as Error).message); }
  };
  const requestAction = async (id: string, action: 'cancel' | 'reopen') => {
    const note = action === 'reopen' ? window.prompt('What should change?') ?? '' : '';
    try { await api.post(`/api/library/requests/${id}/${action}`, action === 'reopen' ? { prompt: note } : {}); await load(); } catch (e) { setMessage((e as Error).message); }
  };

  const pieces = (lib?.pieces ?? []).filter((p) => showRemoved || !p.retired);
  const inTab = tab === 'all' || tab === 'favourites' ? pieces : pieces.filter((p) => p.kind === tab);
  const shown = searchPieces(inTab, query, { category: category || null, favourites: tab === 'favourites' });
  const filtering = !!query.trim() || !!category;
  const nameOf = (id: string) => lib?.pieces.find((p) => p.id === id)?.name ?? lib?.requests.find((r) => r.id === id)?.reference.slice(0, 50) ?? id;
  const openCount = (lib?.requests ?? []).filter((r) => r.status === 'open').length;
  const c = selection?.computed;

  if (workshop) return <Workshop piece={workshop.piece} version={workshop.n} content={workshop.content} onClose={() => { setWorkshop(null); void load(); }} onChanged={() => void load()}
    onInsert={props.canUseCode ? (p) => props.onUsePiece({ pieceId: workshop.piece.id, name: workshop.piece.name, version: workshop.n, ...p }) : null}
    onUseLook={props.selection ? props.onUseStyles : null} />;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="library-title">
      <div className="modal-body wide library-panel">
        <div className="lib-top">
          <h2 id="library-title">Library</h2>
          <span className="spacer" />
          <button type="button" className={form === 'ask' ? 'primary' : ''} onClick={() => { setForm(form === 'ask' ? '' : 'ask'); setKind('component'); }}>Make me one like this</button>
          <button type="button" onClick={() => { setForm(form === 'own' ? '' : 'own'); setKind('colour'); }}>Add my own</button>
          <button type="button" onClick={() => void addStarters()}>Add Studio starter pieces</button>
          <button type="button" onClick={props.onOpenPrompts}>Prompts</button>
          <button type="button" onClick={onClose}>Close</button>
        </div>

        <section className="lib-save" aria-label="Save from my site">
          {selection ? <>
            <span>Save from <code>{selection.label}</code>:</span>
            {!transparent(c?.color) && <button type="button" onClick={() => void saveFromSite('text')}><span className="lib-dot" style={{ background: c?.color }} /> Text colour</button>}
            {!transparent(c?.['background-color']) && <button type="button" onClick={() => void saveFromSite('background')}><span className="lib-dot" style={{ background: c?.['background-color'] }} /> Background</button>}
            {c?.['font-family'] && <button type="button" onClick={() => void saveFromSite('font')}>Font</button>}
            <button type="button" onClick={() => void saveFromSite('heading')}>Heading style</button>
          </> : <span className="hint">Pick something in your page to save its colours, font or heading style here.</span>}
        </section>

        {form === 'ask' && (
          <section className="lib-form" aria-label="Make me one like this">
            <p className="hint">Point at something you like. An agent makes a new one in that style for you: nothing is copied from the other site.</p>
            <div className="lib-kinds" role="group" aria-label="What kind">
              {KINDS.map((k) => <button type="button" key={k.kind} aria-pressed={kind === k.kind} className={kind === k.kind ? 'primary' : ''} onClick={() => setKind(k.kind)}>{ONE[k.kind]}</button>)}
            </div>
            <label className="stack">What you saw <small>(a link, or describe it)</small><input value={reference} onChange={(e) => setReference(e.target.value)} aria-label="What you saw" placeholder="https://... the button in the pricing section" /></label>
            <label className="stack">What you want <small>(optional)</small><textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="What you want" placeholder="Same feel, in my brand colours, with softer corners" /></label>
            <label className="stack">Screenshots <small>(optional, up to 4 PNG, JPEG or WebP; shrunk and cleaned of metadata before saving, kept only in Studio's data folder)</small>
              <input type="file" multiple accept="image/png,image/jpeg,image/webp" aria-label="Screenshots" onChange={(e) => setShots([...(e.target.files ?? [])].slice(0, 4))} />
            </label>
            {shots.length > 0 && <p className="hint">{shots.map((f) => f.name).join(', ')}</p>}
            <button type="button" className="primary" disabled={!reference.trim()} onClick={() => void ask()}>Ask for it</button>
          </section>
        )}
        {form === 'own' && (
          <section className="lib-form" aria-label="Add my own">
            <div className="lib-kinds" role="group" aria-label="What kind">
              {KINDS.map((k) => <button type="button" key={k.kind} aria-pressed={kind === k.kind} className={kind === k.kind ? 'primary' : ''} onClick={() => setKind(k.kind)}>{ONE[k.kind]}</button>)}
            </div>
            <label className="stack">Name<input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" /></label>
            <label className="stack">{kind === 'colour' ? 'Colour (like #1a2b3c)' : kind === 'font' ? 'Font family (like "Inter", sans-serif)' : kind === 'header' ? 'Styles (like font-size: 3rem; font-weight: 800)' : kind === 'piece' ? 'Studio piece (one JSON object: html, css, params)' : 'Code (one React .tsx file)'}
              {CODE.includes(kind) || kind === 'piece'
                ? <textarea className="mono" rows={8} value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} aria-label="Value" />
                : <input value={value} onChange={(e) => setValue(e.target.value)} aria-label="Value" />}
            </label>
            <button type="button" className="primary" disabled={!name.trim() || !value.trim()} onClick={() => void addOwn()}>Save</button>
          </section>
        )}

        {message && <div className="notice notice-info" role="status">{message}<button type="button" className="link" onClick={() => setMessage('')} aria-label="Dismiss">×</button></div>}

        <nav className="lib-tabs" aria-label="Library sections">
          {([['all', 'All'], ['favourites', '★ Favourites'], ...KINDS.map((k) => [k.kind, k.label]), ['requests', `Requests${openCount ? ` (${openCount})` : ''}`], ['history', 'History']] as [Tab, string][]).map(([t, label]) => (
            <button type="button" key={t} aria-pressed={tab === t} className={tab === t ? 'primary' : ''} onClick={() => setTab(t)}>{label}</button>
          ))}
        </nav>

        {tab !== 'requests' && tab !== 'history' && (
          <div className="lib-filters" role="search">
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the library" placeholder="Search names, tags, sources and licences" />
            <select value={category} onChange={(e) => setCategory(e.target.value as Category | 'none' | '')} aria-label="Category filter">
              <option value="">All categories</option>
              {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              <option value="none">No category</option>
            </select>
            {filtering && <button type="button" className="link" onClick={() => { setQuery(''); setCategory(''); }}>Clear</button>}
            <small className="hint" aria-live="polite">{shown.length} {shown.length === 1 ? 'piece' : 'pieces'}</small>
          </div>
        )}

        {tab === 'requests' ? (
          <ul className="lib-list">
            {(lib?.requests ?? []).length === 0 && <li className="hint">No requests yet. Press "Make me one like this".</li>}
            {(lib?.requests ?? []).map((r) => (
              <li key={r.id}>
                <strong>{ONE[r.kind]}</strong> like: {r.reference}{r.prompt && <> · <em>{r.prompt.slice(0, 140)}</em></>}
                {(r.screenshots?.length ?? 0) > 0 && <RequestShots id={r.id} shots={r.screenshots!} canRemove={r.status !== 'cancelled'} onChange={load} />}
                <div className="lib-actions">
                  <span className={`status status-${r.status === 'open' ? 'starting' : r.status === 'done' ? 'running' : 'stopped'}`}>{r.status === 'open' ? 'Waiting for an agent' : r.status === 'done' ? `Made: ${nameOf(r.pieceId ?? '')}` : 'Cancelled'}</span>
                  {r.status !== 'cancelled' && <button type="button" onClick={() => void copyRequest(r.id)}>Copy for an agent</button>}
                  {r.status === 'done' && <button type="button" onClick={() => void requestAction(r.id, 'reopen')}>Not quite: ask again</button>}
                  {r.status !== 'cancelled' && <button type="button" className="link" onClick={() => void requestAction(r.id, 'cancel')}>Cancel</button>}
                </div>
              </li>
            ))}
          </ul>
        ) : tab === 'history' ? (
          <ul className="lib-list">
            {(lib?.history ?? []).length === 0 && <li className="hint">Nothing yet.</li>}
            {(lib?.history ?? []).map((e, i) => (
              <li key={i}><small>{when(e.time)}</small> · {e.who === 'agent' ? 'An agent' : 'You'} {ACTION[e.action] ?? e.action} {e.kind ? `${ONE[e.kind]} ` : ''}<strong>{nameOf(e.id)}</strong>{e.version ? ` (v${e.version})` : ''}</li>
            ))}
          </ul>
        ) : (
          <>
            <div className="lib-grid">
              {shown.length === 0 && <p className="hint">{filtering ? 'Nothing matches. Try fewer words, or clear the filters.' : 'Nothing here yet. Save something from your site, add your own, or press "Make me one like this".'}</p>}
              {shown.map((p) => <Card key={p.id} piece={p} {...props} onChanged={() => void load()} setMessage={setMessage} onWorkshop={(piece, n, content) => setWorkshop({ piece, n, content })} />)}
            </div>
            {(lib?.pieces ?? []).some((p) => p.retired) && <label className="field-inline"><input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} /> Show removed pieces</label>}
          </>
        )}
        <p className="hint">Everything here is yours or made new for you. Studio keeps it on this computer, outside your sites, with every version. Nothing in the library runs until you add it to a page and approve it.</p>
      </div>
    </div>
  );
}

/** Stage 4 (D-040): a request's screenshots, loaded from Studio as data: URLs (no other image source is allowed). */
function RequestShots({ id, shots, canRemove, onChange }: { id: string; shots: { n: number; width: number; height: number }[]; canRemove: boolean; onChange: () => Promise<void> }) {
  const [urls, setUrls] = useState<Record<number, string>>({});
  const key = shots.map((s) => s.n).join(',');
  useEffect(() => {
    let live = true;
    void Promise.all(shots.map((s) => api.get<{ screenshot: { dataUrl: string } }>(`/api/library/requests/${id}/screenshots/${s.n}`).then((r) => [s.n, r.screenshot.dataUrl] as const).catch(() => [s.n, ''] as const)))
      .then((all) => { if (live) setUrls(Object.fromEntries(all)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, key]);
  return (
    <div className="lib-shots" role="group" aria-label="Screenshots">
      {shots.map((s) => (
        <figure key={s.n} className="lib-shot">
          {urls[s.n] ? <img src={urls[s.n]} alt={`Screenshot ${s.n} (${s.width} by ${s.height})`} /> : <span className="hint">Loading...</span>}
          {canRemove && <button type="button" className="link" onClick={() => void api.post(`/api/library/requests/${id}/screenshots/${s.n}/remove`).then(onChange)}>Remove</button>}
        </figure>
      ))}
    </div>
  );
}
