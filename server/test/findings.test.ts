import { beforeEach, describe, expect, it } from 'vitest';
import type { ServerResponse } from 'node:http';
import { findingsFile, findingsForm } from '../src/integrations/security-findings.ts';
import { flow, node, outside, publish, runNow, show, start, step, world, type Org, type Received, type World } from './helpers.ts';

// A small copy of how Security Audit Toolkit takes a report: a form with a file, a token, and one import for the same content.
const imported: string[] = [];
let instead: ((r: Received, res: ServerResponse) => unknown) | null = null;
const send = (res: ServerResponse, status: number, body: object) => void res.writeHead(status, { 'content-type': status < 300 ? 'application/json' : 'application/problem+json' }).end(JSON.stringify(body));
async function take(r: Received, res: ServerResponse) {
  if (r.headers.authorization !== 'Bearer sat-token') return send(res, 401, { status: 401, code: 'token', title: 'The import token is wrong or has expired.' });
  const form = await new Response(r.body, { headers: { 'content-type': r.headers['content-type']! } }).formData();
  const content = await (form.get('file') as File).text();
  if (imported.includes(content)) return send(res, 409, { status: 409, code: 'imported_before', title: 'The same file has been imported before.' });
  imported.push(content);
  if (form.get('adapter') !== 'findings-json') return send(res, 422, { status: 422, code: 'import_unknown', title: 'The format of the file was not recognised.' });
  return send(res, 201, { id: `import-${imported.length}` });
}
const sat = await outside((r, res) => {
  const own = instead;
  instead = null;
  void (own ?? take)(r, res);
  return undefined;
});
const w: World = await world();
const o: Org = await w.organization('Findings');
let n = 0;
const connect = async (secret: string | null = 'sat-token', more: object = {}) => {
  const res = await o.admin('POST', '/connections', { name: `Audit ${++n}`, kind: 'security-audit', config: { baseUrl: `${sat.url}/` }, ...(secret ? { secret } : {}), ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const connectionId = await connect();
const LIST = [{ severity: 'High', title: 'Vanha kirjautuminen sallittu – "legacy"', code: 'LEGACY_AUTH', detail: 'First line\r\nsecond line', category: 'mfa', extra: 1 }, { severity: 'low', title: 'Old laptop' }];
const workflow = (config: object = {}, settings: object = {}) =>
  publish(o, `W ${++n}`, flow([start('!list'), node('send', 'findings.send', { connectionId, title: `Review ${n}`, findings: 'input.list', ...config }, settings)], 'start>send'));
const run = async (config: object = {}, settings: object = {}, list: unknown = LIST) => runNow(w, o, await workflow(config, settings), { list });

beforeEach(() => {
  sat.received.length = 0;
  imported.length = 0;
  instead = null;
});

describe('sending findings to Security Audit Toolkit', () => {
  it('sends the documented file as a form, with the token', async () => {
    const r = await run({ title: 'Review of {{ input.list[0].category }}' });
    expect(step(r, 'send').output).toEqual({ importId: 'import-1', count: 2, alreadyThere: false });
    expect(sat.received).toMatchObject([{ method: 'POST', path: '/api/v1/ingest' }]);
    expect(JSON.parse(imported[0]!)).toEqual({
      format: 'security-audit-findings', version: 1, title: 'Review of mfa', source: 'AI Workflow Toolkit', date: w.clock.now.toISOString().slice(0, 10),
      findings: [{ severity: 'high', code: 'LEGACY_AUTH', title: LIST[0]!.title, detail: LIST[0]!.detail, category: 'mfa' }, { severity: 'low', title: 'Old laptop' }],
    });
    expect(JSON.stringify(await show(o, r.id))).not.toContain('sat-token');
  });

  it('sends an empty list too, because a review without findings is a result', async () => {
    expect(step(await run({ findings: 'filter(input.list, it.severity == "critical")' }), 'send').output).toMatchObject({ count: 0, importId: 'import-1' });
  });

  it.each([
    ['nothing', null, 'findings', /not a list/],
    ['a finding without a title', [{ severity: 'low' }], 'findings', /Finding 1 has no title/],
    ['a severity that is not known', [LIST[1], { title: 'x', severity: 'info' }], 'findings', /severity of finding 2/],
    ['a category that is not known', [{ ...LIST[1], category: 'misc' }], 'findings', /category of finding 1/],
    ['too many findings', Array.from({ length: 5001 }, () => LIST[1]), 'too_many', /5000/],
  ])('sends nothing when the list has %s', async (_name, list, code, message) => {
    const r = await run({}, {}, list);
    expect(r.error).toMatchObject({ code, message: expect.stringMatching(message) });
    expect(sat.received).toEqual([]);
  });

  it('keeps within the size that the receiver takes', () => {
    const file = findingsFile({ title: 'x', source: '', date: new Date(0), findings: Array.from({ length: 11 }, () => ({ severity: 'low', title: 'x', detail: 'ä'.repeat(500_000) })) });
    expect(() => findingsForm(file, 'x.json')).toThrow(/10 MB/);
  });

  it('tells why the receiver refused, and does not try again', async () => {
    const r = await run({ connectionId: await connect('wrong') });
    expect(r.error).toMatchObject({ code: 'http_status', message: 'The receiver answered with status 401: The import token is wrong or has expired.' });
    expect(sat.received).toHaveLength(1);
    expect((await run({ connectionId: await connect(null) })).error.code).toBe('secret_missing');
  });

  it('does not take the page of something else for a receipt', async () => {
    instead = (_r, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Sign in</h1>');
    expect((await run()).error.code).toBe('receiver_answer');
    expect(sat.received).toHaveLength(1);
  });

  it('sends the same file again when the answer was lost, and the receiver has it once', async () => {
    // The import was made, but the connection broke before the answer.
    instead = async (r, res) => {
      const lost = { writeHead: () => ({ end: () => res.destroy() }) } as unknown as ServerResponse;
      await take(r, lost);
    };
    const r = await run();
    expect(step(r, 'send')).toMatchObject({ status: 'retrying', error: { code: 'network' } });
    w.clock.forward(86_400);
    await w.drain();
    expect(step(await show(o, r.id), 'send')).toMatchObject({ status: 'succeeded', output: { alreadyThere: true, importId: null, count: 2 } });
    expect(sat.received).toHaveLength(2);
    expect(sat.received[0]!.body).toBe(sat.received[1]!.body);
    expect(imported).toHaveLength(1);
  });

  it('does not send another file when the outcome of the first is not known', async () => {
    instead = (_r, res) => void res.destroy();
    // The address is so long that the target of the action is cut.
    const far = await connect('sat-token', { config: { baseUrl: `${sat.url}/${'a'.repeat(460)}` } });
    const r = await run({ connectionId: far, title: 'Review at {{ now() }}' });
    expect(step(r, 'send').status).toBe('retrying');
    w.clock.forward(60);
    await w.drain();
    expect((await show(o, r.id)).error.code).toBe('outcome_unknown');
    expect(sat.received).toHaveLength(1);
  });

  it('waits when the receiver is busy', async () => {
    instead = (_r, res) => send(res, 429, { status: 429, title: 'Too many requests' });
    const r = await run();
    w.clock.forward(60);
    await w.drain();
    expect(step(await show(o, r.id), 'send')).toMatchObject({ status: 'succeeded', attempt: 2, output: { importId: 'import-1' } });
  });

  it('asks a person first when the administrator wants it, and shows what would be sent', async () => {
    const guarded = await connect('sat-token', { requireApproval: true });
    const r = await run({ connectionId: guarded, title: 'Guarded' });
    expect(r.status).toBe('waiting');
    expect(sat.received).toEqual([]);
    const [ask] = (await o.operator('GET', '/approvals')).body.items.filter((a: { runId: string }) => a.runId === r.id);
    const approval = (await o.operator('GET', `/approvals/${ask.id}`)).body;
    expect(approval).toMatchObject({ kind: 'action', data: { title: 'Guarded', findings: [{ severity: 'high' }, { title: 'Old laptop' }] } });
    await o.operator('POST', `/approvals/${ask.id}/decide`, { decision: 'approved' });
    await w.drain();
    expect(step(await show(o, r.id), 'send').output).toMatchObject({ importId: 'import-1' });
  });
});
