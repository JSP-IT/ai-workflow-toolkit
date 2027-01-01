import { describe, expect, it } from 'vitest';
import { many, one } from '../src/db/database.ts';
import { flow, node, outside, publish, rawNames, runNow, start, statuses, step, world, type Org, type World } from './helpers.ts';

// Everything outside is on 127.0.0.1, which the settings allow, so a request would really arrive if one were sent.
const w: World = await world();
const o: Org = await w.organization('Dry');
const other = await outside((r) => (r.path.startsWith('/ai') ? { model: 'm', choices: [{ message: { content: 'REAL' } }] } : { ok: true }));

const connect = async (kind: string, config: object, secret?: string) => {
  const res = await o.admin('POST', '/connections', { name: kind, kind, config, ...(secret ? { secret } : {}), requireApproval: true });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};

const http = await connect('http', { baseUrl: other.url, allowedMethods: ['GET', 'POST'] }, 'key');
const hook = await connect('webhook', { url: `${other.url}/hook` }, Buffer.alloc(32, 1).toString('base64'));
const rag = await connect('rag', { url: `${other.url}/rag` });
const audit = await connect('security-audit', { baseUrl: other.url }, 'token');
const quality = await connect('rag-quality', { baseUrl: other.url }, 'token');
const openai = await connect('openai', { baseUrl: `${other.url}/ai`, defaultModel: 'm' });
const tools = (await o.admin('POST', '/mcp/servers', { name: 'Tools', url: `${other.url}/mcp`, inventory: { tools: [{ name: 'pay', inputSchema: { type: 'object' } }] } })).body;
const mcp = tools.tools[0].id as string;
await o.admin('PATCH', `/mcp/servers/${tools.id}`, { enabled: true });
await o.admin('PATCH', `/mcp/tools/${mcp}`, { enabled: true, requireApproval: true });
const agent = (await o.editor('POST', '/agents', { name: 'Payer', definition: { connectionId: openai, model: 'm', tools: [mcp], approval: 'all' } })).body.id as string;

const child = await publish(o, 'Child', flow([start(), node('call', 'http.request', { connectionId: http, method: 'POST', path: '/child', body: '1' })], 'start>call'));
const all = await publish(o, 'Everything', flow(
  [
    start(),
    node('ai', 'ai.generate', { connectionId: openai, prompt: 'Write something about the order.' }),
    node('ask', 'human.approval', { title: 'Ok?' }),
    node('get', 'http.request', { connectionId: http, method: 'GET', path: '/get' }),
    node('post', 'http.request', { connectionId: http, method: 'POST', path: '/post', body: '{a: 1}' }),
    node('hook', 'webhook.send', { connectionId: hook, event: 'order.done', body: '{a: 1}' }),
    node('tool', 'mcp.tool', { toolId: mcp }),
    node('agent', 'ai.agent', { agentId: agent, task: 'Pay the bill' }),
    node('rag', 'ai.rag', { source: 'external', connectionId: rag, question: 'What?' }),
    node('delay', 'flow.delay', { seconds: 86_400 }),
    node('sub', 'flow.subworkflow', { workflowId: child }),
    node('findings', 'findings.send', { connectionId: audit, title: 'Review', findings: '[{severity: "high", title: "Old sign-in", code: "X", detail: "y", category: "mfa"}]' }),
    node('measure', 'quality.measure', { connectionId: quality, datasetId: 'd', endpointId: 'e' }),
    node('draft', 'draft.save', { fileName: 'draft', data: { title: 'Website', rows: 'Design; 40; h\nLogo; one' } }),
    node('tell', 'notify', { title: 'Hello' }),
  ],
  'start>ai, ai>ask, ask:approved>get, get>post, post>hook, hook>tool, tool>agent, agent>rag, rag>delay, delay>sub, sub>findings, findings>measure, measure>draft, draft:saved>tell',
));

describe('a dry run', () => {
  it('goes through every kind of step without any effect outside', async () => {
    const run = await runNow(w, o, all, {}, { dryRun: true });
    expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
    expect(new Set(Object.values(statuses(run)))).toEqual(new Set(['succeeded']));
    expect(run.dryRun).toBe(true);

    expect(other.received).toEqual([]);
    expect(await many(w.db, 'SELECT * FROM external_actions')).toEqual([]);
    expect(await many(w.db, 'SELECT * FROM notifications')).toEqual([]);
    expect(await many(w.db, 'SELECT * FROM approvals')).toEqual([]);
    expect((await many<{ status: string }>(w.db, 'SELECT DISTINCT status FROM tool_calls')).map((r) => r.status)).toEqual(['simulated']);

    expect(step(run, 'ai')).toMatchObject({ provider: 'mock' });
    expect(step(run, 'post').output).toMatchObject({ simulated: true, request: { method: 'POST', body: { a: 1 } } });
    expect(step(run, 'findings')).toMatchObject({ input: { findings: [{ severity: 'high' }] }, output: { simulated: true, importId: null, count: 1 } });
    expect(step(run, 'measure')).toMatchObject({ input: { datasetId: 'd', compare: 'previous' }, output: { simulated: true, runId: null, metrics: null, compared: false, regressed: null } });
    // No file either, because nobody has checked it. What is wrong is told.
    expect(step(run, 'draft').output).toEqual({ simulated: true, document: null, errors: [expect.stringContaining('Row 2, quantity'), expect.stringContaining('Row 2, unit')] });
    expect(await many(w.db, 'SELECT * FROM documents')).toEqual([]);
    expect(step(run, 'ask').output).toMatchObject({ decision: 'approved', simulated: true });
    // Only the names in the bodies, which belong to the receiver, have no words of the application.
    expect(rawNames(run)).toEqual(['hook input: body.a', 'hook output: request.body.a', 'post input: body.a', 'post output: request.body.a']);
    const inner = await one<{ dry_run: boolean }>(w.db, 'SELECT dry_run FROM runs WHERE parent_run_id = $1', [run.id]);
    expect(inner!.dry_run).toBe(true);
  });

  it('is different from a real run, which does reach the same receiver', async () => {
    const run = await runNow(w, o, await publish(o, 'Real', flow([start(), node('get', 'http.request', { connectionId: http, method: 'GET', path: '/get' })], 'start>get')));
    expect(run.status).toBe('succeeded');
    expect(other.received.map((r) => r.path)).toEqual(['/get']);
  });

  it('is left out of the numbers of the dashboard', async () => {
    const { body } = await o.viewer('GET', '/dashboard');
    expect(body.succeeded).toBe(1);
  });
});
