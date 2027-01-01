import { asText, atLeast, can, evaluate, nodeType, render, renderDeep, type Definition, type Level, type Role } from '@awt/shared';
import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../config.ts';
import { json, many, one, type Db, type Queryable } from '../db/database.ts';
import { badRequest, conflict, HttpError, ItemsError, notFound, StepError } from '../errors.ts';
import { refusingOutbound, type Outbound } from '../outbound.ts';
import type { SecretBox } from '../secrets.ts';
import { aiAccess, type AiAccess } from '../services/connections.ts';
import { outboundStepError } from '../ai/http.ts';
import { EXECUTORS } from './executors/index.ts';
import { resolvePins } from './pins.ts';
import { planNext } from './plan.ts';
import { ASKS_ONCE, together } from './together.ts';
import type { Decision, Item, ItemDecision, Pins, RunRow, StepContext, StepResult, StepRow, StepState } from './types.ts';

export interface EngineDeps {
  db: Db;
  config: Config;
  box: SecretBox;
  outbound: Outbound;
  now: () => Date;
  log: (level: 'info' | 'error', message: string, data?: object) => void;
}

export interface NewRun {
  orgId: string;
  workflowId: string;
  versionId: string;
  input: Record<string, unknown>;
  dryRun?: boolean;
  source: 'manual' | 'api' | 'schedule' | 'webhook' | 'upload' | 'event' | 'workflow' | 'retry';
  sourceDetail?: Record<string, unknown>;
  startedBy?: string | null;
  idempotencyKey?: string;
  parent?: { run: RunRow; stepId: string };
  /** A failed run whose finished steps are not done again. */
  retryOf?: RunRow;
}

export interface Job {
  id: number;
  kind: 'step' | 'approval_timeout';
  org_id: string;
  run_id: string;
  step_id: string;
}

const ACTIVE = ['running', 'waiting'];
const MAX_DEPTH = 5;
const MAX_ITEMS = 1000;
const MAX_JSON = 10_000_000;

/** Tries again when two transactions waited for each other. */
export async function transaction<T>(db: Db, work: (tx: Queryable) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(work);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if ((code !== '40P01' && code !== '40001') || attempt >= 4) throw err;
    }
  }
}

/**
 * Runs workflows. All state is in the database, and each change is one transaction that locks the run first. The steps
 * themselves work outside the transactions, under a lease; what they did counts only if the lease is still theirs.
 */
export class Engine {
  readonly deps: EngineDeps;
  private readonly definitions = new Map<string, Definition>();
  /** Told when there is new work, so that a worker in this process need not wait for its next look. */
  onWork: () => void = () => undefined;

  constructor(deps: EngineDeps) {
    this.deps = deps;
  }

  async definition(db: Queryable, versionId: string): Promise<Definition> {
    const cached = this.definitions.get(versionId);
    if (cached) return cached;
    const row = await one<{ definition: Definition }>(db, 'SELECT definition FROM workflow_versions WHERE id = $1', [versionId]);
    if (!row) throw notFound();
    if (this.definitions.size > 200) this.definitions.clear();
    this.definitions.set(versionId, row.definition);
    return row.definition;
  }

  private event(tx: Queryable, run: { id: string; org_id: string }, type: string, stepId: string | null, data: Record<string, unknown> = {}) {
    return tx.query('INSERT INTO run_events (org_id, run_id, step_id, type, data, at) VALUES ($1, $2, $3, $4, $5, $6)', [run.org_id, run.id, stepId, type, json(data), this.deps.now()]);
  }

  private lockRun(tx: Queryable, runId: string): Promise<RunRow | null> {
    return one<RunRow>(tx, 'SELECT * FROM runs WHERE id = $1 FOR UPDATE', [runId]);
  }

  /** Creates a run and its steps. The same idempotency key gives the same run. */
  async start(r: NewRun): Promise<{ id: string; created: boolean }> {
    const result = await transaction(this.deps.db, (tx) => this.startIn(tx, r));
    this.onWork();
    return result;
  }

  async startIn(tx: Queryable, r: NewRun): Promise<{ id: string; created: boolean }> {
    const now = this.deps.now();
    const definition = await this.definition(tx, r.versionId);
    const depth = r.parent ? r.parent.run.depth + 1 : 0;
    if (depth > MAX_DEPTH) throw new StepError('too_deep', `Workflows can run each other at most ${MAX_DEPTH} levels deep`);
    const pins: Pins = r.parent?.run.pins ?? r.retryOf?.pins ?? (await resolvePins(tx, r.orgId, r.workflowId, definition));
    const variables = r.retryOf?.variables ?? Object.fromEntries(definition.variables.map((v) => [v.name, v.value]));
    const row = await one<RunRow>(
      tx,
      `INSERT INTO runs (org_id, workflow_id, version_id, status, dry_run, source, source_detail, input, variables, pins, parent_run_id, parent_step_id, depth, retry_of, idempotency_key, started_by, started_at)
       VALUES ($1, $2, $3, 'running', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       ON CONFLICT (org_id, idempotency_key) DO NOTHING RETURNING *`,
      [
        r.orgId, r.workflowId, r.versionId, r.dryRun ?? false, r.source, json(r.sourceDetail ?? {}), json(r.input), json(variables), json(pins),
        r.parent?.run.id ?? null, r.parent?.stepId ?? null, depth, r.retryOf?.id ?? null, r.idempotencyKey ?? null, r.startedBy ?? null, now,
      ],
    );
    if (!row) {
      const existing = await one<{ id: string; workflow_id: string }>(tx, 'SELECT id, workflow_id FROM runs WHERE org_id = $1 AND idempotency_key = $2', [r.orgId, r.idempotencyKey]);
      if (!existing || existing.workflow_id !== r.workflowId) throw conflict('idempotency_key', 'The idempotency key belongs to another run');
      return { id: existing.id, created: false };
    }
    for (const n of definition.nodes) {
      await tx.query("INSERT INTO steps (org_id, run_id, node_id, node_type, node_name, status) VALUES ($1, $2, $3, $4, $5, 'pending')", [r.orgId, row.id, n.id, n.type, n.name]);
    }
    if (r.retryOf) {
      // What was done is not done again: its results are copied.
      await tx.query(
        `UPDATE steps s SET status = o.status, attempt = o.attempt, outputs = o.outputs, input = o.input, output = o.output, provider = o.provider, model = o.model, started_at = o.started_at, finished_at = o.finished_at
           FROM steps o WHERE s.run_id = $1 AND o.run_id = $2 AND o.node_id = s.node_id AND o.status = 'succeeded'`,
        [row.id, r.retryOf.id],
      );
      // The ready items of a list too, when nothing else is done again that the list could come from.
      await tx.query(
        `UPDATE steps s SET state = jsonb_build_object('items', o.output->'items', 'missing', (SELECT jsonb_agg(f->'index') FROM jsonb_array_elements(o.output::jsonb->'failed') f))
           FROM steps o WHERE s.run_id = $1 AND o.run_id = $2 AND o.node_id = s.node_id AND o.status = 'failed' AND o.error->>'code' = 'items_failed'
            AND (SELECT count(*) FROM steps x WHERE x.run_id = $2 AND x.status = 'failed') = 1`,
        [row.id, r.retryOf.id],
      );
    }
    await this.event(tx, row, 'run_started', null, { source: r.source, ...(r.dryRun ? { dryRun: true } : {}), ...(r.retryOf ? { retryOf: r.retryOf.id } : {}) });
    await this.advance(tx, row);
    return { id: row.id, created: true };
  }

  /** Starts what can be started, and ends the run when nothing is left. The run is locked by the caller. */
  private async advance(tx: Queryable, run: RunRow): Promise<void> {
    if (!ACTIVE.includes(run.status)) return;
    const now = this.deps.now();
    const definition = await this.definition(tx, run.version_id);
    const steps = await many<Pick<StepRow, 'id' | 'node_id' | 'status' | 'outputs'>>(tx, 'SELECT id, node_id, status, outputs FROM steps WHERE run_id = $1', [run.id]);
    const plan = planNext(definition, steps.map((s) => ({ nodeId: s.node_id, status: s.status, outputs: s.outputs })));
    const idOf = new Map(steps.map((s) => [s.node_id, s.id]));
    if (plan.skipped.length > 0) {
      await tx.query("UPDATE steps SET status = 'skipped', finished_at = $3 WHERE run_id = $1 AND node_id = ANY($2)", [run.id, plan.skipped, now]);
      for (const n of plan.skipped) await this.event(tx, run, 'step_skipped', idOf.get(n)!);
    }
    for (const n of plan.ready) await this.enqueue(tx, run, idOf.get(n)!, now);
    if (plan.finished) return this.finish(tx, run, 'succeeded', null);
    const left = await one<{ busy: boolean }>(tx, "SELECT bool_or(status IN ('ready', 'running', 'retrying')) AS busy FROM steps WHERE run_id = $1", [run.id]);
    const status = left!.busy ? 'running' : 'waiting';
    if (status !== run.status) {
      await tx.query('UPDATE runs SET status = $2 WHERE id = $1', [run.id, status]);
      run.status = status;
    }
  }

  private async enqueue(tx: Queryable, run: RunRow, stepId: string, at: Date): Promise<void> {
    await tx.query("UPDATE steps SET status = 'ready', attempt = 0 WHERE id = $1", [stepId]);
    await tx.query(
      `INSERT INTO jobs (kind, org_id, run_id, step_id, run_at) VALUES ('step', $1, $2, $3, $4)
       ON CONFLICT (step_id, kind) DO UPDATE SET run_at = EXCLUDED.run_at, leased_by = NULL, leased_until = NULL`,
      [run.org_id, run.id, stepId, at],
    );
  }

  private async finish(tx: Queryable, run: RunRow, status: 'succeeded' | 'failed' | 'cancelled', error: RunRow['error']): Promise<void> {
    const now = this.deps.now();
    if (status !== 'succeeded') {
      await tx.query("UPDATE steps SET status = 'cancelled', finished_at = $2 WHERE run_id = $1 AND status IN ('pending', 'ready', 'running', 'retrying', 'waiting')", [run.id, now]);
      await tx.query("UPDATE approvals SET status = 'cancelled', decided_at = $2 WHERE run_id = $1 AND status = 'pending'", [run.id, now]);
      for (const child of await many<{ id: string }>(tx, 'SELECT id FROM runs WHERE parent_run_id = $1 AND status = ANY($2)', [run.id, ACTIVE])) {
        const locked = await this.lockRun(tx, child.id);
        // The parent is ending too, so there is nobody to tell.
        if (locked && ACTIVE.includes(locked.status)) await this.finish(tx, { ...locked, parent_step_id: null }, 'cancelled', null);
      }
    }
    await tx.query('DELETE FROM jobs WHERE run_id = $1', [run.id]);
    const ended = (await one<RunRow>(tx, 'UPDATE runs SET status = $2, error = $3, finished_at = $4, paused = false WHERE id = $1 RETURNING *', [run.id, status, error ? json(error) : null, now]))!;
    run.status = status;
    await this.event(tx, run, `run_${status}`, null, error ? { ...error } : {});
    if (status === 'failed' && !run.parent_run_id && !run.dry_run) {
      const name = (await one<{ name: string }>(tx, 'SELECT name FROM workflows WHERE id = $1', [run.workflow_id]))?.name ?? '';
      await tx.query(
        "INSERT INTO notifications (org_id, role, kind, title, message, run_id, step_key, created_at) VALUES ($1, 'operator', 'run_failed', $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
        [run.org_id, name, error?.code ?? '', run.id, `run:${run.id}`, now],
      );
    }
    if (run.parent_run_id && run.parent_step_id) {
      const parent = await this.lockRun(tx, run.parent_run_id);
      if (!parent || !ACTIVE.includes(parent.status)) return;
      const child: StepState['child'] = { runId: run.id, status, output: ended.output, error };
      const { rowCount } = await tx.query("UPDATE steps SET state = state || $2::jsonb WHERE id = $1 AND status = 'waiting'", [run.parent_step_id, json({ child })]);
      if (rowCount) {
        await this.enqueue(tx, parent, run.parent_step_id, now);
        await this.advance(tx, parent);
      }
    }
  }

  // The queue

  /** Takes the next job, or null. Jobs of paused runs stay in the queue. */
  claim(worker: string): Promise<Job | null> {
    const now = this.deps.now();
    return one<Job>(
      this.deps.db,
      `UPDATE jobs SET leased_by = $1, leased_until = $3 WHERE id = (
         SELECT j.id FROM jobs j JOIN runs r ON r.id = j.run_id
          WHERE j.run_at <= $2 AND (j.leased_until IS NULL OR j.leased_until < $2) AND NOT r.paused
          ORDER BY j.run_at, j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED)
       RETURNING id, kind, org_id, run_id, step_id`,
      [worker, now, new Date(now.getTime() + this.deps.config.leaseMs)],
    );
  }

  /** Keeps the lease. False when the job is no longer ours or the run has ended. */
  async renew(job: Job, worker: string): Promise<boolean> {
    const { rowCount } = await this.deps.db.query('UPDATE jobs SET leased_until = $3 WHERE id = $1 AND leased_by = $2', [job.id, worker, new Date(this.deps.now().getTime() + this.deps.config.leaseMs)]);
    return rowCount === 1;
  }

  /** Gives the job back at once when the server stops, so that the next one need not wait for the lease to run out. */
  async release(job: Job, worker: string): Promise<void> {
    await this.deps.db.query('UPDATE jobs SET leased_by = NULL, leased_until = NULL WHERE id = $1 AND leased_by = $2', [job.id, worker]);
  }

  async perform(job: Job, worker: string, signal: AbortSignal): Promise<void> {
    if (job.kind === 'approval_timeout') return this.expire(job, worker);
    const begun = await transaction(this.deps.db, (tx) => this.begin(tx, job, worker));
    if (!begun) return;
    const { run, step, definition } = begun;
    const node = definition.nodes.find((n) => n.id === step.node_id)!;
    const spent = { in: 0, out: 0, cost: null as number | null, provider: null as string | null, model: null as string | null };
    const flush = async (tx: Queryable) => {
      await tx.query('UPDATE steps SET tokens_in = tokens_in + $2, tokens_out = tokens_out + $3, cost = CASE WHEN $4::numeric IS NULL THEN cost ELSE coalesce(cost, 0) + $4 END, provider = coalesce($5, provider), model = coalesce($6, model) WHERE id = $1', [
        step.id, spent.in, spent.out, spent.cost, spent.provider, spent.model,
      ]);
      spent.in = spent.out = 0;
      spent.cost = null;
    };
    let shown: unknown;
    let result: StepResult;
    try {
      const scope = await this.scope(run, definition);
      const type = nodeType(node.type)!;
      const timeoutMs = (node.settings?.timeoutSeconds ?? type.settings?.timeoutSeconds ?? 60) * 1000;
      const { db, config, box, now } = this.deps;
      const outbound = run.dry_run ? refusingOutbound('dry_run') : this.deps.outbound;
      const round = step.state.round ? { round: step.state.round } : {};
      const rounds = step.state.round ? `~${step.state.round}` : '';
      const context = (extra: Record<string, unknown>, key: string, show: (input: unknown) => void): StepContext => {
        const full = { ...scope, ...extra };
        const value = (name: string) => {
          const v = node.config[name];
          return typeof v === 'string' ? render(v, full, now()) : renderDeep(v, full, now());
        };
        return {
          db, config, box, outbound, now, signal, run, step, node, definition, timeoutMs, key,
          askKey: `${key}${rounds}`,
          ai: aiAccess(db, outbound, box, run.dry_run),
          scope: full,
          state: step.state,
          value,
          text: (name) => asText(value(name)),
          showInput: show,
          save: async (own) => {
            // A decision belongs to the moment when it was used, so it is not kept.
            const { rowCount } = await db.query('UPDATE steps SET state = $2 WHERE id = $1 AND EXISTS (SELECT 1 FROM jobs WHERE id = $3 AND leased_by = $4)', [step.id, json({ own, ...round }), job.id, worker]);
            if (!rowCount) throw new StepError('lease_lost', 'Another worker has taken over the step');
            await flush(db);
          },
          usage: (u) => {
            spent.in += u.tokensIn;
            spent.out += u.tokensOut;
            if (u.cost !== null) spent.cost = (spent.cost ?? 0) + u.cost;
            spent.provider = u.provider;
            spent.model = u.model;
          },
          event: async (t, data) => void (await this.event(db, run, t, step.id, data)),
        };
      };
      const execute = EXECUTORS[node.type]!;
      if (node.settings?.forEach) {
        const list = evaluate(node.settings.forEach, scope, now());
        const items = Array.isArray(list) ? list : list === null ? [] : [list];
        if (items.length > MAX_ITEMS) throw new StepError('too_many', `A step can repeat for at most ${MAX_ITEMS} items`);
        const state = step.state;
        // Another number of items is another list, so what was ready belongs to something else.
        const fits = !state.missing || state.items?.length === items.length;
        const done = fits ? [...(state.items ?? [])] : [];
        const todo = fits && state.missing ? state.missing : Array.from({ length: Math.max(items.length - done.length, 0) }, (_, i) => done.length + i);
        const keep = async (missing?: number[]) => {
          const { rowCount } = await db.query('UPDATE steps SET state = $2 WHERE id = $1 AND EXISTS (SELECT 1 FROM jobs WHERE id = $3 AND leased_by = $4)', [
            step.id, json({ items: done, ...(missing?.length ? { missing } : {}), ...round }), job.id, worker,
          ]);
          if (!rowCount) throw new StepError('lease_lost', 'Another worker has taken over the step');
          await flush(db);
        };
        const inputs = new Map<number, unknown>();
        const doItem = async (i: number, ai?: AiAccess): Promise<unknown> => {
          const c = context({ item: items[i], index: i }, `${step.id}:${i}`, (x) => inputs.set(i, x));
          const r = await execute(ai ? { ...c, ai } : c);
          if (!('done' in r)) throw new StepError('repeat_waits', 'A step that waits cannot repeat for a list');
          return r.output;
        };
        const connection = todo.length > 1 && ASKS_ONCE.has(node.type) ? await aiAccess(db, outbound, box, run.dry_run).open(run.org_id, node.config.connectionId) : null;
        if (connection?.provider.batch) {
          const { outcomes, usage } = await together(connection, todo.map((i) => (ai) => doItem(i, ai)));
          if (signal.aborted) throw signal.reason;
          if (usage) {
            spent.in += usage.tokensIn;
            spent.out += usage.tokensOut;
            spent.cost = connection.cost(usage);
            [spent.provider, spent.model] = [connection.kind, usage.model];
          }
          shown = { items: todo.map((i) => inputs.get(i) ?? null) };
          const errors = new Map<number, StepError>();
          outcomes.forEach((o, n) => {
            const i = todo[n]!;
            done[i] = 'value' in o ? o.value : null;
            if ('error' in o) errors.set(i, asStepError(o.error));
          });
          await keep([...errors.keys()]);
          if (errors.size > 0) {
            const [first, ...others] = [...errors.values()];
            // The same fault in everything, such as a wrong credential, is the fault of the step.
            throw errors.size === items.length && others.every((e) => e.code === first!.code && e.message === first!.message) ? first! : new ItemsError(done, errors);
          }
        } else {
          for (const [n, i] of todo.entries()) {
            if (signal.aborted) throw signal.reason;
            done[i] = await doItem(i);
            await keep(state.missing && fits ? todo.slice(n + 1) : undefined);
          }
          shown = { items: [...inputs.values()] };
        }
        result = { done: true, output: { items: done, count: done.length } };
      } else {
        result = await execute(context({}, step.id, (x) => (shown = x)));
      }
      if ('done' in result && JSON.stringify(result.output ?? null).length > MAX_JSON) throw new StepError('too_large', 'The result of the step is too large');
    } catch (err) {
      // The server is stopping or the run was cancelled: whoever takes the job next decides.
      if (signal.aborted) return;
      const error = asStepError(err);
      if (error.code === 'lease_lost') return;
      if (error.code === 'internal') this.deps.log('error', 'A step failed unexpectedly', { stepId: step.id, type: node.type, error: err instanceof Error ? (err.stack ?? err.message) : typeof err });
      await this.settle(job, worker, async (tx, locked) => {
        await flush(tx);
        await tx.query('UPDATE steps SET input = coalesce($2, input) WHERE id = $1', [step.id, shown === undefined ? null : json(shown)]);
        await this.failed(tx, locked, step, definition, error);
      });
      return;
    }
    await this.settle(job, worker, async (tx, locked) => {
      await flush(tx);
      await tx.query('UPDATE steps SET input = coalesce($2, input) WHERE id = $1', [step.id, shown === undefined ? null : json(shown)]);
      await this.stepped(tx, locked, step, definition, result);
    });
  }

  private async begin(tx: Queryable, job: Job, worker: string): Promise<{ run: RunRow; step: StepRow; definition: Definition } | null> {
    const run = await this.lockRun(tx, job.run_id);
    const step = await one<StepRow>(tx, 'SELECT * FROM steps WHERE id = $1', [job.step_id]);
    const ours = await one(tx, 'SELECT 1 FROM jobs WHERE id = $1 AND leased_by = $2', [job.id, worker]);
    if (!run || !step || !ours || !ACTIVE.includes(run.status) || run.paused) {
      // A paused run continues later. A job of a run that has ended is of no use to anyone.
      if (ours && run && step && ACTIVE.includes(run.status)) await this.releaseIn(tx, job);
      else if (ours) await tx.query('DELETE FROM jobs WHERE id = $1', [job.id]);
      return null;
    }
    const definition = await this.definition(tx, run.version_id);
    const now = this.deps.now();
    const interrupted = step.status === 'running';
    const max = definition.nodes.find((n) => n.id === step.node_id)?.settings?.maxAttempts ?? 1;
    if (interrupted && step.attempt >= Math.max(max, 3)) {
      await tx.query('DELETE FROM jobs WHERE id = $1', [job.id]);
      await this.failed(tx, run, { ...step, attempt: 100 }, definition, new StepError('interrupted', 'The step was interrupted several times'));
      return null;
    }
    const attempt = step.attempt + 1;
    await tx.query("UPDATE steps SET status = 'running', attempt = $2, started_at = coalesce(started_at, $3), error = NULL WHERE id = $1", [step.id, attempt, now]);
    const resumed = Object.keys(step.state).length > 0;
    await this.event(tx, run, interrupted ? 'step_recovered' : attempt > 1 ? 'step_retried' : resumed ? 'step_resumed' : 'step_started', step.id, { attempt });
    if (run.status !== 'running') await tx.query("UPDATE runs SET status = 'running' WHERE id = $1", [run.id]);
    return { run: { ...run, status: 'running' }, step: { ...step, status: 'running', attempt }, definition };
  }

  private releaseIn(tx: Queryable, job: Job) {
    return tx.query('UPDATE jobs SET leased_by = NULL, leased_until = NULL WHERE id = $1', [job.id]);
  }

  /** Stores what a step did, but only while the job is still ours and the run goes on. */
  private async settle(job: Job, worker: string, work: (tx: Queryable, run: RunRow) => Promise<void>): Promise<void> {
    await transaction(this.deps.db, async (tx) => {
      const run = await this.lockRun(tx, job.run_id);
      const { rowCount } = await tx.query('DELETE FROM jobs WHERE id = $1 AND leased_by = $2', [job.id, worker]);
      if (!run || !rowCount || !ACTIVE.includes(run.status)) return;
      await work(tx, run);
    });
    this.onWork();
  }

  private async stepped(tx: Queryable, run: RunRow, step: StepRow, definition: Definition, r: StepResult): Promise<void> {
    const now = this.deps.now();
    if ('done' in r) {
      const outputs = r.outputs ?? nodeType(step.node_type)!.outputs.map((o) => o.id);
      await tx.query("UPDATE steps SET status = 'succeeded', output = $2, outputs = $3, state = '{}', finished_at = $4 WHERE id = $1", [step.id, json(r.output), outputs, now]);
      if (r.variables) {
        const known = new Set(definition.variables.map((v) => v.name));
        const changed = Object.fromEntries(Object.entries(r.variables).filter(([k]) => known.has(k)));
        run.variables = { ...run.variables, ...changed };
        await tx.query('UPDATE runs SET variables = variables || $2::jsonb WHERE id = $1', [run.id, json(changed)]);
      }
      if (r.runOutput) await tx.query("UPDATE runs SET output = CASE WHEN output IS NULL THEN $2::json ELSE (output::jsonb || $2::jsonb)::json END WHERE id = $1", [run.id, json(r.runOutput)]);
      await this.event(tx, run, 'step_succeeded', step.id, r.outputs ? { outputs: r.outputs } : {});
      return this.advance(tx, run);
    }
    if (r.wait === 'time') {
      await tx.query("UPDATE steps SET status = 'waiting', state = $2 WHERE id = $1", [step.id, json({ until: r.until.toISOString() })]);
      await tx.query("INSERT INTO jobs (kind, org_id, run_id, step_id, run_at) VALUES ('step', $1, $2, $3, $4)", [run.org_id, run.id, step.id, r.until]);
      await this.event(tx, run, 'step_waiting', step.id, { for: 'time', until: r.until.toISOString() });
    } else if (r.wait === 'run') {
      await tx.query("UPDATE steps SET status = 'waiting', state = '{}' WHERE id = $1", [step.id]);
      const versionId = run.pins.workflows[r.workflowId];
      let child: { id: string } | null = null;
      let problem: StepError | null = null;
      if (!versionId) problem = new StepError('workflow_missing', 'The other workflow was not published when the run started');
      else {
        try {
          child = await this.startIn(tx, { orgId: run.org_id, workflowId: r.workflowId, versionId, input: r.input, dryRun: run.dry_run, source: 'workflow', startedBy: run.started_by, parent: { run, stepId: step.id } });
        } catch (err) {
          if (!(err instanceof StepError)) throw err;
          problem = err;
        }
      }
      if (problem) return this.failed(tx, run, step, definition, problem);
      await this.event(tx, run, 'step_waiting', step.id, { for: 'run', runId: child!.id });
    } else {
      const a = r.approval;
      const due = a.dueHours ? new Date(now.getTime() + a.dueHours * 3_600_000) : null;
      await tx.query("UPDATE steps SET status = 'waiting', state = $2 WHERE id = $1", [step.id, json(r.own ? { own: r.own } : {})]);
      const row = await one<{ id: string }>(
        tx,
        `INSERT INTO approvals (org_id, run_id, step_id, kind, title, instructions, data, editable, role, due_at, created_at, items, item_title, item_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [
          run.org_id, run.id, step.id, a.kind, a.title.slice(0, 300), (a.instructions ?? '').slice(0, 5000), json(a.data), a.editable ?? false, a.role ?? 'operator', due, now,
          a.items ? json(a.items.list) : null, a.items?.title ?? null, a.items ? json(a.items.fields) : null,
        ],
      );
      if (due) await tx.query("INSERT INTO jobs (kind, org_id, run_id, step_id, run_at) VALUES ('approval_timeout', $1, $2, $3, $4) ON CONFLICT (step_id, kind) DO UPDATE SET run_at = EXCLUDED.run_at", [run.org_id, run.id, step.id, due]);
      await tx.query(
        "INSERT INTO notifications (org_id, role, kind, title, run_id, step_key, created_at) VALUES ($1, $2, 'approval', $3, $4, $5, $6) ON CONFLICT DO NOTHING",
        [run.org_id, a.role ?? 'operator', a.title.slice(0, 200), run.id, `approval:${row!.id}`, now],
      );
      await this.event(tx, run, 'step_waiting', step.id, { for: 'approval', approvalId: row!.id });
    }
    return this.advance(tx, run);
  }

  private async failed(tx: Queryable, run: RunRow, step: StepRow, definition: Definition, error: StepError): Promise<void> {
    const now = this.deps.now();
    const node = definition.nodes.find((n) => n.id === step.node_id)!;
    const type = nodeType(node.type)!;
    const max = node.settings?.maxAttempts ?? type.settings?.maxAttempts ?? 1;
    const shown = { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) };
    if (error.retryable && step.attempt < max) {
      const base = node.settings?.backoffSeconds ?? type.settings?.backoffSeconds ?? 5;
      const seconds = Math.min(base * 2 ** (step.attempt - 1), 3600);
      const at = new Date(now.getTime() + seconds * 1000);
      await tx.query("UPDATE steps SET status = 'retrying', error = $2, state = state || $3::jsonb WHERE id = $1", [step.id, json(shown), json(error.ended ? { round: (step.state.round ?? 0) + 1 } : {})]);
      await tx.query("INSERT INTO jobs (kind, org_id, run_id, step_id, run_at) VALUES ('step', $1, $2, $3, $4)", [run.org_id, run.id, step.id, at]);
      await this.event(tx, run, 'step_attempt_failed', step.id, { attempt: step.attempt, of: max, code: error.code, message: error.message, nextAt: at.toISOString() });
      return this.advance(tx, run);
    }
    const onError = node.settings?.onError ?? 'fail';
    const outputs = onError === 'branch' ? ['error'] : onError === 'continue' ? type.outputs.map((o) => o.id) : [];
    await tx.query("UPDATE steps SET status = 'failed', error = $2, output = $3, outputs = $4, state = '{}', finished_at = $5 WHERE id = $1", [step.id, json(shown), json({ ...(error instanceof ItemsError ? error.output : {}), error: { code: error.code, message: error.message } }), outputs, now]);
    await this.event(tx, run, 'step_failed', step.id, { attempt: Math.min(step.attempt, max), code: error.code, message: error.message, onError });
    if (onError === 'fail') return this.finish(tx, run, 'failed', { code: error.code, message: error.message, nodeId: step.node_id });
    return this.advance(tx, run);
  }

  /** What expressions can read. Unfinished and skipped steps are null. */
  private async scope(run: RunRow, definition: Definition): Promise<Record<string, unknown>> {
    const rows = await many<Pick<StepRow, 'node_id' | 'output'>>(this.deps.db, "SELECT node_id, output FROM steps WHERE run_id = $1 AND status IN ('succeeded', 'failed')", [run.id]);
    const steps: Record<string, unknown> = Object.fromEntries(definition.nodes.map((n) => [n.id, null]));
    for (const r of rows) steps[r.node_id] = r.output;
    return {
      input: run.input,
      vars: run.variables,
      steps,
      run: { id: run.id, startedAt: run.started_at.toISOString(), dryRun: run.dry_run, source: run.source },
      trigger: run.source_detail,
    };
  }

  // People

  private async resolveApproval(tx: Queryable, run: RunRow, approval: { id: string; step_id: string }, d: Decision, status: 'approved' | 'rejected' | 'expired', userId: string | null): Promise<void> {
    const now = this.deps.now();
    await tx.query('UPDATE approvals SET status = $2, comment = $3, decided_by = $4, decided_by_name = $5, decided_at = $6, item_decisions = $7 WHERE id = $1', [approval.id, status, d.comment, userId, d.decidedBy, now, d.items ? json(d.items) : null]);
    await tx.query('UPDATE steps SET state = state || $2::jsonb WHERE id = $1', [approval.step_id, json({ decision: d })]);
    await tx.query("DELETE FROM jobs WHERE step_id = $1 AND kind = 'approval_timeout'", [approval.step_id]);
    const approvedItems = d.items?.filter((i) => i.decision === 'approved').length;
    await this.event(tx, run, `approval_${status}`, approval.step_id, { approvalId: approval.id, by: d.decidedBy, ...(d.comment ? { comment: d.comment } : {}), ...(d.data || d.items?.some((i) => Object.keys(i.changes).length > 0) ? { corrected: true } : {}), ...(d.items ? { items: d.items.length, approvedItems } : {}) });
    await this.enqueue(tx, run, approval.step_id, now);
    await this.advance(tx, run);
  }

  async decide(orgId: string, approvalId: string, who: { userId: string | null; name: string; role: Role }, d: { decision: 'approved' | 'rejected'; comment: string; data?: Record<string, unknown>; items?: SentDecision[] }): Promise<void> {
    await transaction(this.deps.db, async (tx) => {
      const found = await one<{ run_id: string }>(tx, 'SELECT run_id FROM approvals WHERE org_id = $1 AND id = $2', [orgId, approvalId]);
      const run = found && (await this.lockRun(tx, found.run_id));
      const a = await one<{ id: string; step_id: string; status: string; role: Level; editable: boolean; data: Record<string, unknown>; items: Item[] | null; item_fields: { name: string; editable: boolean }[] | null }>(tx, 'SELECT * FROM approvals WHERE id = $1', [approvalId]);
      if (!run || !a) throw notFound();
      if (!can(who.role, 'approve') || !atLeast(who.role, a.role)) throw new HttpError(403, 'forbidden', 'This approval needs another role');
      if (a.status !== 'pending') throw conflict('already_decided', 'The approval has already been decided', { status: a.status });
      let data: Record<string, unknown> | undefined;
      if (d.data) {
        const unknown = Object.keys(d.data).filter((k) => !Object.hasOwn(a.data, k));
        if (!a.editable || unknown.length > 0) throw new HttpError(400, 'not_editable', 'These values cannot be corrected', { fields: unknown });
        data = { ...a.data, ...d.data };
      }
      const items = a.items ? itemDecisions(a.items, a.item_fields ?? [], d) : undefined;
      if (!a.items && d.items) throw badRequest('items_unknown', 'This approval has no items to decide one by one');
      await this.resolveApproval(tx, run, a, { decision: d.decision, comment: d.comment, decidedBy: who.name, ...(data ? { data } : {}), ...(items ? { items } : {}) }, d.decision, who.userId);
    });
    this.onWork();
  }

  private async expire(job: Job, worker: string): Promise<void> {
    await this.settle(job, worker, async (tx, run) => {
      const a = await one<{ id: string; step_id: string }>(tx, "SELECT id, step_id FROM approvals WHERE step_id = $1 AND status = 'pending'", [job.step_id]);
      if (a) await this.resolveApproval(tx, run, a, { decision: 'expired', comment: '', decidedBy: '' }, 'expired', null);
    });
  }

  /** The run and the runs that it has started, the innermost first. That is also the order in which others lock them. */
  private async lockTree(tx: Queryable, orgId: string, runId: string): Promise<RunRow[]> {
    const ids = await many<{ id: string }>(
      tx,
      `WITH RECURSIVE tree AS (SELECT id, depth FROM runs WHERE org_id = $1 AND id = $2 UNION ALL SELECT r.id, r.depth FROM runs r JOIN tree t ON r.parent_run_id = t.id)
       SELECT id FROM tree ORDER BY depth DESC, id`,
      [orgId, runId],
    );
    const rows: RunRow[] = [];
    for (const { id } of ids) rows.push((await this.lockRun(tx, id))!);
    return rows;
  }

  async control(orgId: string, runId: string, action: 'cancel' | 'pause' | 'resume', by: string): Promise<void> {
    await transaction(this.deps.db, async (tx) => {
      const tree = await this.lockTree(tx, orgId, runId);
      const run = tree.at(-1);
      if (!run) throw notFound();
      if (run.parent_run_id) throw conflict('child_run', 'Control the run that started this one');
      if (!ACTIVE.includes(run.status)) throw conflict('run_finished', 'The run has already ended');
      if (action === 'cancel') {
        await this.event(tx, run, 'cancel_requested', null, { by });
        return this.finish(tx, run, 'cancelled', null);
      }
      if (run.paused === (action === 'pause')) return;
      for (const r of tree.filter((x) => ACTIVE.includes(x.status))) {
        await tx.query('UPDATE runs SET paused = $2 WHERE id = $1', [r.id, action === 'pause']);
        await this.event(tx, r, action === 'pause' ? 'run_paused' : 'run_resumed', null, { by });
      }
    });
    this.onWork();
  }

  async retry(orgId: string, runId: string, startedBy: string | null): Promise<string> {
    const run = await one<RunRow>(this.deps.db, 'SELECT * FROM runs WHERE org_id = $1 AND id = $2', [orgId, runId]);
    if (!run) throw notFound();
    if (run.parent_run_id) throw conflict('child_run', 'Control the run that started this one');
    if (run.status !== 'failed' && run.status !== 'cancelled') throw conflict('run_not_failed', 'Only a failed or cancelled run can be tried again');
    return (await this.start({ orgId, workflowId: run.workflow_id, versionId: run.version_id, input: run.input, dryRun: run.dry_run, source: 'retry', sourceDetail: { runId }, startedBy, retryOf: run })).id;
  }
}

/** What a person sends about one item. */
export interface SentDecision {
  index: number;
  decision: 'approved' | 'rejected';
  comment?: string | undefined;
  data?: Record<string, unknown> | undefined;
}

/**
 * The decisions in the order of the items. Every item needs one, except when everything is rejected at once. Only the
 * fields that the step allows can change, and only to a value of the same kind, so a code or a severity stays as it came.
 */
function itemDecisions(items: Item[], fields: { name: string; editable: boolean }[], d: { decision: 'approved' | 'rejected'; items?: SentDecision[] }): ItemDecision[] {
  if (!d.items && d.decision === 'rejected') return items.map(() => ({ decision: 'rejected', comment: '', changes: {} }));
  const sent = new Map((d.items ?? []).map((i) => [i.index, i]));
  const open = items.flatMap((_, i) => (sent.has(i) ? [] : [i]));
  if (open.length > 0 || sent.size !== items.length || d.items?.length !== sent.size) throw badRequest('items_undecided', 'Every item needs one decision', { items: open });
  const allowed = new Set(fields.filter((f) => f.editable).map((f) => f.name));
  const decisions = items.map((item, index): ItemDecision => {
    const s = sent.get(index)!;
    const changes: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s.data ?? {})) {
      const before = Object.hasOwn(item, k) ? item[k] : null;
      if (isDeepStrictEqual(before, v)) continue;
      if (!allowed.has(k)) throw badRequest('not_editable', 'These values cannot be corrected', { item: index, fields: [k] });
      if (before !== null && v !== null && kindOf(before) !== kindOf(v)) throw badRequest('wrong_kind', 'The corrected value is of another kind', { item: index, fields: [k] });
      changes[k] = v;
    }
    // What was corrected in an item that is rejected does not go anywhere.
    return { decision: s.decision, comment: s.comment ?? '', changes: s.decision === 'approved' ? changes : {} };
  });
  const any = decisions.some((x) => x.decision === 'approved');
  if (items.length > 0 && any !== (d.decision === 'approved')) throw badRequest('items_mismatch', 'The approval is approved when at least one item is, and otherwise rejected');
  return decisions;
}
const kindOf = (v: unknown) => (Array.isArray(v) ? 'list' : typeof v);

const isExpressionError = (err: unknown): err is Error => err instanceof Error && err.name === 'ExpressionError';
const asStepError = (err: unknown): StepError => (err instanceof StepError ? err : isExpressionError(err) ? new StepError('expression', err.message) : outboundStepError(err));
