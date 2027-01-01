import { asText } from '@awt/shared';
import { pause } from '../../ai/distributed.ts';
import { canonical } from '../../canonical.ts';
import { one } from '../../db/database.ts';
import { ServerStopping, StepError } from '../../errors.ts';
import { explain, explainCheck, ragQualityStudio, type Studio, type StudioQuestion, type StudioRun } from '../../integrations/rag-quality.ts';
import { secretContext, useConnection } from '../../services/connections.ts';
import { performOnce } from '../external.ts';
import type { Executor, StepContext } from '../types.ts';
import { permission } from './actions.ts';

/** The run that the new one is compared with. */
interface Baseline {
  runId: string;
  label: string;
  createdAt: string;
}
/** What the step remembers of a measurement that has been started or is about to be. */
interface Begun {
  /** The key of the request. Another key is another measurement. */
  key: string;
  body: { datasetId: string; endpointId: string; label: string };
  baseline: Baseline | null;
  /** When the time limit ends. It goes on while this server is stopped. */
  until: string;
  /** What a person has seen and allowed. */
  seen: Record<string, unknown>;
}

const FINISHED = new Set(['completed', 'cancelled', 'failed']);
const asBaseline = (r: Pick<StudioRun, 'id' | 'label' | 'createdAt'>): Baseline => ({ runId: r.id, label: asText(r.label), createdAt: asText(r.createdAt) });

async function baselineOf(c: StepContext, studio: Studio, body: Begun['body']): Promise<Baseline | null> {
  const compare = asText(c.node.config.compare ?? 'previous');
  if (compare === 'none') return null;
  if (compare === 'previous') {
    const found = await studio.previous(body.datasetId, body.endpointId, c.signal);
    return found && asBaseline(found);
  }
  if (compare === 'approved') {
    const found = await studio.approved(body.datasetId, body.endpointId, c.signal);
    return found && asBaseline(found);
  }
  const wrong = (why: string) => new StepError('baseline', `The run to compare with cannot be used: ${why}`);
  const run = await studio.run(c.text('baselineRunId').trim(), c.signal).catch((err: unknown) => {
    throw err instanceof StepError && (err.details as { status?: number } | undefined)?.status === 404 ? wrong('it does not exist') : err;
  });
  if (run.datasetId !== body.datasetId) throw wrong('it is of another dataset');
  if (run.status !== 'completed' || !run.summary) throw wrong('it was not done to the end');
  return asBaseline(run);
}

/** Waits until the run has ended. Null: the time limit came first. */
async function ended(c: StepContext, studio: Studio, runId: string, until: number): Promise<StudioRun | null> {
  for (let wait = 200; ; wait = Math.min(wait * 1.5, 5000)) {
    // A studio that is away for a moment does not end the run, so its answer is waited for until the time limit.
    const run = await studio.run(runId, c.signal).catch((err: unknown) => {
      if (c.signal.aborted || !(err instanceof StepError) || !err.retryable) throw err;
      return null;
    });
    if (run && FINISHED.has(run.status)) return run;
    const left = until - Date.now();
    if (left <= 0) return null;
    await pause(Math.min(wait, left), c.signal);
  }
}

const language = (c: StepContext) => (c.node.config.language === 'fi' ? 'fi' : 'en');

/** What the studio decided by its own acceptance criteria. This application only tells it on. */
function verdict(c: StepContext, run: StudioRun, questions: readonly StudioQuestion[]): Record<string, unknown> {
  const v = run.verdict;
  const refs = new Map(questions.map((q) => [q.questionId, asText(q.ref)]));
  return {
    verdict: v?.status ?? 'not_judged',
    verdictReason: v?.reason ?? null,
    notMet: (v?.reasons ?? []).filter((r) => r.result === 'not_met').map((r) => ({
      criterion: r.criterion,
      metric: r.metric,
      limit: r.limit,
      value: r.value,
      explanation: explainCheck(r, language(c), r.criterion === 'critical_questions' ? r.questionIds.flatMap((id) => refs.get(id) ?? []).slice(0, 20) : []),
    })),
  };
}

const NOTHING = { compared: false, baseline: null, comparisonUrl: null, regressed: null, improved: null, mixed: null, unchanged: null, notCompared: null, regressions: [] };

async function comparison(c: StepContext, studio: Studio, baseline: Baseline | null, run: StudioRun): Promise<Record<string, unknown>> {
  if (!baseline) return { ...NOTHING, ...verdict(c, run, []) };
  const { counts, questions } = await studio.compare(baseline.runId, run.id, c.signal);
  const count = (name: string) => counts[name] ?? 0;
  return {
    ...verdict(c, run, questions),
    compared: true,
    baseline,
    comparisonUrl: studio.comparisonPage(baseline.runId, run.id),
    regressed: count('regressed'),
    improved: count('improved'),
    mixed: count('mixed'),
    unchanged: count('unchanged'),
    // Questions that only one of the runs has.
    notCompared: count('only_baseline') + count('only_candidate'),
    // The texts of the questions and of the answers stay in the studio.
    regressions: questions.filter((q) => q.status === 'regressed').map((q) => ({ ref: asText(q.ref), critical: q.critical === true, reasons: q.reasons, explanation: explain(q, language(c)) })),
  };
}

const measure: Executor = async (c) => {
  const connection = await useConnection(c.db, c.run.org_id, c.node.config.connectionId, ['rag-quality']);
  const earlier = c.state.own as Partial<Begun> | undefined;
  // After a restart the same request is sent as before, also when an expression, such as now(), would now give something else.
  const begun = earlier?.key === c.askKey ? (earlier as Begun) : null;
  const body = begun?.body ?? { datasetId: c.text('datasetId').trim(), endpointId: c.text('endpointId').trim(), label: c.text('label').trim().slice(0, 200) };
  const shown = { connection: connection.name, ...body, compare: asText(c.node.config.compare ?? 'previous') };
  c.showInput(shown);
  if (c.run.dry_run) return { done: true, output: { simulated: true, runId: null, url: null, questions: 0, errors: 0, metrics: null, ...NOTHING, verdict: null, verdictReason: null, notMet: [] } };
  // The permission is asked before the measurement and not again when the step goes on with it or measures the same again.
  if (!earlier?.key || canonical(earlier.seen) !== canonical(shown)) {
    const wait = permission(c, connection.require_approval, `${c.node.name} → ${connection.name}`, shown);
    if (wait) return wait;
  }
  const token = connection.secret ? c.box.open(connection.secret, secretContext('connections', connection.id)) : undefined;
  const baseUrl = asText(connection.config.baseUrl);
  const studio = ragQualityStudio(c.outbound, { baseUrl, ...(token ? { token } : {}) });

  let state = begun;
  if (!state) {
    const kept = earlier?.key && earlier.body?.datasetId === body.datasetId && earlier.body.endpointId === body.endpointId;
    // Chosen before the new run exists, and kept, so that the run is never compared with itself or with a later one.
    const baseline = kept ? (earlier.baseline ?? null) : await baselineOf(c, studio, body);
    state = { key: c.askKey, body, baseline, until: new Date(Date.now() + c.timeoutMs).toISOString(), seen: shown };
    await c.save({ ...state });
  }

  // A cancelled workflow does not break the start off: the id is needed for cancelling the run there. A stopping server does.
  const stopping = new AbortController();
  const stop = () => c.signal.reason instanceof ServerStopping && stopping.abort(c.signal.reason);
  c.signal.addEventListener('abort', stop, { once: true });
  stop();
  const round = c.state.round ? { suffix: `round-${c.state.round}` } : {};
  const { runId } = (await performOnce(c, { target: `POST ${new URL(baseUrl).origin} run`, repeatable: true, ...round }, async (key) => ({
    effect: 'done', result: { runId: (await studio.start(state.body, key, stopping.signal)).id },
  }))) as { runId: string };

  const cancel = () => studio.cancel(runId).catch(() => undefined);
  let run: StudioRun | null;
  try {
    if (c.signal.aborted) throw c.signal.reason;
    run = await ended(c, studio, runId, Date.parse(state.until));
  } catch (err) {
    // The run there is of no use when the workflow has ended. When this server stops, or another worker has taken the
    // step over, the workflow goes on and the step finds the same run.
    if (c.signal.aborted) {
      const now = await one<{ status: string }>(c.db, 'SELECT status FROM runs WHERE id = $1', [c.run.id]);
      if (now && now.status !== 'running' && now.status !== 'waiting') await cancel();
    }
    throw err;
  }
  const details = { run: runId };
  if (!run) {
    await cancel();
    throw new StepError('timeout', 'The measurement was not ready within the time limit, so it was cancelled', { details });
  }
  if (run.status === 'cancelled') throw new StepError('measurement_cancelled', 'The measurement was cancelled in RAG Quality Studio', { details });
  if (run.status === 'failed') {
    // The studio does not continue a run that its own restart broke off, and the same key would give it again. So the next attempt has a new key.
    const interrupted = asText(run.error).startsWith('interrupted:');
    throw new StepError('measurement_failed', `The measurement failed: ${asText(run.error).slice(0, 300)}`, { retryable: interrupted, ended: true, details });
  }
  const metrics = run.summary ?? {};
  const count = (name: string) => (typeof metrics[name] === 'number' ? metrics[name] : 0);
  return {
    done: true,
    output: { runId, url: studio.runPage(runId), questions: count('questionCount'), errors: count('errors'), metrics, ...(await comparison(c, studio, state.baseline, run)) },
  };
};

export const qualityExecutors: Record<string, Executor> = { 'quality.measure': measure };
