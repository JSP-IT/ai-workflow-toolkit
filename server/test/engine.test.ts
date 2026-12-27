import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { one } from '../src/db/database.ts';
import { flow, node, outside, publish, runNow, show, start, statuses, step, world, type Org, type Received, type World } from './helpers.ts';
import type { ServerResponse } from 'node:http';

const w: World = await world();
const o: Org = await w.organization('Engine');
let answer: (r: Received, res: ServerResponse) => unknown = () => ({});
const other = await outside((r, res) => answer(r, res));

const connect = async (config: object = {}, more: object = {}) => {
  const res = await o.admin('POST', '/connections', { name: `API ${randomUUID()}`, kind: 'http', config: { baseUrl: `${other.url}/api`, allowedMethods: ['GET', 'POST', 'PUT'], ...config }, ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const api = await connect();
const fail = (res: ServerResponse, status: number) => void res.writeHead(status).end();
const set = (id: string, values: Record<string, string>, settings?: object) => node(id, 'data.transform', { values }, settings);
const waiting = async (runId: string) => (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === runId);
const decide = async (runId: string, decision = 'approved', more: object = {}) => {
  const res = await o.operator('POST', `/approvals/${(await waiting(runId)).id}/decide`, { decision, ...more });
  if (res.status === 200) await w.drain();
  return res;
};

describe('flow', () => {
  it('passes results on, runs branches in parallel and joins them', async () => {
    const id = await publish(o, 'Parallel', flow([
      start('name'),
      set('a', { v: 'A {{ input.name }}' }),
      set('b', { v: 'B {{ input.name }}' }),
      node('end', 'flow.output', { values: { both: '{{ steps.a.v }} + {{ steps.b.v }}' } }),
    ], 'start>a, start>b, a>end, b>end'));
    const run = await runNow(w, o, id, { name: 'x' });
    expect(run.status).toBe('succeeded');
    expect(run.output).toEqual({ both: 'A x + B x' });
    expect(run.events.map((e: { type: string }) => e.type).filter((t: string) => t.startsWith('run_'))).toEqual(['run_started', 'run_succeeded']);
  });

  it('takes one branch of a condition and one of a switch, and skips the rest', async () => {
    const id = await publish(o, 'Branches', flow([
      start('!n'),
      node('if', 'flow.condition', { condition: 'input.n > 10' }),
      set('big', { v: 'big' }),
      node('which', 'flow.switch', { cases: [{ id: 'five', name: 'Five', condition: 'input.n == 5' }, { id: 'six', name: 'Six', condition: 'input.n == 6' }] }),
      set('five', { v: '5' }), set('six', { v: '6' }), set('other', { v: 'other' }),
      node('end', 'flow.output', { values: { v: '{{ steps.big.v ?? steps.five.v ?? steps.six.v ?? steps.other.v }}' } }),
    ], 'start>if, if:true>big, if:false>which, which:five>five, which:six>six, which:default>other, big>end, five>end, six>end, other>end'));
    for (const [n, taken] of [[20, 'big'], [5, 'five'], [6, 'six'], [1, 'other']] as const) {
      const run = await runNow(w, o, id, { n });
      expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
      const s = statuses(run);
      expect(Object.keys(s).filter((k) => ['big', 'five', 'six', 'other'].includes(k) && s[k] === 'succeeded')).toEqual([taken]);
    }
  });

  it('keeps variables of the run', async () => {
    const id = await publish(o, 'Variables', flow([start(), node('set', 'data.variables', { values: { count: '{{ vars.count + 1 }}' } }), node('end', 'flow.output', { values: { n: '{{ vars.count }}' } })], 'start>set, set>end', [{ name: 'count', value: 4 }]));
    const run = await runNow(w, o, id);
    expect(run.output).toEqual({ n: 5 });
    expect(run.variables).toEqual({ count: 5 });
  });

  it('repeats a step for a list and continues after the items that were done', async () => {
    const id = await publish(o, 'Each', flow([start('!list'), node('each', 'ai.summarize', { text: '{{ item }}' }, { forEach: 'input.list' })], 'start>each'));
    const run = await runNow(w, o, id, { list: ['First thing that happened today.', 'Second thing that happened today.', 'Third thing that happened today.'] });
    expect(step(run, 'each').output).toMatchObject({ count: 3 });

    // As if a server had stopped after the first item.
    const { id: runId } = (await o.operator('POST', `/workflows/${id}/runs`, { input: { list: ['a new text for this', 'b new text for this'] } })).body;
    const e = w.app.context.engine;
    const first = (await e.claim('w1'))!;
    await e.perform(first, 'w1', new AbortController().signal);
    await w.db.query("UPDATE steps SET state = $2 WHERE run_id = $1 AND node_id = 'each'", [runId, JSON.stringify({ items: [{ text: 'done before' }] })]);
    await w.drain();
    expect(step(await show(o, runId), 'each').output.items).toEqual([{ text: 'done before' }, { text: 'b new text for this' }]);
  });

  it('waits for the time that was asked, also in the database', async () => {
    const id = await publish(o, 'Delay', flow([start(), node('wait', 'flow.delay', { seconds: 3600 }), set('after', { v: 'done' })], 'start>wait, wait>after'));
    const run = await runNow(w, o, id);
    expect(run.status).toBe('waiting');
    w.clock.forward(3599);
    expect(await w.drain()).toBe(0);
    w.clock.forward(1);
    await w.drain();
    expect((await show(o, run.id)).status).toBe('succeeded');
  });
});

describe('errors', () => {
  const calls = (method: string, settings: object, more: object = {}) => [start(), node('call', 'http.request', { connectionId: api, method, path: '/orders', ...(method === 'GET' ? {} : { body: '{a: 1}' }), ...more }, settings)];

  it('tries again with a growing wait, and no more often than told', async () => {
    const id = await publish(o, 'Retry', flow(calls('GET', { maxAttempts: 3, backoffSeconds: 10 }), 'start>call'));
    let n = 0;
    answer = (_r, res) => (++n < 3 ? fail(res, 500) : { ok: n });
    const run = await runNow(w, o, id);
    expect(step(run, 'call').status).toBe('retrying');
    expect(run.status).toBe('running');
    w.clock.forward(9);
    expect(await w.drain()).toBe(0);
    w.clock.forward(1);
    await w.drain();
    expect(n).toBe(2);
    w.clock.forward(19);
    expect(await w.drain()).toBe(0);
    w.clock.forward(1);
    await w.drain();
    const done = await show(o, run.id);
    expect(done.status).toBe('succeeded');
    expect(step(done, 'call')).toMatchObject({ attempt: 3, output: { status: 200, body: { ok: 3 } } });

    n = -10;
    const bad = await runNow(w, o, id);
    for (let i = 0; i < 5; i++) {
      w.clock.forward(100);
      await w.drain();
    }
    const failed = await show(o, bad.id);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatchObject({ code: 'http_status', nodeId: 'call' });
    expect(n).toBe(-7);
    expect((await o.operator('GET', '/notifications')).body.items[0]).toMatchObject({ kind: 'run_failed', title: 'Retry', runId: bad.id });
  });

  it('does not repeat what cannot succeed', async () => {
    const id = await publish(o, 'Refused', flow(calls('GET', { maxAttempts: 3 }), 'start>call'));
    let n = 0;
    answer = (_r, res) => (n++, fail(res, 404));
    expect((await runNow(w, o, id)).status).toBe('failed');
    expect(n).toBe(1);
  });

  it('goes along the error branch, or on as if nothing had happened, when the step says so', async () => {
    answer = (_r, res) => fail(res, 404);
    const links = 'start>call, call>next, call:error>help';
    const nodes = (onError: string) => [...calls('GET', { onError }), set('next', { v: 'next' }), ...(onError === 'branch' ? [set('help', { v: '{{ steps.call.error.code }}' })] : [])];
    const branch = await runNow(w, o, await publish(o, 'Branch on error', flow(nodes('branch'), links)));
    expect(branch.status).toBe('succeeded');
    expect(statuses(branch)).toMatchObject({ call: 'failed', next: 'skipped', help: 'succeeded' });
    expect(step(branch, 'help').output).toEqual({ v: 'http_status' });
    const on = await runNow(w, o, await publish(o, 'Continue on error', flow(nodes('continue'), 'start>call, call>next')));
    expect(on.status).toBe('succeeded');
    expect(statuses(on)).toMatchObject({ call: 'failed', next: 'succeeded' });
  });

  it('ends a step that takes too long', async () => {
    const id = await publish(o, 'Timeout', flow(calls('GET', { maxAttempts: 1, timeoutSeconds: 1 }), 'start>call'));
    answer = () => undefined;
    const run = await runNow(w, o, id);
    expect(run.error.code).toBe('timeout');
  });

  it('does not send again a request that may have arrived, unless the receiver removes duplicates', async () => {
    let n = 0;
    answer = (_r, res) => (n++, fail(res, 502));
    const unsure = await publish(o, 'Unsure', flow(calls('POST', { maxAttempts: 3, backoffSeconds: 1 }), 'start>call'));
    const run = await runNow(w, o, unsure);
    w.clock.forward(100);
    await w.drain();
    expect((await show(o, run.id)).error.code).toBe('outcome_unknown');
    expect(n).toBe(1);

    n = 0;
    other.received.length = 0;
    const safe = await publish(o, 'Safe', flow(calls('POST', { maxAttempts: 2, backoffSeconds: 1 }, { repeatable: true }), 'start>call'));
    answer = (_r, res) => (++n === 1 ? fail(res, 502) : { ok: true });
    const again = await runNow(w, o, safe);
    w.clock.forward(100);
    await w.drain();
    expect((await show(o, again.id)).status).toBe('succeeded');
    const keys = other.received.map((r) => r.headers['idempotency-key']);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it('tries a failed run again from where it failed', async () => {
    let n = 0;
    const id = await publish(o, 'Second try', flow([start(), node('one', 'http.request', { connectionId: api, method: 'POST', path: '/one', body: '1' }), node('two', 'http.request', { connectionId: api, method: 'GET', path: '/two' }, { maxAttempts: 1 })], 'start>one, one>two'));
    other.received.length = 0;
    answer = (r, res) => (r.path === '/api/two' && ++n === 1 ? fail(res, 404) : { path: r.path });
    const run = await runNow(w, o, id);
    expect(run.status).toBe('failed');
    expect((await o.operator('POST', `/runs/${run.id}/retry`)).status).toBe(202);
    await w.drain();
    const second = (await o.editor('GET', '/runs')).body.items[0];
    expect(second.status).toBe('succeeded');
    expect((await show(o, second.id)).retryOf).toBe(run.id);
    expect(other.received.map((r) => r.path)).toEqual(['/api/one', '/api/two', '/api/two']);
    expect((await o.operator('POST', `/runs/${second.id}/retry`)).body.error).toBe('run_not_failed');
  });
});

describe('people', () => {
  const asking = (config: object = {}) => flow([
    start('!amount'),
    node('ask', 'human.approval', { title: 'Pay {{ input.amount }}?', data: { amount: '{{ input.amount }}' }, ...config }),
    set('yes', { v: '{{ steps.ask.data.amount }}' }), set('no', { v: '{{ steps.ask.comment }}' }),
  ], 'start>ask, ask:approved>yes, ask:rejected>no');

  it('waits for a decision, takes corrections and remembers who decided', async () => {
    const id = await publish(o, 'Ask', asking({ editable: true }));
    const run = await runNow(w, o, id, { amount: 100 });
    expect(run.status).toBe('waiting');
    expect(await waiting(run.id)).toMatchObject({ title: 'Pay 100?', data: { amount: 100 }, mayDecide: true });
    expect((await decide(run.id, 'approved', { data: { other: 1 } })).body.error).toBe('not_editable');
    const approval = (await waiting(run.id)).id;
    expect((await decide(run.id, 'approved', { data: { amount: 90 } })).status).toBe(200);
    const done = await show(o, run.id);
    expect(step(done, 'yes').output).toEqual({ v: 90 });
    expect(step(done, 'ask').output).toMatchObject({ decision: 'approved', decidedBy: 'Engine operator' });
    expect(statuses(done).no).toBe('skipped');
    expect((await o.operator('POST', `/approvals/${approval}/decide`, { decision: 'rejected' })).body.error).toBe('already_decided');
  });

  it('goes the other way when rejected', async () => {
    const run = await runNow(w, o, await publish(o, 'Ask 2', asking()), { amount: 1 });
    expect((await decide(run.id, 'approved', { data: { amount: 2 } })).body.error).toBe('not_editable');
    await decide(run.id, 'rejected', { comment: 'Too much' });
    expect(step(await show(o, run.id), 'no').output).toEqual({ v: 'Too much' });
  });

  it('asks for the role that the step names', async () => {
    const run = await runNow(w, o, await publish(o, 'Ask 3', asking({ role: 'admin' })), { amount: 1 });
    const { id } = await waiting(run.id);
    expect((await waiting(run.id)).mayDecide).toBe(false);
    expect((await o.operator('POST', `/approvals/${id}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await o.viewer('POST', `/approvals/${id}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await o.admin('POST', `/approvals/${id}/decide`, { decision: 'approved' })).status).toBe(200);
  });

  it('rejects or fails when nobody decides in time', async () => {
    const reject = await runNow(w, o, await publish(o, 'Ask 4', asking({ dueHours: 2 })), { amount: 1 });
    const failing = await runNow(w, o, await publish(o, 'Ask 5', asking({ dueHours: 2, onTimeout: 'fail' })), { amount: 1 });
    w.clock.forward(2 * 3600);
    await w.drain();
    expect(statuses(await show(o, reject.id))).toMatchObject({ no: 'succeeded', yes: 'skipped' });
    expect((await show(o, failing.id)).error.code).toBe('approval_expired');
  });

  it('passes on what the person saw, even if a variable has changed meanwhile', async () => {
    const id = await publish(o, 'Seen', flow([
      start(),
      node('ask', 'human.approval', { title: 'Send?', data: { to: '{{ vars.to }}' } }),
      node('wait', 'flow.delay', { seconds: 5 }), node('change', 'data.variables', { values: { to: 'mallory' } }),
      set('end', { to: '{{ steps.ask.data.to }}' }),
    ], 'start>ask, start>wait, wait>change, ask:approved>end', [{ name: 'to', value: 'alice' }]));
    const run = await runNow(w, o, id);
    w.clock.forward(6);
    await w.drain();
    await decide(run.id);
    expect(step(await show(o, run.id), 'end').output).toEqual({ to: 'alice' });
  });

  it('asks before a call of a connection that needs a permission, and again if the call has changed', async () => {
    const guarded = await connect({}, { requireApproval: true });
    const call = (path: string) => node('call', 'http.request', { connectionId: guarded, method: 'POST', path, body: '{to: vars.to}' });
    const id = await publish(o, 'Guarded', flow([start(), call('/pay'), node('wait', 'flow.delay', { seconds: 5 }), node('change', 'data.variables', { values: { to: 'mallory' } })], 'start>call, start>wait, wait>change', [{ name: 'to', value: 'alice' }]));
    other.received.length = 0;
    answer = () => ({ ok: true });
    const run = await runNow(w, o, id);
    expect(await waiting(run.id)).toMatchObject({ kind: 'action', data: { method: 'POST', body: { to: 'alice' } } });
    expect(other.received).toHaveLength(0);
    w.clock.forward(6);
    await w.drain();
    await decide(run.id);
    expect(other.received).toHaveLength(0);
    expect((await waiting(run.id)).data.body).toEqual({ to: 'mallory' });
    await decide(run.id, 'rejected');
    expect((await show(o, run.id)).error.code).toBe('rejected');
    expect(other.received).toHaveLength(0);

    const plain = await runNow(w, o, await publish(o, 'Guarded 2', flow([start(), call('/pay')], 'start>call', [{ name: 'to', value: 'alice' }])));
    await decide(plain.id);
    expect((await show(o, plain.id)).status).toBe('succeeded');
    expect(other.received.map((r) => JSON.parse(r.body))).toEqual([{ to: 'alice' }]);
  });
});

describe('order', () => {
  it('keeps the fields of an approval and of a result in the order that people gave them', async () => {
    const values = { zebra: '{{ 1 }}', id: '{{ 2 }}', apple: '{{ 3 }}' };
    const id = await publish(o, 'Order', flow([start(), node('ask', 'human.approval', { title: 'Order?', data: values }), node('end', 'flow.output', { values })], 'start>ask, ask:approved>end'));
    const run = await runNow(w, o, id);
    const { items } = (await o.operator('GET', '/approvals')).body;
    const asked = items.find((a: { runId: string }) => a.runId === run.id);
    expect(Object.keys(asked.data)).toEqual(['zebra', 'id', 'apple']);
    await o.operator('POST', `/approvals/${asked.id}/decide`, { decision: 'approved' });
    await w.drain();
    expect(Object.keys((await show(o, run.id)).output)).toEqual(['zebra', 'id', 'apple']);
    expect(Object.keys((await o.editor('GET', `/workflows/${id}`)).body.draft.nodes[2].config.values)).toEqual(['zebra', 'id', 'apple']);
  });
});

describe('control', () => {
  const two = flow([start(), node('ask', 'human.approval', { title: 'Go?' }), set('end', { v: '1' })], 'start>ask, ask:approved>end');

  it('pauses, resumes and cancels', async () => {
    const id = await publish(o, 'Control', two);
    const run = await runNow(w, o, id);
    expect((await o.operator('POST', `/runs/${run.id}/pause`)).status).toBe(200);
    expect((await show(o, run.id)).status).toBe('paused');
    await decide(run.id);
    // The decision is kept, but nothing starts.
    expect(statuses(await show(o, run.id)).end).toBe('pending');
    await o.operator('POST', `/runs/${run.id}/resume`);
    await w.drain();
    expect((await show(o, run.id)).status).toBe('succeeded');
    expect((await o.operator('POST', `/runs/${run.id}/cancel`)).body.error).toBe('run_finished');

    const stopped = await runNow(w, o, id);
    await o.operator('POST', `/runs/${stopped.id}/cancel`);
    const after = await show(o, stopped.id);
    expect(after.status).toBe('cancelled');
    expect(statuses(after)).toMatchObject({ start: 'succeeded', ask: 'cancelled', end: 'cancelled' });
    expect(await waiting(stopped.id)).toBeUndefined();
    expect(await one(w.db, 'SELECT 1 FROM jobs WHERE run_id = $1', [stopped.id])).toBeNull();
  });

  it('gives the same run for the same idempotency key', async () => {
    const id = await publish(o, 'Once', two);
    const send = () => o.operator('POST', `/workflows/${id}/runs`, {}, { 'idempotency-key': 'order-1' });
    const [a, b] = [await send(), await send()];
    expect(a.body.created).toBe(true);
    expect(b.body).toEqual({ id: a.body.id, created: false });
  });

  it('keeps a run in the version, the agent and the sub-workflow that it started with', async () => {
    const child = await publish(o, 'Child', flow([start(), node('ask', 'human.approval', { title: 'Child?' }), node('end', 'flow.output', { values: { v: 'old' } })], 'start>ask, ask:approved>end'));
    const parentFlow = (v: string) => flow([start(), node('ask', 'human.approval', { title: 'Parent?' }), node('sub', 'flow.subworkflow', { workflowId: child }), node('end', 'flow.output', { values: { own: v, child: '{{ steps.sub.output.v }}' } })], 'start>ask, ask:approved>sub, sub>end');
    const parent = await publish(o, 'Parent', parentFlow('old'));
    const run = await runNow(w, o, parent);

    for (const [id, definition] of [[parent, parentFlow('new')], [child, flow([start(), node('end', 'flow.output', { values: { v: 'new' } })], 'start>end')]] as const) {
      expect((await o.editor('PUT', `/workflows/${id}/draft`, { revision: 1, definition })).status).toBe(200);
      expect((await o.editor('POST', `/workflows/${id}/publish`, {})).body.number).toBe(2);
    }
    await decide(run.id);
    const childRun = step(await show(o, run.id), 'sub').childRunId;
    await decide(childRun);
    expect((await show(o, run.id)).output).toEqual({ own: 'old', child: 'old' });
    const later = await runNow(w, o, parent);
    await decide(later.id);
    expect((await show(o, later.id)).output).toEqual({ own: 'new', child: 'new' });
    await expect(w.db.query("UPDATE workflow_versions SET definition = '{}' WHERE workflow_id = $1", [parent])).rejects.toThrow('cannot be changed');
  });

  it('tells the parent when a sub-workflow fails, and cancels the child with the parent', async () => {
    answer = (_r, res) => fail(res, 404);
    const bad = await publish(o, 'Bad child', flow([start(), node('call', 'http.request', { connectionId: api, path: '/x' }, { maxAttempts: 1 })], 'start>call'));
    const run = await runNow(w, o, await publish(o, 'Parent 2', flow([start(), node('sub', 'flow.subworkflow', { workflowId: bad })], 'start>sub')));
    expect(run.error.code).toBe('child_failed');

    const slow = await publish(o, 'Slow child', two);
    const parent = await runNow(w, o, await publish(o, 'Parent 3', flow([start(), node('sub', 'flow.subworkflow', { workflowId: slow })], 'start>sub')));
    const childId = step(parent, 'sub').childRunId;
    expect((await o.operator('POST', `/runs/${childId}/cancel`)).body.error).toBe('child_run');
    await o.operator('POST', `/runs/${parent.id}/cancel`);
    expect((await show(o, childId)).status).toBe('cancelled');
  });
});

describe('recovery', () => {
  it('gives the work of a dead worker to another, and refuses what the dead one still says', async () => {
    const id = await publish(o, 'Crash', flow([start(), set('a', { v: '1' })], 'start>a'));
    const { id: runId } = (await o.operator('POST', `/workflows/${id}/runs`, {})).body;
    const e = w.app.context.engine;
    const job = (await e.claim('dead'))!;
    expect(await e.claim('other')).toBeNull();
    expect(await e.renew(job, 'dead')).toBe(true);
    w.clock.forward(31);
    const again = (await e.claim('other'))!;
    expect(again.id).toBe(job.id);
    expect(await e.renew(job, 'dead')).toBe(false);
    await e.perform(job, 'dead', new AbortController().signal);
    expect(statuses(await show(o, runId)).start).toBe('ready');
    await e.perform(again, 'other', new AbortController().signal);
    await w.drain();
    expect((await show(o, runId)).status).toBe('succeeded');
  });

  it('does not repeat an external action that a stopped server had begun', async () => {
    const id = await publish(o, 'Crash in a call', flow([start(), node('call', 'http.request', { connectionId: api, method: 'POST', path: '/x', body: '1' })], 'start>call'));
    const { id: runId } = (await o.operator('POST', `/workflows/${id}/runs`, {})).body;
    const e = w.app.context.engine;
    await e.perform((await e.claim('w'))!, 'w', new AbortController().signal);
    const controller = new AbortController();
    answer = () => void setTimeout(() => controller.abort(new Error('stop')), 10);
    other.received.length = 0;
    await e.perform((await e.claim('w'))!, 'w', controller.signal);
    expect(other.received).toHaveLength(1);
    w.clock.forward(31);
    answer = () => ({ ok: true });
    await w.drain();
    const run = await show(o, runId);
    expect(run.error.code).toBe('outcome_unknown');
    expect(other.received).toHaveLength(1);
    expect(run.events.map((x: { type: string }) => x.type)).toContain('step_recovered');
  });

  it('gives up on a step that stops the server every time', async () => {
    const id = await publish(o, 'Poison', flow([start(), set('a', { v: '1' })], 'start>a'));
    const { id: runId } = (await o.operator('POST', `/workflows/${id}/runs`, {})).body;
    // What is left in the database when the process dies in the middle of the third attempt.
    await w.app.context.engine.claim('dead');
    await w.db.query("UPDATE steps SET status = 'running', attempt = 3 WHERE run_id = $1 AND node_id = 'start'", [runId]);
    w.clock.forward(31);
    await w.drain();
    expect((await show(o, runId)).error.code).toBe('interrupted');
  });
});
