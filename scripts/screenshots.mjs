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
