import { describe, expect, it } from 'vitest';
import { signedHeaders } from '../src/integrations/webhook.ts';
import { applyRetention } from '../src/services/maintenance.ts';
import { runSchedules } from '../src/services/triggers.ts';
import { flow, node, publish, runNow, show, start, world, type Org, type World } from './helpers.ts';

const w: World = await world();
const o: Org = await w.organization('Triggers');
const engine = w.app.context.engine;
const echo = (name: string, ...inputs: string[]) => publish(o, name, flow([start(...inputs), node('end', 'flow.output', { values: Object.fromEntries(inputs.map((i) => [i.replace('!', ''), `{{ input.${i.replace('!', '')} }}`])) })], 'start>end'));
const trigger = async (workflowId: string, kind: string, config: object) => {
  const res = await o.editor('POST', `/workflows/${workflowId}/triggers`, { kind, name: kind, config });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};
const runs = async () => (await o.viewer('GET', '/runs')).body.items;

describe('schedules', () => {
  it('starts once at its time, in its time zone, and once after a long stop', async () => {
    const id = await echo('Daily', 'day');
    const t = await trigger(id, 'schedule', { cron: '30 9 * * *', timeZone: 'Europe/Helsinki', input: { day: '{{ today() }}' } });
    expect(t.nextRunAt).toBe('2026-12-29T07:30:00.000Z');
    expect(await runSchedules(engine)).toBe(0);
    w.clock.now = new Date('2026-12-29T07:30:00Z');
    expect(await runSchedules(engine)).toBe(1);
    expect(await runSchedules(engine)).toBe(0);
    await w.drain();
    expect((await show(o, (await runs())[0].id)).output).toEqual({ day: '2026-12-29' });
    w.clock.now = new Date('2027-01-05T12:00:00Z');
    expect(await runSchedules(engine)).toBe(1);
    expect((await o.viewer('GET', `/workflows/${id}/triggers`)).body[0].nextRunAt).toBe('2027-01-06T07:30:00.000Z');
    await o.editor('PATCH', `/triggers/${t.id}`, { enabled: false });
    w.clock.now = new Date('2027-01-07T12:00:00Z');
    expect(await runSchedules(engine)).toBe(0);
  });

  it('refuses a schedule that means nothing, and writes down why a start failed', async () => {
    const draft = (await o.editor('POST', '/workflows', { name: 'Draft' })).body.id;
    expect((await o.editor('POST', `/workflows/${draft}/triggers`, { kind: 'schedule', name: 'x', config: { cron: '99 9 * * *' } })).body.error).toBe('schedule');
    expect((await o.editor('POST', `/workflows/${draft}/triggers`, { kind: 'schedule', name: 'x', config: { cron: '0 9 * * *', timeZone: 'Mars/One' } })).body.error).toBe('schedule');
    await trigger(draft, 'schedule', { cron: '* * * * *' });
    w.clock.forward(60);
    expect(await runSchedules(engine)).toBe(0);
    expect((await o.viewer('GET', `/workflows/${draft}/triggers`)).body[0].lastError).toContain('no published version');
  });
});

describe('webhooks', () => {
  it('accepts only a fresh request with the right signature, and each one once', async () => {
    const id = await echo('Hook', '!payload');
    const t = await trigger(id, 'webhook', { input: { payload: '{{ body.order }}' } });
    const body = '{"order": {"id": 7}}';
    const send = (headers: Record<string, string>, text = body) => w.anonymous('POST', t.path, text, { 'x-requested-with': '', 'content-type': 'application/json', ...headers });
    const good = signedHeaders(t.secret, 'k1', 'order.created', body, w.clock.now);
    const first = await send(good);
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    expect((await send(good)).body.id).toBe(first.body.id);
    await w.drain();
    const run = await show(o, first.body.id);
    expect(run).toMatchObject({ status: 'succeeded', source: 'webhook', output: { payload: { id: 7 } }, sourceDetail: { event: 'order.created' } });

    expect((await send(good, '{"order": {"id": 8}}')).status).toBe(401);
    expect((await send({})).status).toBe(401);
    expect((await send({ ...good, 'Webhook-Event': 'other' })).status).toBe(401);
    expect((await send(signedHeaders(t.secret, 'k2', '', body, new Date(w.clock.now.getTime() - 301_000)))).status).toBe(401);
    expect((await w.anonymous('POST', '/hooks/00000000-0000-7000-8000-000000000000', body, good)).status).toBe(401);
    const { secret } = (await o.editor('PATCH', `/triggers/${t.id}`, { newSecret: true })).body;
    expect((await send(signedHeaders(t.secret, 'k3', '', body, w.clock.now))).status).toBe(401);
    expect((await send(signedHeaders(secret, 'k3', '', body, w.clock.now))).status).toBe(202);
    expect(JSON.stringify((await o.admin('GET', `/workflows/${id}/triggers`)).body)).not.toContain(secret);
  });

  it('accepts a token when the sender cannot sign', async () => {
    const t = await trigger(await echo('Token hook', '!payload'), 'webhook', { auth: 'token' });
    const send = (token: string) => w.anonymous('POST', t.path, '{"a":1}', { 'content-type': 'application/json', authorization: `Bearer ${token}` });
    expect((await send(t.secret)).status).toBe(202);
    expect((await send('awh_wrong')).status).toBe(401);
  });
});

describe('uploads and events', () => {
  const upload = (name: string) => o.operator('POST', '/documents?trigger=true', `--b\r\nContent-Disposition: form-data; name="f"; filename="${name}"\r\n\r\nHello\r\n--b--\r\n`, { 'content-type': 'multipart/form-data; boundary=b' });

  it('starts for a document of the right kind', async () => {
    const id = await publish(o, 'Upload', flow([{ ...start(), config: { inputs: [{ name: 'document', label: 'D', type: 'file', required: true }] } }, node('read', 'doc.read', { documents: 'input.document' }), node('end', 'flow.output', { values: { text: '{{ steps.read.text }}' } })], 'start>read, read>end'));
    await trigger(id, 'upload', { extensions: ['.txt'] });
    expect((await upload('a.csv')).body.runs).toEqual([]);
    const { runs: started } = (await upload('a.txt')).body;
    expect(started).toHaveLength(1);
    await w.drain();
    expect((await show(o, started[0])).output).toEqual({ text: 'Hello' });
  });

  it('starts for approved events only, and once for each', async () => {
    const id = await echo('Event', '!payload');
    expect((await o.editor('POST', `/workflows/${id}/triggers`, { kind: 'event', name: 'e', config: { type: 'order.created' } })).body.error).toBe('event_type');
    await o.admin('PATCH', '/settings', { eventTypes: ['order.created'] });
    await trigger(id, 'event', { type: 'order.created', source: 'shop' });
    const send = (type: string, key: string, source = 'shop') => o.operator('POST', '/events', { type, source, key, data: { n: 1 } });
    expect((await send('order.deleted', '1')).body.error).toBe('event_type');
    expect((await send('order.created', '1', 'elsewhere')).body.runs).toEqual([]);
    const a = await send('order.created', '2');
    expect(a.body.runs).toHaveLength(1);
    expect((await send('order.created', '2')).body.runs).toEqual(a.body.runs);
  });
});

describe('retention', () => {
  it('deletes finished runs and their files after the time of the organisation, and nothing that still waits', async () => {
    await o.admin('PATCH', '/settings', { retentionDays: 10 });
    const done = await runNow(w, o, await publish(o, 'File', flow([start(), node('f', 'doc.generate', { fileName: 'x', format: 'txt', content: 'x' })], 'start>f')));
    const waits = await runNow(w, o, await publish(o, 'Waits', flow([start(), node('a', 'human.approval', { title: '?' })], 'start>a')));
    w.clock.forward(9 * 86_400);
    await applyRetention(engine);
    expect((await show(o, done.id)).documents).toHaveLength(1);
    w.clock.forward(2 * 86_400);
    expect((await applyRetention(engine)).runs).toBeGreaterThan(0);
    const editor = await w.person(o.id, 'Late', 'editor');
    expect((await editor('GET', `/runs/${done.id}`)).status).toBe(404);
    expect((await editor('GET', `/documents?search=x.txt`)).body.total).toBe(0);
    expect((await editor('GET', `/runs/${waits.id}`)).body.status).toBe('waiting');
  });
});
