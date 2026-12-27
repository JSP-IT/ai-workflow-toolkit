import { expect, test, type Page } from '@playwright/test';
import { startApp } from '../scripts/start-app.mjs';

// The path that the first version has to manage: a person draws a workflow, sets up an AI step, adds an approval, runs
// it, and reads its whole history. The server is stopped and started while the run waits for the approval.
test.describe.configure({ mode: 'serial' });

let app: Awaited<ReturnType<typeof startApp>>;
let page: Page;
const faults: string[] = [];

test.beforeAll(async ({ browser }) => {
  app = await startApp({ port: 8534 });
  page = await (await browser.newContext({ baseURL: app.url })).newPage();
  page.on('pageerror', (e) => faults.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|ERR_CONNECTION/.test(m.text())) faults.push(m.text());
  });
});
test.afterAll(async () => {
  await page?.context().close();
  await app?.stop();
});

const canvas = () => page.getByRole('region', { name: 'Workflow canvas' });
const node = (name: string) => canvas().locator('.react-flow__node', { hasText: name });
const panel = () => page.locator('.editor__panel');

test('the first administrator is made with the code of the log', async () => {
  await page.goto('/');
  await page.getByLabel('Setup code').fill('wrong');
  await page.getByLabel('Name of the organisation').fill('Example Company Ltd');
  await page.getByLabel('Your name').fill('Aino Admin');
  await page.getByLabel('Email address').fill('aino@example.com');
  await page.getByLabel('Password').fill('a-long-password');
  await page.getByRole('button', { name: 'Create and sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Setup code').fill(app.setupCode()!);
  await page.getByRole('button', { name: 'Create and sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible();
});

test('a workflow is drawn on the canvas', async () => {
  await page.getByRole('link', { name: 'Make a workflow' }).click();
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(canvas()).toBeVisible();

  // An input for the start.
  await node('Start').click();
  await page.getByRole('button', { name: 'Inputs: Add a row' }).click();
  await panel().getByLabel('Name 1').fill('message');
  await panel().getByLabel('Label 1').fill('Message');
  await panel().getByLabel('Type 1').selectOption('longtext');

  // The AI step is dragged to the canvas and connected with the mouse.
  await page.getByRole('button', { name: 'Summarise' }).dragTo(canvas(), { targetPosition: { x: 420, y: 330 } });
  await expect(node('Summarise')).toBeVisible();
  await node('Start').locator('.react-flow__handle.source').dragTo(node('Summarise').locator('.react-flow__handle.target'));
  await expect(canvas().locator('.react-flow__edge')).toHaveCount(1);

  // Its settings: the text comes from the input through the picker.
  await node('Summarise').click();
  await panel().getByRole('textbox', { name: 'Name', exact: true }).fill('Short version');
  await panel().getByLabel('Insert a value').first().click();
  await page.getByRole('button', { name: /input\.message/ }).click();
  await expect(panel().getByLabel('Text', { exact: true })).toHaveValue('{{ input.message }}');
  await panel().getByLabel('Longest summary (sentences)').fill('1');

  // The approval is added with the keyboard: it goes after the chosen step and is connected at once.
  await page.getByRole('searchbox', { name: 'Search components' }).fill('human approval');
  await page.getByRole('button', { name: 'Human approval' }).press('Enter');
  await expect(canvas().locator('.react-flow__edge')).toHaveCount(2);
  await panel().getByLabel('Title').fill('Is this summary right?');
  await panel().getByRole('button', { name: 'What to show: Add a row' }).click();
  await panel().getByLabel('Name 1').fill('summary');
  await panel().getByLabel('Label: summary').fill('Summary for the customer');
  await panel().getByLabel('Value: summary').fill('{{ steps.summarize.text }}');
  await panel().getByLabel('The approver may correct the values').check();

  await page.getByRole('searchbox', { name: 'Search components' }).fill('result');
  await page.locator('.editor__library').getByRole('button', { name: 'Result', exact: true }).press('Enter');
  await panel().getByRole('button', { name: /: Add a row/ }).click();
  await panel().getByLabel('Name 1').fill('answer');
  await panel().getByLabel('Value: answer').fill('{{ steps.approval.data.summary }}');
  await expect(canvas().locator('.react-flow__node')).toHaveCount(4);
  await expect(canvas().locator('.react-flow__edge')).toHaveCount(3);
});

test('a change can be undone and done again, and a reload keeps the draft', async () => {
  await panel().getByRole('button', { name: 'Delete the step' }).click();
  await expect(canvas().locator('.react-flow__node')).toHaveCount(3);
  await canvas().click({ position: { x: 30, y: 30 } });
  await page.keyboard.press('Control+z');
  await expect(canvas().locator('.react-flow__node')).toHaveCount(4);
  await page.keyboard.press('Control+y');
  await expect(canvas().locator('.react-flow__node')).toHaveCount(3);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(canvas().locator('.react-flow__edge')).toHaveCount(3);
  await expect(page.getByText('Draft saved')).toBeVisible();
  await page.reload();
  await expect(canvas().locator('.react-flow__node')).toHaveCount(4);
  await expect(canvas().locator('.react-flow__edge')).toHaveCount(3);
  // A change that is undone before it was saved leaves nothing to save.
  await canvas().locator('.react-flow__node').last().click();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+z');
  await expect(canvas().locator('.react-flow__node')).toHaveCount(4);
  await expect(page.getByText('Draft saved')).toBeVisible();
});

test('a test run shows its progress on the canvas', async () => {
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Message').fill('The delivery is late. The customer waits for an answer.');
  await dialog.getByLabel('Dry run').check();
  await dialog.getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('.run-strip')).toContainText('Succeeded', { timeout: 20_000 });
  await expect(node('Short version')).toContainText('Succeeded');
});

let runUrl = '';
test('the published workflow runs until it waits for a person', async () => {
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByLabel('What changed').fill('First version');
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published, version 1')).toBeVisible();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Message').fill('The delivery is late because of the storm. The customer waits for an answer.');
  await page.getByRole('dialog').getByRole('button', { name: 'Start' }).click();
  await expect(page.getByText('This run waits for a decision.')).toBeVisible({ timeout: 20_000 });
  await expect(node('Human approval')).toContainText('Waiting');
  runUrl = page.url();
});

test('the run survives a stop and a start of the server, and ends after the approval', async () => {
  await app.restart('SIGKILL');
  await page.goto(runUrl);
  await expect(page.getByText('This run waits for a decision.')).toBeVisible();
  await page.getByRole('link', { name: /Go to the approval/ }).click();
  await expect(page.getByRole('heading', { name: 'Is this summary right?' })).toBeVisible();
  // The approver sees the label and not the name.
  await expect(page.getByLabel('Summary for the customer')).toHaveValue(/delivery is late/);
  await expect(page.getByLabel('summary', { exact: true })).toHaveCount(0);
  await page.getByLabel('Summary for the customer').fill('The storm delays the delivery.');
  await page.getByLabel('Comment').fill('Made shorter');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('The decision is saved. The run continues.')).toBeVisible();
  await page.goto(runUrl);
  await expect(page.locator('.page-header')).toContainText('Succeeded', { timeout: 20_000 });
});

test('the history tells everything that happened', async () => {
  const history = page.locator('.timeline li');
  for (const line of ['The run started', 'Short version: Succeeded', 'Human approval: Waits for a person', 'Human approval: Approved by Aino Admin “Made shorter”', 'Result: Succeeded', 'The run succeeded']) await expect(history.filter({ hasText: line }).first()).toBeVisible();
  const detail = page.locator('.run-detail');
  await expect(detail).toContainText('The storm delays the delivery.');
  // The result has no label of its own, so it has that of the value that it passes on.
  await expect(detail).toContainText('Summary for the customer');
  await detail.getByLabel('Steps').selectOption({ label: 'Short version' });
  await expect(detail).toContainText('mock-1');
  await expect(detail).toContainText('The delivery is late because of the storm.');
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('link', { name: /Succeeded/ })).toContainText('1');
  expect(faults).toEqual([]);
});
