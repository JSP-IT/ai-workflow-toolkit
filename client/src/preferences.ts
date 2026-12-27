import type { Locale } from '@awt/shared';

export type ThemeChoice = 'light' | 'dark' | 'system';

/**
 * The language and the appearance that a person has chosen on a common start page or in another application beside this
 * one. The start page makes the cookie for the common parent domain. This application never makes it, so without a start
 * page everything here does nothing. See docs/integrations.md.
 */
const NAME = 'workbench_preferences';
const YEAR = 365 * 24 * 3600;

function shared(): URLSearchParams | null {
  const found = document.cookie.split('; ').find((c) => c.startsWith(`${NAME}=`));
  return found ? new URLSearchParams(found.slice(NAME.length + 1)) : null;
}

/** Each part by itself: a value that is not known is as if it were not there. */
export function sharedPreferences(): { language: Locale | null; theme: ThemeChoice | null } {
  const all = shared();
  const [language, theme] = [all?.get('language'), all?.get('theme')];
  return { language: language === 'en' || language === 'fi' ? language : null, theme: theme === 'light' || theme === 'dark' || theme === 'system' ? theme : null };
}

/** Tells the others what the person chose here. The other parts stay as they are. */
export function sharePreference(part: 'language' | 'theme', value: string): void {
  const all = shared();
  const domain = all?.get('domain') ?? '';
  const host = window.location.hostname;
  // A name and nothing else, so that the value cannot add attributes to the cookie.
  if (!all || !/^[a-z0-9.-]+$/i.test(domain) || !(host === domain || host.endsWith(`.${domain}`))) return;
  all.set(part, value);
  document.cookie = `${NAME}=${all.toString()}; Domain=${domain}; Path=/; Max-Age=${YEAR}; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
}

/** Calls back when the person returns to this page, because the choice may have changed meanwhile. */
export function onReturn(look: () => void): () => void {
  const visible = () => {
    if (document.visibilityState === 'visible') look();
  };
  window.addEventListener('focus', look);
  document.addEventListener('visibilitychange', visible);
  return () => {
    window.removeEventListener('focus', look);
    document.removeEventListener('visibilitychange', visible);
  };
}
