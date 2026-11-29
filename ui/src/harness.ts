// Phase 0 test harness: the minimum Studio page needed to prove the bridge, temporary edits and
// verification. Exposes window.harness for the automated acceptance tests.
import { api, session } from './api.ts';
import { PreviewClient, type Selected, type VerifyCheck } from './preview-client.ts';
import { EditSession, type TempEdit } from './edit-session.ts';

const iframe = document.getElementById('preview') as HTMLIFrameElement;
const statusEl = document.getElementById('status')!;
const params = new URLSearchParams(location.hash.slice(1));

const state = {
  projectId: params.get('project') ?? '',
  previewOrigin: '',
  selected: null as Selected | null,
  readyCount: 0,
  lastReady: null as null | { path: string; title: string },
  browserErrors: [] as unknown[],
  rejected: [] as { reason: string; detail: string }[],
  blocked: [] as { url: string; directive: string }[],
};
let client: PreviewClient | null = null;
// The bridge starts in browse mode on every page load, so the current mode is re-sent on ready.
let mode: 'edit' | 'browse' = 'browse';
const edits = new EditSession();

async function connect() {
  await session();
  const dev = await api.get<{ status: string; previewOrigin: string; nonce: string }>(`/api/projects/${state.projectId}/dev`);
  if (dev.status !== 'running') throw new Error('dev server not running');
  state.previewOrigin = dev.previewOrigin;
  client?.dispose();
  client = new PreviewClient(iframe, dev.previewOrigin, dev.nonce);
  client.onReady = (m) => { state.readyCount++; state.lastReady = m; statusEl.textContent = `ready ${m.path}`; client!.setMode(mode); void client!.applyOverrides(edits.overrides()); };
  client.onSelected = (s) => { state.selected = s; };
  client.onBrowserError = (e) => { state.browserErrors.push(e); };
  client.onBlockedRequest = (b) => { state.blocked.push(b); };
  client.onRejected = (reason, detail) => {
    state.rejected.push({ reason, detail });
    void api.post('/api/security-event', { event: 'preview-message-rejected', detail: `${reason}: ${detail}` });
  };
}

function waitReady(after: number, timeout = 20000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (state.readyCount > after) return resolve();
      if (Date.now() - start > timeout) return reject(new Error('preview did not become ready'));
      setTimeout(tick, 50);
    };
    tick();
  });
}

const harness = {
  state,
  edits,
  async open(path = '/', width = 1440) {
    await connect();
    iframe.style.width = `${width}px`;
    const before = state.readyCount;
    iframe.src = state.previewOrigin + path;
    await waitReady(before);
  },
  async reload() {
    const before = state.readyCount;
    iframe.src = iframe.src.split('#')[0];
    await waitReady(before);
  },
  setWidth(width: number) { iframe.style.width = `${width}px`; },
  setMode(m: 'edit' | 'browse') { mode = m; client!.setMode(m); },
  async addEdit(e: TempEdit) { edits.add(e); await client!.applyOverrides(edits.overrides()); },
  async undo() { edits.undo(); await client!.applyOverrides(edits.overrides()); },
  async redo() { edits.redo(); await client!.applyOverrides(edits.overrides()); },
  async clearEdits() { edits.clear(); await client!.applyOverrides(edits.overrides()); },
  verify(checks: VerifyCheck[]) { return client!.verify(checks); },
  tokenUsers(token: string) { return client!.tokenUsers(token); },
  tree() { return client!.tree(); },
  query(id: string) { return client!.query(id); },
  api,
};

(window as unknown as { harness: typeof harness }).harness = harness;
statusEl.textContent = 'loaded';
