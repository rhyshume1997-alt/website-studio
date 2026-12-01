// Authenticated calls to the Studio service. The session key arrives in the URL fragment
// (never sent to any server), is kept in sessionStorage for this tab, and is removed from the
// address bar straight away.
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

function takeToken(): string | null {
  const m = /(?:^|[#&])token=([A-Za-z0-9_-]{20,})/.exec(location.hash);
  if (m) {
    sessionStorage.setItem('ws-token', m[1]);
    const rest = location.hash.replace(/(?:^#|&)?token=[A-Za-z0-9_-]+/, '').replace(/^#?&?/, '');
    history.replaceState(null, '', location.pathname + location.search + (rest ? `#${rest}` : ''));
  }
  return sessionStorage.getItem('ws-token');
}

const token = takeToken();
let csrf: string | null = null;

export function hasToken(): boolean { return !!token; }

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
  if (!res.ok) throw new ApiError(res.status, data.code ?? 'error', data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export async function session(): Promise<{ csrf: string; version: string; node: string; platform: string; sandbox: { available: boolean; reason: string } }> {
  const s = await call<{ csrf: string; version: string; node: string; platform: string; sandbox: { available: boolean; reason: string } }>('GET', '/api/session');
  csrf = s.csrf;
  return s;
}

export const api = {
  get: <T>(path: string, opts?: { signal?: AbortSignal }) => call<T>('GET', path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: { signal?: AbortSignal }) => call<T>('POST', path, body, opts),
};
