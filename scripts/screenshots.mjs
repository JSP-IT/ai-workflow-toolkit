// Takes the pictures of docs/screenshots (English) and docs/screenshots/fi (Finnish), with sample data in the same language.
// Needs the built client, a PostgreSQL server (TEST_DATABASE_URL) and Google Chrome or, with BROWSER_CHANNEL="", Playwright's Chromium.
// node scripts/screenshots.mjs [name...]
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { startApp } from './start-app.mjs';

const only = process.argv.slice(2);
const channel = process.env.BROWSER_CHANNEL ?? 'chrome';
const root = fileURLToPath(new URL('../docs/screenshots/', import.meta.url));

const poster = (context, url) => async (path, data) => {
  const answer = await context.request.post(`${url}/api/v1${path}`, { headers: { 'X-Requested-With': 'ai-workflow-toolkit' }, data });
  if (!answer.ok()) throw new Error(`${path}: ${answer.status()} ${await answer.text()}`);
  return answer.json();
};

/** Starts a workflow and returns the id of the approval that it comes to. */
async function approvalOf(context, url, workflowId, input) {
  const run = await poster(context, url)(`/workflows/${workflowId}/runs`, { input });
  for (let i = 0; i < 40; i++) {
    const waiting = (await (await context.request.get(`${url}/api/v1/approvals`)).json()).items.find((a) => a.runId === run.id);
    if (waiting) return waiting.id;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error('The approval did not come');
}

/** A workflow where a person decides on each of two proposals. Returns the id of the approval that waits. */
async function askAboutEach(context, url, locale) {
  const t = (en, fi) => (locale === 'fi' ? fi : en);
  const post = poster(context, url);
  const list = [
    { title: t('Turn on two-step sign-in for remote access', 'Ota kaksivaiheinen kirjautuminen käyttöön etäyhteyksissä'), detail: t('The guideline asks for it in every connection from outside the office. Begin with the administrators.', 'Ohje vaatii sitä jokaisessa yhteydessä toimiston ulkopuolelta. Aloita ylläpitäjistä.'), severity: t('high', 'korkea'), code: 'MFA-1' },
    { title: t('Try restoring a backup', 'Kokeile varmuuskopion palauttamista'), detail: t('Restore one file server to a spare computer and write down how long it took.', 'Palauta yksi tiedostopalvelin varakoneelle ja kirjaa, kauanko se kesti.'), severity: t('medium', 'keskitaso'), code: 'BAK-2' },
  ];
  const { id } = await post('/workflows', {
    name: t('From assessment to proposals', 'Katselmuksesta ehdotuksiksi'),
    definition: {
      nodes: [
        { id: 'start', type: 'start', name: t('Start', 'Aloitus'), position: { x: 0, y: 100 }, config: { inputs: [{ name: 'list', label: t('Proposals', 'Ehdotukset'), type: 'json', required: true }] } },
        {
          id: 'ask', type: 'human.approval', name: t('A person decides on each one', 'Ihminen päättää jokaisesta'), position: { x: 260, y: 100 },
          config: {
            title: t('Two proposals from the security assessment', 'Kaksi ehdotusta tietoturvakatselmuksesta'), instructions: t('Correct the texts if needed. Only the ones that you approve go on.', 'Korjaa tekstejä tarvittaessa. Vain hyväksymäsi menevät eteenpäin.'), items: 'input.list', itemTitle: 'title', role: 'operator',
            itemFields: [{ name: 'title', label: t('Proposal', 'Ehdotus'), editable: true }, { name: 'detail', label: t('What to do', 'Mitä tehdään'), editable: true, type: 'long' }, { name: 'severity', label: t('Severity', 'Vakavuus') }, { name: 'code', label: t('Code', 'Koodi') }],
          },
        },
      ],
      edges: [{ id: 'e1', source: 'start', output: 'out', target: 'ask' }],
      variables: [],
    },
  });
  await post(`/workflows/${id}/publish`, {});
  return approvalOf(context, url, id, { list });
}

async function shoot(browser, locale, port) {
  const app = await startApp({ port, sample: locale });
  const dir = locale === 'en' ? root : `${root}fi/`;
  mkdirSync(dir, { recursive: true });
  try {
    const context = await browser.newContext({ baseURL: app.url, locale: locale === 'fi' ? 'fi-FI' : 'en-GB', viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', timezoneId: 'Europe/Helsinki' });
    const page = await context.newPage();
    const api = async (path) => (await context.request.get(`${app.url}/api/v1${path}`)).json();
    const signIn = await context.request.post(`${app.url}/api/v1/auth/login`, { headers: { 'X-Requested-With': 'ai-workflow-toolkit' }, data: { email: 'aino@example.com', password: 'sample-password' } });
    if (!signIn.ok()) throw new Error(`Sign-in: ${signIn.status()}`);
    const picture = async (name, options = {}) => {
      if (only.length > 0 && !only.includes(name)) return;
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${dir}${name}.png`, ...options });
    };
    const workflows = await api('/workflows');
    const templates = await api(`/templates?language=${locale}`);
    const find = (key) => workflows.find((w) => w.name === templates.find((x) => x.key === key).name);
    const invoice = find('invoice');

    await page.goto('/');
    await page.getByRole('heading', { level: 1 }).waitFor();
    await picture('dashboard', { fullPage: true });
    await page.goto(`/workflows/${invoice.id}`);
    await page.locator('.react-flow__node').first().waitFor();
    await page.locator('.react-flow__node').nth(2).click();
    await page.waitForTimeout(500);
    await picture('editor');
    await page.goto('/workflows');
    await picture('workflows');
    await page.goto('/templates');
    await picture('templates');
    const [approval] = (await api('/approvals')).items.filter((a) => a.editable);
    await page.goto(`/approvals/${approval.id}`);
    await page.locator('.approval').waitFor();
    await picture('approval');
    await page.goto(`/runs/${approval.runId}`);
    await page.locator('.react-flow__node').first().waitFor();
    await picture('run', { fullPage: true });
    await page.goto(`/approvals/${await askAboutEach(context, app.url, locale)}`);
    await page.locator('.approval').waitFor();
    await picture('approval-items', { fullPage: true });
    await page.goto(`/approvals/${await approvalOf(context, app.url, find('minutes-draft').id, templates.find((x) => x.key === 'minutes-draft').sampleInput)}`);
    await page.locator('.approval').waitFor();
    await picture('approval-minutes', { fullPage: true });
    await page.goto('/agents');
    await picture('agents');
    await page.goto('/tools');
    await picture('tools');
    await page.goto('/connections');
    await picture('connections');

    await page.evaluate(() => localStorage.setItem('awt.theme', 'dark'));
    await page.goto(`/workflows/${find('quotation').id}`);
    await page.locator('.react-flow__node').first().waitFor();
    await page.waitForTimeout(500);
    await picture('editor-dark');
    await page.goto('/');
    await picture('dashboard-dark', { fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/approvals/${approval.id}`);
    await page.locator('.approval').waitFor();
    await picture('approval-phone');
  } finally {
    await app.stop();
  }
}

const browser = await chromium.launch({ ...(channel ? { channel } : {}) });
try {
  await Promise.all([shoot(browser, 'en', 8532), shoot(browser, 'fi', 8533)]);
} finally {
  await browser.close();
}
