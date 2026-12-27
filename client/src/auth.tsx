import { can, type Locale, type Permission } from '@awt/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, UNAUTHENTICATED_EVENT } from './api/client.ts';
import type { Me } from './api/types.ts';
import { browser } from './browser.ts';
import { useI18n } from './i18n/index.tsx';
import { onReturn, sharedPreferences, sharePreference } from './preferences.ts';

/** How people sign in here. */
export interface SignInWays {
  setupRequired: boolean;
  localLogin: boolean;
  sso: { providerName: string } | null;
  /** The page goes to the sign-in service by itself. */
  auto: boolean;
  signedOut: boolean;
}

/** The address that begins single sign-on and comes back to this page. */
export function ssoAddress(locale: Locale): string {
  const { pathname, search, hash } = window.location;
  return `/auth/oidc/login?${new URLSearchParams({ next: pathname + search + hash, ui_locales: locale }).toString()}`;
}

interface Auth {
  /** loading: not known yet. failed: the server cannot be reached. */
  state: 'loading' | 'failed' | 'setup' | 'signed-out' | 'signed-in';
  me: Me | null;
  /** Known when nobody is signed in. */
  ways: SignInWays | null;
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
  const [ways, setWays] = useState<SignInWays | null>(null);
  const [expired, setExpired] = useState(false);
  const { locale, setLocale: setUiLocale } = useI18n();
  const page = useRef(locale);
  page.current = locale;

  // The language that the server has for this person. Null: nobody is signed in.
  const saved = useRef<Locale | null>(null);
  const save = useCallback((l: Locale) => {
    if (saved.current === null || saved.current === l) return;
    saved.current = l;
    void api.patch('/me', { locale: l }).catch(() => undefined);
  }, []);

  /** Asked once each time when nobody is signed in: the answer tells only once that the page goes to the sign-in service. */
  const showSignIn = useCallback(async () => {
    saved.current = null;
    try {
      const w = await api.get<SignInWays>('/auth/status');
      if (w.auto) return browser.go(ssoAddress(page.current));
      setWays(w);
      setMe(null);
      setState(w.setupRequired ? 'setup' : 'signed-out');
    } catch {
      setState('failed');
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const m = await api.get<Me>('/me');
      setMe(m);
      saved.current = m.user.locale;
      const chosen = sharedPreferences().language ?? m.user.locale;
      setUiLocale(chosen);
      save(chosen);
      setExpired(false);
      setState('signed-in');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return showSignIn();
      saved.current = null;
      setMe(null);
      setState('failed');
    }
  }, [setUiLocale, save, showSignIn]);

  useEffect(() => void refresh(), [refresh]);
  useEffect(() => onReturn(() => {
    const { language } = sharedPreferences();
    if (language) save(language);
  }), [save]);
  useEffect(() => {
    if (state !== 'signed-in') return;
    // Several requests can fail at the same time.
    const ended = () => {
      setExpired(true);
      void showSignIn();
    };
    window.addEventListener(UNAUTHENTICATED_EVENT, ended, { once: true });
    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, ended);
  }, [state, showSignIn]);

  const value = useMemo<Auth>(
    () => ({
      state,
      me,
      ways,
      expired,
      refresh,
      signOut: async () => {
        const { url } = await api.post<{ url: string | null }>('/auth/logout');
        // The sign-in service ends its session too, and sends the browser back here.
        if (url) return browser.go(url);
        setExpired(false);
        await showSignIn();
      },
      setLocale: (l) => {
        setUiLocale(l);
        sharePreference('language', l);
        save(l);
      },
      setOnboarding: async (o) => setMe(await api.patch<Me>('/me', { onboarding: o })),
      may: (p) => (me?.organization ? can(me.organization.role, p) : false),
    }),
    [state, me, ways, expired, refresh, showSignIn, save, setUiLocale],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
