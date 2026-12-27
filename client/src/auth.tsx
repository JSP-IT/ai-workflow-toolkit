import { can, type Locale, type Permission } from '@awt/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, UNAUTHENTICATED_EVENT } from './api/client.ts';
import type { Me } from './api/types.ts';
import { useI18n } from './i18n/index.tsx';
import { onReturn, sharedPreferences, sharePreference } from './preferences.ts';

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

  // The language that the server has for this person. Null: nobody is signed in.
  const saved = useRef<Locale | null>(null);
  const save = useCallback((l: Locale) => {
    if (saved.current === null || saved.current === l) return;
    saved.current = l;
    void api.patch('/me', { locale: l }).catch(() => undefined);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { setupRequired } = await api.get<{ setupRequired: boolean }>('/auth/status');
      if (setupRequired) return setState('setup');
      const m = await api.get<Me>('/me');
      setMe(m);
      saved.current = m.user.locale;
      const chosen = sharedPreferences().language ?? m.user.locale;
      setUiLocale(chosen);
      save(chosen);
      setExpired(false);
      setState('signed-in');
    } catch (err) {
      saved.current = null;
      setMe(null);
      setState(err instanceof ApiError && err.status === 401 ? 'signed-out' : 'failed');
    }
  }, [setUiLocale, save]);

  useEffect(() => void refresh(), [refresh]);
  useEffect(() => onReturn(() => {
    const { language } = sharedPreferences();
    if (language) save(language);
  }), [save]);
  useEffect(() => {
    const ended = () => {
      saved.current = null;
      setState((s) => {
        if (s === 'signed-in') setExpired(true);
        return s === 'signed-in' ? 'signed-out' : s;
      });
    };
    window.addEventListener(UNAUTHENTICATED_EVENT, ended);
    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, ended);
  }, []);

  const value = useMemo<Auth>(
    () => ({
      state,
      me,
      expired,
      refresh,
      signOut: async () => {
        await api.post('/auth/logout');
        saved.current = null;
        setMe(null);
        setState('signed-out');
      },
      setLocale: (l) => {
        setUiLocale(l);
        sharePreference('language', l);
        save(l);
      },
      setOnboarding: async (o) => setMe(await api.patch<Me>('/me', { onboarding: o })),
      may: (p) => (me?.organization ? can(me.organization.role, p) : false),
    }),
    [state, me, expired, refresh, save, setUiLocale],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
