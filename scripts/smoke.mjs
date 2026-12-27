// Tests a running installation from the outside: node scripts/smoke.mjs http://127.0.0.1:8530 [command that restarts it]
// It needs SAMPLE_DATA=en. A run is started and left waiting for an approval, the application is restarted with the
// command, and the run is then approved and has to end.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { inlineCode } from './inline-code.ts';

const [base = 'http://127.0.0.1:8530', ...restart] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, ask) {
  for (let i = 0; i < 90; i++) {
    const found = await ask().catch(() => null);
    if (found) return found;
    await sleep(1000);
  }
  throw new Error(`Did not happen: ${what}`);
}
const healthy = () => until('the application is healthy', () => fetch(`${base}/api/health`).then((r) => (r.ok ? r.json() : null)));

const { version } = await healthy();
assert.equal(version, readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim());
const page = await fetch(base);
const html = await page.text();
assert.match(html, /<div id="root">/);
assert.deepEqual(inlineCode(html), []);
assert.match(page.headers.get('content-security-policy'), /default-src 'self'.*frame-ancestors 'none'/);
assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
for (const [, path] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) assert.equal((await fetch(base + path)).status, 200, path);
assert.equal((await fetch(`${base}/missing.js`)).status, 404);
assert.equal((await fetch(`${base}/api/v1/openapi.json`).then((r) => r.json())).openapi, '3.1.0');
assert.equal((await fetch(`${base}/api/v1/workflows`)).status, 401);

let cookie = '';
async function call(method, path, body, headers = { 'X-Requested-With': 'ai-workflow-toolkit' }) {
  const form = body instanceof FormData;
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { ...headers, cookie, ...(body && !form ? { 'Content-Type': 'application/json' } : {}) }, body: form || !body ? body : JSON.stringify(body) });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return { status: res.status, body: await res.json().catch(() => null) };
}
const signIn = { email: 'aino@example.com', password: 'sample-password' };
assert.equal((await call('POST', '/auth/login', signIn)).status, 200);
assert.equal((await call('POST', '/workflows', { name: 'x' }, {})).status, 403, 'a change without the header is refused');

const { body: templates } = await call('GET', '/templates?language=en');
const { body: workflows } = await call('GET', '/workflows');
const quotation = templates.find((t) => t.key === 'quotation');
const workflow = workflows.find((w) => w.name === quotation.name);
const started = await call('POST', `/workflows/${workflow.id}/runs`, { input: quotation.sampleInput });
assert.ok(started.body.id, JSON.stringify(started));
const run = async () => (await call('GET', `/runs/${started.body.id}`)).body;
await until('the run waits for an approval', async () => (await run()).status === 'waiting');

if (restart.length > 0) {
  execFileSync(restart[0], restart.slice(1), { stdio: 'inherit' });
  await healthy();
}
assert.equal((await run()).status, 'waiting');
const approval = (await call('GET', '/approvals?limit=100')).body.items.find((a) => a.runId === started.body.id);
assert.equal((await call('POST', `/approvals/${approval.id}/decide`, { decision: 'approved', comment: 'Smoke test' })).status, 200);
const ended = await until('the run ends', async () => {
  const r = await run();
  return ['succeeded', 'failed'].includes(r.status) && r;
});
assert.equal(ended.status, 'succeeded', JSON.stringify(ended.error));
assert.match(ended.documents[0].name, /\.pdf$/);
console.log(`Smoke test passed: version ${version}${restart.length > 0 ? ', with a restart during an approval' : ''}`);
