import { json, one } from '../db/database.ts';
import { StepError } from '../errors.ts';
import { OutboundError } from '../outbound.ts';
import type { StepContext } from './types.ts';

export interface Outcome {
  /** certain: the receiver did not do it. unknown: it may have. */
  effect: 'done' | 'certain_failure' | 'unknown';
  result?: unknown;
  error?: StepError;
}

/**
 * Does something outside the application at most once, as far as that can be known. The intention is stored before the
 * request is sent. If the server stops in between, the next attempt sees the intention without a result: it then sends
 * again only when the receiver removes duplicates by the key, and otherwise stops and lets a person decide. A receiver that
 * recognises the content instead of the key ("same") gets it again only when the target, which names the content, is as before.
 */
export async function performOnce(
  c: StepContext,
  options: { target: string; repeatable: boolean | 'same'; suffix?: string },
  send: (key: string) => Promise<Outcome>,
): Promise<unknown> {
  const key = options.suffix ? `${c.key}:${options.suffix}` : c.key;
  const target = options.target.slice(0, 500);
  const values = [key, c.run.org_id, c.run.id, c.step.id, target, c.now()];
  const { rowCount } = await c.db.query(
    `INSERT INTO external_actions (key, org_id, run_id, step_id, target, status, started_at) VALUES ($1, $2, $3, $4, $5, 'started', $6)
     ON CONFLICT (key) DO NOTHING`,
    values,
  );
  if (rowCount === 0) {
    const earlier = (await one<{ status: string; result: unknown; target: string }>(c.db, 'SELECT status, result, target FROM external_actions WHERE key = $1', [key]))!;
    if (earlier.status === 'completed') return earlier.result;
    const repeatable = options.repeatable === 'same' ? earlier.target === target : options.repeatable;
    if ((earlier.status === 'started' || earlier.status === 'unknown') && !repeatable) {
      throw new StepError('outcome_unknown', 'An earlier attempt may already have reached the receiver, so it is not sent again. Check there, and then run the workflow again if needed.');
    }
    await c.db.query("UPDATE external_actions SET status = 'started', started_at = $2, target = $3 WHERE key = $1", [key, c.now(), target]);
  }
  let outcome: Outcome;
  try {
    outcome = await send(key);
  } catch (err) {
    outcome = failed(err);
  }
  const status = outcome.effect === 'done' ? 'completed' : outcome.effect === 'unknown' ? 'unknown' : 'failed';
  await c.db.query('UPDATE external_actions SET status = $2, result = $3, finished_at = $4 WHERE key = $1', [key, status, json(outcome.result), c.now()]);
  if (outcome.effect === 'done') return outcome.result;
  const error = outcome.error ?? new StepError('external', 'The action failed');
  if (outcome.effect === 'unknown' && !options.repeatable) {
    throw new StepError('outcome_unknown', `${error.message}. The request may have reached the receiver, so it is not sent again.`, { details: error.details });
  }
  throw error;
}

function failed(err: unknown): Outcome {
  if (err instanceof OutboundError) {
    const error = new StepError(err.code, err.message, { retryable: err.code === 'timeout' || err.code === 'network', details: err.details });
    return { effect: err.maybeSent ? 'unknown' : 'certain_failure', error };
  }
  if (err instanceof StepError) return { effect: 'certain_failure', error: err };
  return { effect: 'unknown', error: new StepError('external', 'The action failed') };
}
