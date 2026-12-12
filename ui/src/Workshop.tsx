// The visual workshop (Stage 3a, D-036). Opens a Studio piece from the library, builds one control per
// declared parameter (grouped: corners, spacing, size, colours, border, shadow, text, opacity, hover and
// press, motion, animation), and shows the result live at desktop width and at 390 px. Every control
// sets a CSS custom property the piece's CSS uses, so every control changes something you can see.
// Variants are saved through the library's own variants API; nothing is written into a site here.
import { useEffect, useMemo, useState } from 'react';
import { api } from './api.ts';
import { EASINGS, PARAM_GROUPS, checkParamValue, pieceLook, previewDocument, type Param, type StudioPieceContent } from '../../src/core/studio-piece.ts';
import { APPLY_SCOPE_LABEL, type ApplyScope } from '../../src/core/apply-scope.ts';

export interface WorkshopVariant { id: string; name: string; version: number; values: Record<string, string>; made: string }
export interface WorkshopPiece { id: string; name: string; versions: { n: number }[]; variants: WorkshopVariant[] }

/** A live preview. Script-free pieces: sandbox="" (no scripts, no same-origin) plus the piece's own CSP. */
export function PiecePreview({ content, values, title, width, height }: { content: StudioPieceContent; values?: Record<string, string>; title: string; width?: number; height?: number }) {
  const doc = useMemo(() => {
    try { return previewDocument(content, values ?? {}); } catch { return previewDocument(content, {}); }
  }, [content, values]);
  if (content.shader) return <ShaderPreview content={content} values={values} title={title} width={width} height={height} />;
  return <iframe className="piece-frame" sandbox="" title={title} srcDoc={doc} style={width ? { width, height } : { height }} />;
}

/**
 * Stage 3c (D-039): a shader piece needs Studio's runner script, so Studio's service builds the page and
 * serves it with its own CSP (one nonce script, no connections). The frame is sandboxed with scripts only:
 * an opaque origin with no access to Studio, its storage or its session key.
 */
function ShaderPreview({ content, values, title, width, height }: { content: StudioPieceContent; values?: Record<string, string>; title: string; width?: number; height?: number }) {
  const [src, setSrc] = useState<string | null>(null);
  const key = JSON.stringify([content, values ?? {}]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api.post<{ url: string }>('/api/piece-frames', { content, values: values ?? {} }).then((r) => { if (live) setSrc(r.url); }).catch(() => { if (live) setSrc(null); });
    }, 120);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return src
    ? <iframe className="piece-frame" sandbox="allow-scripts" title={title} src={src} style={width ? { width, height } : { height }} />
    : <div className="piece-frame piece-frame-wait" role="img" aria-label={`${title}: preparing`} style={width ? { width, height } : { height }} />;
}

const EASING_PRESETS = [...EASINGS, 'cubic-bezier(0.2, 0.8, 0.2, 1)', 'cubic-bezier(0.34, 1.56, 0.64, 1)'];
const split = (v: string) => /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i.exec(v);

function Control({ p, value, onChange }: { p: Param; value: string; onChange: (v: string) => void }) {
  let error = '';
  try { checkParamValue(p, value); } catch (e) { error = (e as Error).message; }
  const id = `wk-${p.name.slice(2)}`;
  const label = <label htmlFor={id}>{p.label}</label>;
  const err = error && <small className="wk-error" role="alert">{error}</small>;
  if (p.type === 'length' || p.type === 'number' || p.type === 'time') {
    const m = split(value);
    // Sliders work in the declared unit range (time in ms); the text box takes any valid value.
    const unit = m?.[2] ?? '';
    const n = m ? Number(m[1]) * (p.type === 'time' && unit === 's' ? 1000 : 1) : Number(p.min ?? 0);
    const sliderUnit = p.type === 'time' ? 'ms' : p.type === 'number' ? '' : (unit || 'px');
    return (
      <div className="wk-control">
        {label}
        <div className="wk-row">
          <input type="range" min={p.min} max={p.max} step={p.step ?? (p.type === 'number' ? 0.01 : 1)} value={Number.isFinite(n) ? n : 0}
            aria-label={`${p.label} slider`} onChange={(e) => onChange(`${e.target.value}${sliderUnit}`)} />
          <input id={id} className="wk-value" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} spellCheck={false} />
        </div>
        {err}
      </div>
    );
  }
  if (p.type === 'colour') {
    const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : /^#[0-9a-f]{3}$/i.test(value) ? `#${[...value.slice(1)].map((c) => c + c).join('')}` : '#000000';
    return (
      <div className="wk-control">
        {label}
        <div className="wk-row">
          <input type="color" value={hex} aria-label={`${p.label} picker`} onChange={(e) => onChange(e.target.value)} />
          <input id={id} className="wk-value" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} spellCheck={false} />
        </div>
        {err}
      </div>
    );
  }
  if (p.type === 'select' || p.type === 'easing') {
    const options = p.type === 'select' ? p.options ?? [] : EASING_PRESETS.includes(value) ? EASING_PRESETS : [...EASING_PRESETS, value];
    return (
      <div className="wk-control">
        {label}
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {p.type === 'easing' && <input className="wk-value" value={value} onChange={(e) => onChange(e.target.value)} aria-label={`${p.label} curve`} aria-invalid={!!error} spellCheck={false} />}
        {err}
      </div>
    );
  }
  return (
    <div className="wk-control">
      {label}
      <input id={id} className="wk-value" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} spellCheck={false} />
      {err}
    </div>
  );
}

interface Props {
  piece: WorkshopPiece;
  version: number;
  content: StudioPieceContent;
  onClose: () => void;
  /** Called after a variant is saved or removed, so the library reloads. */
  onChanged: () => void;
  /** Adds the piece to the page next to the selected element (Stage 3b), through the reviewed drop-in. Null when there is no selection or preview. */
  onInsert: ((p: { variantId: string | null; values: Record<string, string> }) => void) | null;
  /** Uses the piece's look on the selected element as ordinary pending edits (Stage 3b). Null when nothing is selected. */
  onUseLook: ((styles: Record<string, string>, what: string) => Promise<string>) | null;
  /** Beside the canvas: the same controls, with Apply choosing an existing edit scope. */
  dock?: boolean;
  onApplyLook?: (scope: ApplyScope, values: Record<string, string>, variantId: string | null) => void;
}

export function Workshop({ piece, version, content, onClose, onChanged, onInsert, onUseLook, dock, onApplyLook }: Props) {
  const defaults = useMemo(() => Object.fromEntries(content.params.map((p) => [p.name, p.default])), [content]);
  const [values, setValues] = useState<Record<string, string>>(defaults);
  const [variants, setVariants] = useState(piece.variants);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [loaded, setLoaded] = useState<string | null>(null);

  const valid = content.params.every((p) => { try { checkParamValue(p, values[p.name]); return true; } catch { return false; } });
  const shown = useMemo(() => (valid ? values : null), [valid, values]);
  const changed = Object.entries(values).filter(([k, v]) => defaults[k] !== v);
  const mine = variants.filter((v) => v.version === version);
  const set = (k: string, v: string) => { setValues((old) => ({ ...old, [k]: v })); setLoaded(null); };

  const save = async () => {
    setMessage('');
    try {
      const r = await api.post<{ piece: WorkshopPiece }>(`/api/library/pieces/${piece.id}/variants`, { name, version, values: Object.fromEntries(changed) });
      setVariants(r.piece.variants); setLoaded(name.trim()); setName(''); onChanged();
      setMessage(`Saved the variant "${name.trim()}".`);
    } catch (e) { setMessage((e as Error).message); }
  };
  const remove = async (v: WorkshopVariant) => {
    try {
      const r = await api.post<{ piece: WorkshopPiece }>(`/api/library/pieces/${piece.id}/variants/${v.id}/remove`, {});
      setVariants(r.piece.variants); onChanged();
      setMessage(`Removed the variant "${v.name}".`);
    } catch (e) { setMessage((e as Error).message); }
  };
  const useLook = async () => {
    try {
      const look = pieceLook(content, Object.fromEntries(changed));
      const said = await onUseLook!(look.styles, `the look of ${piece.name}${loaded ? ` (${loaded})` : ''}`);
      setMessage(`${said}${look.notApplied.length ? ` Not used from the piece: ${look.notApplied.join(', ')}. Add the piece to keep its hover, press and reduced-motion rule.` : ''}`);
    } catch (e) { setMessage((e as Error).message); }
  };
  const load = (v: WorkshopVariant) => { setValues({ ...defaults, ...v.values }); setLoaded(v.name); setMessage(`Loaded "${v.name}".`); };
  const [scope, setScope] = useState<ApplyScope>('element');

  const DOCK_GROUPS = new Set(['radius', 'spacing', 'size', 'colour', 'typography', 'shadow', 'opacity', 'motion']);
  const controls = (dock ? PARAM_GROUPS.filter((g) => DOCK_GROUPS.has(g.id)) : PARAM_GROUPS).map((g) => {
    const ps = content.params.filter((p) => p.group === g.id);
    if (!ps.length) return null;
    return (
      <fieldset key={g.id} className="wk-group">
        <legend>{g.label}</legend>
        {ps.map((p) => <Control key={p.name} p={p} value={values[p.name] ?? p.default} onChange={(v) => set(p.name, v)} />)}
      </fieldset>
    );
  });

  if (dock) {
    const variant = loaded ? mine.find((x) => x.name === loaded) : undefined;
    return (
      <div className="design-dock">
        <div className="design-dock-head">
          <strong>{piece.name}</strong>
          <button type="button" onClick={onClose}>Back</button>
        </div>
        {message && <p className="hint" role="status">{message}</p>}
        <PiecePreview content={content} values={shown ?? undefined} title={`${piece.name} preview`} height={150} />
        <div className="design-dock-controls">{controls}</div>
        <fieldset className="design-scope">
          <legend>Apply to</legend>
          {(['element', 'page', 'site'] as const).map((s) => (
            <label key={s}><input type="radio" name="apply-scope" checked={scope === s} onChange={() => setScope(s)} /> {APPLY_SCOPE_LABEL[s]}</label>
          ))}
        </fieldset>
        <p className="hint">Apply writes colour, type, spacing, corners, shadow and opacity onto what you clicked. Its words, link and name stay. Hover, press, transition and movement stay with Add here, which keeps the reduced-motion rule and does not replace the element's own states.</p>
        <div className="row-actions">
          <button type="button" className="primary" disabled={!onApplyLook || !valid} onClick={() => onApplyLook?.(scope, values, variant?.id ?? null)}>{scope === 'page' ? 'Apply to matching' : scope === 'site' ? 'Apply across the site' : 'Apply style'}</button>
          <button type="button" disabled={!onInsert || !valid} onClick={() => onInsert?.(variant ? { variantId: variant.id, values: {} } : { variantId: null, values: Object.fromEntries(changed) })}>Add here</button>
        </div>
        <div className="wk-variants">
          <div className="wk-row">
            <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Variant name" placeholder="Name this variant" />
            <button type="button" className="primary" disabled={!name.trim() || !changed.length || !valid} onClick={() => void save()}>Save variant</button>
          </div>
          <ul className="lib-list">
            {mine.map((v) => (
              <li key={v.id}><button type="button" onClick={() => load(v)}>{v.name}</button></li>
            ))}
          </ul>
          <small className="hint">Variants stay in your library, so they are here in every project.</small>
        </div>
      </div>
    );
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="workshop-title">
      <div className="modal-body wide workshop">
        <div className="lib-top">
          <h2 id="workshop-title">Workshop: {piece.name} <small className="hint">v{version}{loaded ? ` · ${loaded}` : ''}</small></h2>
          <span className="spacer" />
          <button type="button" className="primary" disabled={!onInsert || !valid} title={onInsert ? 'Review it before anything is written' : 'Start the dev server and pick where it goes in your page first'}
            onClick={() => { const v = loaded ? mine.find((x) => x.name === loaded) : undefined; onInsert?.(v ? { variantId: v.id, values: {} } : { variantId: null, values: Object.fromEntries(changed) }); }}>Add to my page</button>
          <button type="button" disabled={!onUseLook || !valid} title={onUseLook ? 'Shown as changes on the selected element, for you to approve' : 'Pick something in your page first'} onClick={() => void useLook()}>Use its look on the selected element</button>
          <button type="button" disabled={!changed.length} onClick={() => { setValues(defaults); setLoaded(null); setMessage('Back to the defaults.'); }}>Reset to defaults</button>
          <button type="button" onClick={onClose}>Close</button>
        </div>
        {message && <div className="notice notice-info" role="status">{message}<button type="button" className="link" onClick={() => setMessage('')} aria-label="Dismiss">×</button></div>}
        <div className="wk-layout">
          <section className="wk-controls" aria-label="Controls">
            {controls}
          </section>
          <section className="wk-previews" aria-label="Previews">
            {!valid && <p className="wk-error" role="alert">Fix the values marked above; the previews show the last valid version.</p>}
            <PreviewPair content={content} values={shown} name={piece.name} />
            <div className="wk-variants" role="group" aria-label="Variants">
              <h3>Variants of v{version}</h3>
              {mine.length === 0 && <p className="hint">None yet. Change some controls, name it and save.</p>}
              <ul className="lib-list">
                {mine.map((v) => (
                  <li key={v.id}>
                    <strong>{v.name}</strong> <small className="hint">{Object.keys(v.values).length} {Object.keys(v.values).length === 1 ? 'change' : 'changes'}</small>
                    <div className="lib-actions">
                      <button type="button" onClick={() => load(v)} aria-label={`Load ${v.name}`}>Load</button>
                      <button type="button" className="link" onClick={() => void remove(v)} aria-label={`Remove ${v.name}`}>Remove</button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="wk-row">
                <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Variant name" placeholder="Name this variant" />
                <button type="button" className="primary" disabled={!name.trim() || !changed.length || !valid} onClick={() => void save()}>Save as variant</button>
              </div>
              <small className="hint">{changed.length ? `${changed.length} ${changed.length === 1 ? 'value differs' : 'values differ'} from the defaults.` : 'Matches the defaults.'}</small>
            </div>
          </section>
        </div>
        <p className="hint">Previews run with no scripts and nothing loaded from outside. "Add to my page" and "Use its look" show the change for you to approve first; nothing here changes your sites until then.</p>
      </div>
    </div>
  );
}

/** Keeps showing the last valid values while a box holds something invalid. */
function PreviewPair({ content, values, name }: { content: StudioPieceContent; values: Record<string, string> | null; name: string }) {
  const [last, setLast] = useState<Record<string, string>>(() => Object.fromEntries(content.params.map((p) => [p.name, p.default])));
  if (values && values !== last && JSON.stringify(values) !== JSON.stringify(last)) setLast(values);
  return (
    <div className="wk-pair">
      <figure><figcaption>Desktop</figcaption><PiecePreview content={content} values={last} title={`${name} at desktop width`} height={360} /></figure>
      <figure className="wk-phone"><figcaption>Phone, 390 px</figcaption><PiecePreview content={content} values={last} title={`${name} at 390 px`} width={390} height={360} /></figure>
    </div>
  );
}
