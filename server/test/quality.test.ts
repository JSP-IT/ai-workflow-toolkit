import type { ServerResponse } from 'node:http';
import { beforeEach, describe, expect, it } from 'vitest';
import { ServerStopping } from '../src/errors.ts';
import { flow, node, outside, publish, rawNames, runNow, show, start, statuses, step, world, type Org, type Received, type World } from './helpers.ts';

// A small copy of RAG Quality Studio: the part of its documented API that the step uses.
interface Verdict { status: string; reason: string | null; reasons: object[] }
interface Run { verdict?: Verdict; id: string; datasetId: string; endpointId: string | null; label: string; status: string; summary: object | null; error: string | null; createdAt: string; key?: string }
let runs: Run[] = [];
let cancelled: string[] = [];
let polls = 0;
/** The studio does not answer to the next look at a run. */
let away = false;
/** What happens to a run when it is looked at. By default it is ready at once. */
let progress: (run: Run) => void;
let instead: ((r: Received, res: ServerResponse) => unknown) | null = null;
let info: object = {};
let questions: object[] = [];
let counts: Record<string, number> = {};
/** The approved baselines. Null: a studio from before them. */
let baselines: object[] | null = [];
const summary = (errors = 0) => ({ questionCount: 12, completed: 12 - errors, errors, retrieval: { mrr: 0.8, meanRecall: { 5: 0.75 } }, latency: { p95Ms: 120 } });
const complete = (run: Run, errors = 0) => Object.assign(run, { status: 'completed', summary: summary(errors) });
const add = (more: Partial<Run> = {}): Run => {
  const run: Run = { id: `run-${runs.length + 1}`, datasetId: 'dataset-1', endpointId: 'endpoint-1', label: 'Earlier', status: 'completed', summary: summary(), error: null, createdAt: `2026-12-${10 + runs.length}T06:00:00.000Z`, ...more };
  runs.push(run);
  return run;
};
const refuse = (res: ServerResponse, status: number, error: string, message: string) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error, message }));

const studio = await outside((r, res) => {
  const url = new URL(r.path, 'http://x');
  const [, , , what, id, action] = url.pathname.split('/');
  if (what === 'info') return info;
  if (r.headers.authorization !== 'Bearer rqs_good') return refuse(res, 401, 'unauthorized', 'Sign in first, or send a token that is valid.');
  // The stand-in takes the next request that starts a run.
  if (instead && r.method === 'POST' && !id) {
    const own = instead;
    instead = null;
    return own(r, res);
  }
  if (what === 'comparisons') return { counts, questions };
  if (what === 'baselines') {
    expect(url.searchParams.get('datasetId') && url.searchParams.get('endpointId')).toBeTruthy();
    return baselines ? { items: baselines, nextCursor: null } : refuse(res, 404, 'not_found', 'Not found.');
  }
  if (r.method === 'POST' && !id) {
    const key = String(r.headers['idempotency-key']);
    const body = JSON.parse(r.body) as Pick<Run, 'datasetId' | 'endpointId' | 'label'>;
    if (body.datasetId !== 'dataset-1') return void res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'validation', message: 'Some fields are missing or invalid.', issues: [{ path: 'datasetId', message: 'Unknown dataset' }] }));
    return runs.find((x) => x.key === key) ?? add({ ...body, key, status: 'queued', summary: null });
  }
  if (!id) {
    // Newest first, one on a page, as the cursor has to be followed.
    const list = runs.filter((x) => x.datasetId === url.searchParams.get('datasetId')).reverse();
    const at = Number(url.searchParams.get('cursor') ?? 0);
    return { items: list.slice(at, at + 1), nextCursor: at + 1 < list.length ? String(at + 1) : null };
  }
  const run = runs.find((x) => x.id === id);
  if (!run) return refuse(res, 404, 'not_found', 'Not found.');
  if (action === 'cancel') {
    cancelled.push(run.id);
    return Object.assign(run, { status: 'cancelled' });
  }
  polls++;
  if (away) {
    away = false;
    return refuse(res, 503, 'internal', 'Away');
  }
  if (['queued', 'running'].includes(run.status)) progress(run);
  return run;
});
const w: World = await world();
const o: Org = await w.organization('Quality');
let n = 0;
const connect = async (secret: string | null = 'rqs_good', more: object = {}) => {
  const res = await o.admin('POST', '/connections', { name: `Studio ${++n}`, kind: 'rag-quality', config: { baseUrl: `${studio.url}/` }, ...(secret ? { secret } : {}), ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const connectionId = await connect();
const workflow = (config: object = {}, settings: object = {}) =>
  publish(o, `W ${++n}`, flow([start(), node('measure', 'quality.measure', { connectionId, datasetId: 'dataset-1', endpointId: 'endpoint-1', label: 'Weekly', ...config }, settings)], 'start>measure'));
const run = async (config: object = {}, settings: object = {}) => runNow(w, o, await workflow(config, settings));
/** Starts a run and works on the measurement as one worker, which the test can stop. */
async function working(config: object = {}) {
  const { engine } = w.app.context;
  const { body } = await o.operator('POST', `/workflows/${await workflow(config)}/runs`, { input: {} });
  await engine.perform((await engine.claim('start'))!, 'start', new AbortController().signal);
  const job = (await engine.claim('one'))!;
  const controller = new AbortController();
  const done = engine.perform(job, 'one', controller.signal);
  return {
    id: body.id as string,
    stop: async (reason: Error) => {
      controller.abort(reason);
      await done;
      await engine.release(job, 'one');
    },
  };
}
const gone = new Error('The lease is gone');
const started = () => studio.received.filter((r) => r.method === 'POST' && r.path === '/api/v1/runs');

beforeEach(() => {
  [runs, cancelled, polls, instead, questions, baselines, counts] = [[], [], 0, null, [], [], { regressed: 0, improved: 0, mixed: 0, unchanged: 12, only_baseline: 0, only_candidate: 0 }];
  progress = complete;
  studio.received.length = 0;
});

describe('measuring search quality in RAG Quality Studio', () => {
  it('starts a run, waits for it, and the first one has nothing to compare with', async () => {
    let left = 2;
    progress = (x) => (left-- > 0 ? Object.assign(x, { status: 'running' }) : complete(x));
    const r = await run();
    expect(step(r, 'measure').output).toEqual({
      runId: 'run-1', url: `${studio.url}/#/runs/run-1`, questions: 12, errors: 0, metrics: summary(), verdict: 'not_judged', verdictReason: null, notMet: [], compared: false, baseline: null, comparisonUrl: null,
      regressed: null, improved: null, mixed: null, unchanged: null, notCompared: null, regressions: [],
    });
    expect(polls).toBe(3);
    expect(JSON.parse(started()[0]!.body)).toEqual({ datasetId: 'dataset-1', endpointId: 'endpoint-1', label: 'Weekly' });
    expect(started()[0]!.headers['idempotency-key']).toBe(step(r, 'measure').id);
    expect(JSON.stringify(await show(o, r.id))).not.toContain('rqs_good');
    // Only the numbers of first sources have no words.
    expect(rawNames(r)).toEqual(['measure output: metrics.retrieval.meanRecall.5']);
  });

  it('compares with the newest run of the same dataset and endpoint that was done to the end', async () => {
    add({ label: 'Old' });
    const wanted = add({ label: 'Wanted' });
    add({ endpointId: 'endpoint-2' });
    add({ endpointId: null });
    add({ status: 'failed', summary: null });
    add({ status: 'cancelled' });
    add({ status: 'running', summary: null });
    [counts, questions] = [{ regressed: 1, improved: 2, mixed: 3, unchanged: 5, only_baseline: 1, only_candidate: 1 }, [
      { ref: 'q-1', text: 'SECRET QUESTION', kind: 'answerable', status: 'regressed', reasons: ['rr_down', 'recall_down@5'], baseline: { firstRelevantRank: 1, recall: { 5: 1 } }, candidate: { firstRelevantRank: 4, recall: { 5: 0.5 } } },
      { ref: 'q-2', text: 'x', kind: 'answerable', status: 'mixed', reasons: ['rr_down', 'citations_better'], baseline: {}, candidate: {} },
    ]];
    const r = await run({ language: 'fi' });
    expect(step(r, 'measure').output).toMatchObject({
      compared: true, baseline: { runId: wanted.id, label: 'Wanted', createdAt: wanted.createdAt }, comparisonUrl: `${studio.url}/#/compare?baseline=${wanted.id}&candidate=run-8`,
      regressed: 1, improved: 2, mixed: 3, unchanged: 5, notCompared: 2,
      regressions: [{ ref: 'q-1', critical: false, reasons: ['rr_down', 'recall_down@5'], explanation: 'Ensimmäinen oikea lähde on sijalla 4 (ennen 1). Oikeista lähteistä 50 % oli 5 ensimmäisen joukossa (ennen 100 %).' }],
    });
    expect(JSON.stringify(r)).not.toContain('SECRET QUESTION');
    expect(rawNames(r)).toEqual(['measure output: metrics.retrieval.meanRecall.5']);
  });

  it('compares with a given run, or with nothing, and starts nothing when the given run cannot be used', async () => {
    const given = add();
    add();
    expect(step(await run({ compare: 'run', baselineRunId: given.id }), 'measure').output.baseline.runId).toBe(given.id);
    expect(step(await run({ compare: 'none' }), 'measure').output).toMatchObject({ compared: false, regressed: null });
    studio.received.length = 0;
    for (const [id, why] of [['run-99', /does not exist/], [add({ datasetId: 'dataset-2' }).id, /another dataset/], [add({ status: 'cancelled' }).id, /to the end/]] as const) {
      expect((await run({ compare: 'run', baselineRunId: id })).error).toMatchObject({ code: 'baseline', message: expect.stringMatching(why) });
    }
    expect(started()).toEqual([]);
  });

  it('compares with the approved baseline, and tells the verdict of the studio in words', async () => {
    const approved = { runId: 'run-7', runLabel: 'Approved', runCreatedAt: '2026-11-01T06:00:00.000Z', current: true };
    baselines = [approved];
    add({ label: 'Newer, not approved' });
    const check = { result: 'not_met', runValue: null, baselineValue: null, questionIds: [] };
    progress = (x) => Object.assign(complete(x), { verdict: { status: 'failed', reason: null, reasons: [
      { ...check, criterion: 'minimum', metric: 'recall@5', limit: 0.8, value: 0.72, runValue: 0.72 },
      { ...check, criterion: 'max_decrease', metric: 'mrr', limit: 2, value: 10.04, runValue: 0.8, baselineValue: 0.9004 },
      { ...check, criterion: 'max_increase', metric: 'errorRate', limit: 0, value: 8.333, runValue: 0.08333, baselineValue: 0 },
      { ...check, criterion: 'maximum', metric: 'errorRate', limit: 0.05, value: 0.0502, runValue: 0.0502 },
      { ...check, criterion: 'max_regressed', metric: null, limit: 0, value: 1, questionIds: ['id-1'] },
      { ...check, criterion: 'critical_questions', metric: null, limit: 0, value: 1, questionIds: ['id-1'] },
      { ...check, criterion: 'maximum', metric: 'hit@3', limit: 1, value: null, result: 'not_checked' },
    ] } });
    questions = [{ questionId: 'id-1', critical: true, ref: 'q-1', text: 'SECRET QUESTION', kind: 'answerable', status: 'regressed', reasons: ['error_new'], baseline: {}, candidate: {} }];
    const r = await run({ compare: 'approved' });
    const { output } = step(r, 'measure');
    expect(output).toMatchObject({ verdict: 'failed', verdictReason: null, compared: true, baseline: { runId: 'run-7', label: 'Approved', createdAt: approved.runCreatedAt }, regressions: [{ ref: 'q-1', critical: true }] });
    expect(output.notMet.map((x: { explanation: string }) => x.explanation)).toEqual([
      'Recall@5: 0.720; at least 0.800 is needed.',
      'MRR: 10.04 percentage points lower than in the approved baseline (0.900 → 0.800); at most 2 is allowed.',
      'Share of failed requests: 8.333 percentage points higher than in the approved baseline (0.000 → 0.083); at most 0 is allowed.',
      'Share of failed requests: 0.0502; at most 0.050 is allowed.',
      'Questions that got worse than in the approved baseline: 1; at most 0 is allowed.',
      'Critical questions that failed or got worse: 1 (q-1); none is allowed.',
    ]);
    expect(output.notMet[0]).toMatchObject({ criterion: 'minimum', metric: 'recall@5', limit: 0.8, value: 0.72 });
    expect(JSON.stringify(r)).not.toContain('SECRET QUESTION');
    expect(rawNames(r)).toEqual(['measure output: metrics.retrieval.meanRecall.5']);
    expect(step(await run({ compare: 'approved', language: 'fi' }), 'measure').output.notMet[1].explanation).toBe('MRR: 10,04 prosenttiyksikköä pienempi kuin hyväksytyssä perustasossa (0,900 → 0,800); sallitaan enintään 2.');
  });

  it('compares with nothing when no run has been approved, and starts nothing in a studio without baselines', async () => {
    add();
    baselines = [{ runId: 'run-1', runLabel: 'Ended', runCreatedAt: '', current: false }];
    progress = (x) => Object.assign(complete(x), { verdict: { status: 'not_judged', reason: 'no_baseline', reasons: [] } });
    expect(step(await run({ compare: 'approved' }), 'measure').output).toMatchObject({ compared: false, baseline: null, regressed: null, verdict: 'not_judged', verdictReason: 'no_baseline', notMet: [] });
    studio.received.length = 0;
    baselines = null;
    expect((await run({ compare: 'approved' })).error).toMatchObject({ code: 'baseline', message: expect.stringContaining('no approved baselines') });
    expect(started()).toEqual([]);
  });

  it('tells how many questions failed, so that the result does not look good', async () => {
    progress = (x) => complete(x, 5);
    expect(step(await run(), 'measure').output).toMatchObject({ questions: 12, errors: 5, metrics: { errors: 5 } });
  });

  it('finds the same run and the same baseline after a restart, even when the label would now be another', async () => {
    const before = add();
    progress = () => undefined;
    const work = await working({ label: 'At {{ now() }}' });
    await expect.poll(() => polls).toBeGreaterThan(0);
    await work.stop(new ServerStopping());
    expect(cancelled).toEqual([]);
    // Someone else measures in between. That run is not taken as the baseline.
    add({ label: 'In between' });
    progress = complete;
    w.clock.forward(5);
    await w.drain();
    expect(step(await show(o, work.id), 'measure')).toMatchObject({ status: 'succeeded', attempt: 2, output: { runId: 'run-2', baseline: { runId: before.id } } });
    expect(started()).toHaveLength(1);
  });

  it('sends the same request again when the answer to the start was lost', async () => {
    const id = await workflow({ compare: 'none', label: 'At {{ now() }}' });
    instead = (r, res) => {
      add({ ...(JSON.parse(r.body) as object), key: String(r.headers['idempotency-key']), status: 'queued', summary: null });
      res.destroy();
    };
    const first = await runNow(w, o, id);
    expect(step(first, 'measure')).toMatchObject({ status: 'retrying', error: { code: 'network' } });
    w.clock.forward(60);
    await w.drain();
    expect(step(await show(o, first.id), 'measure').output).toMatchObject({ runId: 'run-1' });
    expect(runs).toHaveLength(1);
    expect(started().map((r) => r.body)).toEqual([started()[0]!.body, started()[0]!.body]);
  });

  it('starts a new run when the studio itself was restarted, but keeps the baseline', async () => {
    const before = add();
    progress = (x) => Object.assign(x, { status: 'failed', error: 'interrupted: the server stopped during the run' });
    const first = await run();
    expect(step(first, 'measure')).toMatchObject({ status: 'retrying', error: { code: 'measurement_failed' } });
    add({ label: 'In between' });
    progress = complete;
    w.clock.forward(60);
    await w.drain();
    expect(step(await show(o, first.id), 'measure')).toMatchObject({ status: 'succeeded', output: { runId: 'run-4', baseline: { runId: before.id } } });
    const keys = started().map((r) => r.headers['idempotency-key']);
    expect(new Set(keys).size).toBe(2);
    expect(keys.every((k) => /^[\x21-\x7E]{1,200}$/.test(String(k)))).toBe(true);
  });

  it('does not try again a run that failed for another reason or was cancelled there', async () => {
    progress = (x) => Object.assign(x, { status: 'failed', error: 'The credential of the endpoint cannot be read' });
    expect((await run()).error).toMatchObject({ code: 'measurement_failed', message: expect.stringContaining('credential of the endpoint') });
    progress = (x) => Object.assign(x, { status: 'cancelled' });
    expect((await run()).error.code).toBe('measurement_cancelled');
    expect(started()).toHaveLength(2);
  });

  it('cancels the run there when the time limit ends, and waits over a short absence', async () => {
    progress = () => undefined;
    expect((await run({}, { timeoutSeconds: 1 })).error).toMatchObject({ code: 'timeout' });
    expect(cancelled).toEqual(['run-1']);
    progress = (x) => {
      away = true;
      progress = complete;
      Object.assign(x, { status: 'running' });
    };
    expect(step(await run(), 'measure').output.runId).toBe('run-2');
  });

  it('cancels the run there when the workflow is cancelled, also in the middle of the start', async () => {
    progress = () => undefined;
    const waiting = await working({ compare: 'none' });
    await expect.poll(() => polls).toBeGreaterThan(0);
    await o.operator('POST', `/runs/${waiting.id}/cancel`, {});
    await waiting.stop(gone);
    expect(cancelled).toEqual(['run-1']);

    let answer: (() => void) | null = null;
    instead = (r, res) => {
      const made = add({ ...(JSON.parse(r.body) as object), status: 'queued', summary: null });
      answer = () => void res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify(made));
      return undefined;
    };
    const starting = await working({ compare: 'none' });
    await expect.poll(() => answer).not.toBeNull();
    await o.operator('POST', `/runs/${starting.id}/cancel`, {});
    const stopped = starting.stop(gone);
    answer!();
    await stopped;
    expect(cancelled).toEqual(['run-1', 'run-2']);
  });

  it('leaves the run alone when another worker has taken the step over', async () => {
    progress = () => undefined;
    const work = await working();
    await expect.poll(() => polls).toBeGreaterThan(0);
    await work.stop(gone);
    expect(cancelled).toEqual([]);
    progress = complete;
    await w.drain();
    expect((await show(o, work.id)).status).toBe('succeeded');
  });

  it('tells what is wrong with the token or the settings, and does not try again', async () => {
    expect((await run({ connectionId: await connect('rqs_old') })).error).toMatchObject({ code: 'token_refused' });
    instead = (_r, res) => refuse(res, 403, 'not_allowed', 'Your level does not allow this.');
    expect((await run({ compare: 'none' })).error.code).toBe('token_level');
    expect((await run({ datasetId: 'dataset-9' })).error).toMatchObject({ code: 'http_status', message: 'The receiver answered with status 400: Some fields are missing or invalid. datasetId: Unknown dataset' });
    instead = (_r, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Sign in</h1>');
    expect((await run()).error.code).toBe('receiver_answer');
    expect(runs).toEqual([]);
  });

  it('asks a person first when the administrator wants it, but only once for a measurement', async () => {
    const r = await run({ connectionId: await connect('rqs_good', { requireApproval: true }) });
    expect(r.status).toBe('waiting');
    expect(studio.received).toEqual([]);
    const [ask] = (await o.operator('GET', '/approvals')).body.items.filter((a: { runId: string }) => a.runId === r.id);
    progress = (x) => Object.assign(x, { status: 'failed', error: 'interrupted: the server stopped during the run' });
    await o.operator('POST', `/approvals/${ask.id}/decide`, { decision: 'approved' });
    await w.drain();
    expect(step(await show(o, r.id), 'measure').status).toBe('retrying');
    progress = complete;
    w.clock.forward(3600);
    await w.drain();
    expect(statuses(await show(o, r.id))).toMatchObject({ measure: 'succeeded' });
  });
});

describe('trying the connection', () => {
  const attempt = async (id = connectionId) => (await o.admin('POST', `/connections/${id}/test`)).body;
  const base = { app: 'rag-quality-studio', authenticated: true, permissions: ['read', 'work'] };
  it('reads the answer, because a wrong token gets 200 too', async () => {
    info = { ...base, program: { id: 't1', name: 'Workflows', role: 'operator', expiresAt: '2027-03-27T10:00:00.000Z' } };
    expect(await attempt()).toEqual({ ok: true, expiresAt: '2027-03-27T10:00:00.000Z' });
    info = { ...base, program: null };
    expect(await attempt()).toEqual({ ok: true, expiresAt: null });
    info = { ...base, authenticated: false, permissions: [], program: null };
    expect(await attempt()).toMatchObject({ ok: false, code: 'token_refused' });
    expect(await attempt(await connect(null))).toMatchObject({ ok: false, code: 'secret_missing' });
    info = { ...base, permissions: ['read'], program: { name: 'x', expiresAt: '2027-03-27T10:00:00.000Z' } };
    expect(await attempt()).toMatchObject({ ok: false, code: 'token_level' });
    info = { app: 'something-else', authenticated: true };
    expect(await attempt()).toMatchObject({ ok: false, code: 'receiver_answer' });
  });
});
