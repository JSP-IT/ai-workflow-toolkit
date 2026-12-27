import { StepError } from '../errors.ts';
import type { Outbound } from '../outbound.ts';
import { callJson, joinUrl } from './http.ts';
import { estimateTokens, type AiProvider, type ChatResult, type EmbedResult, type ToolCall, type Usage } from './types.ts';

/**
 * Sends AI work to a cluster of workers through the contract ai-task/1 (docs/distributed-ai.md). This application decides
 * what is done and in which order; the framework behind the contract decides where it runs. The submission carries an
 * idempotency key, so a step that is repeated after a restart finds the task that it already sent.
 */
const CONTRACT = 'ai-task/1';

interface TaskAnswer {
  id?: string;
  status?: string;
  result?: { text?: string; toolCalls?: ToolCall[]; vectors?: number[][]; model?: string; usage?: Partial<Usage> };
  error?: { code?: string; message?: string; retryable?: boolean };
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const stop = () => (clearTimeout(timer), reject(signal.reason as Error));
    const timer = setTimeout(() => (signal.removeEventListener('abort', stop), resolve()), ms);
    signal.addEventListener('abort', stop, { once: true });
  });

export function distributedProvider(outbound: Outbound, baseUrl: string, token?: string): AiProvider {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const url = (path: string) => joinUrl(baseUrl, path);

  async function run(work: Record<string, unknown>, r: { idempotencyKey: string; timeoutMs: number; signal: AbortSignal }): Promise<NonNullable<TaskAnswer['result']>> {
    const deadline = Date.now() + r.timeoutMs;
    let task = (await callJson(outbound, {
      url: url('/tasks'),
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': r.idempotencyKey },
      timeoutMs: 15_000,
      signal: r.signal,
      json: { contract: CONTRACT, idempotencyKey: r.idempotencyKey, timeoutSeconds: Math.ceil(r.timeoutMs / 1000), ...work },
    })) as TaskAnswer;
    const id = task.id;
    if (!id || !/^[\w.:-]{1,200}$/.test(id)) throw new StepError('provider_answer', 'The framework gave no id for the task', { retryable: true });
    try {
      for (let wait = 200; ; wait = Math.min(wait * 1.5, 3000)) {
        if (task.status === 'succeeded') return task.result ?? {};
        if (task.status === 'failed' || task.status === 'cancelled') {
          throw new StepError('provider_failed', task.error?.message?.slice(0, 300) || 'The task failed in the framework', { retryable: task.error?.retryable === true, details: { task: id, code: task.error?.code } });
        }
        if (Date.now() + wait > deadline) throw new StepError('timeout', 'The task was not finished within the time limit', { retryable: true, details: { task: id } });
        await pause(wait, r.signal);
        task = (await callJson(outbound, { url: url(`/tasks/${encodeURIComponent(id)}`), headers, timeoutMs: 15_000, signal: r.signal })) as TaskAnswer;
      }
    } catch (err) {
      // A cancelled run should not leave work behind on the workers. If this does not arrive, the time limit ends the task.
      if (r.signal.aborted) await outbound.request({ url: url(`/tasks/${encodeURIComponent(id)}`), method: 'DELETE', headers, timeoutMs: 3000 }).catch(() => undefined);
      throw err;
    }
  }

  const usageOf = (u: Partial<Usage> | undefined, sent: string, got: string): Usage =>
    typeof u?.tokensIn === 'number' ? { tokensIn: u.tokensIn, tokensOut: u.tokensOut ?? 0 } : { tokensIn: estimateTokens(sent), tokensOut: estimateTokens(got), estimated: true };

  return {
    async chat(r): Promise<ChatResult> {
      const result = await run(
        { kind: 'chat', workload: r.task.kind, model: r.model, messages: r.messages, tools: r.tools, schema: r.schema, temperature: r.temperature, maxTokens: r.maxTokens },
        r,
      );
      const text = typeof result.text === 'string' ? result.text : '';
      return { text, toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [], model: result.model ?? r.model, usage: usageOf(result.usage, JSON.stringify(r.messages), text) };
    },
    async embed(r): Promise<EmbedResult> {
      const result = await run({ kind: 'embed', workload: 'embed', model: r.model, texts: r.texts }, r);
      if (!Array.isArray(result.vectors) || result.vectors.length !== r.texts.length) throw new StepError('provider_answer', 'The framework gave no embeddings', { retryable: true });
      return { vectors: result.vectors, model: result.model ?? r.model, usage: usageOf(result.usage, r.texts.join(''), '') };
    },
    async models(signal) {
      const body = await callJson(outbound, { url: url('/models'), headers, timeoutMs: 15_000, signal });
      return ((body.models as { id?: string }[] | undefined) ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
    },
  };
}
