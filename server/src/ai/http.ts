import { StepError } from '../errors.ts';
import { OutboundError, type Outbound, type OutboundRequest } from '../outbound.ts';

/** Turns an outbound error into the error of a step. A repeated question to a model does no harm, so most can be tried again. */
export function outboundStepError(err: unknown): StepError {
  if (err instanceof StepError) return err;
  if (err instanceof OutboundError) return new StepError(err.code, err.message, { retryable: err.code === 'timeout' || err.code === 'network', details: err.details });
  return new StepError('internal', 'Something went wrong in the step');
}

/** Sends JSON to an AI provider and reads JSON. The provider's own error text may repeat the prompt, so only its start is kept. */
export async function callJson(outbound: Outbound, r: Omit<OutboundRequest, 'body'> & { json?: unknown }): Promise<Record<string, unknown>> {
  const { json, headers, ...rest } = r;
  let res;
  try {
    res = await outbound.request({
      maxBytes: 20 * 1024 * 1024,
      ...rest,
      headers: { ...headers, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
  } catch (err) {
    throw outboundStepError(err);
  }
  if (res.status < 200 || res.status > 299) {
    const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
    throw new StepError('provider_status', `The AI provider answered with status ${res.status}`, { retryable, details: { status: res.status, answer: res.text.slice(0, 300) } });
  }
  try {
    const body = JSON.parse(res.text) as unknown;
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Handled below.
  }
  throw new StepError('provider_answer', 'The answer of the AI provider is not valid JSON', { retryable: true });
}

export const joinUrl = (base: string, path: string): string => `${base.replace(/\/+$/, '')}${path}`;
