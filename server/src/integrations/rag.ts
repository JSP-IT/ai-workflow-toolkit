import { asText } from '@awt/shared';
import type { ConnectionRow } from '../services/connections.ts';
import { secretContext } from '../services/connections.ts';
import { StepError } from '../errors.ts';
import type { StepContext } from '../engine/types.ts';

/**
 * Asks a RAG system through the contract rag-evaluation/1 of rag-quality-studio (docs/integration-contract.md there). So
 * a system that the studio has measured can be used here as it is.
 */
export async function performRag(c: StepContext, connection: ConnectionRow, question: string, topK: number) {
  if (c.run.dry_run) return { context: '', passages: [], answer: null, simulated: true };
  const token = connection.secret ? c.box.open(connection.secret, secretContext('connections', connection.id)) : '';
  const res = await c.outbound.request({
    url: asText(connection.config.url),
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ contract: 'rag-evaluation/1', question: question.slice(0, 4000), questionId: c.step.id, topK: Math.min(topK, 100), language: /[äö]/i.test(question) ? 'fi' : 'en' }),
    timeoutMs: c.timeoutMs,
    maxBytes: 2 * 1024 * 1024,
    signal: c.signal,
  });
  if (res.status !== 200) throw new StepError('provider_status', `The RAG system answered with status ${res.status}`, { retryable: res.status === 429 || res.status >= 500 });
  let body: { retrieved?: unknown; answer?: unknown; abstained?: unknown; citations?: unknown };
  try {
    body = JSON.parse(res.text) as typeof body;
  } catch {
    body = {};
  }
  if (!Array.isArray(body.retrieved)) throw new StepError('provider_answer', 'The answer of the RAG system does not follow rag-evaluation/1');
  const passages = (body.retrieved as { id?: unknown; score?: unknown }[]).slice(0, 1000).map((r) => ({ id: asText(r?.id), source: asText(r?.id), text: '', score: typeof r?.score === 'number' ? r.score : null }));
  const answer = body.abstained === true ? null : asText(body.answer).slice(0, 20_000) || null;
  return { context: answer ?? '', passages, answer, abstained: body.abstained === true };
}
