// Website Studio Phase 1 shell. One complete workflow: open an approved Astro project, select an
// element in the real dev site, make temporary edits, review the exact source diff, approve it,
// and see it verified in the browser after reload. Only panels that work are shown.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, session, signIn, ApiError, onSessionLost, SESSION_LOST_MESSAGE } from './api.ts';
import { projectLabel } from './project-label.ts';
import { PreviewClient, type Selected, type VerifyCheck, type VerifyResult, type ObservedRules, type Resized, type ReadyCheck } from './preview-client.ts';
import { EditSession, type TempEdit } from './edit-session.ts';
import { AddComponent, type InsertionEntry, type InsertionReview, type PieceToAdd } from './AddComponent.tsx';
import { OpenLink } from './OpenLink.tsx';
import { AgentsPanel } from './AgentsPanel.tsx';
import { LibraryPanel } from './LibraryPanel.tsx';
import { PromptLibraryView } from './PromptLibraryView.tsx';
import { Home } from './Home.tsx';
import { DesignLibrary, type OpenPiece } from './DesignLibrary.tsx';
import { Workshop } from './Workshop.tsx';
import { ImportDesign } from './ImportDesign.tsx';
import { initialFace } from './studio-face.ts';
import { pickLevel, type ApplyScope } from '../../src/core/apply-scope.ts';
import { pieceLook } from '../../src/core/studio-piece.ts';
import type { Inspection, ResolvedProp, EditLevel } from '../../src/core/styles.ts';
import type { Impact } from '../../src/core/impact.ts';

import type { ProjectContextMeta, SelectionContextInput } from '../../src/core/prompt-vars.ts';

interface Project { id: string; name: string; root: string; astroVersion: string; approvedCommand: string; approvedAt: string; context?: ProjectContextMeta }
interface DevState { status: string; previewOrigin: string | null; nonce: string | null; command: string | null; exitCode: number | null }
interface ProposalView { id: string; file: string; diff: string; linesAdded: number; linesRemoved: number; summaries: string[]; kind: 'edit' | 'revert'; revertOf: string | null; impacts: Impact[] }
interface ChangeView { id: string; time: string; kind: string; file: string; summaries: string[]; revertOf: string | null; status: string; statusDetail: string; verification?: { ok: boolean; time: string; detail: string; outcome?: 'verified' | 'mismatch' | 'not-ready' } }
interface Readiness { file: string; hash8: string | null; css: { file: string; styleIndex: number | null; selector: string; media: string | null; prop: string; value: string }[] }
/** How long Studio waits for the preview to show a saved change before reporting it as not verified (D-028). */
const READY_TIMEOUT_MS = 15_000;
/** How long Studio watches for the dev server's error box after a reload that showed the saved files. */
const DEV_ERROR_GRACE_MS = 600;
const SAVED = (c: ChangeView) => c.status === 'saved' || c.status === 'saved-recovered';
const STATUS_TEXT: Record<string, string> = { saved: 'saved', 'saved-recovered': 'saved (recovered)', 'not-saved': 'not saved', unknown: 'unknown', 'in-progress': 'saving...' };
const SCOPE_TEXT: Record<string, string> = { element: 'One element', rule: 'Shared CSS rule', token: 'Global design token' };
interface TreeItem { id: string; kind: string; tag: string; depth: number; text: string; cls: string }
interface LogLine { time: string; stream: string; text: string }
type Tab = 'changes' | 'log' | 'added' | 'errors' | 'dev';
type Workspace = 'editor' | 'prompts';

const PRESETS = [320, 360, 390, 430, 768, 1024, 1440, 1920];
const SECTIONS: { title: string; props: string[] }[] = [
  { title: 'Typography', props: ['font-family', 'font-size', 'font-weight', 'line-height'] },
  { title: 'Colour', props: ['color', 'background-color'] },
  { title: 'Spacing', props: ['padding', 'margin', 'gap'] },
  { title: 'Layout', props: ['display', 'width', 'max-width', 'border-radius'] },
  { title: 'Effects', props: ['box-shadow'] },
];
const LABEL_CLASS: Record<string, string> = { 'editable text': 'ok', 'style only': 'ok', island: 'ok', component: 'ok', shared: 'warn', 'read only': 'muted', 'needs agent': 'muted' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);

function sourceText(r: ResolvedProp): string {
  if (r.token) return `token ${r.token.name} = ${r.token.value} · ${r.token.file}:${r.token.line}`;
  if (r.declared) return `${r.declared.selector}${r.declared.media ? ` @media ${r.declared.media}` : ''} · ${r.declared.file}:${r.declared.line}${r.declared.prop !== r.property ? ` (${r.declared.prop})` : ''}`;
  if (r.inherited) return `not set here (${r.inheritedFrom ?? 'inherited'})`;
  return 'not set';
}
function sourceValue(r: ResolvedProp, level?: EditLevel): string { return level ? (level.currentValue ?? '') : r.token?.value ?? r.declared?.value ?? ''; }
function toHex(rgb: string): string {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
  return m ? '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('') : '#000000';
}

export function App() {
  const [ready, setReady] = useState<'loading' | 'ok' | string>('loading');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  const [face, setFace] = useState<'home' | 'studio' | 'editor'>(() => initialFace(navigator.webdriver === true));
  const [presenting, setPresenting] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [dock, setDock] = useState<OpenPiece | null>(null);
  const [conceptPath, setConceptPath] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  const openOnSelect = useRef<string | null>(null);
  const thumbDone = useRef(new Set<string>());
  const [workspace, setWorkspace] = useState<Workspace>('editor');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [adding, setAdding] = useState(false);
  const [dev, setDev] = useState<DevState>({ status: 'stopped', previewOrigin: null, nonce: null, command: null, exitCode: null });
  const [devBusy, setDevBusy] = useState(false);
  const [pages, setPages] = useState<{ route: string; file: string }[]>([]);
  const [route, setRoute] = useState('/');
  const [mode, setMode] = useState<'browse' | 'edit'>('edit');
  const [width, setWidth] = useState(1440);
  const [showBefore, setShowBefore] = useState(false);
  const [tree, setTree] = useState<TreeItem[]>([]);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [excerpt, setExcerpt] = useState<{ file: string; startLine: number; lines: string[] } | null>(null);
  const [inspectError, setInspectError] = useState('');
  const [media, setMedia] = useState<string | null>(null);
  // Chosen edit level per property for the selected element (token, variant, rule, new-rule).
  const [levelChoice, setLevelChoice] = useState<Record<string, string>>({});
  const observedRef = useRef<ObservedRules | null>(null);
  // True when the preview could not report which rules apply; style edits are then not offered.
  const [unconfirmed, setUnconfirmed] = useState(false);
  /** Goes up each time the preview page (re)loads, so per-page state like drag handles is sent again. */
  const [readyTick, setReadyTick] = useState(0);
  const [tokenInfo, setTokenInfo] = useState<{ token: string; users: { tag: string; text: string; selector: string }[]; locations: { file: string; line: number; selector: string; prop: string }[] } | null>(null);
  const [editsVersion, setEditsVersion] = useState(0);
  const [proposals, setProposals] = useState<ProposalView[]>([]);
  const [ackPartial, setAckPartial] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
  /** Set when an AI agent signed in with the agent key (D-033): it can only work on copies in this folder. */
  const [agentFolder, setAgentFolder] = useState<string | null>(null);
  /** The owner's view when agent access is on: the Agents button and panel. */
  const [agentsOn, setAgentsOn] = useState(false);
  /** Which copy of Studio is running, so the owner can check a shortcut opens the expected checkout. */
  const [build, setBuild] = useState<{ folder: string; branch: string; commit: string; changedFiles: number | null } | null>(null);
  const [agentsPanel, setAgentsPanel] = useState(false);
  const [verify, setVerify] = useState<VerifyResult[] | null>(null);
  const [changes, setChanges] = useState<ChangeView[]>([]);
  const [errors, setErrors] = useState<{ time: string; text: string; kind: 'browser' | 'security' | 'blocked' }[]>([]);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [tab, setTab] = useState<Tab>('changes');
  const [addComp, setAddComp] = useState<{ target: { id: string; label: string } | null; initial: InsertionReview | null; prefill?: { code: string; source: string; licence: string }; piece?: PieceToAdd } | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [insertions, setInsertions] = useState<InsertionEntry[]>([]);
  const [insertCheck, setInsertCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [handoff, setHandoff] = useState<{ open: boolean; request: string; markdown: string; busy: boolean }>({ open: false, request: '', markdown: '', busy: false });

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const clientRef = useRef<PreviewClient | null>(null);
  const editsRef = useRef(new EditSession());
  const modeRef = useRef(mode);
  const beforeRef = useRef(showBefore);
  const selectedPathRef = useRef<number[] | null>(null);
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;
  const projectSwitchAbortRef = useRef<AbortController | null>(null);
  const inspectSeqRef = useRef(0);
  const inspectAbortRef = useRef<AbortController | null>(null);
  const readyCount = useRef(0);
  /** How many times the preview has reported the dev server's error box (counted, not trusted). */
  const devErrorBoxes = useRef(0);
  const logCount = useRef(0);
  const blockedCount = useRef(0);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const edits = editsRef.current;
  const pending = useMemo(() => edits.effective(), [editsVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { modeRef.current = mode; clientRef.current?.setMode(mode); }, [mode]);

  // ---------------------------------------------------------------- session and projects
  const loadProjects = useCallback(async () => {
    const r = await api.get<{ projects: Project[] }>('/api/projects');
    setProjects(r.projects);
    return r.projects;
  }, []);

  useEffect(() => {
    signIn().then(async (problem) => {
      if (problem) { setReady(problem); return; }
      const s = await session();
      if (s.role === 'agent') { setAgentFolder(s.workFolder ?? ''); setFace('editor'); }
      else { setAgentsOn(s.agents); setBuild(s.build ?? null); }
      const list = await loadProjects();
      if (list.length) setProjectId(list[0].id);
      else if (s.role === 'agent' || navigator.webdriver === true) setAdding(true);
      setReady('ok');
    }).catch((e) => setReady(e instanceof ApiError && e.status === 401 ? SESSION_LOST_MESSAGE : String(e.message)));
  }, [loadProjects]);
  // A window left open while Studio restarts: say so plainly instead of failing every click.
  useEffect(() => onSessionLost(() => setReady(SESSION_LOST_MESSAGE)), []);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    addEventListener('online', on);
    addEventListener('offline', off);
    return () => { removeEventListener('online', on); removeEventListener('offline', off); };
  }, []);
  useEffect(() => {
    if (face !== 'studio' || navigator.webdriver === true || dev.status !== 'running' || !projectId || thumbDone.current.has(projectId)) return;
    thumbDone.current.add(projectId);
    const id = projectId;
    void api.post(`/api/projects/${id}/thumbnail`).catch(() => { thumbDone.current.delete(id); });
  }, [face, dev.status, projectId]);

  const refreshChanges = useCallback(async (signal?: AbortSignal) => {
    const captured = projectId;
    if (!captured) return;
    try {
      const r = await api.get<{ changes: ChangeView[] }>(`/api/projects/${captured}/changes`, { signal });
      if (activeProjectRef.current !== captured) return;
      setChanges(r.changes.slice().reverse());
      const ins = await api.get<{ insertions: InsertionEntry[] }>(`/api/projects/${captured}/insertions`, { signal }).catch(() => ({ insertions: [] as InsertionEntry[] }));
      if (activeProjectRef.current !== captured) return;
      setInsertions(ins.insertions.slice().reverse());
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return;
      throw e;
    }
  }, [projectId]);

  useEffect(() => {
    projectSwitchAbortRef.current?.abort();
    inspectAbortRef.current?.abort();
    inspectSeqRef.current++;
    setSelected(null); setSelectedProjectId(''); setInspection(null); setExcerpt(null); setTokenInfo(null); setProposals([]); setTree([]); setPages([]); setChanges([]); setInsertions([]);
    setDev({ status: 'stopped', previewOrigin: null, nonce: null, command: null, exitCode: null });
    selectedPathRef.current = null; observedRef.current = null;
    edits.clear(); setEditsVersion((v) => v + 1);
    logCount.current = 0; setLogs([]);
    const captured = projectId;
    if (!captured) return;
    const ctrl = new AbortController();
    projectSwitchAbortRef.current = ctrl;
    void api.get<DevState>(`/api/projects/${captured}/dev`, { signal: ctrl.signal })
      .then(async (d) => {
        if (activeProjectRef.current !== captured) return;
        if (openOnSelect.current === captured && d.status !== 'running' && d.status !== 'starting') {
          openOnSelect.current = null;
          setDevBusy(true);
          try {
            const started = await api.post<DevState>(`/api/projects/${captured}/dev/start`, {}, { signal: ctrl.signal });
            if (activeProjectRef.current === captured) setDev(started);
          } catch (e) {
            if (e instanceof Error && e.name === 'AbortError') return;
            if (activeProjectRef.current === captured) {
              setNotice({ kind: 'error', text: `Could not open the site: ${(e as Error).message}` });
              setDev(d);
            }
          } finally { if (activeProjectRef.current === captured) setDevBusy(false); }
          return;
        }
        if (openOnSelect.current === captured) openOnSelect.current = null;
        setDev(d);
      })
      .catch(() => undefined);
    void api.get<{ pages: { route: string; file: string }[] }>(`/api/projects/${captured}/pages`, { signal: ctrl.signal })
      .then((r) => { if (activeProjectRef.current === captured) setPages(r.pages); })
      .catch(() => undefined);
    void refreshChanges(ctrl.signal).catch(() => undefined);
    return () => ctrl.abort();
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dev server output, polled.
  useEffect(() => {
    const captured = projectId;
    if (!captured) return;
    const t = setInterval(async () => {
      try {
        const r = await api.get<{ total: number; logs: LogLine[] }>(`/api/projects/${captured}/dev/logs?after=${logCount.current}`);
        if (activeProjectRef.current !== captured) return;
        if (r.total < logCount.current) { logCount.current = 0; setLogs([]); return; }
        if (r.logs.length) { logCount.current = r.total; setLogs((l) => [...l, ...r.logs].slice(-1000)); }
        // Outside requests the preview's browser refused (reported by the browser, including ones
        // made while the page was still loading).
        const b = await api.get<{ blocked: { time: string; url: string; directive: string }[] }>(`/api/projects/${captured}/blocked-requests`);
        if (activeProjectRef.current !== captured) return;
        for (const x of b.blocked.slice(blockedCount.current)) {
          const text = `Blocked outside request (${x.directive}): ${x.url || '(inline)'}`;
          setErrors((e) => (e.some((y) => y.text === text) ? e : [...e.slice(-199), { time: new Date(x.time).toLocaleTimeString(), text, kind: 'blocked' }]));
        }
        blockedCount.current = b.blocked.length;
      } catch { /* service gone; header shows it */ }
    }, 1500);
    return () => clearInterval(t);
  }, [projectId]);

  // ---------------------------------------------------------------- preview connection
  const pushOverrides = useCallback(() => {
    const c = clientRef.current;
    if (!c) return Promise.resolve();
    return c.applyOverrides(beforeRef.current ? { tokens: [], rules: [], texts: [] } : edits.overrides()).catch(() => undefined);
  }, [edits]);

  const inspectSelection = useCallback(async (s: Selected) => {
    inspectAbortRef.current?.abort();
    const ctrl = new AbortController();
    inspectAbortRef.current = ctrl;
    const seq = ++inspectSeqRef.current;
    const captured = projectId;
    setInspectError(''); setTokenInfo(null);
    if (!s.id || !captured) { setInspection(null); setExcerpt(null); observedRef.current = null; return; }
    try {
      // Ask the real browser which rules it applies to this exact copy, so the service can confirm
      // its source-side answer (and tell which copy of a loop was selected).
      // The preview may be mid-reload (e.g. just after a save), so ask a few times.
      let observed: ObservedRules | null = null;
      // Islands and component usages have no tagged element of their own, so there is nothing to match.
      for (let attempt = 0; s.kind === 'element' && attempt < 4 && !observed; attempt++) {
        if (attempt) await sleep(500);
        if (seq !== inspectSeqRef.current || activeProjectRef.current !== captured) return;
        observed = await clientRef.current?.matchRules(s.id, s.domPath, 3000).catch(() => null) ?? null;
      }
      if (seq !== inspectSeqRef.current || activeProjectRef.current !== captured) return;
      observedRef.current = observed;
      setUnconfirmed(s.kind === 'element' && !observed);
      const r = await api.post<{ inspection: Inspection; excerpt: { file: string; startLine: number; lines: string[] } }>(
        `/api/projects/${captured}/inspect`,
        { id: s.id, ...(observed ? { observed } : {}) },
        { signal: ctrl.signal },
      );
      if (seq !== inspectSeqRef.current || activeProjectRef.current !== captured) return;
      setInspection(r.inspection); setExcerpt(r.excerpt);
    } catch (e) {
      if ((e instanceof Error && e.name === 'AbortError') || seq !== inspectSeqRef.current || activeProjectRef.current !== captured) return;
      setInspection(null); setExcerpt(null); setInspectError((e as Error).message);
    }
  }, [projectId]);

  useEffect(() => {
    const iframe = iframeRef.current;
    clientRef.current?.dispose();
    clientRef.current = null;
    const boundProject = projectId;
    if (!iframe || !boundProject || dev.status !== 'running' || !dev.previewOrigin || !dev.nonce) return;
    const c = new PreviewClient(iframe, dev.previewOrigin, dev.nonce);
    clientRef.current = c;
    c.onReady = async () => {
      if (activeProjectRef.current !== boundProject) return;
      readyCount.current++;
      setReadyTick((t) => t + 1);
      c.setMode(modeRef.current);
      await pushOverrides();
      c.tree().then((t) => { if (activeProjectRef.current === boundProject) setTree(t); }).catch(() => { if (activeProjectRef.current === boundProject) setTree([]); });
      // Re-find the selected element after a reload (its ID changes when its file changes).
      if (selectedPathRef.current) {
        const item = await c.find(selectedPathRef.current).catch(() => null);
        if (activeProjectRef.current !== boundProject) return;
        if (item) { setSelected(item); setSelectedProjectId(boundProject); void inspectSelection(item); } else { setSelected(null); setSelectedProjectId(''); setInspection(null); }
      }
    };
    c.onResized = (r) => { if (activeProjectRef.current === boundProject) resizedRef.current(r); };
    c.onSelected = (s) => {
      if (activeProjectRef.current !== boundProject) return;
      selectedPathRef.current = s.domPath; setSelected(s); setSelectedProjectId(boundProject); setMedia(null); setLevelChoice({}); void inspectSelection(s);
    };
    c.onBrowserError = (e) => { if (activeProjectRef.current === boundProject && e.source === 'dev-server error box') devErrorBoxes.current++; if (activeProjectRef.current === boundProject) setErrors((x) => [...x.slice(-199), { time: new Date().toLocaleTimeString(), text: `${e.message}${e.source ? ` (${e.source}${e.line ? `:${e.line}` : ''})` : ''}`, kind: 'browser' }]); };
    c.onBlockedRequest = (b) => { if (activeProjectRef.current === boundProject) { const text = `Blocked outside request (${b.directive}): ${b.url || '(inline)'}`; setErrors((x) => (x.some((y) => y.text === text) ? x : [...x.slice(-199), { time: new Date().toLocaleTimeString(), text, kind: 'blocked' }])); } };
    c.onRejected = (reason, detail) => {
      setErrors((x) => [...x.slice(-199), { time: new Date().toLocaleTimeString(), text: `Ignored a message: ${reason}`, kind: 'security' }]);
      void api.post('/api/security-event', { event: 'preview-message-rejected', detail: `${reason}: ${detail}` }).catch(() => undefined);
    };
    iframe.src = dev.previewOrigin + route;
    return () => c.dispose();
  }, [projectId, dev.status, dev.previewOrigin, dev.nonce, face]); // eslint-disable-line react-hooks/exhaustive-deps

  const waitReady = async (after: number, timeout: number) => {
    const start = Date.now();
    while (readyCount.current <= after) { if (Date.now() - start > timeout) return false; await sleep(50); }
    return true;
  };
  const reloadPreview = async () => {
    const iframe = iframeRef.current;
    if (!iframe || !dev.previewOrigin) return false;
    const before = readyCount.current;
    iframe.src = dev.previewOrigin + route;
    return waitReady(before, 20000);
  };

  /**
   * Reloads the preview after files were removed. If the dev server shows its error box (it can, for
   * a moment, when the previous version of the page still imported a removed file), Studio asks it
   * to drop its cached modules for those files and reloads again, up to three times. Writes nothing.
   */
  const reloadUntilNoDevError = async (files: string[]) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = devErrorBoxes.current;
      await reloadPreview();
      await sleep(DEV_ERROR_GRACE_MS * 2);
      if (devErrorBoxes.current === before) return true;
      if (project && files.length) await api.post(`/api/projects/${project.id}/dev/sync`, { files: files.slice(0, 20) }).catch(() => undefined);
    }
    return false;
  };

  const goto = (r: string) => {
    setRoute(r); setSelected(null); setInspection(null); selectedPathRef.current = null;
    if (iframeRef.current && dev.previewOrigin) iframeRef.current.src = dev.previewOrigin + r;
  };

  // ---------------------------------------------------------------- dev server
  const startDev = async () => {
    if (!project) return;
    setDevBusy(true); setNotice({ kind: 'info', text: 'Starting the dev server with the approved command...' }); setTab('dev');
    try { setDev(await api.post<DevState>(`/api/projects/${project.id}/dev/start`)); setNotice(null); }
    catch (e) { setNotice({ kind: 'error', text: `Dev server did not start: ${(e as Error).message}` }); setDev(await api.get<DevState>(`/api/projects/${project.id}/dev`)); }
    finally { setDevBusy(false); }
  };
  const stopDev = async () => { if (!project) return; setDevBusy(true); try { setDev(await api.post<DevState>(`/api/projects/${project.id}/dev/stop`)); } finally { setDevBusy(false); } };
  const emergencyStop = async () => {
    await api.post('/api/stop');
    if (project) setDev(await api.get<DevState>(`/api/projects/${project.id}/dev`));
    setNotice({ kind: 'info', text: 'Emergency stop: every dev server Studio started has been stopped.' });
  };

  // ---------------------------------------------------------------- temporary edits
  const addEdit = async (e: TempEdit) => {
    // Style edits: ask the service what this would really change before previewing it. Ambiguous
    // sources are refused here, and rule edits are previewed on every affected element (D-012).
    if (e.kind === 'style' && project) {
      let se = e;
      try {
        if (!se.observed) throw new Error('the preview has not confirmed which styles apply to this element. Select it again.');
        const r = await api.post<{ impact: Impact; target: Record<string, unknown> | null }>(`/api/projects/${project.id}/impact`, { edit: { kind: 'style', id: se.id, property: se.property, value: se.value, media: se.media, ...(se.level && !se.media ? { level: se.level } : {}), observed: se.observed } });
        // Ask the real browser whether the declaration Studio would change really decides this
        // element's value here (specificity, order, !important, breakpoints). If not, refuse.
        if (r.target) {
          const c = clientRef.current;
          const probe = c && se.domPath ? await c.probe(se.id, se.domPath, { ...r.target, fileAbs: `${project.root.replace(/\\/g, '/').replace(/\/$/, '')}/${String(r.target.file)}` }).catch(() => null) : null;
          if (!probe || probe.key !== r.target.key || probe.result !== 'wins') {
            throw new Error(`the browser could not confirm that this is the declaration that decides ${se.property} here${probe ? ` (${probe.result}${probe.detail ? `: ${probe.detail}` : ''})` : ' (no answer from the preview)'}. Nothing was changed.`);
          }
          se = { ...se, confirm: { key: probe.key as string, result: probe.result } };
        }
        if (r.impact.scope === 'rule') se = { ...se, previewIds: r.impact.elements.map((x) => x.id), previewFilters: Object.fromEntries(r.impact.elements.filter((x) => x.onlyCopies?.length).map((x) => [x.id, x.onlyCopies!])) };
        se = { ...se, label: `${se.label} [${SCOPE_TEXT[r.impact.scope]}${r.impact.scope === 'element' ? '' : `, ${r.impact.elements.length} known element(s)`}${r.impact.certainty === 'partial' ? ', impact partly unknown' : ''}]` };
      } catch (err) {
        setNotice({ kind: 'error', text: `Not changed: ${(err as Error).message}` });
        return;
      }
      e = se;
    }
    edits.add(e); setEditsVersion((v) => v + 1); setProposals([]); setVerify(null); setTab('changes');
    if (beforeRef.current) { beforeRef.current = false; setShowBefore(false); }
    await pushOverrides();
    setNotice({ kind: 'info', text: e.kind === 'classes' ? 'Class change noted. Tailwind builds the new classes when the file is saved, so they show after you approve the diff.' : e.kind === 'prop' ? 'Prop change noted. Props show in the preview after you approve the diff.' : e.kind === 'text' && e.component ? 'Text change noted. Text passed to a component shows in the preview after you approve the diff.' : 'Temporary change shown in the preview. Files are unchanged until you approve a diff.' });
  };
  const undo = useCallback(async () => { if (edits.undo()) { setEditsVersion((v) => v + 1); setProposals([]); await pushOverrides(); } }, [edits, pushOverrides]);
  const redo = useCallback(async () => { if (edits.redo()) { setEditsVersion((v) => v + 1); setProposals([]); await pushOverrides(); } }, [edits, pushOverrides]);
  const discardAll = async () => { edits.clear(); setEditsVersion((v) => v + 1); setProposals([]); await pushOverrides(); setNotice(null); };
  const toggleBefore = async () => { beforeRef.current = !beforeRef.current; setShowBefore(beforeRef.current); await pushOverrides(); };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (workspace !== 'editor' || isTyping(ev.target)) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); void (ev.shiftKey ? redo() : undo()); return; }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') { ev.preventDefault(); void redo(); return; }
      if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.toLowerCase() === 'e') setMode((m) => (m === 'edit' ? 'browse' : 'edit'));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [workspace, undo, redo]);

  // ---------------------------------------------------------------- review, approve, verify
  const review = async (): Promise<boolean> => {
    if (!project || !edits.effective().length) return false;
    setBusy('Preparing diff...'); setVerify(null);
    try {
      const r = await api.post<{ proposals: ProposalView[] }>(`/api/projects/${project.id}/propose`, { edits: edits.toRequests() });
      setProposals(r.proposals); setAckPartial(false); setTab('changes'); setNotice(null);
      return true;
    } catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); return false; }
    finally { setBusy(''); }
  };

  const checksFor = async (list: TempEdit[]): Promise<VerifyCheck[]> => {
    const c = clientRef.current!;
    const out: VerifyCheck[] = [];
    for (const e of list) {
      const item = e.domPath ? await c.find(e.domPath).catch(() => null) : null;
      const id = item?.id ?? e.id;
      // The exact copy that was edited, when the element is repeated by a loop.
      const domPath = item ? e.domPath : undefined;
      if (e.kind === 'text') out.push(e.component ? { kind: 'component-text', id, text: e.text, domPath } : { kind: 'text', id, text: e.text, domPath });
      else if (e.kind === 'classes') {
        const before = e.before.split(/\s+/).filter(Boolean);
        const after = e.value.split(/\s+/).filter(Boolean);
        out.push({ kind: 'classes', id, add: after.filter((x) => !before.includes(x)), remove: before.filter((x) => !after.includes(x)), domPath });
      } else if (e.kind === 'prop') out.push(e.component ? { kind: 'component-prop', id, prop: e.prop, value: e.value, domPath } : { kind: 'island-prop', id, prop: e.prop, value: e.value, domPath });
      else {
        out.push({ kind: 'style', id, prop: e.property, value: e.value, domPath });
        const fam = e.property === 'font-family' ? /^\s*["']([^"']+)["']/.exec(e.value)?.[1] : null;
        if (fam) out.push({ kind: 'font', id, family: fam, domPath });
      }
    }
    return out;
  };

  const approve = async () => {
    if (!project || !proposals.length) return;
    const appliedEdits = proposals.some((p) => p.kind === 'edit') ? edits.effective() : [];
    const applied: ChangeView[] = [];
    const readiness: Readiness[] = [];
    setBusy('Writing approved changes...');
    try {
      for (const p of proposals) {
        const r = await api.post<{ change: ChangeView; readiness: Readiness }>(`/api/projects/${project.id}/proposals/${p.id}/apply`);
        applied.push(r.change);
        if (r.readiness) readiness.push(r.readiness);
      }
    } catch (e) {
      const stale = e instanceof ApiError && e.code === 'stale_write';
      setNotice({ kind: 'error', text: stale ? `${(e as Error).message} Your temporary edits are kept: review the diff again.` : (e as Error).message });
      setProposals([]); setBusy(''); await refreshChanges();
      return;
    }
    // The edits are in the source now; drop the temporary overrides so the check measures the files.
    if (appliedEdits.length) { edits.clear(); setEditsVersion((v) => v + 1); }
    setProposals([]);
    // Saving and checking are separate steps (D-028). First wait for evidence that the preview
    // shows what was saved; only then compare rendered values, once.
    setBusy('Saved to source. Waiting for the preview to show the saved files...');
    const ready = await waitForPreview(readiness);
    let results: VerifyResult[] = [];
    let outcome: 'verified' | 'mismatch' | 'not-ready' = 'verified';
    if (!ready.ok) outcome = 'not-ready';
    else if (appliedEdits.length) {
      results = await clientRef.current!.verify(await checksFor(appliedEdits)).catch(() => []);
      outcome = results.length > 0 && results.every((r) => r.ok) ? 'verified' : 'mismatch';
    }
    setVerify(results);
    const detail = outcome === 'not-ready'
      ? `NOT VERIFIED: the preview did not show the saved change within ${READY_TIMEOUT_MS / 1000} s (${ready.detail}). The file is saved; reload the preview later to check.`
      : `${ready.detail}\n${results.map((r) => `${r.ok ? 'OK' : 'MISMATCH'} ${JSON.stringify(r.check)} actual=${JSON.stringify(r.actual)} expected=${JSON.stringify(r.expected)}`).join('\n') || 'revert: preview shows the restored files'}`;
    for (const c of applied) await api.post(`/api/projects/${project.id}/changes/${c.id}/verification`, { ok: outcome === 'verified', outcome, detail }).catch(() => undefined);
    await refreshChanges();
    setBusy('');
    setNotice(outcome === 'verified'
      ? { kind: 'ok', text: appliedEdits.length ? 'Saved to source and verified in the browser after reload.' : 'Revert saved; the preview shows the restored files.' }
      : outcome === 'mismatch'
        ? { kind: 'error', text: 'Saved to source, but the browser shows a different value from the one saved. See the check results.' }
        : { kind: 'error', text: `Saved to source, but not verified: the preview did not show the saved change within ${READY_TIMEOUT_MS / 1000} seconds. Nothing was rolled back. Reload the preview later to check.` });
  };

  /**
   * Waits, up to READY_TIMEOUT_MS, for evidence that the preview shows the saved files: each saved
   * CSS declaration is in the loaded stylesheet, and elements from a saved .astro file carry its new
   * content hash. If a reload still shows the previous version, Studio asks the dev server to drop
   * its cached modules for exactly those files (a known dev-server state, D-028), then reloads.
   * Read-only towards the source: nothing is written while waiting.
   */
  const waitForPreview = async (readiness: Readiness[]): Promise<{ ok: boolean; detail: string }> => {
    const c = clientRef.current;
    if (!c || !project) return { ok: false, detail: 'the preview is not connected' };
    const root = project.root.replace(/\\/g, '/').replace(/\/$/, '');
    const checks: ReadyCheck[] = [];
    for (const r of readiness) {
      for (const op of r.css) checks.push({ kind: 'css', fileAbs: `${root}/${op.file}`, styleIndex: op.styleIndex, selector: op.selector, media: op.media, prop: op.prop, value: op.value });
      if (r.hash8 && !r.css.length) checks.push({ kind: 'markup', fileRel: r.file, hash8: r.hash8 });
    }
    const start = Date.now();
    const files = [...new Set(readiness.map((r) => r.file))];
    let synced = 0;
    let last = 'not checked yet';
    while (Date.now() - start < READY_TIMEOUT_MS) {
      const boxes = devErrorBoxes.current;
      await reloadPreview();
      const res = checks.length ? await c.readyCheck(checks).catch(() => null) : [];
      if (res && res.every((x) => x.ready)) {
        // The dev server can show its error box a moment after a reload (e.g. while it is still
        // processing the saved file). Give it a short moment; if the box appears, try again.
        await sleep(DEV_ERROR_GRACE_MS);
        if (devErrorBoxes.current === boxes) return { ok: true, detail: checks.length ? `preview showed the saved change after ${Date.now() - start} ms${synced ? ` (after refreshing the dev server's cache ${synced} time(s))` : ''}` : 'preview reloaded (no readiness evidence needed)' };
        last = 'the dev server showed its error box in the preview';
      } else last = res ? res.filter((x) => !x.ready).map((x) => x.detail).join('; ') : 'the preview did not answer';
      // The preview reloaded but still shows the previous version: ask the dev server to drop its
      // cached modules for the saved files, then check again after the next reload.
      if (files.length) { await api.post(`/api/projects/${project.id}/dev/sync`, { files }).catch(() => undefined); synced++; }
      // Pace the checks (250 ms, 500 ms, then 1 s) so a slow dev server isn't hammered with reloads.
      await sleep(Math.min(1000, 250 * 2 ** Math.min(synced - 1, 2)));
    }
    return { ok: false, detail: last };
  };

  const discardProposals = async () => {
    if (!project) return;
    for (const p of proposals) await api.post(`/api/projects/${project.id}/proposals/${p.id}/discard`).catch(() => undefined);
    setProposals([]);
  };

  const revert = async (c: ChangeView) => {
    if (!project) return;
    try {
      const r = await api.post<{ proposal: ProposalView }>(`/api/projects/${project.id}/changes/${c.id}/revert`);
      setProposals([r.proposal]); setAckPartial(false); setTab('changes');
      setNotice({ kind: 'info', text: 'Review the revert diff below, then approve it.' });
    } catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  };

  // ---------------------------------------------------------------- component insertion (C3)
  const onInserted = async (entry: InsertionEntry, rv: InsertionReview) => {
    if (!project) return;
    let found = false;
    if (rv.kind === 'insert' && entry.usageId) {
      // The new usage must show up in the preview after reload (the bridge lists it by its ID).
      for (let attempt = 1; attempt <= 3 && !found; attempt++) {
        await sleep(700);
        await reloadPreview();
        const items = await clientRef.current?.tree().catch(() => []) ?? [];
        found = items.some((i) => i.id === entry.usageId);
      }
    }
    const clean = rv.kind === 'revert' ? await reloadUntilNoDevError([rv.page, ...rv.files.map((f) => f.rel)]) : true;
    if (rv.kind === 'insert' && !entry.usageId) await reloadPreview();
    setAddComp(null);
    await refreshChanges();
    if (rv.kind === 'insert') {
      const text = found ? `${rv.componentName} was added and Studio found it in the preview after reload.` : `${rv.componentName} was saved, but Studio did not find it in the preview after reload. Check Browser errors and Dev server output.`;
      setInsertCheck({ ok: found, text }); setNotice({ kind: found ? 'ok' : 'error', text }); setTab('added');
      if (found && entry.usageId) clientRef.current?.select(entry.usageId);
    } else {
      const text = clean ? `${rv.componentName} was removed and the files were put back.` : `${rv.componentName} was removed and the files were put back, but the preview still shows a dev server error. Check Browser errors and Dev server output.`;
      setInsertCheck({ ok: clean, text });
      setNotice(clean ? { kind: 'ok', text: `Revert saved: ${rv.componentName} was removed.` } : { kind: 'error', text: `Revert saved: ${rv.componentName} was removed, but the preview still shows a dev server error. Check Browser errors and Dev server output.` });
    }
  };
  const revertInsertion = async (e: InsertionEntry) => {
    if (!project) return;
    try {
      const r = await api.post<{ insertion: InsertionReview }>(`/api/projects/${project.id}/insertions/${e.id}/revert`);
      setAddComp({ target: null, initial: r.insertion });
    } catch (err) { setNotice({ kind: 'error', text: (err as Error).message }); }
  };

  // ---------------------------------------------------------------- tokens and handoff
  const showTokenUsers = async (token: string) => {
    if (!project || !clientRef.current) return;
    const [inPage, inSource] = await Promise.all([
      clientRef.current.tokenUsers(token),
      api.post<{ locations: { file: string; line: number; selector: string; prop: string }[] }>(`/api/projects/${project.id}/token-usage`, { token }),
    ]);
    setTokenInfo({ token, users: inPage.users, locations: inSource.locations });
  };

  // ---------------------------------------------------------------- style edits (inspector and drag handles)
  const levelFor = (prop: string) => {
    const r = inspection?.styles[prop];
    return media || !r ? undefined : r.levels.find((l) => l.key === (levelChoice[prop] ?? r.defaultLevel));
  };
  const canEditStyle = (prop: string) => {
    const r = inspection?.styles[prop];
    return !!(r && r.editable && !unconfirmed && (media || levelFor(prop)));
  };
  const commitStyle = (prop: string, v: string, forced?: EditLevel) => {
    if (!selected?.id || !inspection?.styles[prop]) return;
    const r = inspection.styles[prop];
    const level = forced ?? levelFor(prop);
    return addEdit({ kind: 'style', id: selected.id, property: prop, value: v, media, token: level?.key === 'token' ? level.prop : null, level: level?.key, previewProp: level?.key === 'variant' ? level.prop : undefined, observed: observedRef.current ?? undefined, label: `${prop}${media ? ` @${media}` : ''}${level && level.key !== r.defaultLevel ? ` (${level.key})` : ''} on <${selected.tag}>`, domPath: selected.domPath });
  };

  // Drag handles: shown on the selected copy only for width and padding where an edit is possible
  // here, with the same destination the inspector would use. A release becomes an ordinary edit.
  const GRIP_PROPS = ['width', 'padding'] as const;
  const gripProps = selected?.kind === 'element' && mode === 'edit' && inspection ? GRIP_PROPS.filter(canEditStyle) : [];
  const gripKey = selected?.id ? `${selected.id}|${selected.domPath.join('.')}|${gripProps.join(',')}` : '';
  useEffect(() => {
    if (selected?.id) clientRef.current?.setGrips(selected.id, selected.domPath, [...gripProps]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gripKey, readyTick]);
  const resizedRef = useRef<(r: Resized) => void>(() => {});
  resizedRef.current = (r) => {
    if (!selected?.id || r.id !== selected.id || r.domPath.join('.') !== selected.domPath.join('.')) return;
    if (!canEditStyle(r.property)) { setNotice({ kind: 'error', text: `Not changed: ${r.property} can't be changed here. See the inspector for why.` }); return; }
    void commitStyle(r.property, r.value);
  };

  // ---------------------------------------------------------------- library (D-034)
  // Library styles become ordinary edits on the selected element, checked and approved as usual.
  const useLibraryStyles = async (styles: Record<string, string>, what: string): Promise<string> => {
    if (!selected?.id || !inspection) return 'Pick something in your page first, then press this again.';
    const used: string[] = [];
    const skipped: string[] = [];
    for (const [prop, value] of Object.entries(styles)) {
      if (canEditStyle(prop)) { await commitStyle(prop, value); used.push(prop); } else skipped.push(prop);
    }
    if (!used.length) return `Not changed: ${skipped.join(', ')} can't be changed on this element here. See the inspector for why.`;
    return `Showing ${what} on <${selected.tag}> (${used.join(', ')}). Approve it like any other change, or undo it.${skipped.length ? ` Not changed here: ${skipped.join(', ')}.` : ''}`;
  };
  const applyLook = async (scope: ApplyScope, values: Record<string, string>) => {
    if (!dock || !selected?.id || !inspection) {
      setNotice({ kind: 'info', text: 'Click the button or card on the page first, then Apply.' });
      return;
    }
    const look = pieceLook(dock.content, values);
    const used: string[] = [];
    const missed: string[] = [];
    for (const [prop, value] of Object.entries(look.styles)) {
      const style = inspection.styles[prop];
      const level = style ? pickLevel(style.levels, scope) : null;
      if (!style?.editable || unconfirmed || !level) { missed.push(prop); continue; }
      await commitStyle(prop, value, level);
      used.push(prop);
    }
    if (!used.length) {
      setNotice({ kind: 'error', text: missed.length
        ? `Nothing applied at this scope. ${missed.join(', ')} ${missed.length === 1 ? 'is' : 'are'} not a ${scope === 'site' ? 'shared token' : scope === 'page' ? 'shared rule on this page' : 'change that stays on this element alone'}. Choose another scope, or use the handoff if Studio cannot keep the behaviour.`
        : 'This piece has no colours, type, padding or corners that Studio can put on an existing element.' });
      return;
    }
    const held = look.notApplied.length ? ` Left as they are: ${look.notApplied.join(', ')}.` : '';
    const motion = look.notApplied.some((n) => /hover|transition|transform|animation/.test(n));
    const said = `The words and the link stay.${held}${motion ? ' Add the piece if you want its hover, press, transition or movement: that keeps the reduced-motion rule.' : ''} Review what will change, then approve it.`;
    if (await review()) setNotice({ kind: 'info', text: said });
  };
  const libraryTarget = selected?.id && inspection && dev.status === 'running' ? { id: selected.id, label: `<${selected.kind === 'component' ? inspection.tag : selected.tag}>` } : null;

  const makeHandoff = async () => {
    if (!project) return;
    setHandoff((h) => ({ ...h, busy: true }));
    try {
      const r = await api.post<{ markdown: string }>(`/api/projects/${project.id}/handoff`, {
        id: selected?.id ?? undefined, route, viewport: { width, height: iframeRef.current?.clientHeight ?? 900 }, request: handoff.request, screenshot: true,
        dom: selected ? { tag: selected.tag, text: selected.text, count: selected.count, outerHTML: selected.outerHTML } : undefined,
      });
      setHandoff((h) => ({ ...h, markdown: r.markdown, busy: false }));
    } catch (e) { setHandoff((h) => ({ ...h, busy: false, markdown: `Could not build the handoff: ${(e as Error).message}` })); }
  };

  // ---------------------------------------------------------------- render
  if (ready !== 'ok') return <div className="splash">{ready === 'loading' ? 'Connecting to Website Studio...' : ready}</div>;

  const human = navigator.webdriver !== true && agentFolder === null;
  const studio = face === 'studio' && human;
  const openDesign = (id: string) => {
    setFace('studio');
    setPresenting(false);
    setMode('edit');
    if (id === projectId) {
      if (dev.status !== 'running' && dev.status !== 'starting') void startDev();
      return;
    }
    openOnSelect.current = id;
    setProjectId(id);
  };
  const makeConcept = async (id: string) => {
    try {
      const r = await api.post<{ path: string; note: string }>(`/api/projects/${id}/concept`);
      setConceptPath(r.path);
      setAdding(true);
      setNotice({ kind: 'info', text: r.note });
    } catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  };
  const addedProject = async (p: Project) => {
    await loadProjects();
    setAdding(false);
    setConceptPath('');
    if (human) openDesign(p.id);
    else setProjectId(p.id);
  };

  if (human && face === 'home') {
    return (
      <>
        <Home
          projects={projects}
          agentsOn={agentsOn}
          online={online}
          onOpen={openDesign}
          onImport={() => setAdding(true)}
          onConcept={(id) => void makeConcept(id)}
          onEditor={() => setFace('editor')}
          onOpenPiece={(piece) => { setDock(piece); if (project) openDesign(project.id); else setNotice({ kind: 'info', text: 'Import a website first, then this piece is ready to use.' }); }}
          projectId={project?.id ?? ''}
          projectName={project?.name ?? null}
          projectContext={project?.context ?? null}
          onProjectUpdated={loadProjects}
          onNotice={setNotice}
        />
        {notice && <div className={`notice notice-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}<button type="button" className="link" onClick={() => setNotice(null)} aria-label="Dismiss">×</button></div>}
        {adding && (
          <AddProject
            agent={false}
            initialPath={conceptPath}
            onClose={() => { setAdding(false); setConceptPath(''); }}
            onAdded={(p) => void addedProject(p)}
            onOpenPrompts={() => { setAdding(false); setFace('editor'); setWorkspace('prompts'); }}
            canClose
          />
        )}
      </>
    );
  }

  const presetWidth = PRESETS.includes(width);
  const editableStyles = inspection && !inspection.island;
  return (
    <div className={`${workspace === 'prompts' ? 'app app-prompts' : 'app'}${studio ? ' app-studio' : ''}${presenting ? ' app-present' : ''}${studio && !detailsOpen ? ' details-closed' : ''}`}>
      <header className="top">
        {presenting ? (
          <>
            <strong className="brand">Presentation</strong>
            <div className="seg" role="group" aria-label="Device width">
              <button type="button" aria-pressed={width === 1440} onClick={() => setWidth(1440)}>Desktop</button>
              <button type="button" aria-pressed={width === 390} onClick={() => setWidth(390)}>Mobile</button>
            </div>
            <span className="spacer" />
            <button type="button" onClick={() => setPresenting(false)}>Exit</button>
          </>
        ) : studio ? (
          <>
            <strong className="brand">Website Studio</strong>
            <button type="button" onClick={() => { setFace('home'); setPresenting(false); }}>Home</button>
            <button type="button" onClick={() => setAdding(true)}>Import</button>
            <button type="button" className="primary" onClick={() => setImportOpen(true)}>Import design</button>
            <button type="button" onClick={() => void undo()} disabled={!edits.edits.length}>Undo</button>
            <button type="button" onClick={() => void redo()} disabled={!edits.undone.length}>Redo</button>
            <button type="button" className="primary" onClick={() => { if (proposals.length) void approve(); else void review(); }} disabled={!proposals.length && !pending.length}>{proposals.length ? 'Approve' : 'Apply'}</button>
            <button type="button" onClick={() => { setPresenting(true); setWidth(1440); }}>Present</button>
            <span className="spacer" />
            <button type="button" onClick={() => setDetailsOpen((v) => !v)}>{detailsOpen ? 'Hide details' : 'Details'}</button>
          </>
        ) : (
        <>
        <strong className="brand" title={build ? `Running from ${build.folder}` : undefined}>Website Studio</strong>
        {build && <span className="build-tag" aria-label="Running version" title={`Running from ${build.folder}`}>{build.branch} · {build.commit.slice(0, 7)}{build.changedFiles ? ` · ${build.changedFiles} changed` : ''}</span>}
        <div className="seg" role="group" aria-label="Workspace">
          <button type="button" aria-pressed={workspace === 'editor'} onClick={() => setWorkspace('editor')}>Editor</button>
          <button type="button" aria-pressed={workspace === 'prompts'} onClick={() => setWorkspace('prompts')}>Prompts</button>
        </div>
        <label className="field-inline">Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
            {projects.length === 0 && <option value="">No project</option>}
            {projects.map((p) => <option key={p.id} value={p.id}>{projectLabel(p, projects)}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => setAdding(true)}>Add project</button>
        <span className={`status status-${dev.status}`} role="status">Dev server: {dev.status}{dev.previewOrigin ? ` (${dev.previewOrigin})` : ''}</span>
        {project && (dev.status === 'running'
          ? <button type="button" onClick={stopDev} disabled={devBusy}>Stop dev server</button>
          : <button type="button" className="primary" onClick={startDev} disabled={devBusy} title={project.approvedCommand}>Start dev server</button>)}
        <span className="spacer" />
        {agentFolder === null && <button type="button" onClick={() => setLibraryOpen(true)}>Library</button>}
        {agentsOn && <button type="button" onClick={() => setAgentsPanel(true)}>Agents</button>}
        <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="Switch light or dark theme">{theme === 'dark' ? 'Light' : 'Dark'}</button>
        <button type="button" className="danger" onClick={emergencyStop} title="Stops every dev server Studio started">Emergency stop</button>
        </>
        )}
      </header>

      {agentFolder !== null && <div className="notice notice-info agent-banner" role="status">Agent session: works only on copies in {agentFolder}. Every change it approves is logged.</div>}
      {notice && <div className={`notice notice-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}<button type="button" className="link" onClick={() => setNotice(null)} aria-label="Dismiss">×</button></div>}

      <aside className="left" aria-label={studio ? 'Component library' : 'Pages and elements'}>
        {studio && !presenting ? (
          <DesignLibrary activeId={dock?.id ?? null} onOpen={setDock} pages={pages} route={route} onGoto={goto} onUseStyle={async (styles, what) => {
            const said = await useLibraryStyles(styles, what);
            if (said.startsWith('Showing')) await review();
            setNotice({ kind: said.startsWith('Showing') ? 'info' : 'error', text: said });
          }} />
        ) : (
        <>
        <section>
          <h2>Pages</h2>
          <ul className="list">
            {pages.map((p) => <li key={p.route}><button type="button" className={p.route === route ? 'item active' : 'item'} onClick={() => goto(p.route)}>{p.route} <small>{p.file}</small></button></li>)}
          </ul>
        </section>
        <section className="grow">
          <h2>Elements <small>(with source)</small></h2>
          {dev.status !== 'running' ? <p className="hint">Start the dev server to see the page.</p> : (
            <ul className="tree">
              {tree.map((t, i) => (
                <li key={`${t.id}-${i}`} style={{ paddingLeft: 6 + t.depth * 10 }}>
                  <button type="button" className={selected?.id === t.id ? 'item active' : 'item'} onClick={() => clientRef.current?.select(t.id)}>
                    <code>{t.tag}{t.cls ? `.${t.cls.split(/\s+/)[0]}` : ''}</code> <small>{t.text}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        </>
        )}
      </aside>

      <main className="centre">
        <div className="toolbar" role="toolbar" aria-label="Preview controls">
          <div className="seg" role="group" aria-label="Mode">
            <button type="button" aria-pressed={mode === 'browse'} onClick={() => setMode('browse')}>Browse</button>
            <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Edit <kbd>E</kbd></button>
          </div>
          <div className="seg" role="group" aria-label="Device width">
            {PRESETS.map((w) => <button key={w} type="button" aria-pressed={width === w} onClick={() => setWidth(w)}>{w}</button>)}
          </div>
          <label className="field-inline">Custom
            <input type="number" min={200} max={3840} value={presetWidth ? '' : width} placeholder="px" onChange={(e) => { const n = Number(e.target.value); if (n >= 200 && n <= 3840) setWidth(n); }} aria-label="Custom width in pixels" />
          </label>
          <button type="button" aria-pressed={showBefore} disabled={!pending.length} onClick={toggleBefore} title="Compare the saved source with your temporary changes">{showBefore ? 'Showing: before' : 'Showing: after'}</button>
          <button type="button" onClick={() => void reloadPreview()} disabled={dev.status !== 'running'}>Reload</button>
        </div>
        {studio && proposals.length > 0 && (
          <div className="apply-bar" role="region" aria-label="What will change">
            {proposals.flatMap((p) => p.impacts).map((imp, i) => (
              <div key={i}>
                <strong>{imp.summary}</strong>
                <ul>{imp.elements.slice(0, 12).map((el) => <li key={el.id}><code>{el.tag}</code> {el.file}:{el.line}</li>)}</ul>
                {imp.unknowns.length > 0 && <p className="hint">{imp.unknowns.join(' ')}</p>}
              </div>
            ))}
            <div className="row-actions">
              {proposals.some((p) => p.impacts.some((i) => i.certainty === 'partial')) && (
                <label className="ack"><input type="checkbox" checked={ackPartial} onChange={(e) => setAckPartial(e.target.checked)} /> I have reviewed the parts Studio could not fully list.</label>
              )}
              <button type="button" className="primary" onClick={() => void approve()} disabled={!!busy || (proposals.some((p) => p.impacts.some((i) => i.certainty === 'partial')) && !ackPartial)}>Approve</button>
              <button type="button" onClick={() => void discardAll()}>Discard</button>
              <button type="button" onClick={() => setDetailsOpen(true)}>Show the file change</button>
            </div>
          </div>
        )}
        <div className="stage">
          {dev.status === 'running'
            ? <iframe ref={iframeRef} title="Live site preview" style={{ width }} sandbox="allow-scripts allow-same-origin allow-forms allow-modals" />
            : <div className="empty">{project ? <>The dev server is not running.<br />Studio will run this approved command (no shell, on 127.0.0.1 only):<pre>{project.approvedCommand}</pre><button type="button" className="primary" onClick={startDev} disabled={devBusy}>Start dev server</button></> : 'Add a project to begin.'}</div>}
        </div>
      </main>

      <aside className="right" aria-label={studio && dock ? 'Design controls' : 'Inspector'}>
        {studio && dock && !presenting ? (
          <Workshop
            dock
            piece={{ id: dock.id, name: dock.name, versions: [{ n: dock.version }], variants: dock.variants }}
            version={dock.version}
            content={dock.content}
            onClose={() => setDock(null)}
            onChanged={() => undefined}
            onInsert={libraryTarget ? (p) => setAddComp({ target: libraryTarget, initial: null, piece: { pieceId: dock.id, name: dock.name, version: dock.version, variantId: p.variantId, values: p.values } }) : null}
            onUseLook={null}
            onApplyLook={(scope, values) => void applyLook(scope, values)}
          />
        ) : studio && !detailsOpen && !presenting ? (
          <p className="hint">Choose a button or card on the left, then click the matching part of the website.</p>
        ) : (
        <>
        {!selected && <p className="hint">{mode === 'edit' ? 'Click an element in the preview, or pick one from the Elements list.' : 'Browse mode: the site behaves normally. Press E to switch to Edit and select elements.'}</p>}
        {selected && (
          <div className="inspector">
            <div className="insp-head">
              <code className="tag">&lt;{selected.kind === 'component' && inspection ? inspection.tag : selected.tag}&gt;</code>
              {inspection && <span className={`badge badge-${LABEL_CLASS[inspection.label] ?? 'muted'}`}>{inspection.label}</span>}
              {!selected.id && <span className="badge badge-muted">no source mapping</span>}
            </div>
            {inspection && <p className="where"><code>{inspection.file}:{inspection.line}</code>{selected.count > 1 ? ` · ${selected.count} copies on this page` : ''}</p>}
            {inspection && <p className="reason">{inspection.labelReason}</p>}
            {inspectError && <p className="error-text">{inspectError}</p>}
            {inspection && !inspection.island && unconfirmed && <p className="error-text">The preview did not confirm which styles apply to this element (it may have been reloading), so style edits are not offered. Select the element again.</p>}
            <div className="row-actions">
              {(!inspection || inspection.label === 'shared' || inspection.label === 'read only' || inspection.label === 'needs agent') && (
                <button type="button" onClick={() => setHandoff({ open: true, request: '', markdown: '', busy: false })}>Copy handoff for an agent</button>
              )}
              {selected.id && inspection && dev.status === 'running' && (
                <button type="button" onClick={() => setAddComp({ target: { id: selected.id!, label: `<${selected.kind === 'component' ? inspection.tag : selected.tag}>` }, initial: null })}>Add a component here</button>
              )}
              <button type="button" onClick={() => setWorkspace('prompts')} title="Fill a prompt using this selected element and source excerpt">Use with prompt</button>
            </div>

            {inspection && (
              <section className="group">
                <h3>Text</h3>
                {inspection.text.editable
                  ? <TextEditor key={`${selected.id}-${editsVersion}-${inspection.text.value}`} initial={(pending.find((e) => e.kind === 'text' && e.id === selected.id) as { text?: string } | undefined)?.text ?? inspection.text.value ?? ''} onCommit={(t) => addEdit({ kind: 'text', id: selected.id!, text: t, label: inspection.label === 'component' ? `Text passed to ${inspection.island?.component ?? 'component'}` : `Text of <${selected.tag}>`, domPath: selected.domPath, component: inspection.label === 'component' })} />
                  : <p className="hint">{inspection.text.reason}{inspection.label === 'read only' ? '' : '.'}</p>}
              </section>
            )}

            {inspection?.tailwind && (
              <section className="group">
                <h3>Tailwind classes <small>({inspection.tailwind.attr}{inspection.tailwind.version ? `, Tailwind ${inspection.tailwind.version}` : ''})</small></h3>
                {inspection.tailwind.editable
                  ? <ValueInput key={`${selected.id}-classes-${editsVersion}-${inspection.tailwind.value}`} initial={(pending.find((e) => e.kind === 'classes' && e.id === selected.id) as { value?: string } | undefined)?.value ?? inspection.tailwind.value ?? ''} label="Tailwind classes" onCommit={(v) => addEdit({ kind: 'classes', id: selected.id!, value: v, before: inspection.tailwind!.value ?? '', label: `Classes of ${inspection.label === 'component' ? inspection.island?.component ?? 'component' : `<${selected.tag}>`}`, domPath: selected.domPath })} />
                  : <p className="hint">{inspection.tailwind.value ?? ''}</p>}
                <p className="hint">{inspection.tailwind.reason}</p>
              </section>
            )}

            {inspection?.island && (
              <section className="group">
                <h3>Component props <small>({inspection.island.component}, {inspection.island.hydrated ? 'React island' : 'rendered on the server'})</small></h3>
                {inspection.island.props.filter((p) => !(inspection.tailwind?.editable && p.name === inspection.tailwind.attr)).map((p) => (
                  <div className="row" key={p.name}>
                    <span className="prop">{p.name}</span>
                    {p.editable
                      ? <ValueInput key={`${selected.id}-${p.name}-${editsVersion}-${p.value}`} initial={p.value ?? ''} label={`Prop ${p.name}`} onCommit={(v) => addEdit({ kind: 'prop', id: selected.id!, prop: p.name, value: v, label: `Prop ${p.name} of ${inspection.island!.component}`, domPath: selected.domPath, component: !inspection.island!.hydrated })} />
                      : <span className="hint">{p.kind === 'expression' ? `{${p.value}} (expression: needs agent)` : String(p.value)}</span>}
                  </div>
                ))}
              </section>
            )}

            {editableStyles && (
              <>
                <div className="row bp">
                  <span className="prop">Applies to</span>
                  <select value={media ?? ''} onChange={(e) => setMedia(e.target.value || null)} aria-label="Which screen sizes the style change applies to">
                    <option value="">All screen sizes</option>
                    {width < 1440 && <option value={`(max-width: ${width}px)`}>Only up to {width}px wide</option>}
                  </select>
                </div>
                {SECTIONS.map((sec) => (
                  <section className="group" key={sec.title}>
                    <h3>{sec.title}</h3>
                    {sec.props.map((prop) => {
                      const r = inspection.styles[prop];
                      if (!r) return null;
                      const pendingEdit = pending.find((e) => e.kind === 'style' && e.id === selected.id && e.property === prop && e.media === media) as { value?: string } | undefined;
                      const usesToken = !!r.token && !media;
                      const level = levelFor(prop);
                      const commit = (v: string) => commitStyle(prop, v);
                      return (
                        <div className="prop-block" key={prop}>
                          <div className="row">
                            <span className="prop">{prop}</span>
                            {r.editable && !unconfirmed && (media || level)
                              ? <ValueInput key={`${selected.id}-${prop}-${media}-${level?.key}-${editsVersion}-${pendingEdit?.value ?? sourceValue(r, level)}`} initial={pendingEdit?.value ?? sourceValue(r, level)} label={prop} onCommit={commit} />
                              : <span className="hint">{unconfirmed && r.editable ? 'Not confirmed by the browser yet. Select the element again.' : r.editable ? 'Only a shared rule can hold this. Choose it below if every copy should change.' : r.reason}</span>}
                            {r.editable && !unconfirmed && (media || level) && (prop === 'color' || prop === 'background-color') && <input type="color" aria-label={`Pick ${prop}`} value={toHex(selected.computed[prop] ?? '')} onChange={(e) => commit(e.target.value)} />}
                          </div>
                          <div className="src">
                            <span title={r.target}>{sourceText(r)}</span> <span className="computed">now {selected.computed[prop] || '-'}</span>
                            {usesToken && <button type="button" className="link" onClick={() => void showTokenUsers(r.token!.name)}>who uses {r.token!.name}?</button>}
                          </div>
                          {r.editable && !unconfirmed && !media && (r.levels.length > 1 || !r.defaultLevel) && (
                            <div className="row level">
                              <span className="prop">Change</span>
                              <select value={level?.key ?? ''} onChange={(ev) => setLevelChoice((x) => ({ ...x, [prop]: ev.target.value }))} aria-label={`Where the ${prop} change goes`}>
                                {!level && <option value="" disabled>Choose where the change goes…</option>}
                                {r.levels.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
                              </select>
                            </div>
                          )}
                          {r.editable && <div className="target">Edits: {media ? `@media ${media} rule in the same stylesheet as the base rule` : level ? `${level.label} · ${level.file}:${level.line}` : r.target}</div>}
                          {!media && r.overriddenAt.length > 0 && <div className="target warn-text">Overridden at: {r.overriddenAt.map((o) => `@media ${o.media} (${o.file}:${o.line})`).join('; ')}</div>}
                          {tokenInfo && tokenInfo.token === r.token?.name && !media && (
                            <div className="token-users">
                              <strong>{tokenInfo.users.length} element(s) on this page</strong> use {tokenInfo.token}:
                              <ul>{tokenInfo.users.map((u, i) => <li key={i}><code>{u.tag}</code> {u.text}</li>)}</ul>
                              <strong>Source rules:</strong>
                              <ul>{tokenInfo.locations.map((l, i) => <li key={i}><code>{l.selector}</code> {l.prop} · {l.file}:{l.line}</li>)}</ul>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>
                ))}
              </>
            )}

            {excerpt && (
              <section className="group">
                <h3>Source <small>(read only)</small></h3>
                <pre className="code">{excerpt.lines.map((l, i) => `${String(excerpt.startLine + i).padStart(4)} | ${l}`).join('\n')}</pre>
              </section>
            )}
          </div>
        )}
        </>
        )}
      </aside>

      <section className="bottom" aria-label="Changes and output">
        <div className="tabs" role="tablist">
          {([['changes', `Diff${pending.length ? ` (${pending.length} pending)` : ''}`], ['log', 'Change log'], ['added', `Added components${insertions.length ? ` (${insertions.filter((i) => i.kind === 'insert' && i.status === 'saved').length})` : ''}`], ['errors', `Browser errors${errors.length ? ` (${errors.length})` : ''}`], ['dev', 'Dev server output']] as [Tab, string][]).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label}</button>
          ))}
          <span className="spacer" />
          {busy && <span className="busy" role="status">{busy}</span>}
        </div>
        <div className="tab-body">
          {tab === 'changes' && (
            <div className="changes">
              <div className="pending">
                <div className="row-actions">
                  <strong>Temporary changes</strong>
                  <button type="button" onClick={() => void undo()} disabled={!edits.edits.length}>Undo</button>
                  <button type="button" onClick={() => void redo()} disabled={!edits.undone.length}>Redo</button>
                  <button type="button" onClick={() => void discardAll()} disabled={!pending.length}>Discard all</button>
                  <button type="button" className="primary" onClick={() => void review()} disabled={!pending.length || !!busy}>Review diff</button>
                </div>
                {pending.length ? <ol>{pending.map((e, i) => <li key={i}>{e.label}: <code>{e.kind === 'text' ? e.text : e.value}</code></li>)}</ol> : <p className="hint">No temporary changes. Files are exactly as saved.</p>}
                {verify && (
                  <div className="verify">
                    <strong>Check after reload</strong>
                    <ul>{verify.map((r, i) => <li key={i} className={r.ok ? 'ok-text' : 'error-text'}>{r.ok ? 'Verified' : 'Mismatch'}: {r.check.kind} {'prop' in r.check ? r.check.prop : ''} expected {JSON.stringify(r.expected)}, browser shows {JSON.stringify(r.actual)}</li>)}</ul>
                  </div>
                )}
              </div>
              <div className="proposals">
                {proposals.length === 0 ? <p className="hint">Press Review diff to see exactly what will change in the source files.</p> : (
                  <>
                    <div className="row-actions">
                      <strong>{proposals.length} file(s) will change</strong>
                      <button type="button" className="primary" onClick={() => void approve()} disabled={!!busy || (proposals.some((p) => p.impacts.some((i) => i.certainty === 'partial')) && !ackPartial)}>Approve and write</button>
                      <button type="button" onClick={() => void discardProposals()}>Cancel</button>
                    </div>
                    {proposals.some((p) => p.impacts.some((i) => i.certainty === 'partial')) && (
                      <label className="ack">
                        <input type="checkbox" checked={ackPartial} onChange={(e) => setAckPartial(e.target.checked)} />
                        I have read what Studio could not determine below, and still want to write this change.
                      </label>
                    )}
                    {proposals.map((p) => (
                      <div key={p.id} className="diff-file">
                        <div className="diff-head"><code>{p.file}</code> <span className="ok-text">+{p.linesAdded}</span> <span className="error-text">-{p.linesRemoved}</span> <small>{p.summaries.join('; ')}</small></div>
                        {p.impacts.map((imp, k) => <ImpactView key={k} impact={imp} />)}
                        <pre className="diff">{p.diff.split('\n').filter((l) => !l.startsWith('===')).map((l, i) => <span key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>{l}{'\n'}</span>)}</pre>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}
          {tab === 'log' && (
            changes.length === 0 ? <p className="hint">No saved changes yet. The log is stored on disk and survives restarts.</p> : (
              <table className="log">
                <thead><tr><th>When</th><th>What</th><th>File</th><th>Saved?</th><th>Check</th><th /></tr></thead>
                <tbody>{changes.map((c) => {
                  const reverted = changes.some((x) => x.revertOf === c.id && SAVED(x));
                  return (
                    <tr key={c.id}>
                      <td>{new Date(c.time).toLocaleString()}</td>
                      <td>{c.kind === 'revert' ? 'Revert: ' : ''}{c.summaries.join('; ').replace(/^Revert: /, '')}</td>
                      <td><code>{c.file}</code></td>
                      <td><span className={SAVED(c) ? 'ok-text' : 'error-text'} title={c.statusDetail}>{STATUS_TEXT[c.status] ?? c.status}</span></td>
                      <td>{c.verification ? (c.verification.ok ? <span className="ok-text" title={c.verification.detail}>verified</span> : c.verification.outcome === 'mismatch' ? <span className="error-text" title={c.verification.detail}>mismatch</span> : <span className="error-text" title={c.verification.detail}>not verified</span>) : <span className="hint">not checked</span>}</td>
                      <td>{c.kind === 'edit' && SAVED(c) && !reverted ? <button type="button" onClick={() => void revert(c)}>Revert</button> : reverted ? <span className="hint">reverted</span> : null}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            )
          )}
          {tab === 'added' && (
            <div className="added">
              {insertCheck && <p className={insertCheck.ok ? 'ok-text' : 'error-text'} role="status">{insertCheck.text}</p>}
              {insertions.length === 0 ? <p className="hint">No components added yet. Select an element in the preview and choose Add a component here.</p> : (
                <table className="log">
                  <thead><tr><th>When</th><th>What</th><th>Page</th><th>Saved?</th><th /></tr></thead>
                  <tbody>{insertions.map((e) => {
                    const reverted = insertions.some((x) => x.revertOf === e.id && x.status === 'saved');
                    return (
                      <tr key={e.id}>
                        <td>{new Date(e.time).toLocaleString()}</td>
                        <td>{e.summary}</td>
                        <td><code>{e.page}</code></td>
                        <td><span className={e.status === 'saved' ? 'ok-text' : 'error-text'} title={e.statusDetail}>{e.status === 'saved' ? 'saved' : e.status === 'rolled-back' ? 'not saved' : e.status}</span></td>
                        <td>{e.kind === 'insert' && e.status === 'saved' && !reverted ? <button type="button" onClick={() => void revertInsertion(e)}>Revert</button> : reverted ? <span className="hint">reverted</span> : null}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              )}
            </div>
          )}
          {tab === 'errors' && (errors.length === 0 ? <p className="hint">No browser errors reported by the preview.</p> : <>{errors.some((e) => e.kind === 'blocked') && <p className="hint">The preview may only load from this computer. Outside requests are blocked on purpose while you edit an isolated copy.</p>}<ul className="mono">{errors.map((e, i) => <li key={i} className={e.kind === 'browser' ? 'error-text' : 'warn-text'}>{e.time} {e.text}</li>)}</ul></>)}
          {tab === 'dev' && (
            <pre className="mono logs">{(dev.command ? `Command: ${dev.command}\n\n` : '') + logs.map((l) => `${l.time.slice(11, 19)} ${l.stream === 'err' ? '!' : ' '} ${l.text}`).join('\n')}</pre>
          )}
        </div>
      </section>

      {workspace === 'prompts' && (
        <PromptLibraryView
          projectId={projectId}
          projectName={project?.name ?? null}
          projectContext={project?.context ?? null}
          selectionContext={projectId ? ({
            projectId,
            id: selectedProjectId === projectId ? (selected?.id ?? null) : null,
            route: selectedProjectId === projectId ? route : '/',
            viewport: { width, height: iframeRef.current?.clientHeight || 900 },
            domSummary: selectedProjectId === projectId && selected
              ? { tag: selected.tag, text: selected.text, count: selected.count }
              : null,
          } satisfies SelectionContextInput) : null}
          onProjectUpdated={loadProjects}
          onNotice={setNotice}
        />
      )}

      {adding && (
        <AddProject
          agent={agentFolder !== null}
          initialPath={conceptPath}
          onClose={() => { setAdding(false); setConceptPath(''); }}
          onAdded={(p) => void addedProject(p)}
          onOpenPrompts={() => { setAdding(false); setWorkspace('prompts'); }}
          canClose={projects.length > 0}
        />
      )}
      {agentsPanel && <AgentsPanel onClose={() => setAgentsPanel(false)} />}

      {libraryOpen && <LibraryPanel selection={selected?.id ? { label: `<${selected.tag}>`, computed: selected.computed, text: selected.text } : null} canUseCode={!!libraryTarget} onClose={() => setLibraryOpen(false)} onOpenPrompts={() => { setLibraryOpen(false); setWorkspace('prompts'); }} onUseStyles={useLibraryStyles} onUseCode={(code, source) => { if (!libraryTarget) return; setLibraryOpen(false); setAddComp({ target: libraryTarget, initial: null, prefill: { code, source, licence: 'Original (yours)' } }); }}
        onUsePiece={(piece) => { if (!libraryTarget) return; setLibraryOpen(false); setAddComp({ target: libraryTarget, initial: null, piece }); }} />}
      {addComp && project && <AddComponent projectId={project.id} target={addComp.target} initial={addComp.initial} prefill={addComp.prefill} piece={addComp.piece} onClose={() => setAddComp(null)} onApplied={onInserted} />}
      {importOpen && (
        <ImportDesign
          agentsOn={agentsOn}
          canInsert={!!libraryTarget}
          onClose={() => setImportOpen(false)}
          onUseCode={(code) => { if (!libraryTarget) return; setImportOpen(false); setAddComp({ target: libraryTarget, initial: null, prefill: { code, source: 'Pasted design', licence: 'Original (yours)' } }); }}
        />
      )}

      {handoff.open && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="handoff-title">
          <div className="modal-body">
            <h2 id="handoff-title">Manual handoff</h2>
            <p className="hint">Studio will not edit this directly. Describe what you want; Studio builds a structured brief with the source location, screenshot and project rules. Nothing is sent anywhere: you copy it yourself.</p>
            <label className="stack">What should change?
              <textarea rows={3} value={handoff.request} onChange={(e) => setHandoff((h) => ({ ...h, request: e.target.value }))} />
            </label>
            <div className="row-actions">
              <button type="button" className="primary" onClick={() => void makeHandoff()} disabled={handoff.busy}>{handoff.busy ? 'Building...' : 'Build handoff'}</button>
              <button type="button" onClick={() => void navigator.clipboard.writeText(handoff.markdown)} disabled={!handoff.markdown}>Copy</button>
              <button type="button" onClick={() => setHandoff({ open: false, request: '', markdown: '', busy: false })}>Close</button>
            </div>
            {handoff.markdown && <textarea className="mono" readOnly rows={16} value={handoff.markdown} aria-label="Handoff Markdown" />}
          </div>
        </div>
      )}
    </div>
  );
}

function ImpactView({ impact }: { impact: Impact }) {
  return (
    <div className={`impact impact-${impact.certainty}`}>
      <div><span className={`badge badge-${impact.scope === 'element' ? 'ok' : 'warn'}`}>{SCOPE_TEXT[impact.scope]}</span> {impact.summary}</div>
      {impact.rules.length > 0 && <div><strong>Source locations:</strong> {impact.rules.map((r) => `${r.selector}${r.media ? ` @media ${r.media}` : ''} (${r.file}:${r.line})`).join('; ')}</div>}
      {impact.elements.length > 0 && <div><strong>Known affected elements:</strong> {impact.elements.map((e) => `<${e.tag}${e.classes[0] ? '.' + e.classes[0] : ''}> ${e.file}:${e.line}${e.note ? ` (${e.note})` : ''}`).join('; ')}</div>}
      {impact.notes.map((n, i) => <div key={i}>{n}</div>)}
      {impact.unknowns.length > 0 && <div className="warn-text"><strong>Studio cannot determine the full impact:</strong><ul>{impact.unknowns.map((u, i) => <li key={i}>{u}</li>)}</ul></div>}
    </div>
  );
}

// Keys include the current source value, so inputs refresh when the inspection reloads after a save.
function ValueInput({ initial, label, onCommit }: { initial: string; label: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(initial);
  const commit = () => { if (v.trim() && v !== initial) onCommit(v.trim()); };
  return <input className="value" value={v} aria-label={label} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') setV(initial); }} />;
}

function TextEditor({ initial, onCommit }: { initial: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(initial);
  const commit = () => { if (v.trim() && v !== initial) onCommit(v); };
  return <textarea className="value" rows={2} value={v} aria-label="Text" onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); } if (e.key === 'Escape') setV(initial); }} />;
}

function AddProject({ onClose, onAdded, onOpenPrompts, canClose, agent, initialPath = '' }: { onClose: () => void; onAdded: (p: Project) => void; onOpenPrompts: () => void; canClose: boolean; agent: boolean; initialPath?: string }) {
  const [path, setPath] = useState(initialPath);
  const [check, setCheck] = useState<null | { ok: boolean; root: string; reason?: string; name?: string; astroVersion?: string; proposedCommand?: string; notes?: string[]; safety?: { findings: { severity: string; kind: string; file: string; line: number | null; detail: string }[]; blocking: number; warnings: number; scannedFiles: number; warningsHash: string; limits: string } }>(null);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'folder' | 'link'>('folder');
  const inspectFolder = async (folder = path) => {
    setError(''); setCheck(null); setAck(false);
    try { const r = await api.post<typeof check & object>('/api/projects/inspect', { path: folder }); setCheck(r); setName(r.name ?? ''); } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => { if (initialPath.trim()) void inspectFolder(initialPath); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const approve = async () => {
    if (!check?.proposedCommand) return;
    try { const r = await api.post<{ project: Project }>('/api/projects/approve', { path, command: check.proposedCommand, name, acknowledgedWarnings: check.safety?.warnings ? check.safety.warningsHash : undefined }); onAdded(r.project); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="add-title">
      <div className="modal-body">
        <h2 id="add-title">Add an Astro project</h2>
        <div className="tabs source-tabs" role="tablist" aria-label="Where the site comes from">
          <button type="button" role="tab" aria-selected={mode === 'folder'} className={mode === 'folder' ? 'active' : ''} onClick={() => setMode('folder')}>A folder on this computer</button>
          <button type="button" role="tab" aria-selected={mode === 'link'} className={mode === 'link' ? 'active' : ''} onClick={() => setMode('link')}>A link (GitHub or website)</button>
        </div>
        {mode === 'link' && <OpenLink agent={agent} onReady={(root) => { setPath(root); void inspectFolder(root); }} />}
        {mode === 'folder' && <>
        <p className="hint">Only folders you approve here are readable or writable by Studio. Studio checks the folder, then shows the exact command it would run. Nothing runs until you press Start.</p>
        <label className="stack">Project folder (full path)
          <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\\Users\\you\\Sites\\my-astro-site" />
        </label>
        </>}
        <div className="row-actions">
          {mode === 'folder' && <button type="button" className="primary" onClick={() => void inspectFolder()} disabled={!path.trim()}>Check folder</button>}
          {!canClose && mode === 'folder' && <button type="button" onClick={onOpenPrompts}>Open Prompt Library</button>}
          {canClose && <button type="button" onClick={onClose}>Cancel</button>}
        </div>
        {error && <p className="error-text" role="alert">{error}</p>}
        {check && !check.ok && <div className="row-actions"><p className="error-text" role="alert">Not supported: {check.reason}{agent ? " If this copy is waiting for the owner, ask them to allow it under Agents, then check again." : ''}</p><button type="button" onClick={() => void inspectFolder(check.root || path)}>Check again</button></div>}
        {check?.ok && (
          <div className="approve">
            <p>Found Astro {check.astroVersion} in <code>{check.root}</code></p>
            <label className="stack">Name <input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <p><strong>Command Studio will run when you start the dev server:</strong></p>
            <pre className="code">{check.proposedCommand}</pre>
            <ul>{check.notes?.map((n) => <li key={n}>{n}</li>)}</ul>
            {check.safety && (
              <div className="safety">
                <p><strong>Safety check</strong> ({check.safety.scannedFiles} files read): {check.safety.blocking ? <span className="error-text">{check.safety.blocking} problem(s) must be removed from this copy before it can be used</span> : <span className="ok-text">nothing blocking</span>}{check.safety.warnings ? <span className="warn-text">, {check.safety.warnings} warning(s) to review</span> : ''}.</p>
                {check.safety.findings.length > 0 && <ul>{check.safety.findings.map((f, i) => <li key={i} className={f.severity === 'block' ? 'error-text' : 'warn-text'}>{f.severity === 'block' ? 'Must fix' : 'Warning'}: <code>{f.file}{f.line ? `:${f.line}` : ''}</code> {f.detail}</li>)}</ul>}
                <p className="hint">{check.safety.limits}</p>
                {check.safety.warnings > 0 && !check.safety.blocking && <label className="ack"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I have reviewed these warnings for this isolated copy.</label>}
              </div>
            )}
            <button type="button" className="primary" onClick={() => void approve()} disabled={!!check.safety?.blocking || (!!check.safety?.warnings && !ack)}>Approve this folder and command</button>
          </div>
        )}
      </div>
    </div>
  );
}
