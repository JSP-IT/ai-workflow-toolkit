import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

import { onReturn, sharedPreferences, sharePreference, type ThemeChoice } from './preferences.ts';

export type { ThemeChoice };
const STORAGE_KEY = 'awt.theme';

const ThemeContext = createContext<{ theme: ThemeChoice; setTheme: (t: ThemeChoice) => void } | null>(null);

function stored(): ThemeChoice {
  const { theme } = sharedPreferences();
  if (theme) return theme;
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    // storage unavailable
  }
  return 'system';
}

/** Applies the theme as data-theme on <html>; "system" follows prefers-color-scheme. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeChoice>(stored);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media?.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    media?.addEventListener?.('change', apply);
    return () => media?.removeEventListener?.('change', apply);
  }, [theme]);

  const keep = useCallback((t: ThemeChoice) => {
    setThemeState(t);
    try {
      localStorage.setItem(STORAGE_KEY, t);
    } catch {
      // storage unavailable
    }
  }, []);
  useEffect(() => {
    const look = () => {
      const shared = sharedPreferences().theme;
      if (shared) keep(shared);
    };
    look();
    return onReturn(look);
  }, [keep]);
  const setTheme = (t: ThemeChoice) => {
    keep(t);
    sharePreference('theme', t);
  };

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
