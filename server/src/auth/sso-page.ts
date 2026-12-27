import type { Locale } from '@awt/shared';
import type { Refusal } from './link.ts';

const APP_NAME: Record<Locale, string> = { en: 'AI Workflow Toolkit', fi: 'Tekoälytyönkulut' };

export type SsoProblem = Refusal | 'failed' | 'unavailable';

const TEXTS: Record<SsoProblem | 'title' | 'back', readonly [en: string, fi: string]> = {
  title: ['You are not signed in', 'Kirjautuminen ei onnistunut'],
  back: ['Back to the sign-in page', 'Takaisin kirjautumissivulle'],
  failed: ['Single sign-on did not succeed. Try again.', 'Kertakirjautuminen ei onnistunut. Yritä uudelleen.'],
  unavailable: ['The sign-in service does not answer now. Try again in a moment.', 'Kirjautumispalvelu ei nyt vastaa. Yritä hetken kuluttua uudelleen.'],
  no_access: ['You do not have access to this application. Ask your administrator.', 'Sinulla ei ole pääsyä tähän sovellukseen. Kysy ylläpitäjältä.'],
  no_email: ['Your account has no email address in the sign-in service. Ask your administrator to add one.', 'Tunnuksellasi ei ole sähköpostiosoitetta kirjautumispalvelussa. Pyydä ylläpitäjää lisäämään se.'],
  email_conflict: ['An account here already has your email address, and the sign-in service has not verified that the address is yours. Ask your administrator.', 'Sähköpostiosoitteesi on täällä jo käytössä, eikä kirjautumispalvelu ole vahvistanut, että osoite on sinun. Kysy ylläpitäjältä.'],
  inactive: ['Your account in this application is closed. Ask your administrator.', 'Tunnuksesi tähän sovellukseen on suljettu. Kysy ylläpitäjältä.'],
  not_ready: ['This application has not been set up yet. An administrator has to sign in first.', 'Sovellusta ei ole vielä otettu käyttöön. Ylläpitäjän pitää kirjautua ensin.'],
};

/** Finnish or English by the order of an Accept-Language header, or English. */
export function preferred(header: string | undefined): Locale {
  const all = (header ?? '').split(',').map((part) => {
    // Anyone can send the header, so it is read without an expression that a long one could make slow.
    const [tag = '', ...parameters] = part.toLowerCase().split(';').map((x) => x.trim());
    const q = parameters.find((x) => x.startsWith('q='))?.slice(2);
    return { language: tag.split('-')[0], q: q === undefined ? 1 : Number(q) || 0 };
  });
  // The sort keeps the order of those that are equal.
  return (all.filter((x) => x.q > 0 && (x.language === 'fi' || x.language === 'en')).sort((a, b) => b.q - a.q)[0]?.language ?? 'en') as Locale;
}

/** A small page of its own, because the person is not signed in and the problem came with the address. */
export function problemPage(problem: SsoProblem, locale: Locale): string {
  const t = (key: keyof typeof TEXTS) => TEXTS[key][locale === 'fi' ? 1 : 0];
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${t('title')} – ${APP_NAME[locale]}</title>
<link rel="stylesheet" href="/auth/oidc/page.css">
</head>
<body>
<main>
<p>${APP_NAME[locale]}</p>
<h1>${t('title')}</h1>
<p>${t(problem)}</p>
<p><a href="/">${t('back')}</a></p>
</main>
</body>
</html>
`;
}

export const PAGE_CSS = `body{margin:0;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}
main{max-width:32rem;margin:15vh auto 0;padding:0 1.5rem}
h1{font-size:1.5rem;margin:0 0 1rem}
a{color:LinkText}
`;
