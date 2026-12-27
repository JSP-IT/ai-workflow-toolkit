import { beforeEach, describe, expect, it } from 'vitest';
import type { ServerResponse } from 'node:http';
import { ServerStopping } from '../src/errors.ts';
import { flow, node, outside, publish, rawNames, runNow, show, start, step, world, type Org, type Received, type World } from './helpers.ts';

/** A small Distributed AI Framework: its documented API, with jobs that a test controls. */
interface Item { status: string; result: unknown; errorCode: string; errorMessage: string }
interface Job { id: string; key: string; body: { workload: string; params: object; items: { input: { prompt?: string; texts?: string[] } }[]; timeoutSeconds: number }; status: string; items: Item[]; polls: number }
let jobs: Job[] = [];
let cancelled: string[] = [];
/** What happens when a job is asked for. By default every item is ready at once. */
let work: (job: Job) => void;
let away = 0;
const ok = (result: object): Item => ({ status: 'succeeded', result, errorCode: '', errorMessage: '' });
const bad = (errorMessage: string): Item => ({ status: 'failed', result: null, errorCode: 'handler', errorMessage });
const queued: Item = { status: 'queued', result: null, errorCode: '', errorMessage: '' };
const prompt = (job: Job, i: number) => job.body.items[i]!.input.prompt!;
const finish = (job: Job, each: (i: number) => Item = (i) => ok({ text: `Done: ${prompt(job, i)}` })) => {
  job.items = job.body.items.map((_, i) => each(i));
  const n = job.items.filter((i) => i.status === 'succeeded').length;
  job.status = n === job.items.length ? 'succeeded' : n > 0 ? 'partial' : 'failed';
};
const answer = (r: Received, res: ServerResponse): unknown => {
  const url = new URL(r.path, 'http://x');
  const [, , , , id, what] = url.pathname.split('/');
  if (r.method === 'POST' && !id) {
    const key = String(r.headers['idempotency-key']);
    let job = jobs.find((j) => j.key === key);
    if (!job) {
      const body = JSON.parse(r.body) as Job['body'];
      jobs.push((job = { id: `job-${jobs.length + 1}`, key, body, status: 'queued', items: body.items.map(() => queued), polls: 0 }));
    }
    return { id: job.id };
  }
  const job = jobs.find((j) => j.id === id)!;
  if (what === 'cancel') {
    cancelled.push(job.id);
    job.status = 'cancelled';
    job.items = job.items.map((i) => (i.status === 'queued' ? { ...queued, status: 'cancelled' } : i));
    return {};
  }
  if (what === 'results') {
    const [limit, offset] = [Number(url.searchParams.get('limit') ?? 200), Number(url.searchParams.get('offset') ?? 0)];
    // The order in the answer is not trusted: each result tells its place.
    return { items: job.items.map((i, itemIndex) => ({ ...i, itemIndex, model: 'small-q4' })).slice(offset, offset + limit).reverse() };
  }
  if (away > 0) {
    away--;
    return void res.writeHead(503).end('away');
  }
  job.polls++;
  if (!['succeeded', 'partial', 'failed', 'cancelled'].includes(job.status)) work(job);
  const counts: Record<string, number> = {};
  for (const i of job.items) counts[i.status] = (counts[i.status] ?? 0) + 1;
  return { status: job.status, counts: { main: counts }, summary: { inputTokens: 10 * job.items.length, outputTokens: job.items.length } };
};
const framework = await outside(answer);
const w: World = await world();
const o: Org = await w.organization('Lists');
const connectionId = (await o.admin('POST', '/connections', { name: 'Cluster', kind: 'distributed-ai', config: { baseUrl: framework.url, defaultModel: 'small', embeddingModel: 'emb', priceIn: 100_000 }, secret: 'token' })).body.id as string;
let n = 0;
const list = (type: string, config: object, settings: object = {}) =>
  publish(o, `List ${++n}`, flow([start('!list'), node('each', type, { connectionId, ...config }, { forEach: 'input.list', maxAttempts: 1, ...settings })], 'start>each'));
const prompts = (job: Job) => job.body.items.map((i) => i.input.prompt);

beforeEach(() => {
  jobs = [];
  cancelled = [];
  away = 0;
  work = finish;
});

describe('a list on a Distributed AI Framework', () => {
  it('is one job with an item for each, and the results are in the order of the list', async () => {
    const id = await list('ai.generate', { prompt: '{{ item }}' });
    const run = await runNow(w, o, id, { list: ['a', 'b', 'c'] });
    expect(step(run, 'each')).toMatchObject({ status: 'succeeded', output: { items: [{ text: 'Done: a' }, { text: 'Done: b' }, { text: 'Done: c' }], count: 3 }, tokensIn: 30, tokensOut: 3, cost: 3, provider: 'distributed-ai', model: 'small-q4' });
    expect(step(run, 'each').input.items).toHaveLength(3);
    expect(jobs).toHaveLength(1);
    expect(prompts(jobs[0]!)).toEqual(['a', 'b', 'c']);
    // The same answers for another run would be wrong, so its key is another.
    await runNow(w, o, id, { list: ['a', 'b', 'c'] });
    expect(new Set(jobs.map((j) => j.key)).size).toBe(2);
  });

  it('checks each answer, also of embeddings and of long lists', async () => {
    work = (job) => finish(job, (i) => ok({ data: { label: i % 2 ? 'B' : 'A', confidence: 1 } }));
    const run = await runNow(w, o, await list('ai.classify', { text: '{{ item }}', labels: ['A', 'B'] }), { list: Array.from({ length: 250 }, (_, i) => `text ${i}`) });
    expect(step(run, 'each').output.items.map((x: { label: string }) => x.label)).toEqual(Array.from({ length: 250 }, (_, i) => (i % 2 ? 'B' : 'A')));
    expect(jobs).toHaveLength(1);
    work = (job) => finish(job, (i) => ok({ vectors: [[i, 1]] }));
    expect(step(await runNow(w, o, await list('ai.embed', { texts: '[item]' }), { list: ['a', 'b'] }), 'each').output.items).toEqual([{ vectors: [[0, 1]], dimensions: 2 }, { vectors: [[1, 1]], dimensions: 2 }]);
  });

  it('uses the mock in a dry run, and asks other providers one item at a time', async () => {
    const id = await list('ai.generate', { prompt: '{{ item }}' });
    expect((await runNow(w, o, id, { list: ['a', 'b'] }, { dryRun: true })).status).toBe('succeeded');
    expect(jobs).toEqual([]);
    const other = await outside(() => ({ model: 'm', choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    const openai = (await o.admin('POST', '/connections', { name: 'One', kind: 'openai', config: { baseUrl: other.url, defaultModel: 'm' }, secret: 'k' })).body.id;
    expect(step(await runNow(w, o, await list('ai.generate', { prompt: '{{ item }}', connectionId: openai }), { list: ['a', 'b'] }), 'each')).toMatchObject({ output: { count: 2 }, tokensIn: 2 });
    expect(other.received).toHaveLength(2);
  });

  it('sends work with other instructions as another job', async () => {
    const run = await runNow(w, o, await list('ai.generate', { prompt: '{{ item.text }}', system: 'Answer in {{ item.language }}' }), { list: [{ text: 'a', language: 'English' }, { text: 'b', language: 'Finnish' }, { text: 'c', language: 'English' }] });
    expect(jobs.map(prompts)).toEqual([['a', 'c'], ['b']]);
    expect(step(run, 'each').output.items.map((x: { text: string }) => x.text)).toEqual(['Done: a', 'Done: b', 'Done: c']);
  });

  it('tells which items failed, keeps the others, and does only the failed ones in the next attempt', async () => {
    work = (job) => finish(job, (i) => (jobs.length === 1 && i === 1 ? ok({ text: ' ' }) : jobs.length === 1 && i === 2 ? bad('The worker broke') : ok({ text: `${jobs.length}${prompt(job, i)}` })));
    const id = await list('ai.generate', { prompt: '{{ item }}' }, { maxAttempts: 2, backoffSeconds: 1 });
    const first = await runNow(w, o, id, { list: ['a', 'b', 'c', 'd'] });
    expect(step(first, 'each')).toMatchObject({ status: 'retrying', error: { code: 'items_failed', details: { failed: [{ index: 1, code: 'provider_answer' }, { index: 2, code: 'provider_failed', message: 'The worker broke' }] } }, tokensIn: 40 });
    w.clock.forward(2);
    await w.drain();
    const run = await show(o, first.id);
    expect(prompts(jobs[1]!)).toEqual(['b', 'c']);
    expect(step(run, 'each')).toMatchObject({ status: 'succeeded', tokensIn: 60, output: { items: [{ text: '1a' }, { text: '2b' }, { text: '2c' }, { text: '1d' }], count: 4 } });
  });

  it('gives the ready items and the failures to the next steps when the workflow goes on after an error', async () => {
    work = (job) => finish(job, (i) => (i === 0 ? bad('No') : undefined) ?? ok({ text: 'yes' }));
    const id = await publish(o, `List ${++n}`, flow([start('!list'), node('each', 'ai.generate', { connectionId, prompt: '{{ item }}' }, { forEach: 'input.list', maxAttempts: 3, onError: 'branch' }), node('end', 'flow.output', { values: { ready: '{{ steps.each.items }}', failed: '{{ steps.each.failed }}' } })], 'start>each, each:error>end'));
    // An empty text is never sent.
    const run = await runNow(w, o, id, { list: ['a', 'b', ''] });
    expect(prompts(jobs[0]!)).toEqual(['a', 'b']);
    expect(jobs).toHaveLength(1);
    expect(run.output).toEqual({ ready: [null, { text: 'yes' }, null], failed: [{ index: 0, code: 'provider_failed', message: 'No' }, { index: 2, code: 'empty_text', message: 'There is no text to work on' }] });
    expect(rawNames(run).filter((x) => x.startsWith('each'))).toEqual([]);
  });

  it('fails as one step when everything has the same fault', async () => {
    work = (job) => finish(job, () => bad('No model'));
    expect((await runNow(w, o, await list('ai.generate', { prompt: '{{ item }}' }), { list: ['a', 'b'] })).error).toMatchObject({ code: 'provider_failed', message: 'No model' });
  });

  it('does only the failed items when a person tries the run again', async () => {
    work = (job) => finish(job, (i) => (i === 1 ? bad('No') : ok({ text: 'first' })));
    const failed = await runNow(w, o, await list('ai.generate', { prompt: '{{ item }}' }), { list: ['a', 'b', 'c'] });
    expect(failed.status).toBe('failed');
    work = (job) => finish(job, () => ok({ text: 'second' }));
    const again = (await o.operator('POST', `/runs/${failed.id}/retry`)).body.id as string;
    await w.drain();
    expect(prompts(jobs[1]!)).toEqual(['b']);
    expect(step(await show(o, again), 'each').output.items).toEqual([{ text: 'first' }, { text: 'second' }, { text: 'first' }]);
  });

  it('finds the same job after the server has stopped, and does not cancel it', async () => {
    work = () => undefined;
    const id = await list('ai.generate', { prompt: '{{ item }}' });
    const { id: runId } = (await o.operator('POST', `/workflows/${id}/runs`, { input: { list: ['a', 'b'] } })).body;
    const e = w.app.context.engine;
    await e.perform((await e.claim('s'))!, 's', new AbortController().signal);
    const job = (await e.claim('w1'))!;
    const stop = new AbortController();
    const working = e.perform(job, 'w1', stop.signal);
    await expect.poll(() => jobs[0]?.polls).toBeGreaterThan(0);
    stop.abort(new ServerStopping());
    await working;
    await e.release(job, 'w1');
    expect(cancelled).toEqual([]);
    work = finish;
    await w.drain();
    expect(jobs).toHaveLength(1);
    expect(step(await show(o, runId), 'each')).toMatchObject({ status: 'succeeded', output: { items: [{ text: 'Done: a' }, { text: 'Done: b' }] } });
  });

  it('cancels the whole job when the run is cancelled', async () => {
    work = () => undefined;
    const id = await list('ai.generate', { prompt: '{{ item }}' });
    const { id: runId } = (await o.operator('POST', `/workflows/${id}/runs`, { input: { list: ['a', 'b'] } })).body;
    const e = w.app.context.engine;
    await e.perform((await e.claim('s'))!, 's', new AbortController().signal);
    const stop = new AbortController();
    const working = e.perform((await e.claim('w1'))!, 'w1', stop.signal);
    await expect.poll(() => jobs[0]?.polls).toBeGreaterThan(0);
    await o.operator('POST', `/runs/${runId}/cancel`);
    stop.abort(new Error('The lease is gone'));
    await working;
    expect(cancelled).toEqual(['job-1']);
    expect((await show(o, runId)).status).toBe('cancelled');
  });

  it('has a time limit for an item and not for the list, and keeps what was ready when it cancels the job', async () => {
    // An item becomes ready every half a second, and the last one never does.
    let began = 0;
    work = (job) => {
      began ||= Date.now();
      if (jobs.length > 1) finish(job);
      else job.items = job.items.map((x, i) => (i < 3 && Date.now() - began >= (i + 1) * 500 ? ok({ text: `Slow ${i}` }) : x));
    };
    const id = await list('ai.generate', { prompt: '{{ item }}' }, { timeoutSeconds: 1, maxAttempts: 2, backoffSeconds: 1 });
    const started = Date.now();
    const first = await runNow(w, o, id, { list: ['a', 'b', 'c', 'd'] });
    expect(Date.now() - started).toBeGreaterThan(2000);
    expect(cancelled).toEqual(['job-1']);
    expect(step(first, 'each')).toMatchObject({ status: 'retrying', error: { code: 'items_failed', details: { failed: [{ index: 3, code: 'timeout' }] } } });
    w.clock.forward(2);
    await w.drain();
    expect(prompts(jobs[1]!)).toEqual(['d']);
    expect(step(await show(o, first.id), 'each').output.items.map((x: { text: string }) => x.text)).toEqual(['Slow 0', 'Slow 1', 'Slow 2', 'Done: d']);
  });
});

describe('one question to a Distributed AI Framework', () => {
  const one = (settings: object) => publish(o, `One ${++n}`, flow([start(), node('s', 'ai.generate', { connectionId, prompt: 'x' }, settings)], 'start>s'));

  it('is a new job after the time limit, and not the cancelled one again', async () => {
    work = (job) => (jobs.length > 1 ? finish(job) : undefined);
    const first = await runNow(w, o, await one({ timeoutSeconds: 1, maxAttempts: 2, backoffSeconds: 1 }));
    expect(step(first, 's')).toMatchObject({ status: 'retrying', error: { code: 'timeout' } });
    w.clock.forward(2);
    await w.drain();
    expect(jobs).toHaveLength(2);
    expect(step(await show(o, first.id), 's').status).toBe('succeeded');
  });

  it('waits for a controller that is away for a moment', async () => {
    away = 3;
    expect((await runNow(w, o, await one({ maxAttempts: 1 }))).status).toBe('succeeded');
    expect(jobs).toHaveLength(1);
  });
});
