import { StepError } from '../errors.ts';
import type { Outbound } from '../outbound.ts';
import { callJson, joinUrl } from './http.ts';
import type { AiProvider } from './types.ts';

/** Ollama's own interface: models on your own computer or server. */
export function ollamaProvider(outbound: Outbound, baseUrl: string): AiProvider {
  return {
    async chat(r) {
      const body = await callJson(outbound, {
        url: joinUrl(baseUrl, '/api/chat'),
        method: 'POST',
        timeoutMs: r.timeoutMs,
        signal: r.signal,
        json: {
          model: r.model,
          stream: false,
          messages: r.messages.map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) } : {}),
          })),
          options: { ...(r.temperature === undefined ? {} : { temperature: r.temperature }), ...(r.maxTokens === undefined ? {} : { num_predict: r.maxTokens }) },
          ...(r.tools?.length ? { tools: r.tools.map((t) => ({ type: 'function', function: t })) } : {}),
          ...(r.schema ? { format: r.schema } : {}),
        },
      });
      const message = body.message as { content?: string; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] } | undefined;
      if (!message) throw new StepError('provider_answer', 'The AI provider gave no answer', { retryable: true });
      return {
        text: message.content ?? '',
        toolCalls: (message.tool_calls ?? []).map((c, i) => ({ id: `call_${r.messages.length}_${i + 1}`, name: String(c.function?.name ?? ''), arguments: c.function?.arguments ?? {} })),
        model: String(body.model ?? r.model),
        usage: { tokensIn: Number(body.prompt_eval_count ?? 0), tokensOut: Number(body.eval_count ?? 0) },
      };
    },
    async embed(r) {
      const body = await callJson(outbound, { url: joinUrl(baseUrl, '/api/embed'), method: 'POST', timeoutMs: r.timeoutMs, signal: r.signal, json: { model: r.model, input: r.texts } });
      const vectors = body.embeddings as number[][] | undefined;
      if (!Array.isArray(vectors) || vectors.length !== r.texts.length) throw new StepError('provider_answer', 'The AI provider gave no embeddings', { retryable: true });
      return { vectors, model: String(body.model ?? r.model), usage: { tokensIn: Number(body.prompt_eval_count ?? 0), tokensOut: 0 } };
    },
    async models(signal) {
      const body = await callJson(outbound, { url: joinUrl(baseUrl, '/api/tags'), timeoutMs: 15_000, signal });
      return ((body.models as { name?: string }[] | undefined) ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
    },
  };
}
