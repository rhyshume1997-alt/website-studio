// Authenticated calls to the Studio service. The session key arrives in one of two ways:
//   #token=<key>   the address printed in the terminal
//   #launch=<code> the desktop app window: a one-time code, swapped once for the key (D-029)
// Either way it is removed from the address bar straight away, and the key is kept in
// sessionStorage for this tab only. The key never travels to any server except Studio's own API.
import { LAUNCH_FAILED_MESSAGE, SESSION_LOST_MESSAGE } from './launch-message.ts';

export { SESSION_LOST_MESSAGE };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}


/** Removes one `name=value` part from the fragment, keeping anything else that is there. */
function stripFromHash(name: string) {
  const parts = location.hash.replace(/^#/, '').split('&').filter((p) => p && !p.startsWith(`${name}=`));
  history.replaceState(null, '', location.pathname + location.search + (parts.length ? `#${parts.join('&')}` : ''));
}

function takeToken(): string | null {
  const m = /(?:^|[#&])token=([A-Za-z0-9_-]{20,})/.exec(location.hash);
  if (m) {
    sessionStorage.setItem('ws-token', m[1]);
    stripFromHash('token');
  }
  return sessionStorage.getItem('ws-token');
}

function takeLaunchCode(): string | null {
  if (!/(?:^|[#&])launch=/.test(location.hash)) return null;
  const m = /(?:^|[#&])launch=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash);
  // Removed before anything else happens, so the code is never left in the address bar or history.
  stripFromHash('launch');
  return m ? m[1] : '';
}

let token = takeToken();
const launchCode = takeLaunchCode();
let csrf: string | null = null;

/**
 * Finishes signing in. With a launch code, swaps it for the session key (once). Resolves to null
 * when the tab has a key, or to a plain message saying what to do.
 */
export async function signIn(): Promise<string | null> {
  if (launchCode !== null) {
    let key: string | null = null;
    if (launchCode) {
      try {
        const res = await fetch('/api/launch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: launchCode }), credentials: 'omit', cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && typeof data.token === 'string') key = data.token;
      } catch { key = null; }
    }
    if (!key) return LAUNCH_FAILED_MESSAGE;
    sessionStorage.setItem('ws-token', key);
    token = key;
  }
  return token ? null : 'No session key in this tab. Open the full address Studio printed when it started (it ends with #token=...), or start Studio from the desktop shortcut.';
}

/** Called when the service says this window's session key is wrong: Studio was restarted (or closed and
 * opened again), so every later call would fail too. */
const sessionLost = new Set<() => void>();
export function onSessionLost(cb: () => void): () => void { sessionLost.add(cb); return () => { sessionLost.delete(cb); }; }

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, opts?: { signal?: AbortSignal }): Promise<T> {
  if (!token) throw new ApiError(401, 'no_token', 'No session key. Open the address printed when Studio started.');
  if (method === 'POST' && !csrf) await session();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (method === 'POST') { headers['Content-Type'] = 'application/json'; headers['X-WS-CSRF'] = csrf!; }
  const res = await fetch(path, {
    method,
    headers,
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    credentials: 'omit',
    cache: 'no-store',
    signal: opts?.signal,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) for (const cb of sessionLost) cb();
  if (!res.ok) throw new ApiError(res.status, data.code ?? 'error', data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export async function session(): Promise<{ csrf: string; version: string; node: string; platform: string; sandbox: { available: boolean; reason: string }; role: 'owner' | 'agent'; workFolder: string | null; agents: boolean; build?: { folder: string; branch: string; commit: string; changedFiles: number | null } | null }> {
  const s = await call<{ csrf: string; version: string; node: string; platform: string; sandbox: { available: boolean; reason: string }; role: 'owner' | 'agent'; workFolder: string | null; agents: boolean; build?: { folder: string; branch: string; commit: string; changedFiles: number | null } | null }>('GET', '/api/session');
  csrf = s.csrf;
  return s;
}

export const api = {
  get: <T>(path: string, opts?: { signal?: AbortSignal }) => call<T>('GET', path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: { signal?: AbortSignal }) => call<T>('POST', path, body, opts),
};
