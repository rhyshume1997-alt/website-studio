// The library, kept beside the canvas. Categories expand to show the existing sandboxed previews.
// Choosing a piece opens it in the workshop dock. Starter pieces are added once; removed ones stay removed.
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { CATEGORIES, type Category } from '../../src/core/library-search.ts';
import type { StudioPieceContent } from '../../src/core/studio-piece.ts';
import { PiecePreview } from './Workshop.tsx';

interface Version { n: number }
interface Variant { id: string; name: string; version: number; values: Record<string, string>; made: string }
export interface LibraryPiece {
  id: string; name: string; kind: string; category: Category | null; retired: boolean;
  versions: Version[]; variants: Variant[];
}

export interface OpenPiece { id: string; name: string; version: number; variants: Variant[]; content: StudioPieceContent }

/** Local faces already on the machine. Nothing is downloaded. */
const LOCAL_FONTS: { name: string; value: string }[] = [
  { name: 'System', value: 'system-ui, sans-serif' },
  { name: 'Serif', value: 'Georgia, serif' },
  { name: 'Monospace', value: 'ui-monospace, Consolas, monospace' },
];

export function DesignLibrary({ activeId, onOpen, pages, route, onGoto, onUseStyle }: {
  activeId: string | null;
  onOpen: (piece: OpenPiece) => void;
  pages: { route: string; file: string }[];
  route: string;
  onGoto: (route: string) => void;
  onUseStyle?: (styles: Record<string, string>, what: string) => Promise<void>;
}) {
  const [pieces, setPieces] = useState<LibraryPiece[]>([]);
  const [savedType, setSavedType] = useState<LibraryPiece[]>([]);
  const [openCat, setOpenCat] = useState<string>('buttons');
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const [pagesOpen, setPagesOpen] = useState(false);

  const load = async () => {
    await api.post('/api/library/starters').catch(() => undefined);
    const lib = await api.get<{ pieces: LibraryPiece[] }>('/api/library');
    setPieces(lib.pieces.filter((p) => !p.retired && p.kind === 'piece'));
    setSavedType(lib.pieces.filter((p) => !p.retired && (p.kind === 'font' || p.kind === 'header')));
  };

  useEffect(() => { void load().catch((e: Error) => setNote(e.message)); }, []);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (id: string) => pieces.filter((p) => p.category === id && (!words.length || words.every((w) => p.name.toLowerCase().includes(w))));

  const applyFont = async (value: string, what: string) => {
    if (!onUseStyle) { setNote('Open a website and select an element, then apply the font.'); return; }
    try { await onUseStyle({ 'font-family': value }, what); setNote(`Showing ${what}. Review it, then approve.`); }
    catch (e) { setNote((e as Error).message); }
  };
  const applySaved = async (p: LibraryPiece) => {
    if (!onUseStyle) { setNote('Open a website and select an element, then apply the style.'); return; }
    const version = p.versions.at(-1)?.n ?? 1;
    try {
      const r = await api.get<{ content: { styles?: Record<string, string> } }>(`/api/library/pieces/${p.id}/versions/${version}`);
      const styles = r.content.styles;
      if (!styles || !Object.keys(styles).length) { setNote('That saved style has no properties.'); return; }
      await onUseStyle(styles, p.name);
      setNote(`Showing ${p.name}. Review it, then approve.`);
    } catch (e) { setNote((e as Error).message); }
  };

  const choose = async (p: LibraryPiece) => {
    const version = p.versions.at(-1)?.n ?? 1;
    try {
      const r = await api.get<{ content: StudioPieceContent }>(`/api/library/pieces/${p.id}/versions/${version}`);
      onOpen({ id: p.id, name: p.name, version, variants: p.variants, content: r.content });
    } catch (e) { setNote((e as Error).message); }
  };

  return (
    <div className="design-lib">
      <h2>Library</h2>
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search pieces" aria-label="Search pieces" />
      {note && <p className="hint" role="status">{note}</p>}
      {CATEGORIES.map((c) => {
        const list = shown(c.id);
        if (words.length && !list.length) return null;
        const open = openCat === c.id || words.length > 0;
        return (
          <section key={c.id}>
            <button type="button" className="design-cat" aria-expanded={open} onClick={() => setOpenCat(open && !words.length ? '' : c.id)}>
              {c.label} <small>{list.length || pieces.filter((p) => p.category === c.id).length}</small>
            </button>
            {open && (
              <div className="design-cards">
                {list.length === 0 && <p className="hint">{pieces.length ? 'Nothing in this category yet.' : 'Loading pieces...'}</p>}
                {list.map((p) => (
                  <button key={p.id} type="button" className={activeId === p.id ? 'design-card active' : 'design-card'} onClick={() => void choose(p)} aria-pressed={activeId === p.id}>
                    <PieceThumb id={p.id} version={p.versions.at(-1)?.n ?? 1} name={p.name} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}
      <section>
        <h3 className="design-type-title">Type</h3>
        <ul className="list">
          {LOCAL_FONTS.map((f) => (
            <li key={f.name}><button type="button" className="item" onClick={() => void applyFont(f.value, f.name)}>{f.name}</button></li>
          ))}
          {savedType.map((p) => (
            <li key={p.id}><button type="button" className="item" onClick={() => void applySaved(p)}>{p.name}</button></li>
          ))}
        </ul>
        <p className="hint">These are fonts already on this computer, plus heading and font styles you have saved. Select an element, then apply.</p>
      </section>
      <section>
        <button type="button" className="design-cat" aria-expanded={pagesOpen} onClick={() => setPagesOpen((v) => !v)}>Pages</button>
        {pagesOpen && (
          <ul className="list">
            {pages.map((p) => <li key={p.route}><button type="button" className={p.route === route ? 'item active' : 'item'} onClick={() => onGoto(p.route)}>{p.route}</button></li>)}
          </ul>
        )}
      </section>
    </div>
  );
}

function PieceThumb({ id, version, name }: { id: string; version: number; name: string }) {
  const [content, setContent] = useState<StudioPieceContent | null>(null);
  useEffect(() => {
    let live = true;
    api.get<{ content: StudioPieceContent }>(`/api/library/pieces/${id}/versions/${version}`).then((r) => { if (live) setContent(r.content); }).catch(() => undefined);
    return () => { live = false; };
  }, [id, version]);
  if (!content) return <span className="design-thumb design-thumb-wait" aria-hidden="true" />;
  return <span className="design-thumb"><PiecePreview content={content} title={`${name} preview`} height={88} /></span>;
}
