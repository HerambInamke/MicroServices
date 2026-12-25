// Every call goes through the gateway at /api/v1, which answers with the {data, error, meta} envelope.
export type User = { id: string; email: string; role: string };
type Session = { accessToken: string; refreshToken: string; user: User };
type Tokens = { accessToken: string; refreshToken: string };

const KEY = 'session';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

let current: Session | null | undefined; // undefined until first read from localStorage
const listeners = new Set<() => void>();

function stored(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}

export function getSession(): Session | null {
  if (current === undefined) current = stored();
  return current;
}

// Another tab logged in, out, or rotated the tokens: drop the cache so the next read sees it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    current = undefined;
    listeners.forEach((f) => f());
  });
}

// The session another tab may have stored since `s` was read, if it differs.
function newerThan(s: Session): Session | null {
  const fresh = stored();
  if (!fresh || fresh.accessToken === s.accessToken) return null;
  current = fresh;
  listeners.forEach((f) => f());
  return fresh;
}

function setSession(s: Session | null) {
  current = s;
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
  listeners.forEach((f) => f());
}

export function subscribe(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

type Reply<T = any> = { data: T; meta: any };

async function request(method: string, path: string, body: unknown, token?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  // FormData (uploads) goes as is: the browser sets the multipart boundary.
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers['content-type'] = 'application/json';
  const res = await fetch('/api/v1' + path, { method, headers, body: form ? body : body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error?.code ?? 'HTTP_ERROR', json.error?.message ?? res.statusText);
  return { data: json.data, meta: json.meta ?? {} };
}

const send = async (method: string, path: string, body: unknown, token?: string) => (await request(method, path, body, token)).data;

// Refresh tokens rotate (the old one is revoked), so parallel 401s must share one refresh.
let refreshing: Promise<Session | null> | null = null;

function refresh(s: Session): Promise<Session | null> {
  refreshing ??= send('POST', '/auth/refresh', { refreshToken: s.refreshToken })
    .then(
      (t: Tokens) => {
        const next = { ...s, ...t };
        const now = stored();
        if (now?.refreshToken === s.refreshToken) {
          setSession(next);
          return next;
        }
        // Another tab logged out or changed account meanwhile: that wins, and the new pair must not stay valid.
        send('POST', '/auth/logout', { refreshToken: next.refreshToken }, next.accessToken).catch(() => {});
        setSession(now);
        return now;
      },
      (err) => {
        // Lost a race with another tab that rotated the same refresh token: use its session.
        const other = newerThan(s);
        if (other) return other;
        // Log out only when the token was refused; offline or an overloaded server must not end the session.
        if (!(err instanceof ApiError && err.status === 401)) throw err;
        setSession(null);
        return null;
      },
    )
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

// Like api(), plus the envelope's meta (paging).
export async function apiFull<T>(method: string, path: string, body?: unknown): Promise<Reply<T>> {
  const s = getSession();
  try {
    return await request(method, path, body, s?.accessToken);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401 && s)) throw err;
    const next = newerThan(s) ?? (await refresh(s));
    // Logged out, or another account in another tab: reads go on as that visitor, a write must not be sent for them.
    if (method !== 'GET' && next?.user.id !== s.user.id) throw err;
    return request(method, path, body, next?.accessToken);
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  return (await apiFull<T>(method, path, body)).data;
}

export async function uploadImage(file: File) {
  const form = new FormData();
  form.append('file', file);
  return api<{ id: string; url: string }>('POST', '/media/upload', form);
}

export async function login(email: string, password: string) {
  const t: Tokens = await send('POST', '/auth/login', { email, password });
  const user: User = await send('GET', '/auth/me', undefined, t.accessToken);
  setSession({ ...t, user });
}

export async function signup(email: string, password: string, role: string) {
  await send('POST', '/auth/signup', { email, password, role });
  await login(email, password);
}

export async function logout() {
  const s = getSession();
  if (!s) return;
  // An expired access token would be refused and leave the refresh token valid, so renew first.
  const live = expired(s) ? await refresh(s).catch(() => s) : s;
  setSession(null);
  if (live) await send('POST', '/auth/logout', { refreshToken: live.refreshToken }, live.accessToken).catch(() => {});
}

function expired(s: Session) {
  try {
    const payload = s.accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).exp * 1000 < Date.now() + 5000;
  } catch {
    return false;
  }
}

type OnFrame = (frame?: any) => void;
const channels = new Map<string, { subs: Set<OnFrame>; stop: () => void }>();

// Receives frames from /ws<path> until the returned function is called. Listeners of one path share one socket (the
// services cap sockets per user). onMessage(undefined) means "re-read": the socket just opened, or poke() was called.
export function listen(path: string, onMessage: OnFrame) {
  let c = channels.get(path);
  if (!c) {
    const subs = new Set<OnFrame>();
    c = { subs, stop: connectTo(path, (frame) => subs.forEach((f) => f(frame))) };
    channels.set(path, c);
  }
  const channel = c;
  channel.subs.add(onMessage);
  return () => {
    channel.subs.delete(onMessage);
    if (channel.subs.size) return;
    channel.stop();
    if (channels.get(path) === channel) channels.delete(path);
  };
}

// Tells this tab's other listeners of `path` that its data changed here.
export const poke = (path: string) => channels.get(path)?.subs.forEach((f) => f());

// The gateway closes a socket when its token expires, so this reconnects with a fresh one.
function connectTo(path: string, onMessage: OnFrame) {
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  let tries = 0;
  async function connect() {
    let s = getSession();
    if (s && expired(s)) s = await refresh(s).catch(() => s);
    if (stopped || !s) return;
    // WebSockets cannot send headers, so the gateway takes the token from ?access_token=.
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/api/v1/ws${path}?access_token=${s.accessToken}`);
    let opened = false;
    ws.onopen = () => {
      opened = true;
      onMessage();
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
    ws.onclose = () => {
      if (stopped) return;
      tries = opened ? 0 : tries + 1;
      timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** tries));
    };
  }
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ws?.close();
  };
}
