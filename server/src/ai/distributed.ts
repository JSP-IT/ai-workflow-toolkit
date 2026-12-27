import { StepError } from '../errors.ts';
import type { Outbound } from '../outbound.ts';
import { callJson, joinUrl } from './http.ts';
import { estimateTokens, type AiProvider, type ChatRequest, type ChatResult, type EmbedResult, type Message, type Usage } from './types.ts';

/**
 * Sends AI work to a Distributed AI Framework through the documented REST API of its controller (docs/distributed-ai.md).
 * This application decides what is done and in which order; the framework decides on which machine it runs. One step is
 * one job with one item. The submission carries an idempotency key, so a step that is repeated after a restart finds the
 * job that it already sent.
 */
interface Job {
  status?: string;
  summary?: { inputTokens?: number; outputTokens?: number } | null;
}
interface Results {
  items?: { status?: string; result?: unknown; errorCode?: string; errorMessage?: string; model?: string | null }[];
}
const FINAL = new Set(['succeeded', 'partial', 'failed', 'cancelled']);

const pause = (ms: number, signal: AbortSignal) =>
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

  async function run(work: { workload: string; params: Record<string, unknown>; input: Record<string, unknown> }, r: { model: string; idempotencyKey: string; timeoutMs: number; signal: AbortSignal }) {
    const deadline = Date.now() + r.timeoutMs;
    const get = (path: string) => callJson(outbound, { url: url(path), headers, timeoutMs: 15_000, signal: r.signal });
    const { id } = await callJson(outbound, {
      url: url('/jobs'),
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': r.idempotencyKey },
      timeoutMs: 15_000,
      signal: r.signal,
      json: {
        name: `AI Workflow Toolkit: ${work.workload}`,
        workload: work.workload,
        params: work.params,
        items: [{ input: work.input }],
        requirements: { model: r.model },
        ...(o.classification ? { classification: o.classification } : {}),
        discardInputs: true,
        timeoutSeconds: Math.max(1, Math.ceil(r.timeoutMs / 1000)),
      },
    });
    if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) throw new StepError('provider_answer', 'The framework gave no id for the job', { retryable: true });
    let ended = false;
    try {
      for (let wait = 200; ; wait = Math.min(wait * 1.5, 3000)) {
        const job = (await get(`/jobs/${id}`)) as Job;
        if (FINAL.has(job.status ?? '')) {
          ended = true;
          const item = ((await get(`/jobs/${id}/results`)) as Results).items?.[0];
          if (job.status === 'succeeded' && item?.status === 'succeeded') return { result: (item.result ?? {}) as Record<string, unknown>, model: item.model ?? r.model, summary: job.summary };
          // The framework has already tried again as many times as its own rules allow.
          throw new StepError('provider_failed', item?.errorMessage?.slice(0, 300) || 'The job failed in the framework', { details: { job: id, code: item?.errorCode } });
        }
        if (Date.now() + wait > deadline) throw new StepError('timeout', 'The job was not finished within the time limit', { retryable: true, details: { job: id } });
        await pause(wait, r.signal);
      }
    } catch (err) {
      // A cancelled run should not leave work behind. If this does not arrive, the time limit of the job ends it.
      const late = err instanceof StepError && err.code === 'timeout';
      if (!ended && (r.signal.aborted || late)) await outbound.request({ url: url(`/jobs/${id}/cancel`), method: 'POST', headers, timeoutMs: 3000 }).catch(() => undefined);
      throw err;
    }
  }

  const usageOf = (s: Job['summary'], sent: string, got: string): Usage =>
    s?.inputTokens || s?.outputTokens ? { tokensIn: s.inputTokens ?? 0, tokensOut: s.outputTokens ?? 0 } : { tokensIn: estimateTokens(sent), tokensOut: estimateTokens(got), estimated: true };

  return {
    async chat(r: ChatRequest): Promise<ChatResult> {
      if (r.tools?.length) throw new StepError('no_tools', 'The framework has no workload in which a model can use tools. Choose another connection for this agent');
      const prompt = asPrompt(r.messages);
      const system = r.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const { result, model, summary } = r.schema
        ? await run({ workload: 'structured.generate', params: { schema: r.schema, ...(system ? { system } : {}) }, input: { prompt } }, r)
        : await run({ workload: 'inference.batch', params: { ...(system ? { system } : {}), ...(r.maxTokens ? { maxTokens: r.maxTokens } : {}), ...(r.temperature === undefined ? {} : { temperature: r.temperature }) }, input: { prompt } }, r);
      const text = r.schema ? JSON.stringify(result.data ?? null) : typeof result.text === 'string' ? result.text : '';
      return { text, toolCalls: [], model, usage: usageOf(summary, system + prompt, text) };
    },
    async embed(r): Promise<EmbedResult> {
      const { result, model, summary } = await run({ workload: 'embedding.generate', params: {}, input: { texts: r.texts } }, r);
      const vectors = result.vectors as number[][] | undefined;
      if (!Array.isArray(vectors) || vectors.length !== r.texts.length) throw new StepError('provider_answer', 'The framework gave no embeddings', { retryable: true });
      return { vectors, model, usage: usageOf(summary, r.texts.join(''), '') };
    },
    async models(signal) {
      const body = await callJson(outbound, { url: url('/models'), headers, timeoutMs: 15_000, signal });
      return ((body.items as { name?: string }[] | undefined) ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
    },
  };
}
