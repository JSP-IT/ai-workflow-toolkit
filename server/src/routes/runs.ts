import { atLeast, can, levelsOf, type Definition, type Level, type Role } from '@awt/shared';
import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { many, one } from '../db/database.ts';
import type { Item, ItemDecision, Pins, RunRow, StepRow } from '../engine/types.ts';
import { badRequest, HttpError, notFound } from '../errors.ts';
import { Anything, audit, ID, LIST, Ok, okay, type AppContext, type Routes } from '../http.ts';
import { redact } from '../redact.ts';
import { checkedMime, safeFileName, storeDocument, UPLOAD_TYPES } from '../services/documents.ts';
import { runLabels } from '../services/labels.ts';
import { fireEvent, fireUpload } from '../services/triggers.ts';

const Status = z.enum(['running', 'waiting', 'paused', 'succeeded', 'failed', 'cancelled']);
const Problem = z.object({ code: z.string(), message: z.string(), nodeId: z.string().optional() }).loose();
const RunSummary = z.object({
  id: z.uuid(), workflowId: z.uuid(), workflow: z.string(), version: z.number(), test: z.boolean(), status: Status, dryRun: z.boolean(), source: z.string(), startedAt: z.date(), finishedAt: z.date().nullable(),
  startedBy: z.string().nullable(), error: Problem.nullable(), parentRunId: z.uuid().nullable(), tokens: z.number(), cost: z.number().nullable(),
});
const StepShape = z.object({
  id: z.uuid(), nodeId: z.string(), type: z.string(), name: z.string(), status: z.string(), attempt: z.number(), outputs: z.array(z.string()).nullable(), input: z.unknown(), output: z.unknown(), error: Problem.nullable(),
  tokensIn: z.number(), tokensOut: z.number(), cost: z.number().nullable(), provider: z.string().nullable(), model: z.string().nullable(), startedAt: z.date().nullable(), finishedAt: z.date().nullable(), childRunId: z.uuid().nullable(),
});
const Labels = z.record(z.string(), z.string()).describe('What people see instead of the names of the fields. The key is the path of a field, for example "data.dueDate", without places in lists. A field without a label is not here.');
const RunDetail = RunSummary.extend({
  labels: z.object({ input: Labels, variables: Labels, output: Labels, steps: z.record(z.string(), z.object({ input: Labels, output: Labels })).describe('By the id of the step in the workflow') }).describe('Labels from the version of the workflow that the run uses'),
  definition: Anything, input: z.unknown(), output: z.unknown(), variables: z.unknown(), sourceDetail: z.unknown(), retryOf: z.uuid().nullable(), revealed: z.boolean(), steps: z.array(StepShape),
  events: z.array(z.object({ id: z.number(), stepId: z.uuid().nullable(), type: z.string(), data: z.unknown(), at: z.date() })),
  documents: z.array(z.object({ id: z.uuid(), name: z.string(), mime: z.string(), size: z.number() })),
  toolCalls: z.array(z.object({ id: z.uuid(), stepId: z.uuid(), agent: z.string().nullable(), tool: z.string(), arguments: z.unknown(), status: z.string(), result: z.unknown(), at: z.date() })),
});
const Approval = z.object({
  id: z.uuid(), runId: z.uuid(), workflow: z.string(), step: z.string(), kind: z.enum(['approval', 'review', 'action']), title: z.string(), instructions: z.string(), data: Anything, editable: z.boolean(), role: z.enum(['operator', 'editor', 'admin']),
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'cancelled']), comment: z.string(), decidedBy: z.string().nullable(), decidedAt: z.date().nullable(), dueAt: z.date().nullable(), createdAt: z.date(), mayDecide: z.boolean(),
  itemCount: z.number().nullable(),
});
const ApprovalDetail = Approval.extend({
  labels: Labels,
  itemTitle: z.string().nullable(), itemFields: z.array(z.object({ name: z.string(), editable: z.boolean() })).nullable(),
  items: z.array(z.object({ index: z.number(), data: Anything, decision: z.enum(['approved', 'rejected']).nullable(), comment: z.string(), changes: Anything })).nullable(),
});
const Document = z.object({ id: z.uuid(), name: z.string(), mime: z.string(), size: z.number(), origin: z.string(), runId: z.uuid().nullable(), createdAt: z.date() });

const STATUS = "CASE WHEN r.paused THEN 'paused' ELSE r.status END";
const SUMMARY = `r.id, r.workflow_id AS "workflowId", w.name AS workflow, v.number AS version, v.kind = 'test' AS test, ${STATUS} AS status, r.dry_run AS "dryRun", r.source, r.started_at AS "startedAt", r.finished_at AS "finishedAt",
  u.name AS "startedBy", r.error, r.parent_run_id AS "parentRunId",
  (SELECT coalesce(sum(tokens_in + tokens_out), 0)::int FROM steps s WHERE s.run_id = r.id) AS tokens, (SELECT sum(cost) FROM steps s WHERE s.run_id = r.id) AS cost`;
const FROM = 'FROM runs r JOIN workflows w ON w.id = r.workflow_id JOIN workflow_versions v ON v.id = r.version_id LEFT JOIN users u ON u.id = r.started_by';

export async function runRoutes(app: FastifyInstance, routes: Routes, ctx: AppContext): Promise<void> {
  const { db, engine, now, config } = ctx;
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 20, fields: 0, parts: 20 } });

  routes.add({
    method: 'GET', path: '/runs', tag: 'Runs', access: 'view', summary: 'Runs, the newest first',
    query: z.strictObject({ ...LIST, status: z.union([Status, z.literal('')]).default(''), workflowId: z.uuid().optional(), search: z.string().max(100).default(''), children: z.stringbool().default(false) }),
    response: z.object({ total: z.number(), items: z.array(RunSummary) }),
    handler: async ({ auth, query }) => {
      const where = `r.org_id = $1 AND ($2 = '' OR ${STATUS} = $2) AND ($3::uuid IS NULL OR r.workflow_id = $3) AND ($4 = '' OR strpos(lower(w.name), lower($4)) > 0 OR r.id::text = $4) AND ($5 OR r.parent_run_id IS NULL)`;
      const values = [auth.orgId, query.status, query.workflowId ?? null, query.search, query.children];
      const items = await many<{ error: unknown }>(db, `SELECT ${SUMMARY} ${FROM} WHERE ${where} ORDER BY r.started_at DESC, r.id DESC LIMIT $6 OFFSET $7`, [...values, query.limit, query.offset]);
      return { total: (await one<{ n: number }>(db, `SELECT count(*)::int AS n ${FROM} WHERE ${where}`, values))!.n, items: items.map((i) => ({ ...i, error: redact(i.error) })) };
    },
  });
  routes.add({
    method: 'GET', path: '/runs/{id}', tag: 'Runs', access: 'view', summary: 'A run with every step, its input and result, and the whole history', params: ID,
    description: 'Values that look sensitive are hidden. "reveal=true" shows them to editors and administrators, and is written to the audit log.',
    query: z.strictObject({ reveal: z.stringbool().default(false) }), response: RunDetail,
    handler: async ({ auth, params, query }) => {
      const run = await one<RunRow & { definition: Definition; pins: Pins }>(db, `SELECT ${SUMMARY}, r.input, r.output, r.variables, r.source_detail AS "sourceDetail", r.retry_of AS "retryOf", v.definition, r.pins ${FROM} WHERE r.org_id = $1 AND r.id = $2`, [auth.orgId, params.id]);
      if (!run) throw notFound();
      if (query.reveal) {
        if (!can(auth.role, 'reveal')) throw new HttpError(403, 'forbidden', 'Your role does not allow this');
        await audit(db, now(), auth, 'run.revealed', { id: params.id, name: (run as unknown as { workflow: string }).workflow });
      }
      const hide = query.reveal ? <T>(v: T) => v : redact;
      const steps = await many<StepRow>(
        db,
        `SELECT s.id, s.node_id AS "nodeId", s.node_type AS type, s.node_name AS name, s.status, s.attempt, s.outputs, s.input, s.output, s.error, s.tokens_in AS "tokensIn", s.tokens_out AS "tokensOut", s.cost, s.provider, s.model,
                s.started_at AS "startedAt", s.finished_at AS "finishedAt", (SELECT c.id FROM runs c WHERE c.parent_step_id = s.id ORDER BY c.id DESC LIMIT 1) AS "childRunId"
           FROM steps s WHERE s.run_id = $1 ORDER BY s.started_at NULLS LAST, s.id`,
        [params.id],
      );
      const { pins, ...shown } = run;
      return {
        ...shown, labels: await runLabels(db, run.definition, pins),
        input: hide(run.input), output: hide(run.output), variables: hide(run.variables), error: hide(run.error), sourceDetail: hide((run as unknown as { sourceDetail: unknown }).sourceDetail), revealed: query.reveal,
        steps: steps.map((s) => ({ ...s, input: hide(s.input), output: hide(s.output), error: hide(s.error) })),
        events: (await many<{ data: unknown }>(db, 'SELECT id, step_id AS "stepId", type, data, at FROM run_events WHERE run_id = $1 ORDER BY id LIMIT 5000', [params.id])).map((e) => ({ ...e, data: hide(e.data) })),
        documents: await many(db, 'SELECT id, name, mime, size FROM documents WHERE org_id = $1 AND run_id = $2 ORDER BY created_at', [auth.orgId, params.id]),
        toolCalls: (await many<{ arguments: unknown; result: unknown }>(db, 'SELECT id, step_id AS "stepId", agent, tool, arguments, status, result, at FROM tool_calls WHERE run_id = $1 ORDER BY at, id LIMIT 1000', [params.id])).map((c) => ({ ...c, arguments: hide(c.arguments), result: hide(c.result) })),
      };
    },
  });
  for (const [action, summary] of [['cancel', 'Stop a run for good'], ['pause', 'Pause a run: steps that have started finish, and no new ones start'], ['resume', 'Continue a paused run']] as const) {
    routes.add({
      method: 'POST', path: `/runs/{id}/${action}`, tag: 'Runs', access: 'run', summary, params: ID, response: Ok,
      handler: async ({ auth, params }) => {
        await engine.control(auth.orgId, params.id, action, auth.name);
        await audit(db, now(), auth, `run.${action}`, { id: params.id });
        return okay;
      },
    });
  }
  routes.add({
    method: 'POST', path: '/runs/{id}/retry', tag: 'Runs', access: 'run', summary: 'Try a failed run again from where it failed', params: ID, status: 202, response: z.object({ id: z.uuid() }),
    description: 'Makes a new run of the same version. Steps that succeeded are not done again; their results are copied.',
    handler: async ({ auth, params }) => {
      const id = await engine.retry(auth.orgId, params.id, auth.userId);
      await audit(db, now(), auth, 'run.retry', { id: params.id }, { newRun: id });
      return { id };
    },
  });

  // Approvals

  const APPROVAL = `a.id, a.run_id AS "runId", w.name AS workflow, s.node_name AS step, a.kind, a.title, a.instructions, a.data, a.editable, a.role, a.status, a.comment, a.decided_by_name AS "decidedBy", a.decided_at AS "decidedAt", a.due_at AS "dueAt", a.created_at AS "createdAt", json_array_length(a.items) AS "itemCount"
    FROM approvals a JOIN runs r ON r.id = a.run_id JOIN workflows w ON w.id = r.workflow_id JOIN steps s ON s.id = a.step_id`;
  const showApproval = (role: Role, a: { data: unknown; title: string; role: Level; status: string }) => {
    // Those who decide must see what they decide about. Others see it like the rest of the run.
    const may = can(role, 'approve') && atLeast(role, a.role);
    return { ...a, mayDecide: may && a.status === 'pending', ...(may ? {} : { data: redact(a.data), title: redact(a.title) }) };
  };
  routes.add({
    method: 'GET', path: '/approvals', tag: 'Approvals', access: 'view', summary: 'Approvals, those that wait the longest first', response: z.object({ total: z.number(), items: z.array(Approval) }),
    query: z.strictObject({ ...LIST, status: z.enum(['pending', 'decided', '']).default('pending'), search: z.string().max(100).default('') }),
    handler: async ({ auth, query }) => {
      const where = "a.org_id = $1 AND ($2 = '' OR (a.status = 'pending') = ($2 = 'pending')) AND ($3 = '' OR strpos(lower(a.title || ' ' || w.name), lower($3)) > 0)";
      const values = [auth.orgId, query.status, query.search];
      const items = await many<{ data: unknown; title: string; role: Level; status: string }>(db, `SELECT ${APPROVAL} WHERE ${where} ORDER BY ${query.status === 'pending' ? 'a.created_at, a.id' : 'a.created_at DESC, a.id DESC'} LIMIT $4 OFFSET $5`, [...values, query.limit, query.offset]);
      const total = await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM approvals a JOIN runs r ON r.id = a.run_id JOIN workflows w ON w.id = r.workflow_id WHERE ${where}`, values);
      return { total: total!.n, items: items.map((a) => showApproval(auth.role, a)) };
    },
  });
  routes.add({
    method: 'GET', path: '/approvals/{id}', tag: 'Approvals', access: 'view', summary: 'One approval', params: ID, response: ApprovalDetail,
    description: '"labels" has what people see instead of the names in "data" and, after "items.", in the items. Send the names, not the labels, when you decide. "items" is null when the approval is one decision.',
    handler: async ({ auth, params }) => {
      const a = await one<{ data: unknown; title: string; role: Level; status: string }>(db, `SELECT ${APPROVAL} WHERE a.org_id = $1 AND a.id = $2`, [auth.orgId, params.id]);
      if (!a) throw notFound();
      const from = (await one<{ definition: Definition; pins: Pins; node: string; kind: string; items: Item[] | null; itemTitle: string | null; itemFields: unknown; decisions: ItemDecision[] | null }>(db, 'SELECT v.definition, r.pins, s.node_id AS node, a.kind, a.items, a.item_title AS "itemTitle", a.item_fields AS "itemFields", a.item_decisions AS decisions FROM approvals a JOIN runs r ON r.id = a.run_id JOIN workflow_versions v ON v.id = r.version_id JOIN steps s ON s.id = a.step_id WHERE a.id = $1', [params.id]))!;
      const hide = can(auth.role, 'approve') && atLeast(auth.role, a.role) ? <T>(v: T) => v : redact;
      const items = from.items?.map((data, index) => {
        const d = from.decisions?.[index];
        return { index, data: hide(data), decision: d?.decision ?? null, comment: d?.comment ?? '', changes: hide(d?.changes ?? {}) };
      });
      return { ...showApproval(auth.role, a), items: items ?? null, itemTitle: from.itemTitle, itemFields: from.itemFields, labels: from.kind === 'approval' ? ((await runLabels(db, from.definition, from.pins)).steps[from.node]?.input ?? {}) : {} };
    },
  });
  routes.add({
    method: 'POST', path: '/approvals/{id}/decide', tag: 'Approvals', access: 'approve', peopleOnly: true, summary: 'Approve or reject', params: ID,
    description: 'Only people can decide, never an API key. "data" corrects values when the approval allows it. When the approval has items, "items" has one decision for each of them, and "decision" is approved when at least one item is. To reject everything, leave "items" out.',
    body: z.strictObject({
      decision: z.enum(['approved', 'rejected']), comment: z.string().trim().max(2000).default(''), data: Anything.optional(),
      items: z.array(z.strictObject({ index: z.number().int().min(0), decision: z.enum(['approved', 'rejected']), comment: z.string().trim().max(2000).default(''), data: Anything.optional() })).max(200).optional(),
    }), response: Ok,
    handler: async ({ auth, params, body }) => {
      await engine.decide(auth.orgId, params.id, { userId: auth.userId, name: auth.name, role: auth.role }, body);
      await audit(db, now(), auth, `approval.${body.decision}`, { id: params.id }, {
        ...(body.data ? { corrected: Object.keys(body.data) } : {}),
        ...(body.items ? { items: body.items.length, approvedItems: body.items.filter((i) => i.decision === 'approved').length } : {}),
      });
      return okay;
    },
  });

  // Documents

  const DOCUMENT = 'id, name, mime, size, origin, run_id AS "runId", created_at AS "createdAt"';
  routes.add({
    method: 'GET', path: '/documents', tag: 'Documents', access: 'view', summary: 'Documents, the newest first', query: z.strictObject({ ...LIST, search: z.string().max(100).default(''), origin: z.enum(['', 'upload', 'generated']).default('') }),
    response: z.object({ total: z.number(), items: z.array(Document) }),
    handler: async ({ auth, query }) => {
      const where = "org_id = $1 AND ($2 = '' OR strpos(lower(name), lower($2)) > 0) AND ($3 = '' OR origin = $3)";
      const values = [auth.orgId, query.search, query.origin];
      return { total: (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM documents WHERE ${where}`, values))!.n, items: await many(db, `SELECT ${DOCUMENT} FROM documents WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5`, [...values, query.limit, query.offset]) };
    },
  });
  routes.add({
    method: 'POST', path: '/documents', tag: 'Documents', access: 'run', summary: 'Upload documents', status: 201, multipart: true,
    description: `Files in multipart/form-data. The kinds are ${UPLOAD_TYPES.join(', ')}. With "trigger=true" the workflows that wait for uploads start.`,
    query: z.strictObject({ trigger: z.stringbool().default(false) }), response: z.object({ documents: z.array(Document.pick({ id: true, name: true, mime: true, size: true })), runs: z.array(z.uuid()) }),
    handler: async ({ auth, query, request }) => {
      if (!request.isMultipart()) throw badRequest('multipart', 'Send the files as multipart/form-data');
      const files: { name: string; mime: string; content: Buffer }[] = [];
      let size = 0;
      for await (const part of request.files()) {
        const content = await part.toBuffer();
        size += content.length;
        if (size > config.maxUploadBytes) throw new HttpError(413, 'too_large', 'The files are too large');
        const name = safeFileName(part.filename);
        const mime = checkedMime(name, content);
        if (!mime) throw badRequest('file_type', 'Files of this kind cannot be used', { name });
        if (content.length === 0) throw badRequest('empty_file', 'The file is empty', { name });
        files.push({ name, mime, content });
      }
      if (files.length === 0) throw badRequest('no_file', 'There is no file');
      const documents = [];
      const runs: string[] = [];
      for (const f of files) {
        const d = await storeDocument(db, { orgId: auth.orgId, ...f, origin: 'upload', userId: auth.userId, now: now() });
        documents.push(d);
        await audit(db, now(), auth, 'document.uploaded', d);
        if (query.trigger) runs.push(...(await fireUpload(engine, auth.orgId, d)));
      }
      return { documents, runs };
    },
  });
  routes.add({
    method: 'GET', path: '/documents/{id}/content', tag: 'Documents', access: 'run', summary: 'Download a document', params: ID, raw: 'application/octet-stream',
    handler: async ({ auth, params, reply }) => {
      const d = await one<{ name: string; content: Buffer }>(db, 'SELECT name, content FROM documents WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!d) throw notFound();
      // Always a download and never shown as a page, whatever the file has in it.
      return reply
        .header('content-type', 'application/octet-stream')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('content-disposition', `attachment; filename="${d.name.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(d.name)}`)
        .send(d.content);
    },
  });
  routes.add({
    method: 'DELETE', path: '/documents/{id}', tag: 'Documents', access: 'edit', summary: 'Delete a document', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const d = await one<{ id: string; name: string }>(db, 'DELETE FROM documents WHERE org_id = $1 AND id = $2 RETURNING id, name', [auth.orgId, params.id]);
      if (!d) throw notFound();
      await audit(db, now(), auth, 'document.deleted', d);
      return okay;
    },
  });

  // Events and notifications

  routes.add({
    method: 'POST', path: '/events', tag: 'Triggers', access: 'run', summary: 'Tell about an event in another system', status: 202,
    description: 'Starts the workflows that wait for this type. An administrator approves the types in the settings. An event with the same key starts nothing twice.',
    body: z.strictObject({ type: z.string().min(1).max(100), source: z.string().max(100).default(''), key: z.string().min(1).max(200), data: z.unknown() }), response: z.object({ runs: z.array(z.uuid()) }),
    handler: async ({ auth, body }) => {
      const org = await one<{ types: string[] | null }>(db, "SELECT settings->'eventTypes' AS types FROM organizations WHERE id = $1", [auth.orgId]);
      if (!org?.types?.includes(body.type)) throw badRequest('event_type', 'An administrator has to approve this type of event first');
      return { runs: await fireEvent(engine, auth.orgId, { ...body, data: body.data ?? null }) };
    },
  });
  routes.add({
    method: 'GET', path: '/notifications', tag: 'Notifications', access: 'view', peopleOnly: true, summary: 'Your notifications, the newest first', query: z.strictObject({ limit: LIST.limit }),
    response: z.object({ unread: z.number(), items: z.array(z.object({ id: z.uuid(), kind: z.string(), title: z.string(), message: z.string(), runId: z.uuid().nullable(), read: z.boolean(), createdAt: z.date() })) }),
    handler: async ({ auth, query }) => ({
      unread: (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM notifications WHERE org_id = $1 AND role = ANY($2) AND NOT $3 = ANY(read_by)', [auth.orgId, levelsOf(auth.role), auth.userId]))!.n,
      items: await many(db, 'SELECT id, kind, title, message, run_id AS "runId", $3 = ANY(read_by) AS read, created_at AS "createdAt" FROM notifications WHERE org_id = $1 AND role = ANY($2) ORDER BY created_at DESC, id DESC LIMIT $4', [auth.orgId, levelsOf(auth.role), auth.userId, query.limit]),
    }),
  });
  routes.add({
    method: 'POST', path: '/notifications/read', tag: 'Notifications', access: 'view', peopleOnly: true, summary: 'Mark your notifications as read', response: Ok,
    handler: async ({ auth }) => {
      await db.query('UPDATE notifications SET read_by = array_append(read_by, $3) WHERE org_id = $1 AND role = ANY($2) AND NOT $3 = ANY(read_by)', [auth.orgId, levelsOf(auth.role), auth.userId]);
      return okay;
    },
  });

  // Statistics

  routes.add({
    method: 'GET', path: '/dashboard', tag: 'Statistics', access: 'view', summary: 'Numbers about runs, approvals, AI use and agents', query: z.strictObject({ days: z.coerce.number().int().min(1).max(365).default(30) }),
    description: 'Dry runs and test runs of drafts are left out of the numbers of runs. The cost is an estimate from the prices in the connections, and null when no price is set.',
    response: z.object({
      active: z.number(), waiting: z.number(), paused: z.number(), pendingApprovals: z.number(), succeeded: z.number(), failed: z.number(), cancelled: z.number(), averageSeconds: z.number().nullable(),
      tokensIn: z.number(), tokensOut: z.number(), cost: z.number().nullable(), publishedWorkflows: z.number(),
      daily: z.array(z.object({ day: z.string(), succeeded: z.number(), failed: z.number(), cancelled: z.number(), averageSeconds: z.number().nullable(), tokens: z.number() })),
      failedSteps: z.array(z.object({ runId: z.uuid(), workflow: z.string(), step: z.string(), code: z.string(), message: z.string(), at: z.date() })),
      providers: z.array(z.object({ provider: z.string(), model: z.string(), steps: z.number(), tokens: z.number(), cost: z.number().nullable() })),
      agents: z.array(z.object({ agent: z.string(), calls: z.number(), denied: z.number(), rejected: z.number(), errors: z.number(), lastAt: z.date() })),
      workflows: z.array(z.object({ id: z.uuid(), name: z.string(), runs: z.number(), failed: z.number(), averageSeconds: z.number().nullable() })),
    }),
    handler: async ({ auth, query }) => {
      const today = now().toISOString().slice(0, 10);
      const from = new Date(Date.parse(`${today}T00:00:00Z`) - (query.days - 1) * 86_400_000);
      const p = [auth.orgId, from];
      const real = "r.org_id = $1 AND NOT r.dry_run AND r.parent_run_id IS NULL AND v.kind = 'published'";
      const seconds = 'extract(epoch FROM r.finished_at - r.started_at)';
      const live = await one(
        db,
        `SELECT count(*) FILTER (WHERE status = 'running' AND NOT paused)::int AS active, count(*) FILTER (WHERE status = 'waiting' AND NOT paused)::int AS waiting, count(*) FILTER (WHERE paused)::int AS paused,
                (SELECT count(*)::int FROM approvals WHERE org_id = $1 AND status = 'pending') AS "pendingApprovals", (SELECT count(*)::int FROM workflows WHERE org_id = $1 AND published_version_id IS NOT NULL AND archived_at IS NULL) AS "publishedWorkflows"
           FROM runs WHERE org_id = $1 AND parent_run_id IS NULL AND status IN ('running', 'waiting')`,
        [auth.orgId],
      );
      const ended = await one(
        db,
        `SELECT count(*) FILTER (WHERE r.status = 'succeeded')::int AS succeeded, count(*) FILTER (WHERE r.status = 'failed')::int AS failed, count(*) FILTER (WHERE r.status = 'cancelled')::int AS cancelled,
                (avg(${seconds}) FILTER (WHERE r.status = 'succeeded'))::float AS "averageSeconds"
           FROM runs r JOIN workflow_versions v ON v.id = r.version_id WHERE ${real} AND r.finished_at >= $2`,
        p,
      );
      const ai = await one(db, 'SELECT coalesce(sum(s.tokens_in), 0)::int AS "tokensIn", coalesce(sum(s.tokens_out), 0)::int AS "tokensOut", sum(s.cost) AS cost FROM steps s WHERE s.org_id = $1 AND s.started_at >= $2', p);
      const daily = await many<{ day: string }>(
        db,
        `WITH days AS (SELECT to_char(d, 'YYYY-MM-DD') AS day FROM generate_series($2::timestamptz AT TIME ZONE 'UTC', $3::date, interval '1 day') d),
              ended AS (SELECT to_char(r.finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, r.status, ${seconds} AS s FROM runs r JOIN workflow_versions v ON v.id = r.version_id WHERE ${real} AND r.finished_at >= $2),
              used AS (SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, sum(tokens_in + tokens_out) AS n FROM steps WHERE org_id = $1 AND started_at >= $2 GROUP BY 1)
         SELECT days.day, count(*) FILTER (WHERE e.status = 'succeeded')::int AS succeeded, count(*) FILTER (WHERE e.status = 'failed')::int AS failed, count(*) FILTER (WHERE e.status = 'cancelled')::int AS cancelled,
                (avg(e.s) FILTER (WHERE e.status = 'succeeded'))::float AS "averageSeconds", coalesce((SELECT n FROM used WHERE used.day = days.day), 0)::int AS tokens
           FROM days LEFT JOIN ended e ON e.day = days.day GROUP BY days.day ORDER BY days.day`,
        [...p, today],
      );
      const failedSteps = await many<{ message: string }>(
        db,
        `SELECT s.run_id AS "runId", w.name AS workflow, s.node_name AS step, s.error->>'code' AS code, s.error->>'message' AS message, s.finished_at AS at
           FROM steps s JOIN runs r ON r.id = s.run_id JOIN workflows w ON w.id = r.workflow_id WHERE s.org_id = $1 AND s.status = 'failed' AND s.finished_at >= $2 ORDER BY s.finished_at DESC LIMIT 10`,
        p,
      );
      return {
        ...live,
        ...ended,
        ...ai,
        daily,
        failedSteps: failedSteps.map((f) => ({ ...f, message: redact(f.message) })),
        providers: await many(db, 'SELECT provider, coalesce(model, \'\') AS model, count(*)::int AS steps, sum(tokens_in + tokens_out)::int AS tokens, sum(cost) AS cost FROM steps WHERE org_id = $1 AND started_at >= $2 AND provider IS NOT NULL GROUP BY 1, 2 ORDER BY tokens DESC LIMIT 20', p),
        agents: await many(
          db,
          `SELECT agent, count(*)::int AS calls, count(*) FILTER (WHERE status = 'denied')::int AS denied, count(*) FILTER (WHERE status = 'rejected')::int AS rejected, count(*) FILTER (WHERE status = 'error')::int AS errors, max(at) AS "lastAt"
             FROM tool_calls WHERE org_id = $1 AND at >= $2 AND agent IS NOT NULL GROUP BY agent ORDER BY calls DESC LIMIT 20`,
          p,
        ),
        workflows: await many(
          db,
          `SELECT w.id, w.name, count(*)::int AS runs, count(*) FILTER (WHERE r.status = 'failed')::int AS failed, (avg(${seconds}) FILTER (WHERE r.status = 'succeeded'))::float AS "averageSeconds"
             FROM runs r JOIN workflow_versions v ON v.id = r.version_id JOIN workflows w ON w.id = r.workflow_id WHERE ${real} AND r.finished_at >= $2 GROUP BY w.id ORDER BY runs DESC LIMIT 10`,
          p,
        ),
      };
    },
  });
}
