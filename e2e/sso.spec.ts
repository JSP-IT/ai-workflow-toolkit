import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { startApp } from '../scripts/start-app.mjs';
import { CLIENT, person, SECRET, startIssuer, type Issuer } from '../server/test/issuer.ts';

// The browser sees two sites here, the application and the sign-in service, so its own rules about cookies are tested too.
const PORT = 8533;
const HERE = `http://workflows.workbench.localhost:${PORT}`;
let app: Awaited<ReturnType<typeof startApp>>;
let issuer: Issuer;
test.beforeAll(async () => {
  issuer = await startIssuer(HERE);
  app = await startApp({ port: PORT, env: { OIDC_ISSUER: issuer.url, OIDC_ALLOW_HTTP: 'true', OIDC_CLIENT_ID: CLIENT, OIDC_CLIENT_SECRET: SECRET, OIDC_ORGANIZATION: 'Example Ltd', PUBLIC_URL: HERE, AUTH_LOCAL_LOGIN: 'false' } });
});
test.afterAll(async () => {
  await app?.stop();
  await issuer?.close();
});
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

test('one sign-in opens the wanted page, and signing out ends it everywhere', async ({ page }) => {
  issuer.person = person('aino', ['admin']);
  await page.goto(`${HERE}/runs?status=failed`);
  await expect(heading(page, 'Runs')).toBeVisible();
  expect(page.url()).toBe(`${HERE}/runs?status=failed`);
  await page.reload();
  await expect(heading(page, 'Runs')).toBeVisible();

  await page.goto(`${HERE}/settings`);
  await expect(page.getByLabel('Your name')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Change the password' })).toHaveCount(0);
  await page.getByRole('button', { name: 'People' }).click();
  await expect(page.getByRole('row', { name: /Aino Example/ })).toContainText('From single sign-on');
  await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('You have signed out.')).toBeVisible();
  expect(issuer.signedOut?.get('post_logout_redirect_uri')).toBe(`${HERE}/`);
  expect(issuer.signedOut?.get('id_token_hint')).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  // It stays here until the person wants in again.
  await page.reload();
  await expect(page.getByText('You have signed out.')).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await page.getByRole('link', { name: 'Sign in with single sign-on' }).click();
  await expect(heading(page, 'Overview')).toBeVisible();
});

test('a page that is open goes to the sign-in when the person signs out elsewhere', async ({ page, request }) => {
  Object.assign(issuer, { person: person('eero', ['editor']), sid: 'eero-1' });
  await page.goto(`${HERE}/runs`);
  await expect(heading(page, 'Runs')).toBeVisible();
  const told = await request.post(`${app.url}/auth/oidc/backchannel-logout`, { form: { logout_token: await issuer.logoutToken({ sid: 'eero-1' }) } });
  expect(told.status()).toBe(200);
  issuer.person = person('oona', ['auditor']);
  await page.getByRole('navigation').getByRole('link', { name: 'Workflows' }).click();
  await expect(page.getByText('Oona Example')).toBeVisible();
  await expect(heading(page, 'Workflows')).toBeVisible();
});

test('a person without a role is told so in the language of the common start page', async ({ page, context }) => {
  await context.addCookies([{ name: 'workbench_preferences', value: 'language=fi&domain=workbench.localhost', domain: '.workbench.localhost', path: '/', sameSite: 'Lax' }]);
  issuer.person = person('veikko', []);
  const answer = page.waitForResponse((r) => r.url().includes('/auth/oidc/callback'));
  await page.goto(HERE);
  expect((await answer).status()).toBe(403);
  await expect(heading(page, 'Kirjautuminen ei onnistunut')).toBeVisible();
  await expect(page.getByText('Sinulla ei ole pääsyä tähän sovellukseen.')).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  // Not sent round and round: the sign-in page waits for the person.
  await page.getByRole('link', { name: 'Takaisin kirjautumissivulle' }).click();
  await expect(page.getByRole('link', { name: 'Kirjaudu kertakirjautumisella' })).toBeVisible();
  issuer.person = person('veikko', ['viewer']);
  await page.getByRole('link', { name: 'Kirjaudu kertakirjautumisella' }).click();
  await expect(heading(page, 'Yleisnäkymä')).toBeVisible();
});
