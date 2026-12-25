import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError, apiFull, getSession, subscribe } from './api';

export function useSession() {
  return useSyncExternalStore(subscribe, getSession);
}

// GETs `path` (skipped when null) and re-fetches when it changes or reload() is called.
export function useApi<T>(path: string | null) {
  // Kept with the path it belongs to, so a new path never shows the old one's data.
  const [state, setState] = useState<{ path: string; data?: T; meta?: any; error?: string; status?: number }>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    apiFull<T>('GET', path).then(
      (r) => live && setState({ path, data: r.data, meta: r.meta }),
      // A failed reload keeps the data already on screen.
      (e: Error) => live && setState((s) => ({ ...(s?.path === path ? s : { path }), error: e.message, status: e instanceof ApiError ? e.status : 0 })),
    );
    return () => {
      live = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const current = state?.path === path ? state : undefined;
  return { data: current?.data, meta: current?.meta, error: current?.error, status: current?.status, loading: !!path && !current, reload };
}
