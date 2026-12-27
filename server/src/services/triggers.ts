import { renderDeep, type Definition } from '@awt/shared';
import { CronExpressionParser } from 'cron-parser';
import { z } from 'zod';
import { many, one, type Queryable } from '../db/database.ts';
import type { Engine, NewRun } from '../engine/engine.ts';
import { transaction } from '../engine/engine.ts';
import { HttpError, StepError } from '../errors.ts';
import type { DocumentRef } from './documents.ts';
import { checkInputs } from './workflows.ts';

const input = z.record(z.string().max(60), z.unknown()).default({});
export const TRIGGER_CONFIG = {
  /** Five fields: minute, hour, day of the month, month, day of the week. */
  schedule: z.strictObject({ cron: z.string().trim().min(9).max(100), timeZone: z.string().max(60).default('UTC'), input }),
  /** signature: the scheme of webhook-delivery-kit. token: Authorization: Bearer. */
  webhook: z.strictObject({ auth: z.enum(['signature', 'token']).default('signature'), input: input.default({ payload: '{{ body }}' }) }),
  upload: z.strictObject({ extensions: z.array(z.string().regex(/^\.[a-z0-9]{1,8}$/)).max(20).default([]), input: input.default({ document: '{{ document }}' }) }),
  event: z.strictObject({ type: z.string().trim().min(1).max(100), source: z.string().trim().max(100).default(''), input: input.default({ payload: '{{ event.data }}' }) }),
};
export type TriggerKind = keyof typeof TRIGGER_CONFIG;

export interface TriggerRow {
  id: string;
  org_id: string;
  workflow_id: string;
  kind: TriggerKind;
  name: string;
  config: Record<string, unknown>;
  secret: string | null;
  enabled: boolean;
  next_run_at: Date | null;
}

/** The next time of a schedule, or null when the expression or the time zone is not valid. */
export function nextTime(cron: string, timeZone: string, after: Date): Date | null {
  if (cron.trim().split(/\s+/).length !== 5) return null;
  try {
    return CronExpressionParser.parse(cron, { currentDate: after, tz: timeZone }).next().toDate();
  } catch {
    return null;
  }
}

/** Starts the published version of the trigger's workflow. The mapping reads what came as body, event or document. */
export async function fire(engine: Engine, trigger: TriggerRow, scope: Record<string, unknown>, options: { key: string; detail?: Record<string, unknown> }, tx?: Queryable): Promise<{ runId: string; created: boolean }> {
  const work = async (db: Queryable) => {
    const version = await one<{ id: string; definition: Definition }>(
      db,
      'SELECT v.id, v.definition FROM workflows w JOIN workflow_versions v ON v.id = w.published_version_id WHERE w.org_id = $1 AND w.id = $2 AND w.archived_at IS NULL',
      [trigger.org_id, trigger.workflow_id],
    );
    if (!version) throw new HttpError(409, 'not_published', 'The workflow has no published version');
    const given = renderDeep(trigger.config.input ?? {}, scope, engine.deps.now()) as Record<string, unknown>;
    const run: NewRun = {
      orgId: trigger.org_id,
      workflowId: trigger.workflow_id,
      versionId: version.id,
      input: await checkInputs(db, trigger.org_id, version.definition, given),
      source: trigger.kind,
      sourceDetail: { triggerId: trigger.id, name: trigger.name, ...options.detail },
      idempotencyKey: `trigger:${trigger.id}:${options.key}`,
    };
    const { id, created } = await engine.startIn(db, run);
    await db.query('UPDATE triggers SET last_run_at = $2, last_error = NULL WHERE id = $1', [trigger.id, engine.deps.now()]);
    return { runId: id, created };
  };
  const result = tx ? await work(tx) : await transaction(engine.deps.db, work);
  engine.onWork();
  return result;
}

/** Why a trigger could not start its workflow: a stable code, which the user interface explains. */
const reason = (err: unknown) => (err instanceof HttpError || err instanceof StepError ? err.code : 'internal');

/** Starts what is due. After a stop, a schedule starts once and not for every time that was missed. */
export async function runSchedules(engine: Engine): Promise<number> {
  const { db, now } = engine.deps;
  let started = 0;
  for (;;) {
    const more = await transaction(db, async (tx) => {
      const t = await one<TriggerRow>(tx, "SELECT * FROM triggers WHERE enabled AND kind = 'schedule' AND next_run_at <= $1 ORDER BY next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED", [now()]);
      if (!t) return false;
      const config = t.config as { cron: string; timeZone: string };
      await tx.query('UPDATE triggers SET next_run_at = $2 WHERE id = $1', [t.id, nextTime(config.cron, config.timeZone, now())]);
      await tx.query('SAVEPOINT fire');
      try {
        await fire(engine, t, { scheduledAt: t.next_run_at!.toISOString() }, { key: t.next_run_at!.toISOString(), detail: { scheduledAt: t.next_run_at!.toISOString() } }, tx);
        started++;
      } catch (err) {
        await tx.query('ROLLBACK TO SAVEPOINT fire');
        await tx.query('UPDATE triggers SET last_error = $2 WHERE id = $1', [t.id, reason(err)]);
      }
      return true;
    });
    if (!more) return started;
  }
}

/** Starts the workflows that wait for uploads, for one new document. */
export async function fireUpload(engine: Engine, orgId: string, document: DocumentRef): Promise<string[]> {
  const { db } = engine.deps;
  const runs: string[] = [];
  for (const t of await many<TriggerRow>(db, "SELECT * FROM triggers WHERE org_id = $1 AND enabled AND kind = 'upload'", [orgId])) {
    const extensions = (t.config.extensions as string[] | undefined) ?? [];
    if (extensions.length > 0 && !extensions.some((e) => document.name.toLowerCase().endsWith(e))) continue;
    try {
      runs.push((await fire(engine, t, { document }, { key: document.id, detail: { document: document.name } })).runId);
    } catch (err) {
      await db.query('UPDATE triggers SET last_error = $2 WHERE id = $1', [t.id, reason(err)]);
    }
  }
  return runs;
}

export interface IncomingEvent {
  type: string;
  source: string;
  data: unknown;
  key: string;
}

export async function fireEvent(engine: Engine, orgId: string, event: IncomingEvent): Promise<string[]> {
  const { db, now } = engine.deps;
  const first = await one<{ id: string }>(
    db,
    'INSERT INTO events (org_id, type, source, idempotency_key, received_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id',
    [orgId, event.type, event.source, event.key, now()],
  );
  const runs: string[] = [];
  for (const t of await many<TriggerRow>(db, "SELECT * FROM triggers WHERE org_id = $1 AND enabled AND kind = 'event' AND config->>'type' = $2", [orgId, event.type])) {
    const source = t.config.source as string | undefined;
    if (source && source !== event.source) continue;
    try {
      // The key of the run includes that of the event, so an event that comes twice starts nothing twice.
      runs.push((await fire(engine, t, { event: { type: event.type, source: event.source, data: event.data } }, { key: event.key, detail: { event: event.type, source: event.source } })).runId);
    } catch (err) {
      await db.query('UPDATE triggers SET last_error = $2 WHERE id = $1', [t.id, reason(err)]);
    }
  }
  if (first) await db.query('UPDATE events SET runs = $2 WHERE id = $1', [first.id, runs]);
  return runs;
}
