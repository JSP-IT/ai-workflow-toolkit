import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../src/auth.tsx';
import { LanguageSwitch, ThemeSelect } from '../src/components/Layout.tsx';
import { I18nProvider, useI18n } from '../src/i18n/index.tsx';
import { ThemeProvider } from '../src/theme.tsx';

/** The cookies of the page. What is written is kept whole, so that the attributes can be checked. */
let jar = '';
let written: string[] = [];
let calls: { method: string; path: string; body: unknown }[] = [];
let signedIn = true;
beforeEach(() => {
  [jar, written, calls, signedIn] = ['', [], [], true];
  vi.spyOn(document, 'cookie', 'get').mockImplementation(() => jar);
  vi.spyOn(document, 'cookie', 'set').mockImplementation((v) => {
    written.push(v);
    jar = `other=1; ${v.split(';')[0]}`;
  });
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-GB');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace('/api/v1', '');
    calls.push({ method: init.method!, path, body: init.body ? JSON.parse(init.body as string) : undefined });
    const user = { id: 'u', email: 'a@example.com', name: 'A', locale: 'en', platformAdmin: false, onboarding: {}, sso: false, password: true };
    if (path === '/auth/status') return Response.json({ setupRequired: false, localLogin: true, sso: null, auto: false, signedOut: false });
    return signedIn ? Response.json({ user, organization: null, organizations: [] }) : Response.json({ error: 'unauthenticated', message: 'x' }, { status: 401 });
  });
});
afterEach(() => vi.unstubAllGlobals());

function Page() {
  const { t } = useI18n();
  return <><LanguageSwitch /><ThemeSelect /><label>{t('common.name')}<input /></label></>;
}
const open = async () => {
  render(<ThemeProvider><I18nProvider><AuthProvider><Page /></AuthProvider></I18nProvider></ThemeProvider>);
  await waitFor(() => expect(calls.some((c) => c.path === '/me')).toBe(true));
};
const language = () => document.documentElement.lang;
const theme = () => document.documentElement.dataset.theme;
const patches = () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
const shared = (value: string) => (jar = `x=1; workbench_preferences=${value}; y=2`);

describe('the language and the appearance of the start page', () => {
  it('are not there without its cookie, and this application never makes it', async () => {
    localStorage.setItem('awt.theme', 'dark');
    await open();
    expect([language(), theme()]).toEqual(['en', 'dark']);
    await userEvent.click(screen.getByRole('button', { name: 'Suomi' }));
    await userEvent.selectOptions(screen.getByRole('combobox'), 'light');
    window.dispatchEvent(new Event('focus'));
    expect([language(), theme()]).toEqual(['fi', 'light']);
    expect([localStorage.getItem('awt.locale'), localStorage.getItem('awt.theme')]).toEqual(['fi', 'light']);
    expect(patches()).toEqual([{ locale: 'fi' }]);
    expect(written).toEqual([]);
  });

  it('win over the choice that is stored here, and the language is saved for the person', async () => {
    localStorage.setItem('awt.locale', 'en');
    localStorage.setItem('awt.theme', 'light');
    shared('domain=localhost&theme=dark&language=fi');
    await open();
    await waitFor(() => expect(patches()).toEqual([{ locale: 'fi' }]));
    expect([language(), theme()]).toEqual(['fi', 'dark']);
    expect(written).toEqual([]);
  });

  it('are taken part by part, and an unknown value is as if it were not there', async () => {
    localStorage.setItem('awt.theme', 'light');
    shared('language=fi&theme=neon&domain=localhost');
    await open();
    expect([language(), theme()]).toEqual(['fi', 'light']);
    shared('language=sv&theme=dark&domain=localhost');
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(theme()).toBe('dark'));
    expect(language()).toBe('fi');
  });

  it('get the choice that is made here, with the other parts as they were', async () => {
    shared('language=en&theme=dark&domain=localhost&later=1');
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Suomi' }));
    expect(written).toEqual(['workbench_preferences=language=fi&theme=dark&domain=localhost&later=1; Domain=localhost; Path=/; Max-Age=31536000; SameSite=Lax']);
    await userEvent.selectOptions(screen.getByRole('combobox'), 'system');
    expect(written[1]).toContain('language=fi&theme=system&domain=localhost');
    expect([language(), theme()]).toEqual(['fi', 'light']);
  });

  it.each(['example.com', 'host', '', '.', 'localhost%3B+Path%3D%2Fx', 'xlocalhost'])('are not written for the domain "%s", which is not that of this page', async (domain) => {
    shared(`language=en&theme=dark&domain=${domain}`);
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Suomi' }));
    expect(language()).toBe('fi');
    expect(written).toEqual([]);
  });

  it('are taken into use when the person comes back, and what was being written stays', async () => {
    shared('language=en&theme=light&domain=localhost');
    await open();
    await userEvent.type(screen.getByLabelText('Name'), 'half a sen');
    const field = screen.getByLabelText('Name');
    shared('language=fi&theme=dark&domain=localhost');
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect([language(), theme()]).toEqual(['fi', 'dark']));
    expect(screen.getByLabelText('Nimi')).toBe(field);
    expect(field).toHaveValue('half a sen');
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(patches()).toEqual([{ locale: 'fi' }]));
  });

  it('work before anyone has signed in, and then nothing is saved', async () => {
    signedIn = false;
    shared('language=fi&theme=dark&domain=localhost');
    await open();
    window.dispatchEvent(new Event('focus'));
    expect([language(), theme()]).toEqual(['fi', 'dark']);
    expect(patches()).toEqual([]);
  });
});
