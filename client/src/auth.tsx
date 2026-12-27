import { can, type Locale, type Permission } from '@awt/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, UNAUTHENTICATED_EVENT } from './api/client.ts';
import type { Me } from './api/types.ts';
import { useI18n } from './i18n/index.tsx';

interface Auth {
  /** loading: not known yet. failed: the server cannot be reached. */
  state: 'loading' | 'failed' | 'setup' | 'signed-out' | 'signed-in';
  me: Me | null;
  expired: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  setLocale: (l: Locale) => void;
  setOnboarding: (state: Record<string, boolean | string>) => Promise<void>;
  /** Hides what the server would refuse. The server decides in any case. */
  may: (p: Permission) => boolean;
}

const AuthContext = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Auth['state']>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [expired, setExpired] = useState(false);
  const { setLocale: setUiLocale } = useI18n();

  const refresh = useCallback(async () => {
    try {
      const { setupRequired } = await api.get<{ setupRequired: boolean }>('/auth/status');
      if (setupRequired) return setState('setup');
      const m = await api.get<Me>('/me');
      setMe(m);
      setUiLocale(m.user.locale);
      setExpired(false);
      setState('signed-in');
    } catch (err) {
      setMe(null);
      setState(err instanceof ApiError && err.status === 401 ? 'signed-out' : 'failed');
    }
  }, [setUiLocale]);

  useEffect(() => void refresh(), [refresh]);
  useEffect(() => {
    const ended = () => {
      setState((s) => {
        if (s === 'signed-in') setExpired(true);
        return s === 'signed-in' ? 'signed-out' : s;
      });
    };
    window.addEventListener(UNAUTHENTICATED_EVENT, ended);
    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, ended);
  }, []);

  const signedIn = state === 'signed-in';
  const value = useMemo<Auth>(
    () => ({
      state,
      me,
      expired,
      refresh,
      signOut: async () => {
        await api.post('/auth/logout');
        setMe(null);
        setState('signed-out');
      },
      setLocale: (l) => {
        setUiLocale(l);
        if (signedIn) void api.patch('/me', { locale: l }).catch(() => undefined);
      },
      setOnboarding: async (o) => setMe(await api.patch<Me>('/me', { onboarding: o })),
      may: (p) => (me?.organization ? can(me.organization.role, p) : false),
    }),
    [state, me, expired, refresh, signedIn, setUiLocale],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
