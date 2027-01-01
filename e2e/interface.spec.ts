import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { startApp } from '../scripts/start-app.mjs';
import { contrastOf } from './contrast.ts';

let app: Awaited<ReturnType<typeof startApp>>;
test.beforeAll(async () => {
  app = await startApp({ port: 8535, sample: 'en' });
});
test.afterAll(async () => app?.stop());

const HEADERS = { 'X-Requested-With': 'ai-workflow-toolkit' };
async function signIn(page: Page, who = 'aino') {
  const res = await page.request.post(`${app.url}/api/v1/auth/login`, { headers: HEADERS, data: { email: `${who}@example.com`, password: 'sample-password' } });
  expect(res.ok()).toBe(true);
}
const get = async (page: Page, path: string) => (await page.request.get(`${app.url}/api/v1${path}`)).json();
const settled = async (page: Page) => {
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(page.locator('.loading')).toHaveCount(0);
};

test('every page is free of faults that axe finds, in light and in dark', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(app.url);
  await settled(page);
  const check = async (where: string) => {
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.failureSummary?.split('\n')[1] ?? ''}`).join(' | ')}`), where).toEqual([]);
  };
  await check('sign-in');
  await signIn(page);
  const approval = (await get(page, '/approvals')).items.find((a: { editable: boolean }) => a.editable);
  const workflow = (await get(page, '/workflows')).find((w: { name: string }) => w.name === 'Invoice processing');
  const paths = ['/', '/workflows', `/workflows/${workflow.id}`, '/templates', '/runs', `/runs/${approval.runId}`, '/approvals', `/approvals/${approval.id}`, '/agents', '/knowledge', '/documents', '/tools', '/connections', '/settings'];
  for (const theme of ['light', 'dark']) {
    await page.evaluate((v) => localStorage.setItem('awt.theme', v), theme);
    for (const path of paths) {
      await page.goto(app.url + path);
      await settled(page);
      await check(`${path} ${theme}`);
      if (path.startsWith('/workflows/')) {
        await page.locator('.react-flow__node').nth(2).click();
        await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
        await check(`${path} with a step, ${theme}`);
      }
    }
  }
});

test('a person decides on the items of an approval one by one, and what was asked stays beside the decisions', async ({ page }) => {
  await signIn(page);
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`${app.url}/api/v1${path}`, { headers: HEADERS, data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const at = (x: number) => ({ x, y: 0 });
  const workflow = await post('/workflows', { name: 'Proposals', definition: {
    nodes: [
      { id: 'start', type: 'start', name: 'Start', position: at(0), config: { inputs: [{ name: 'list', label: 'List', type: 'json', required: true }] } },
      { id: 'ask', type: 'human.approval', name: 'Decide', position: at(260), config: {
        title: 'Proposals of the assessment', instructions: 'Correct and approve the ones that fit.', data: { assessment: 'Yearly review' }, labels: { assessment: 'Assessment' }, editable: false, role: 'operator', onTimeout: 'reject',
        items: 'input.list', itemTitle: 'title', itemFields: [{ name: 'code', label: 'Code' }, { name: 'severity', label: 'Severity' }, { name: 'title', label: 'Action', editable: true }, { name: 'plan', label: 'Plan', editable: true }],
      } },
      { id: 'end', type: 'flow.output', name: 'Result', position: at(520), config: { values: { approved: '{{ steps.ask.approvedItems }}' } } },
    ],
    edges: [{ id: 'a', source: 'start', output: 'out', target: 'ask' }, { id: 'b', source: 'ask', output: 'approved', target: 'end' }], variables: [],
  } });
  await post(`/workflows/${workflow.id}/publish`, {});
  const list = [
    { code: 'MFA-2', severity: 'high', title: 'Turn on two-step sign-in', plan: 'Start with the administrators and go on to everybody within a month. Every remote service has to ask for it, also the old one that only two people use.' },
    { code: 'BCK-1', severity: 'medium', title: 'Try a restore', plan: 'Every quarter.' },
    { code: 'LOG-4', severity: 'low', title: 'Keep the logs longer', plan: 'A year.' },
  ];
  const run = await post(`/workflows/${workflow.id}/runs`, { input: { list } });
  await expect.poll(async () => (await get(page, `/runs/${run.id}`)).status).toBe('waiting');
  const approval = (await get(page, '/approvals')).items.find((a: { runId: string }) => a.runId === run.id);
  for (const [theme, width] of [['light', 1440], ['dark', 390]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(app.url);
    await page.evaluate((v) => localStorage.setItem('awt.theme', v), theme);
    await page.goto(`${app.url}/approvals/${approval.id}`);
    await settled(page);
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]!.target.join(' ')}`), theme).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width} wide`).toBeLessThanOrEqual(0);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/items-${theme}.png`, fullPage: true });
  }
  const item = (name: string) => page.getByRole('listitem', { name });
  const save = page.getByRole('button', { name: 'Save the decisions' });
  await expect(save).toBeDisabled();
  await item('1. Turn on two-step sign-in').getByLabel('Action').fill('Turn on two-step sign-in everywhere');
  await item('2. Try a restore').getByRole('button', { name: 'Reject' }).click();
  await item('2. Try a restore').getByLabel('Comment on item 2').fill('Done last week');
  await page.getByRole('button', { name: 'Approve the rest' }).click();
  await expect(page.getByText('Decided 3 of 3. To be approved: 2.')).toBeVisible();
  await save.click();
  await expect.poll(async () => (await get(page, `/runs/${run.id}`)).status).toBe('succeeded');
  expect((await get(page, `/runs/${run.id}`)).output.approved).toEqual([{ ...list[0], title: 'Turn on two-step sign-in everywhere' }, list[2]]);
  await page.goto(`${app.url}/approvals/${approval.id}`);
  const first = item('1. Turn on two-step sign-in everywhere');
  await expect(first.getByText('Before the correction')).toBeVisible();
  await expect(first.getByText('Turn on two-step sign-in', { exact: true })).toBeVisible();
  await expect(item('2. Try a restore').getByText('Done last week')).toBeVisible();
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/items-decided.png`, fullPage: true });
});

test('a draft for another application is corrected by a person until the file can be made', async ({ page }) => {
  await signIn(page, 'oona');
  const input = (await get(page, '/templates?language=en')).find((x: { key: string }) => x.key === 'quotation-draft').sampleInput;
  const workflow = (await get(page, '/workflows')).find((x: { name: string }) => x.name === 'Quotation draft for Quotation Calculator');
  const started = await page.request.post(`${app.url}/api/v1/workflows/${workflow.id}/runs`, { headers: HEADERS, data: { input } });
  const { id } = await started.json();
  const asked = async () => {
    await expect.poll(async () => (await get(page, '/approvals')).items.some((a: { runId: string }) => a.runId === id)).toBe(true);
    await page.goto(`${app.url}/approvals/${(await get(page, '/approvals')).items.find((a: { runId: string }) => a.runId === id).id}`);
    await settled(page);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes[0]!.target.join(' ')}`), `${width} wide`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width} wide`).toBeLessThanOrEqual(0);
    }
  };
  const rows = page.getByLabel('Rows (one on each line: description; quantity; unit)');
  await asked();
  await expect(rows).toHaveValue('Design and building of the website; 40; h\nTraining of the staff; 3; h\nLogo on the front page; 1; pcs\n');
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/draft-approval.png`, fullPage: true });
  await rows.fill('Design and building of the website; about 40; h\nHosting for a year; 12; months');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page).toHaveURL(/approvals$/);

  await asked();
  await expect(page.getByText('Row 1, quantity: a number over 0 and at most 1000000, such as 40 or 1.5 (now: about 40)')).toBeVisible();
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/draft-correction.png`, fullPage: true });
  expect((await get(page, `/runs/${id}`)).documents).toEqual([]);
  await rows.fill('Design and building of the website; 40; h\nHosting for a year; 12; months');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect.poll(async () => (await get(page, `/runs/${id}`)).status).toBe('succeeded');

  await page.goto(`${app.url}/runs/${id}`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^quotation-draft-.*\.json$/ }).click()]);
  const file = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(file).toMatchObject({ format: 'business-suite/quotation-draft', id, customer: 'Green Valley Bakery', rows: [{ kind: 'hour', quantity: '40' }, { description: 'Hosting for a year', kind: 'unit', quantity: '12', unit: 'months' }] });
});

test('the text of every step can be read on the canvas, also of steps that were skipped or have not started', async ({ page }) => {
  await signIn(page);
  const approval = (await get(page, '/approvals')).items.find((a: { editable: boolean }) => a.editable);
  const run = await get(page, `/runs/${approval.runId}`);
  for (const theme of ['light', 'dark']) {
    await page.goto(app.url);
    await page.evaluate((v) => localStorage.setItem('awt.theme', v), theme);
    for (const path of [`/runs/${run.id}`, `/workflows/${run.workflowId}`]) {
      await page.goto(app.url + path);
      await settled(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('.step')).toHaveCount(9);
      const readings = await contrastOf(page, '.step');
      if (path.startsWith('/runs/')) for (const state of ['skipped', 'pending', 'succeeded', 'waiting']) expect(readings.filter((r) => r.className.includes(`step--${state}`) && r.className.includes('status--')), `${state}, ${theme}`).not.toEqual([]);
      expect(readings.filter((r) => !(r.ratio >= 4.5)), `${path} ${theme}`).toEqual([]);
    }
  }
});

test('the language and the appearance are kept, and no text of the other language is left', async ({ page }) => {
  await signIn(page, 'eero');
  await page.goto(app.url);
  await page.getByRole('button', { name: 'Suomi' }).click();
  await page.getByLabel('Ulkoasu').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fi');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Yleisnäkymä' })).toBeVisible();
  await expect(page).toHaveTitle('Tekoälytyönkulut');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.goto(`${app.url}/templates`);
  await expect(page.getByRole('heading', { name: 'Laskun käsittely' })).toBeVisible();
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Invoice processing' })).toBeVisible();
});

test('the language and the appearance of a common start page are used and given back', async ({ page, context }) => {
  // A real browser with real domains: this application is one name below the domain of the start page.
  const origin = app.url.replace('127.0.0.1', 'workflows.workbench.localhost');
  const read = async () => new URLSearchParams((await context.cookies(origin)).find((c) => c.name === 'workbench_preferences')?.value);
  const choose = (value: string) => context.addCookies([{ name: 'workbench_preferences', value, domain: '.workbench.localhost', path: '/', sameSite: 'Lax' }]);
  await page.goto(origin);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Suomi' }).click();
  expect((await read()).size).toBe(0);

  await choose('language=en&theme=dark&domain=workbench.localhost');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel('Email').fill('half@');
  await choose('language=fi&theme=light&domain=workbench.localhost');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('html')).toHaveAttribute('lang', 'fi');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByLabel('Sähköposti')).toHaveValue('half@');

  await page.getByRole('button', { name: 'English' }).click();
  await expect.poll(async () => (await read()).toString()).toBe('language=en&theme=light&domain=workbench.localhost');
});

test('on a phone nothing is wider than the screen, and the menu opens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const approval = (await get(page, '/approvals')).items[0];
  for (const path of ['/', '/workflows', '/templates', '/runs', `/runs/${approval.runId}`, '/approvals', `/approvals/${approval.id}`, '/agents', '/knowledge', '/documents', '/tools', '/connections', '/settings']) {
    await page.goto(app.url + path);
    await settled(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
  }
  await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('navigation').getByRole('link', { name: 'Runs' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
});

test('a workflow can be changed with the keyboard alone', async ({ page }) => {
  await signIn(page, 'eero');
  const template = await page.request.post(`${app.url}/api/v1/workflows`, { headers: HEADERS, data: { name: 'Keyboard' } });
  await page.goto(`${app.url}/workflows/${(await template.json()).id}`);
  const nodes = page.locator('.react-flow__node');
  await expect(nodes).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip')).toBeFocused();
  await page.getByRole('button', { name: 'Generate text' }).focus();
  await page.keyboard.press('Enter');
  await expect(nodes).toHaveCount(2);
  const step = page.locator('.react-flow__node', { hasText: 'Generate text' });
  await step.focus();
  await page.keyboard.press('Enter');
  const before = await step.boundingBox();
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await step.boundingBox())!.y).toBeGreaterThan(before!.y);
  // The connections of a step can be changed without the mouse.
  await page.getByRole('button', { name: /Remove the connection/ }).or(page.locator('.react-flow__node', { hasText: 'Start' })).first().focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Remove the connection to Generate text' }).press('Enter');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await page.getByLabel(/^Connect/).selectOption({ label: 'Generate text' });
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await step.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Delete');
  await expect(nodes).toHaveCount(1);
});

test('people see only what their role allows', async ({ page }) => {
  await signIn(page, 'veikko');
  await page.goto(`${app.url}/workflows`);
  await settled(page);
  await expect(page.getByRole('link', { name: 'New workflow' })).toHaveCount(0);
  const [workflow] = await get(page, '/workflows');
  await page.goto(`${app.url}/workflows/${workflow.id}`);
  await expect(page.getByText('You can look at this workflow.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0);
  await expect(page.locator('.editor__library')).toHaveCount(0);
  const refused = await page.request.put(`${app.url}/api/v1/workflows/${workflow.id}/draft`, { headers: HEADERS, data: {} });
  expect(refused.status()).toBe(403);
});

test('an auditor reads the log and the people, and changes nothing', async ({ page }) => {
  await signIn(page, 'anna');
  await page.goto(`${app.url}/settings`);
  await page.getByRole('button', { name: 'People' }).click();
  await expect(page.getByRole('row', { name: /anna@example.com Auditor/ })).toBeVisible();
  await expect(page.getByRole('main').getByRole('combobox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Audit log' }).click();
  await expect(page.getByRole('cell', { name: 'Signed in' }).first()).toBeVisible();
  await page.goto(`${app.url}/connections`);
  await page.getByRole('button', { name: 'Settings: Ollama' }).click();
  await expect(page.getByRole('dialog').getByLabel('Address')).toBeDisabled();
  const refused = await page.request.patch(`${app.url}/api/v1/settings`, { headers: HEADERS, data: { name: 'x' } });
  expect(refused.status()).toBe(403);
});

test('an exported workflow can be imported, and a wrong file is explained', async ({ page }) => {
  await signIn(page);
  await page.goto(`${app.url}/workflows`);
  await page.getByLabel('More actions for Quotation draft', { exact: true }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export' }).click()]);
  const path = await file.path();
  await page.locator('input[type=file]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await expect(page.getByRole('alert')).toContainText('This is not a workflow.');
  await page.locator('input[type=file]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('no JSON') });
  await expect(page.getByRole('alert')).toBeVisible();
  await page.locator('input[type=file]').setInputFiles(path);
  await expect(page.locator('.react-flow__node')).toHaveCount(8);
  await page.goto(`${app.url}/workflows`);
  await expect(page.getByRole('link', { name: /Quotation draft(?! for )/ })).toHaveCount(2);
});
