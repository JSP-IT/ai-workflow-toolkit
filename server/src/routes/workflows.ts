import { DEFINITION_FORMAT, DEFINITION_VERSION, hasErrors, NODE_TYPES, readDefinition, emptyDefinition, type Definition, type Requirement } from '@awt/shared';
import { z } from 'zod';
import { json, many, one, type Queryable } from '../db/database.ts';
import { transaction } from '../engine/engine.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { Anything, audit, ID, Ok, okay, type AppContext, type Routes } from '../http.ts';
import { TEMPLATES } from '../samples/templates.ts';
import { newToken, sha256 } from '../secrets.ts';
import { secretContext } from '../services/connections.ts';
import { nextTime, TRIGGER_CONFIG, type TriggerKind, type TriggerRow } from '../services/triggers.ts';
import { checkInputs, fitReferences, requirementsOf, testVersion, validateFor } from '../services/workflows.ts';
import { randomBytes } from 'node:crypto';

const name = z.string().trim().min(1).max(120);
const description = z.string().max(2000);
const tags = z.array(z.string().trim().min(1).max(40)).max(20);
const Node = Anything.meta({ description: 'A step. "config" depends on the type, see docs/components.md. A field in config.inputs or config.fields can have a "label", which people see instead of the name. The steps data.transform, human.approval and flow.output have config.labels: an object from the name of a value to its label.' });
const VariableItem = Anything.meta({ properties: { name: { type: 'string', description: 'The name in expressions' }, label: { type: 'string', maxLength: 200, description: 'What people see instead of the name. Optional' }, value: { description: 'The value at the start' } } });
const DefinitionBody = z.looseObject({ nodes: z.array(Node), edges: z.array(Anything), variables: z.array(VariableItem).optional() }).describe('The nodes, edges and variables. See docs/workflow-format.md.');
const IssueShape = z.object({ severity: z.enum(['error', 'warning']), code: z.string(), nodeId: z.string().optional(), edgeId: z.string().optional(), field: z.string().optional(), detail: z.string().optional() });
const RequirementShape = z.object({ kind: z.enum(['connection', 'agent', 'workflow', 'collection', 'tool']), id: z.string().max(80), name: z.string().max(200) });
const Summary = z.object({
  id: z.uuid(), name: z.string(), description: z.string(), tags: z.array(z.string()), revision: z.number(), publishedNumber: z.number().nullable(), changed: z.boolean(), archived: z.boolean(),
  updatedAt: z.date(), lastRun: z.object({ id: z.uuid(), status: z.string(), startedAt: z.string() }).nullable(), steps: z.number(), nodeTypes: z.array(z.string()),
});
const Detail = Summary.extend({ draft: Anything, issues: z.array(IssueShape) });

const read = (v: unknown): Definition => {
  const d = readDefinition(v);
  if (!d) throw badRequest('definition', 'This is not a workflow definition');
  return d;
};

const SUMMARY = `w.id, w.name, w.description, w.tags, w.revision, v.number AS "publishedNumber", (v.id IS NULL OR v.definition::text <> w.draft::text) AS changed, w.archived_at IS NOT NULL AS archived,
  w.updated_at AS "updatedAt", json_array_length(w.draft->'nodes') - 1 AS steps, ARRAY(SELECT DISTINCT n->>'type' FROM json_array_elements(w.draft->'nodes') n) AS "nodeTypes",
  (SELECT jsonb_build_object('id', r.id, 'status', r.status, 'startedAt', r.started_at) FROM runs r WHERE r.workflow_id = w.id AND r.parent_run_id IS NULL ORDER BY r.started_at DESC LIMIT 1) AS "lastRun"`;
const FROM = 'FROM workflows w LEFT JOIN workflow_versions v ON v.id = w.published_version_id';

export function workflowRoutes(routes: Routes, ctx: AppContext): void {
  const { db, engine, now, box } = ctx;

  const detail = async (orgId: string, id: string) => {
    const row = await one<{ draft: Definition }>(db, `SELECT ${SUMMARY}, w.draft ${FROM} WHERE w.org_id = $1 AND w.id = $2`, [orgId, id]);
    if (!row) throw notFound();
    return { ...row, issues: await validateFor(db, orgId, row.draft, id) };
  };
  const insert = async (tx: Queryable, orgId: string, userId: string | null, w: { name: string; description: string; tags: string[]; draft: Definition }) => {
    // A copy gets a free name of its own, so that the list stays clear.
    let free = w.name;
    for (let i = 2; await one(tx, 'SELECT 1 FROM workflows WHERE org_id = $1 AND name = $2 AND archived_at IS NULL', [orgId, free]); i++) free = `${w.name.slice(0, 110)} (${i})`;
    return (await one<{ id: string; name: string }>(tx, 'INSERT INTO workflows (org_id, name, description, tags, draft, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id, name', [orgId, free, w.description, w.tags, json(w.draft), userId, now()]))!;
  };

  routes.add({ method: 'GET', path: '/components', tag: 'Workflows', access: 'view', summary: 'The component library: every kind of step, its settings and results', response: z.array(Anything), handler: async () => NODE_TYPES });
  routes.add({
    method: 'GET', path: '/workflows', tag: 'Workflows', access: 'view', summary: 'Workflows', query: z.strictObject({ archived: z.stringbool().default(false) }), response: z.array(Summary),
    handler: ({ auth, query }) => many(db, `SELECT ${SUMMARY} ${FROM} WHERE w.org_id = $1 AND (w.archived_at IS NOT NULL) = $2 ORDER BY w.name`, [auth.orgId, query.archived]),
  });
  routes.add({
    method: 'POST', path: '/workflows', tag: 'Workflows', access: 'edit', summary: 'Make a workflow', status: 201,
    body: z.strictObject({ name, description: description.default(''), tags: tags.default([]), definition: DefinitionBody.optional() }), response: Detail,
    handler: async ({ auth, body }) => {
      const row = await insert(db, auth.orgId, auth.userId, { name: body.name, description: body.description, tags: body.tags, draft: body.definition ? read(body.definition) : emptyDefinition() });
      await audit(db, now(), auth, 'workflow.created', row);
      return detail(auth.orgId, row.id);
    },
  });
  routes.add({ method: 'GET', path: '/workflows/{id}', tag: 'Workflows', access: 'view', summary: 'A workflow with its draft and what is wrong with it', params: ID, response: Detail, handler: ({ auth, params }) => detail(auth.orgId, params.id) });
  routes.add({
    method: 'PATCH', path: '/workflows/{id}', tag: 'Workflows', access: 'edit', summary: 'Change the name, the description or the tags, or archive', params: ID,
    description: 'An archived workflow cannot be started, and its triggers do nothing. Its runs stay.',
    body: z.strictObject({ name: name.optional(), description: description.optional(), tags: tags.optional(), archived: z.boolean().optional() }), response: Detail,
    handler: async ({ auth, params, body }) => {
      const row = await one<{ id: string; name: string }>(
        db,
        `UPDATE workflows SET name = coalesce($3, name), description = coalesce($4, description), tags = coalesce($5, tags), updated_at = $7,
                archived_at = CASE WHEN $6::boolean IS NULL THEN archived_at WHEN $6 THEN coalesce(archived_at, $7) END WHERE org_id = $1 AND id = $2 RETURNING id, name`,
        [auth.orgId, params.id, body.name ?? null, body.description ?? null, body.tags ?? null, body.archived ?? null, now()],
      );
      if (!row) throw notFound();
      await audit(db, now(), auth, body.archived === undefined ? 'workflow.changed' : body.archived ? 'workflow.archived' : 'workflow.restored', row, { fields: Object.keys(body) });
      return detail(auth.orgId, params.id);
    },
  });
  routes.add({
    method: 'DELETE', path: '/workflows/{id}', tag: 'Workflows', access: 'edit', summary: 'Delete an archived workflow with its versions and runs', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const row = await one<{ name: string; archived_at: Date | null }>(db, 'SELECT name, archived_at FROM workflows WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!row) throw notFound();
      if (!row.archived_at) throw conflict('not_archived', 'Archive the workflow first');
      if (await one(db, "SELECT 1 FROM runs WHERE workflow_id = $1 AND status IN ('running', 'waiting')", [params.id])) throw conflict('runs_active', 'The workflow still has unfinished runs');
      await db.query('DELETE FROM workflows WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      await audit(db, now(), auth, 'workflow.deleted', { id: params.id, name: row.name });
      return okay;
    },
  });
  routes.add({
    method: 'PUT', path: '/workflows/{id}/draft', tag: 'Workflows', access: 'edit', summary: 'Save the draft', params: ID,
    description: 'Names the revision that was changed. If someone else has saved in between, the answer is 409 and nothing is saved. A draft may be unfinished; it runs only as a test and is not used by triggers before it is published.',
    body: z.strictObject({ revision: z.number().int().min(1), definition: DefinitionBody }), response: z.object({ revision: z.number(), issues: z.array(IssueShape) }),
    handler: async ({ auth, params, body }) => {
      const definition = read(body.definition);
      const row = await one<{ revision: number }>(db, 'UPDATE workflows SET draft = $4, revision = revision + 1, updated_at = $5 WHERE org_id = $1 AND id = $2 AND revision = $3 AND archived_at IS NULL RETURNING revision', [auth.orgId, params.id, body.revision, json(definition), now()]);
      if (!row) {
        const current = await one<{ revision: number }>(db, 'SELECT revision FROM workflows WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
        if (!current) throw notFound();
        throw conflict('revision', 'Someone else has changed the workflow', { revision: current.revision });
      }
      return { revision: row.revision, issues: await validateFor(db, auth.orgId, definition, params.id) };
    },
  });
  routes.add({
    method: 'POST', path: '/workflows/validate', tag: 'Workflows', access: 'view', summary: 'Check a definition without saving it', body: z.strictObject({ definition: DefinitionBody }), response: z.object({ issues: z.array(IssueShape) }),
    handler: async ({ auth, body }) => ({ issues: await validateFor(db, auth.orgId, read(body.definition)) }),
  });
  routes.add({
    method: 'POST', path: '/workflows/{id}/publish', tag: 'Workflows', access: 'edit', summary: 'Publish the draft as a new version', params: ID,
    description: 'The version never changes. Runs that have started stay in the version that they started with.',
    body: z.strictObject({ revision: z.number().int().min(1).optional(), note: z.string().trim().max(500).default('') }), response: z.object({ id: z.uuid(), number: z.number() }),
    handler: ({ auth, params, body }) =>
      transaction(db, async (tx) => {
        const w = await one<{ name: string; draft: Definition; revision: number; archived_at: Date | null }>(tx, 'SELECT name, draft, revision, archived_at FROM workflows WHERE org_id = $1 AND id = $2 FOR UPDATE', [auth.orgId, params.id]);
        if (!w) throw notFound();
        if (w.archived_at) throw conflict('archived', 'The workflow is archived');
        if (body.revision && body.revision !== w.revision) throw conflict('revision', 'Someone else has changed the workflow', { revision: w.revision });
        const issues = await validateFor(tx, auth.orgId, w.draft, params.id);
        if (hasErrors(issues)) throw badRequest('not_valid', 'The workflow has errors', issues);
        const v = (await one<{ id: string; number: number }>(
          tx,
          `INSERT INTO workflow_versions (org_id, workflow_id, number, kind, definition, note, created_by, created_at)
           VALUES ($1, $2, (SELECT coalesce(max(number), 0) + 1 FROM workflow_versions WHERE workflow_id = $2 AND kind = 'published'), 'published', $3, $4, $5, $6) RETURNING id, number`,
          [auth.orgId, params.id, json(w.draft), body.note, auth.userId, now()],
        ))!;
        await tx.query('UPDATE workflows SET published_version_id = $3 WHERE org_id = $1 AND id = $2', [auth.orgId, params.id, v.id]);
        await audit(tx, now(), auth, 'workflow.published', { id: params.id, name: w.name }, { version: v.number });
        return v;
      }),
  });
  routes.add({
    method: 'GET', path: '/workflows/{id}/versions', tag: 'Workflows', access: 'view', summary: 'Published versions, the newest first', params: ID,
    response: z.array(z.object({ id: z.uuid(), number: z.number(), note: z.string(), createdAt: z.date(), createdBy: z.string().nullable(), runs: z.number(), published: z.boolean() })),
    handler: ({ auth, params }) =>
      many(
        db,
        `SELECT v.id, v.number, v.note, v.created_at AS "createdAt", u.name AS "createdBy", (SELECT count(*)::int FROM runs r WHERE r.version_id = v.id) AS runs, v.id = w.published_version_id AS published
           FROM workflow_versions v JOIN workflows w ON w.id = v.workflow_id LEFT JOIN users u ON u.id = v.created_by
          WHERE v.org_id = $1 AND v.workflow_id = $2 AND v.kind = 'published' ORDER BY v.number DESC`,
        [auth.orgId, params.id],
      ),
  });
  const Version = z.strictObject({ id: z.uuid(), number: z.coerce.number().int().min(1) });
  const versionOf = async (orgId: string, p: z.output<typeof Version>) => {
    const v = await one<{ id: string; number: number; definition: Definition }>(db, "SELECT id, number, definition FROM workflow_versions WHERE org_id = $1 AND workflow_id = $2 AND number = $3 AND kind = 'published'", [orgId, p.id, p.number]);
    if (!v) throw notFound();
    return v;
  };
  routes.add({
    method: 'GET', path: '/workflows/{id}/versions/{number}', tag: 'Workflows', access: 'view', summary: 'One published version', params: Version, response: z.object({ id: z.uuid(), number: z.number(), definition: Anything }),
    handler: ({ auth, params }) => versionOf(auth.orgId, params),
  });
  routes.add({
    method: 'POST', path: '/workflows/{id}/versions/{number}/restore', tag: 'Workflows', access: 'edit', summary: 'Take an earlier version as the draft', params: Version, response: Detail,
    handler: async ({ auth, params }) => {
      const v = await versionOf(auth.orgId, params);
      const row = await one<{ id: string; name: string }>(db, 'UPDATE workflows SET draft = $3, revision = revision + 1, updated_at = $4 WHERE org_id = $1 AND id = $2 RETURNING id, name', [auth.orgId, params.id, json(v.definition), now()]);
      await audit(db, now(), auth, 'workflow.version_restored', row!, { version: v.number });
      return detail(auth.orgId, params.id);
    },
  });
  routes.add({
    method: 'POST', path: '/workflows/{id}/duplicate', tag: 'Workflows', access: 'edit', summary: 'Copy a workflow', params: ID, status: 201, body: z.strictObject({ name: name.optional() }), response: Detail,
    handler: async ({ auth, params, body }) => {
      const w = await one<{ name: string; description: string; tags: string[]; draft: Definition }>(db, 'SELECT name, description, tags, draft FROM workflows WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!w) throw notFound();
      const row = await insert(db, auth.orgId, auth.userId, { ...w, name: body.name ?? w.name });
      await audit(db, now(), auth, 'workflow.duplicated', row, { from: params.id });
      return detail(auth.orgId, row.id);
    },
  });
  const File = z.object({ format: z.literal(DEFINITION_FORMAT), version: z.literal(DEFINITION_VERSION), name, description: description.default(''), tags: tags.default([]), definition: DefinitionBody, requires: z.array(RequirementShape).max(500).default([]) });
  routes.add({
    method: 'GET', path: '/workflows/{id}/export', tag: 'Workflows', access: 'view', summary: 'The draft as a file for another organisation or server', params: ID, response: File,
    description: 'Has no credentials: a connection is only a reference with its name.',
    handler: async ({ auth, params }) => {
      const w = await one<{ name: string; description: string; tags: string[]; draft: Definition }>(db, 'SELECT name, description, tags, draft FROM workflows WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!w) throw notFound();
      return { format: DEFINITION_FORMAT, version: DEFINITION_VERSION, name: w.name, description: w.description, tags: w.tags, definition: w.draft, requires: await requirementsOf(db, auth.orgId, w.draft) };
    },
  });
  const Imported = z.object({ workflow: Detail, missing: z.array(RequirementShape) });
  routes.add({
    method: 'POST', path: '/workflows/import', tag: 'Workflows', access: 'edit', summary: 'Make a workflow from an exported file', status: 201, body: File.strict(), response: Imported,
    description: 'Connections, agents and other things are looked for by their name. What is not found is listed as missing and has to be chosen in the editor.',
    handler: async ({ auth, body }) => {
      const definition = read(body.definition);
      const missing = await fitReferences(db, auth.orgId, definition, body.requires as Requirement[]);
      const row = await insert(db, auth.orgId, auth.userId, { name: body.name, description: body.description, tags: body.tags, draft: definition });
      await audit(db, now(), auth, 'workflow.imported', row);
      return { workflow: await detail(auth.orgId, row.id), missing };
    },
  });

  // Templates

  const language = z.enum(['en', 'fi']).default('en');
  routes.add({
    method: 'GET', path: '/templates', tag: 'Templates', access: 'view', summary: 'Example workflows', query: z.strictObject({ language }),
    response: z.array(z.object({ key: z.string(), name: z.string(), description: z.string(), tags: z.array(z.string()), definition: Anything, sampleInput: Anything, sampleFiles: z.array(z.object({ input: z.string(), name: z.string() })), needs: z.array(z.string()) })),
    handler: async ({ query }) =>
      TEMPLATES.map((t) => t(query.language)).map((t) => ({ key: t.key, name: t.name, description: t.description, tags: t.tags, definition: t.definition, sampleInput: t.sampleInput, sampleFiles: t.sampleFiles.map((f) => ({ input: f.input, name: f.name })), needs: t.needs ?? [] })),
  });
  routes.add({
    method: 'GET', path: '/templates/{key}/files/{name}', tag: 'Templates', access: 'view', summary: 'An invented file for trying a template', params: z.strictObject({ key: z.string().max(60), name: z.string().max(120) }), query: z.strictObject({ language }), raw: 'text/plain',
    handler: async ({ params, query, reply }) => {
      const file = TEMPLATES.map((t) => t(query.language)).find((t) => t.key === params.key)?.sampleFiles.find((f) => f.name === params.name);
      if (!file) throw notFound();
      return reply.header('content-type', 'application/octet-stream').header('content-disposition', `attachment; filename="${encodeURIComponent(file.name)}"`).send(file.content);
    },
  });
  routes.add({
    method: 'POST', path: '/templates/{key}/use', tag: 'Templates', access: 'edit', summary: 'Make a workflow from an example', status: 201, params: z.strictObject({ key: z.string().max(60) }), body: z.strictObject({ language, name: name.optional(), timeZone: z.string().max(60).default('UTC') }), response: Detail,
    description: 'An example can have a schedule. Its times are in the time zone, and it starts nothing before the workflow has been published.',
    handler: async ({ auth, params, body }) => {
      const t = TEMPLATES.map((x) => x(body.language)).find((x) => x.key === params.key);
      if (!t) throw notFound();
      const config = t.schedule && (await configOf(auth.orgId, 'schedule', { cron: t.schedule.cron, timeZone: body.timeZone }));
      const row = await db.transaction(async (tx) => {
        const made = await insert(tx, auth.orgId, auth.userId, { name: body.name ?? t.name, description: t.description, tags: t.tags, draft: read(t.definition) });
        if (config) await tx.query("INSERT INTO triggers (org_id, workflow_id, kind, name, config, enabled, next_run_at, created_at) VALUES ($1, $2, 'schedule', $3, $4, true, $5, $6)", [auth.orgId, made.id, t.schedule!.name, json(config), nextOf('schedule', config), now()]);
        return made;
      });
      await audit(db, now(), auth, 'workflow.created', row, { template: t.key });
      return detail(auth.orgId, row.id);
    },
  });

  // Triggers

  const kinds = Object.keys(TRIGGER_CONFIG) as [TriggerKind, ...TriggerKind[]];
  const Trigger = z.object({ id: z.uuid(), workflowId: z.uuid(), kind: z.enum(kinds), name: z.string(), config: Anything, enabled: z.boolean(), nextRunAt: z.date().nullable(), lastRunAt: z.date().nullable(), lastError: z.string().nullable(), path: z.string().nullable() });
  const WithSecret = Trigger.extend({ secret: z.string().optional() });
  const showTrigger = (t: TriggerRow & { last_run_at?: Date | null; last_error?: string | null }) => ({
    id: t.id, workflowId: t.workflow_id, kind: t.kind, name: t.name, config: t.config, enabled: t.enabled, nextRunAt: t.enabled ? t.next_run_at : null, lastRunAt: t.last_run_at ?? null, lastError: t.last_error ?? null,
    path: t.kind === 'webhook' ? `/hooks/${t.id}` : null,
  });
  const configOf = async (orgId: string, kind: TriggerKind, raw: unknown) => {
    const config = TRIGGER_CONFIG[kind].parse(raw) as Record<string, unknown>;
    if (kind === 'schedule' && !nextTime(String(config.cron), String(config.timeZone), now())) throw badRequest('schedule', 'The schedule or the time zone is not valid');
    if (kind === 'event') {
      const org = await one<{ types: string[] | null }>(db, "SELECT settings->'eventTypes' AS types FROM organizations WHERE id = $1", [orgId]);
      if (!org?.types?.includes(String(config.type))) throw badRequest('event_type', 'An administrator has to approve this type of event first');
    }
    return config;
  };
  const nextOf = (kind: TriggerKind, config: Record<string, unknown>) => (kind === 'schedule' ? nextTime(String(config.cron), String(config.timeZone), now()) : null);
  const newSecret = (kind: TriggerKind, config: Record<string, unknown>) => (kind !== 'webhook' ? null : config.auth === 'token' ? newToken('awh_') : randomBytes(32).toString('base64'));
  routes.add({
    method: 'GET', path: '/workflows/{id}/triggers', tag: 'Triggers', access: 'view', summary: 'What starts the workflow', params: ID, response: z.array(Trigger),
    handler: async ({ auth, params }) => (await many<TriggerRow>(db, 'SELECT * FROM triggers WHERE org_id = $1 AND workflow_id = $2 ORDER BY created_at', [auth.orgId, params.id])).map(showTrigger),
  });
  routes.add({
    method: 'POST', path: '/workflows/{id}/triggers', tag: 'Triggers', access: 'edit', summary: 'Add a trigger', params: ID, status: 201,
    description: 'A webhook gets a secret, which is shown only in this answer. Triggers start the published version.',
    body: z.strictObject({ kind: z.enum(kinds), name, config: Anything.default({}), enabled: z.boolean().default(true) }), response: WithSecret,
    handler: async ({ auth, params, body }) => {
      if (!(await one(db, 'SELECT 1 FROM workflows WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]))) throw notFound();
      const config = await configOf(auth.orgId, body.kind, body.config);
      const secret = newSecret(body.kind, config);
      const row = await db.transaction(async (tx) => {
        const t = (await one<TriggerRow>(tx, 'INSERT INTO triggers (org_id, workflow_id, kind, name, config, enabled, next_run_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *', [auth.orgId, params.id, body.kind, body.name, json(config), body.enabled, nextOf(body.kind, config), now()]))!;
        if (secret) await tx.query('UPDATE triggers SET secret = $2 WHERE id = $1', [t.id, box.seal(secret, secretContext('triggers', t.id))]);
        return t;
      });
      await audit(db, now(), auth, 'trigger.created', row, { kind: row.kind });
      return { ...showTrigger(row), ...(secret ? { secret } : {}) };
    },
  });
  routes.add({
    method: 'PATCH', path: '/triggers/{id}', tag: 'Triggers', access: 'edit', summary: 'Change a trigger, or make a new secret for a webhook', params: ID,
    body: z.strictObject({ name: name.optional(), config: Anything.optional(), enabled: z.boolean().optional(), newSecret: z.boolean().default(false) }), response: WithSecret,
    handler: async ({ auth, params, body }) => {
      const old = await one<TriggerRow>(db, 'SELECT * FROM triggers WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!old) throw notFound();
      const config = body.config ? await configOf(auth.orgId, old.kind, body.config) : old.config;
      // Another way of authentication needs a secret of another kind.
      const secret = body.newSecret || config.auth !== old.config.auth ? newSecret(old.kind, config) : null;
      const row = (await one<TriggerRow>(db, 'UPDATE triggers SET name = $2, config = $3, enabled = $4, next_run_at = $5, secret = coalesce($6, secret), last_error = NULL WHERE id = $1 RETURNING *', [
        old.id, body.name ?? old.name, json(config), body.enabled ?? old.enabled, nextOf(old.kind, config), secret ? box.seal(secret, secretContext('triggers', old.id)) : null,
      ]))!;
      await audit(db, now(), auth, 'trigger.changed', row, { fields: Object.keys(body) });
      return { ...showTrigger(row), ...(secret ? { secret } : {}) };
    },
  });
  routes.add({
    method: 'DELETE', path: '/triggers/{id}', tag: 'Triggers', access: 'edit', summary: 'Delete a trigger', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const row = await one<TriggerRow>(db, 'DELETE FROM triggers WHERE org_id = $1 AND id = $2 RETURNING *', [auth.orgId, params.id]);
      if (!row) throw notFound();
      await audit(db, now(), auth, 'trigger.deleted', row);
      return okay;
    },
  });

  // Starting a run

  routes.add({
    method: 'POST', path: '/workflows/{id}/runs', tag: 'Runs', access: 'run', summary: 'Start a workflow', params: ID, status: 202,
    description: 'Starts the published version, or the draft as it is now with "draft": true, which needs the role of an editor. With "dryRun": true nothing outside is contacted, AI steps use the mock provider and approvals are taken as given. The header Idempotency-Key makes a repeated request give the same run.',
    body: z.strictObject({ input: Anything.default({}), draft: z.boolean().default(false), dryRun: z.boolean().default(false) }), response: z.object({ id: z.uuid(), created: z.boolean() }),
    handler: async ({ auth, params, body, request }) => {
      const w = await one<{ id: string; draft: Definition; revision: number; published_version_id: string | null; archived_at: Date | null }>(db, 'SELECT id, draft, revision, published_version_id, archived_at FROM workflows WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!w) throw notFound();
      if (w.archived_at) throw conflict('archived', 'The workflow is archived');
      let versionId = w.published_version_id;
      if (body.draft) {
        if (auth.role !== 'editor' && auth.role !== 'admin') throw badRequest('draft', 'Only an editor can run a draft');
        const issues = await validateFor(db, auth.orgId, w.draft, w.id);
        if (hasErrors(issues)) throw badRequest('not_valid', 'The workflow has errors', issues);
        versionId = await testVersion(db, auth.orgId, w, auth.userId, now());
      }
      if (!versionId) throw conflict('not_published', 'The workflow has no published version');
      const key = request.headers['idempotency-key'];
      return engine.start({
        orgId: auth.orgId,
        workflowId: w.id,
        versionId,
        input: await checkInputs(db, auth.orgId, await engine.definition(db, versionId), body.input),
        dryRun: body.dryRun,
        source: auth.kind === 'key' ? 'api' : 'manual',
        sourceDetail: { by: auth.name, ...(body.draft ? { draft: true } : {}) },
        startedBy: auth.userId,
        ...(typeof key === 'string' && key ? { idempotencyKey: `api:${sha256(key)}` } : {}),
      });
    },
  });
}
