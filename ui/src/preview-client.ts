// Studio-side end of the preview bridge. Accepts a message only if it comes from the preview
// iframe's window, from the exact preview origin, with this session's nonce, and in a known
// shape. Anything else is ignored and reported to the security log.
export interface Selected {
  id: string | null;
  kind: 'element' | 'island' | 'component' | 'unmapped';
  tag: string;
  count: number;
  text: string;
  computed: Record<string, string>;
  islandProps: Record<string, unknown> | null;
  rect: { x: number; y: number; width: number; height: number };
  outerHTML: string;
  domPath: number[];
}

/** The bridge's report when a drag handle is released (bridge.js startDrag/endDrag). */
export interface Resized { id: string; domPath: number[]; property: 'width' | 'padding'; value: string }

export interface Overrides {
  tokens: { name: string; value: string }[];
  rules: { id: string; prop: string; value: string; media?: string | null; has?: string[]; not?: string[] }[];
  texts: { id: string; text: string }[];
}

// domPath picks the exact copy when one source element is rendered several times (a loop).
type Check = ({ kind: 'style'; id: string; prop: string; value: string } | { kind: 'text'; id: string; text: string } | { kind: 'island-prop'; id: string; prop: string; value: string } | { kind: 'component-prop'; id: string; prop: string; value: string } | { kind: 'component-text'; id: string; text: string } | { kind: 'classes'; id: string; add: string[]; remove: string[] } | { kind: 'font'; id?: string; family: string }) & { domPath?: number[] };
export type VerifyCheck = Check;
export interface VerifyResult { check: Check; ok: boolean; actual: unknown; expected: unknown }

const isStr = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
const isStrOrNull = (v: unknown, max: number) => v === null || isStr(v, max);
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const reqId = (m: Record<string, unknown>) => isStrOrNull(m.requestId, 64);

export const SCHEMAS: Record<string, (m: Record<string, unknown>) => boolean> = {
  ready: (m) => isStr(m.path, 500) && isStr(m.title, 500),
  selected: (m) => isStrOrNull(m.id, 600) && ['element', 'island', 'component', 'unmapped'].includes(m.kind as string) && isStr(m.tag, 60) && isNum(m.count) && isStr(m.text, 600) && isObj(m.computed) && Object.values(m.computed).every((v) => isStr(v, 500)) && isObj(m.rect) && isStr(m.outerHTML, 1600) && (m.islandProps === null || isObj(m.islandProps)) && Array.isArray(m.domPath) && m.domPath.length <= 60,
  // A drag handle was released: the new width or padding, in whole or decimal px only.
  resized: (m) => isStr(m.id, 600) && ['width', 'padding'].includes(m.property as string) && isStr(m.value, 80)
    && (m.property === 'width' ? /^\d{1,5}(\.\d{1,2})?px$/ : /^\d{1,4}(\.\d{1,2})?px( \d{1,4}(\.\d{1,2})?px){1,3}$/).test(m.value as string)
    && Array.isArray(m.domPath) && m.domPath.length <= 60 && m.domPath.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 10000),
  'browser-error': (m) => isStr(m.message, 600) && isStr(m.source, 300) && isNum(m.line),
  'blocked-request': (m) => isStr(m.url, 300) && isStr(m.directive, 60),
  'overrides-applied': reqId,
  'verify-result': (m) => reqId(m) && Array.isArray(m.results) && m.results.length <= 50,
  'token-users-result': (m) => reqId(m) && isStr(m.token, 80) && Array.isArray(m.users) && m.users.length <= 5000 && Array.isArray(m.relatedTokens),
  'tree-result': (m) => reqId(m) && Array.isArray(m.items) && m.items.length <= 2000,
  'query-result': (m) => reqId(m) && (m.item === null || isObj(m.item)),
  'find-result': (m) => reqId(m) && (m.item === null || isObj(m.item)),
  'ready-check-result': (m) => reqId(m) && (m.results === null || (Array.isArray(m.results) && m.results.length <= 50 && m.results.every((r) => isObj(r) && typeof r.ready === 'boolean' && isStr(r.detail, 300)))),
  'probe-result': (m) => reqId(m) && (m.key === null || (isStr(m.key, 64) && /^[0-9a-f]{64}$/.test(m.key as string))) && ['wins', 'loses', 'not-found', 'stale', 'error'].includes(m.result as string) && isStr(m.detail, 300),
  'match-rules-result': (m) => reqId(m) && (m.observed === null || (isObj(m.observed) && Array.isArray(m.observed.classes) && m.observed.classes.length <= 100 && m.observed.classes.every((c) => isStr(c, 100))
    && isObj(m.observed.rules) && Object.keys(m.observed.rules).length <= 40 && Object.values(m.observed.rules).every((l) => Array.isArray(l) && l.length <= 200 && l.every((r) => isObj(r) && isStrOrNull(r.file, 600) && isStr(r.selector, 600) && isStrOrNull(r.media, 200) && isStr(r.prop, 60) && isStr(r.value, 300) && typeof r.important === 'boolean' && (r.state === undefined || typeof r.state === 'boolean')))
    && isNum(m.observed.unreadable))),
};

export type ReadyCheck =
  | { kind: 'css'; fileAbs: string; styleIndex: number | null; selector: string; media: string | null; prop: string; value: string }
  | { kind: 'markup'; fileRel: string; hash8: string };

/** The browser's answer to "does this exact declaration decide the element's value here?" (bridge.js probe). */
export interface ProbeResult { key: string | null; result: 'wins' | 'loses' | 'not-found' | 'stale' | 'error'; detail: string }

/** What the browser matched for the selected copy of an element (see bridge.js matchRules). */
export interface ObservedRules { classes: string[]; rules: Record<string, { file: string | null; selector: string; media: string | null; prop: string; value: string; important: boolean; state?: boolean }[]>; unreadable: number }

export class PreviewClient {
  private iframe: HTMLIFrameElement;
  readonly previewOrigin: string;
  private nonce: string;
  private pending = new Map<string, (m: Record<string, unknown>) => void>();
  private seq = 0;
  onReady: (m: { path: string; title: string }) => void = () => {};
  onSelected: (s: Selected) => void = () => {};
  onBrowserError: (e: { message: string; source: string; line: number }) => void = () => {};
  onBlockedRequest: (b: { url: string; directive: string }) => void = () => {};
  onResized: (r: Resized) => void = () => {};
  onRejected: (reason: string, detail: string) => void = () => {};
  private readonly listener: (e: MessageEvent) => void;

  constructor(iframe: HTMLIFrameElement, previewOrigin: string, nonce: string) {
    this.iframe = iframe;
    this.previewOrigin = previewOrigin;
    this.nonce = nonce;
    this.listener = (e) => this.receive(e);
    window.addEventListener('message', this.listener);
  }

  dispose() { window.removeEventListener('message', this.listener); }

  private reject(reason: string, e: MessageEvent) {
    let detail = '';
    try { detail = JSON.stringify({ origin: e.origin, data: e.data }).slice(0, 600); } catch { detail = `origin ${e.origin}`; }
    this.onRejected(reason, detail);
  }

  private receive(e: MessageEvent) {
    const m = e.data as Record<string, unknown>;
    // Only bridge-shaped messages are ours to judge; ignore unrelated traffic (devtools, extensions)
    // unless it claims to be a Studio message.
    const claimsStudio = isObj(m) && 'ws' in m;
    if (e.source !== this.iframe.contentWindow) { if (claimsStudio || e.origin !== location.origin) this.reject('message not from the preview frame', e); return; }
    if (e.origin !== this.previewOrigin) { this.reject('wrong origin', e); return; }
    if (!isObj(m) || m.ws !== 1) { this.reject('not a Studio message', e); return; }
    if (m.nonce !== this.nonce) { this.reject('wrong session nonce', e); return; }
    const type = m.type as string;
    const schema = SCHEMAS[type];
    if (!schema) { this.reject(`unknown message type ${String(type).slice(0, 40)}`, e); return; }
    if (!schema(m)) { this.reject(`malformed ${type} message`, e); return; }
    if (typeof m.requestId === 'string' && this.pending.has(m.requestId)) {
      this.pending.get(m.requestId)!(m);
      this.pending.delete(m.requestId);
      return;
    }
    if (type === 'ready') this.onReady(m as unknown as { path: string; title: string });
    else if (type === 'selected') this.onSelected(m as unknown as Selected);
    else if (type === 'browser-error') this.onBrowserError(m as unknown as { message: string; source: string; line: number });
    else if (type === 'resized') this.onResized(m as unknown as Resized);
    else if (type === 'blocked-request') this.onBlockedRequest(m as unknown as { url: string; directive: string });
  }

  send(type: string, payload: Record<string, unknown> = {}) {
    this.iframe.contentWindow?.postMessage({ ws: 1, nonce: this.nonce, type, ...payload }, this.previewOrigin);
  }

  request<T = Record<string, unknown>>(type: string, payload: Record<string, unknown> = {}, timeoutMs = 8000): Promise<T> {
    const requestId = `r${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error(`Preview did not answer ${type}`)); }, timeoutMs);
      this.pending.set(requestId, (m) => { clearTimeout(timer); resolve(m as T); });
      this.send(type, { ...payload, requestId });
    });
  }

  setMode(mode: 'edit' | 'browse') { this.send('mode', { mode }); }
  select(id: string) { this.send('select', { id }); }
  /** Shows drag handles on the selected copy for the properties Studio can edit there (none hides them). */
  setGrips(id: string, domPath: number[], props: ('width' | 'padding')[]) { this.send('grips', { id, domPath, props }); }
  applyOverrides(o: Overrides) { return this.request('overrides', { overrides: o }); }
  verify(checks: Check[]) { return this.request<{ results: VerifyResult[] }>('verify', { checks }, 15000).then((r) => r.results); }
  tokenUsers(token: string) { return this.request<{ token: string; relatedTokens: string[]; users: { selector: string; tag: string; id: string | null; text: string }[] }>('token-users', { token }); }
  tree() { return this.request<{ items: { id: string; kind: string; tag: string; depth: number; text: string; cls: string }[] }>('tree').then((r) => r.items); }
  /** Finds the element at the same place in the page structure, e.g. after a reload. */
  find(domPath: number[]) { return this.request<{ item: Selected | null }>('find', { domPath }).then((r) => r.item); }
  /** The rules the browser applies to the exact copy at domPath, used to confirm Studio's source answer. */
  matchRules(id: string, domPath: number[], timeoutMs = 8000) { return this.request<{ observed: ObservedRules | null }>('match-rules', { id, domPath }, timeoutMs).then((r) => r.observed); }
  /** Read-only: does the page already show what was just saved? (CSS declarations, or .astro content hashes.) */
  readyCheck(checks: ReadyCheck[]) { return this.request<{ results: { ready: boolean; detail: string }[] | null }>('ready-check', { checks }, 5000).then((r) => r.results); }
  /** Asks the browser to confirm that `target` (from the service's plan) decides this copy's value. */
  probe(id: string, domPath: number[], target: Record<string, unknown>) { return this.request<ProbeResult>('probe', { id, domPath, target }, 5000); }
  query(id: string) { return this.request<{ item: Selected | null }>('query', { id }).then((r) => r.item); }
}
