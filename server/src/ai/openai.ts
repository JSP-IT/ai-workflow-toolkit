import { StepError } from '../errors.ts';
import type { Outbound } from '../outbound.ts';
import { callJson, joinUrl } from './http.ts';
import { estimateTokens, type AiProvider, type ToolCall, type Usage } from './types.ts';

export interface OpenAiOptions {
  /** With the version, for example https://api.example.com/v1 */
  baseUrl: string;
  apiKey?: string;
  /** ConfidentialPath only: the sensitivity of the requests. */
  dataClassification?: string;
}

interface Choice {
  message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] };
}

const usageOf = (u: unknown, sent: string, got: string): Usage => {
  const x = u as { prompt_tokens?: number; completion_tokens?: number } | undefined;
  return typeof x?.prompt_tokens === 'number'
    ? { tokensIn: x.prompt_tokens, tokensOut: x.completion_tokens ?? 0 }
    : { tokensIn: estimateTokens(sent), tokensOut: estimateTokens(got), estimated: true };
};

const parseArguments = (s: string | undefined): unknown => {
  try {
    return JSON.parse(s || '{}');
  } catch {
    return s;
  }
};

/** Any server with the OpenAI chat and embeddings interface: cloud services, ConfidentialPath, LM Studio, vLLM, llama.cpp. */
export function openAiProvider(outbound: Outbound, o: OpenAiOptions): AiProvider {
  const headers = (key?: string): Record<string, string> => ({
    ...(o.apiKey ? { Authorization: `Bearer ${o.apiKey}` } : {}),
    ...(key ? { 'Idempotency-Key': key } : {}),
  });
  return {
    async chat(r) {
      const messages = r.messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.toolCalls?.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } })) }
          : {}),
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
      }));
      const body = await callJson(outbound, {
        url: joinUrl(o.baseUrl, '/chat/completions'),
        method: 'POST',
        headers: headers(r.idempotencyKey),
        timeoutMs: r.timeoutMs,
        signal: r.signal,
        json: {
          model: r.model,
          messages,
          ...(r.temperature === undefined ? {} : { temperature: r.temperature }),
          ...(r.maxTokens === undefined ? {} : { max_tokens: r.maxTokens }),
          ...(r.tools?.length ? { tools: r.tools.map((t) => ({ type: 'function', function: t })) } : {}),
          ...(r.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: r.schema } } } : {}),
          ...(o.dataClassification ? { data_classification: o.dataClassification } : {}),
        },
      });
      const message = (body.choices as Choice[] | undefined)?.[0]?.message;
      if (!message) throw new StepError('provider_answer', 'The AI provider gave no answer', { retryable: true });
      const text = message.content ?? '';
      const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((c, i) => ({
        id: c.id || `call_${i + 1}`,
        name: String(c.function?.name ?? ''),
        arguments: parseArguments(c.function?.arguments),
      }));
      return { text, toolCalls, model: String(body.model ?? r.model), usage: usageOf(body.usage, JSON.stringify(messages), text) };
    },
    async embed(r) {
      const body = await callJson(outbound, {
        url: joinUrl(o.baseUrl, '/embeddings'),
        method: 'POST',
        headers: headers(r.idempotencyKey),
        timeoutMs: r.timeoutMs,
        signal: r.signal,
        json: { model: r.model, input: r.texts, ...(o.dataClassification ? { data_classification: o.dataClassification } : {}) },
      });
      const data = (body.data as { index?: number; embedding?: unknown }[] | undefined) ?? [];
      const vectors = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding as number[]);
      if (vectors.length !== r.texts.length || vectors.some((v) => !Array.isArray(v))) throw new StepError('provider_answer', 'The AI provider gave no embeddings', { retryable: true });
      return { vectors, model: String(body.model ?? r.model), usage: usageOf(body.usage, r.texts.join(''), '') };
    },
    async models(signal) {
      const body = await callJson(outbound, { url: joinUrl(o.baseUrl, '/models'), headers: headers(), timeoutMs: 15_000, signal });
      return ((body.data as { id?: string }[] | undefined) ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
    },
  };
}
