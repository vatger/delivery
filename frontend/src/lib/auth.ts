import { useCallback, useEffect, useState } from 'react';

export interface User {
  cid: string;
  name: string;
  rating?: string;
  admin: boolean;
  /** ISO time the current plugin token was created, null when there is none */
  tokenCreatedAt: string | null;
}

/** Logged-in user from the session cookie; null when logged out, undefined while loading. */
export function useMe() {
  const [user, setUser] = useState<User | null>();
  /** login provider shown on the login screen: VATGER or VATSIM */
  const [provider, setProvider] = useState('VATSIM');
  const reload = useCallback(
    () =>
      fetch('/auth/me')
        .then((r) => r.json())
        .then((d) => {
          setUser(d.user);
          if (d.provider) setProvider(d.provider);
        })
        .catch(() => setUser(null)),
    [],
  );
  useEffect(() => {
    reload();
  }, [reload]);
  return { user, provider, reload };
}

export async function logout() {
  await fetch('/auth/logout', { method: 'POST' });
  location.href = '/';
}

/** JSON request to the backend; throws with the backend's message on errors. */
export async function api<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = (data as { message?: string | string[] }).message;
    throw new Error(Array.isArray(m) ? m.join('\n') : (m ?? `HTTP ${r.status}`));
  }
  return data as T;
}
