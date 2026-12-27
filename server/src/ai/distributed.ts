import { ServerStopping, StepError } from '../errors.ts';
import type { Outbound } from '../outbound.ts';
import { sha256 } from '../secrets.ts';
import { callJson, joinUrl, outboundStepError } from './http.ts';
import { estimateTokens, type AiProvider, type Batch, type ChatRequest, type ChatResult, type EmbedRequest, type EmbedResult, type Message, type Usage } from './types.ts';

/**
 * Sends AI work to a Distributed AI Framework through the documented REST API of its controller (docs/integrations.md).
 * This application decides what is done and in which order; the framework decides on which machine it runs. One step is
 * one job. A step that repeats for a list is one job with an item for each, so that several machines share the list. The
 * submission carries an idempotency key, so a step that is repeated after a restart finds the job that it already sent.
 */
interface Job {
  status?: string;
  summary?: { inputTokens?: number; outputTokens?: number } | null;
  /** By stage and status. */
  counts?: Record<string, Record<string, number>>;
}
interface Item {
  itemIndex?: number | null;
  status?: string;
  result?: unknown;
  errorCode?: string;
  errorMessage?: string;
  model?: string | null;
}
interface Work {
  workload: string;
  params: Record<string, unknown>;
  input: Record<string, unknown>;
}
interface Asked {
  model: string;
  /** One for each item, and the same for a repeated attempt of the same work. */
  keys: string[];
  timeoutMs: number;
  signal: AbortSignal;
}
type Found = { result: Record<string, unknown>; model: string };
/** The framework takes 64 MB in a request. A longer list is sent as several jobs, one after another. */
const MAX_CHARACTERS = 20_000_000;
const PAGE = 100;
const FINAL = new Set(['succeeded', 'partial', 'failed', 'cancelled']);
const ENDED = ['succeeded', 'failed', 'skipped', 'cancelled'];

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const stop = () => (clearTimeout(timer), reject(signal.reason as Error));
    const timer = setTimeout(() => (signal.removeEventListener('abort', stop), resolve()), ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/** The workloads take one prompt, so a longer discussion becomes one text. */
const asPrompt = (messages: Message[]): string => {
  const rest = messages.filter((m) => m.role !== 'system');
  return rest.length === 1 ? rest[0]!.content : rest.map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}:\n${m.content}`).join('\n\n');
};

export function distributedProvider(outbound: Outbound, o: { baseUrl: string; token?: string; classification?: string }): AiProvider {
  const headers: Record<string, string> = o.token ? { Authorization: `Bearer ${o.token}` } : {};
  const url = (path: string) => joinUrl(o.baseUrl, `/api/v1${path}`);

  /** One job. The time limit is for one item: the job is cancelled when no item becomes ready within it. */
  async function run(workload: string, params: Record<string, unknown>, inputs: Record<string, unknown>[], r: Asked): Promise<{ found: (Found | StepError)[]; summary: Job['summary'] }> {
    const get = (path: string) => callJson(outbound, { url: url(path), headers, timeoutMs: 15_000, signal: r.signal });
    const body = {
      name: `AI Workflow Toolkit: ${workload}`,
      workload,
      params,
      items: inputs.map((input) => ({ input })),
      requirements: { model: r.model },
      ...(o.classification ? { classification: o.classification } : {}),
      discardInputs: true,
      timeoutSeconds: Math.max(1, Math.ceil(r.timeoutMs / 1000)),
    };
    // The framework refuses a known key with other content, so the content is a part of the key.
    const key = `awt-${sha256(JSON.stringify([r.keys, body]))}`;
    const { id } = await callJson(outbound, { url: url('/jobs'), method: 'POST', headers: { ...headers, 'Idempotency-Key': key }, timeoutMs: 15_000, signal: r.signal, json: body });
    if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) throw new StepError('provider_answer', 'The framework gave no id for the job', { retryable: true });

    const results = async (): Promise<Map<number, Item>> => {
      const all = new Map<number, Item>();
      for (let offset = 0; offset < inputs.length; offset += PAGE) {
        const page = (await get(`/jobs/${id}/results${inputs.length > 1 ? `?limit=${PAGE}&offset=${offset}` : ''}`)).items as Item[] | undefined;
        page?.forEach((item, i) => all.set(item.itemIndex ?? offset + i, item));
      }
      return all;
    };
    const cancel = () => outbound.request({ url: url(`/jobs/${id}/cancel`), method: 'POST', headers, timeoutMs: 3000 }).catch(() => undefined);
    const outcome = (item: Item | undefined, late: boolean): Found | StepError => {
      if (item?.status === 'succeeded') return { result: (item.result ?? {}) as Record<string, unknown>, model: item.model ?? r.model };
      const details = { job: id, ...(item?.errorCode ? { code: item.errorCode } : {}) };
      if (late && item?.status !== 'failed') return new StepError('timeout', 'The job was not finished within the time limit', { retryable: true, ended: true, details });
      // The framework has already tried again as many times as its own rules allow.
      return new StepError('provider_failed', item?.errorMessage?.slice(0, 300) || 'The job failed in the framework', { ended: true, details });
    };

    let [ready, deadline] = [-1, 0];
    try {
      for (let wait = 200; ; wait = Math.min(wait * 1.5, 3000, Math.max(r.timeoutMs / 4, 200))) {
        // A controller that is away for a moment does not end the job, so its answer is waited for until the time limit.
        const job = await get(`/jobs/${id}`).catch((err: unknown) => {
          if (r.signal.aborted || !(err instanceof StepError) || !err.retryable) throw err;
          return {};
        }) as Job;
        if (FINAL.has(job.status ?? '')) {
          const items = await results();
          return { found: inputs.map((_, i) => outcome(items.get(i), false)), summary: job.summary };
        }
        const now = Object.values(job.counts ?? {}).reduce((sum, c) => sum + ENDED.reduce((n, status) => n + (c[status] ?? 0), 0), 0);
        if (now > ready) [ready, deadline] = [now, Date.now() + r.timeoutMs];
        const left = deadline - Date.now();
        if (left <= 0) break;
        await pause(Math.min(wait, left), r.signal);
      }
    } catch (err) {
      // A cancelled run should not leave work behind. If this does not arrive, the time limits of the job end it. When this
      // server stops, the job goes on, and the step finds it after the next start.
      if (r.signal.aborted && !(r.signal.reason instanceof ServerStopping)) await cancel();
      throw err;
    }
    await cancel();
    const items = inputs.length > 1 ? await results().catch(() => new Map<number, Item>()) : new Map<number, Item>();
    const job = inputs.length > 1 ? ((await get(`/jobs/${id}`).catch(() => ({}))) as Job) : {};
    if (r.signal.aborted) throw r.signal.reason;
    return { found: inputs.map((_, i) => outcome(items.get(i), true)), summary: job.summary };
  }

  /** The items of a job share their parameters, such as the instructions, so work with other parameters is another job. */
  async function runAll(works: Work[], r: Asked): Promise<{ found: (Found | StepError)[]; summaries: Job['summary'][] }> {
    const found: (Found | StepError)[] = [];
    const summaries: Job['summary'][] = [];
    const jobs: { same: string; size: number; at: number[] }[] = [];
    works.forEach((w, i) => {
      const [same, size] = [JSON.stringify([w.workload, w.params]), JSON.stringify(w.input).length];
      const job = jobs.findLast((j) => j.same === same);
      if (job && job.size + size <= MAX_CHARACTERS) {
        job.at.push(i);
        job.size += size;
      } else jobs.push({ same, size, at: [i] });
    });
    for (const { at } of jobs) {
      const first = works[at[0]!]!;
      try {
        const done = await run(first.workload, first.params, at.map((i) => works[i]!.input), { ...r, keys: at.map((i) => r.keys[i]!) });
        at.forEach((i, n) => (found[i] = done.found[n]!));
        summaries.push(done.summary);
      } catch (err) {
        if (r.signal.aborted) throw err;
        // The results of the other jobs are kept.
        at.forEach((i) => (found[i] = outboundStepError(err)));
      }
    }
    return { found, summaries };
  }

  const chatWork = (r: ChatRequest): Work & { sent: string } => {
    if (r.tools?.length) throw new StepError('no_tools', 'The framework has no workload in which a model can use tools. Choose another connection for this agent');
    const prompt = asPrompt(r.messages);
    const system = r.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const sent = system + prompt;
    return r.schema
      ? { workload: 'structured.generate', params: { schema: r.schema, ...(system ? { system } : {}) }, input: { prompt }, sent }
      : { workload: 'inference.batch', params: { ...(system ? { system } : {}), ...(r.maxTokens ? { maxTokens: r.maxTokens } : {}), ...(r.temperature === undefined ? {} : { temperature: r.temperature }) }, input: { prompt }, sent };
  };
  const chatText = (r: ChatRequest, { result }: Found): string => (r.schema ? JSON.stringify(result.data ?? null) : typeof result.text === 'string' ? result.text : '');
  const vectorsOf = (r: EmbedRequest, { result }: Found): number[][] | StepError => {
    const vectors = result.vectors as number[][] | undefined;
    return Array.isArray(vectors) && vectors.length === r.texts.length ? vectors : new StepError('provider_answer', 'The framework gave no embeddings', { retryable: true });
  };

  async function askAll<R extends ChatRequest | EmbedRequest, T extends { model: string; usage: Usage }>(rs: R[], works: (Work & { sent: string })[], read: (r: R, found: Found) => { answer: Omit<T, 'model' | 'usage'>; got: string } | StepError): Promise<Batch<T>> {
    const { found, summaries } = await runAll(works.map(({ workload, params, input }) => ({ workload, params, input })), { model: rs[0]!.model, keys: rs.map((r) => r.idempotencyKey), timeoutMs: rs[0]!.timeoutMs, signal: rs[0]!.signal });
    const [tokensIn, tokensOut] = [summaries.reduce((n, s) => n + (s?.inputTokens ?? 0), 0), summaries.reduce((n, s) => n + (s?.outputTokens ?? 0), 0)];
    const counted = tokensIn + tokensOut > 0;
    const usage: Usage = counted ? { tokensIn, tokensOut } : { tokensIn: 0, tokensOut: 0, estimated: true };
    const answers = found.map((f, i): T | StepError => {
      if (f instanceof StepError) return f;
      const got = read(rs[i]!, f);
      if (got instanceof StepError) return got;
      if (!counted) {
        usage.tokensIn += estimateTokens(works[i]!.sent);
        usage.tokensOut += estimateTokens(got.got);
      }
      return { ...got.answer, model: f.model, usage: { tokensIn: 0, tokensOut: 0 } } as T;
    });
    return { answers, usage, model: found.find((f): f is Found => !(f instanceof StepError))?.model ?? rs[0]!.model };
  }

  const batch: Required<AiProvider>['batch'] = {
    chat: (rs) =>
      askAll<ChatRequest, ChatResult>(rs, rs.map(chatWork), (r, found) => {
        const text = chatText(r, found);
        return { answer: { text, toolCalls: [] }, got: text };
      }),
    embed: (rs) =>
      askAll<EmbedRequest, EmbedResult>(rs, rs.map((r) => ({ workload: 'embedding.generate', params: {}, input: { texts: r.texts }, sent: r.texts.join('') })), (r, found) => {
        const vectors = vectorsOf(r, found);
        return vectors instanceof StepError ? vectors : { answer: { vectors }, got: '' };
      }),
  };
  /** One question is a list of one. */
  const only = <T extends { usage: Usage }>({ answers, usage }: Batch<T>): T => {
    const [answer] = answers;
    if (answer instanceof StepError) throw answer;
    return { ...answer!, usage };
  };

  return {
    batch,
    chat: async (r) => only(await batch.chat([r])),
    embed: async (r) => only(await batch.embed([r])),
    async models(signal) {
      const body = await callJson(outbound, { url: url('/models'), headers, timeoutMs: 15_000, signal });
      return ((body.items as { name?: string }[] | undefined) ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
    },
  };
}
