import type { Locale, Text } from '@awt/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { onReturn, sharedPreferences } from '../preferences.ts';
import { messages, type MessageKey } from './messages.ts';

const STORAGE_KEY = 'awt.locale';
export type I18nText = Text;
export type Vars = Record<string, string | number>;
export type Translate = (key: MessageKey, vars?: Vars) => string;

interface I18n {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: Translate;
  /** The text if there is one with this key. For codes that come from the server. */
  maybe: (key: string, vars?: Vars) => string | null;
  /** A text of the component library. */
  text: (t: Text) => string;
  number: (n: number, digits?: number) => string;
  day: (iso: string) => string;
  time: (iso: string) => string;
  dateTime: (iso: string) => string;
  /** For example "1 min 5 s". */
  duration: (seconds: number) => string;
}

const I18nContext = createContext<I18n | null>(null);

function initialLocale(): Locale {
  const { language } = sharedPreferences();
  if (language) return language;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'en' || stored === 'fi') return stored;
  } catch {
    // Storage is not available.
  }
  return navigator.language.toLowerCase().startsWith('fi') ? 'fi' : 'en';
}

export const isMessage = (key: string): key is MessageKey => Object.hasOwn(messages, key);

/** With count 1, the form "<key>.one" is used when there is one. */
export function translate(locale: Locale, key: MessageKey, vars: Vars = {}): string {
  const one = `${key}.one`;
  const pair = messages[vars.count === 1 && isMessage(one) ? one : key];
  const tag = locale === 'fi' ? 'fi-FI' : 'en-GB';
  return Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, typeof v === 'number' ? v.toLocaleString(tag) : v), pair[locale === 'fi' ? 1 : 0] as string);
}

export function I18nProvider({ children, locale: forced }: { children: ReactNode; locale?: Locale }) {
  const [locale, set] = useState<Locale>(forced ?? initialLocale);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate(locale, 'app.name');
  }, [locale]);
  const setLocale = useCallback((l: Locale) => {
    set(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch {
      // Storage is not available.
    }
  }, []);
  useEffect(() => {
    if (forced) return;
    const look = () => {
      const shared = sharedPreferences().language;
      if (shared) setLocale(shared);
    };
    look();
    return onReturn(look);
  }, [forced, setLocale]);
  const value = useMemo<I18n>(() => {
    const tag = locale === 'fi' ? 'fi-FI' : 'en-GB';
    const day = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'numeric', year: 'numeric' });
    const time = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const dateTime = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const number = (n: number, digits = 0) => n.toLocaleString(tag, { maximumFractionDigits: digits });
    return {
      locale,
      setLocale,
      t: (key, vars) => translate(locale, key, vars),
      maybe: (key, vars) => (isMessage(key) ? translate(locale, key, vars) : null),
      text: (x) => x[locale],
      number,
      day: (iso) => day.format(new Date(iso)),
      time: (iso) => time.format(new Date(iso)),
      dateTime: (iso) => dateTime.format(new Date(iso)),
      duration: (s) => {
        if (s < 10) return `${number(s, 1)} s`;
        const all = Math.round(s);
        const [d, h, m] = [Math.floor(all / 86_400), Math.floor(all / 3600) % 24, Math.floor(all / 60) % 60];
        const days = locale === 'fi' ? 'pv' : 'd';
        if (d > 0) return `${d} ${days}${h ? ` ${h} h` : ''}`;
        if (h > 0) return `${h} h${m ? ` ${m} min` : ''}`;
        return m > 0 ? `${m} min${all % 60 ? ` ${all % 60} s` : ''}` : `${all} s`;
      },
    };
  }, [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
export type { MessageKey };
