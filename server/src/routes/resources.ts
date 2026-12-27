import { AI_KINDS, can, type ConnectionKind } from '@awt/shared';
import { z } from 'zod';
import { canonical } from '../canonical.ts';
import { json, many, one, violatedConstraint } from '../db/database.ts';
import { BUILTIN_TOOLS } from '../engine/executors/agent.ts';
import { badRequest, conflict, notFound, StepError } from '../errors.ts';
import { Anything, audit, ID, LIST, Ok, okay, type AppContext, type Routes } from '../http.ts';
import { ragQualityStudio } from '../integrations/rag-quality.ts';
import { OutboundError } from '../outbound.ts';
import { HIDDEN, redact } from '../redact.ts';
import { AgentDefinitionSchema } from '../services/agents.ts';
import { aiAccess, aiConnection, CONNECTION_CONFIG, secretContext, type ConnectionRow } from '../services/connections.ts';
import { documentText } from '../services/documents.ts';
import { addToCollection, searchCollection } from '../services/knowledge.ts';
import { discover, InventorySchema, mcpError, type Inventory } from '../services/mcp.ts';

const name = z.string().trim().min(1).max(120);
const secret = z.string().min(1).max(5000).nullable().optional();
const kinds = Object.keys(CONNECTION_CONFIG) as [ConnectionKind, ...ConnectionKind[]];

/** A name that is already in use is the person's to change, not a fault of the server. */
export async function unique<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    const constraint = violatedConstraint(err);
    if (constraint?.endsWith('_name_key')) throw conflict('name_taken', 'The name is already in use');
    if (constraint?.endsWith('_fkey')) throw conflict('in_use', 'Something else still uses this');
    throw err;
  }
}

/** The error of a try-out, as an answer that people can act on. */
const asProblem = (err: unknown) => {
  if (err instanceof StepError || err instanceof OutboundError) return { ok: false as const, code: err.code, message: err.message, ...(err.details === undefined ? {} : { details: err.details }) };
  throw err;
};

/** The path and the query of an address can carry a key, as those of many webhooks do. The host tells where the data goes. */
const hostOnly = (address: string): string => {
  if (!URL.canParse(address)) return address && HIDDEN;
  const url = new URL(address);
  return `${url.protocol}//${url.host}${url.pathname === '/' && !url.search ? '' : `/${HIDDEN}`}`;
};
const withoutSecrets = (config: Record<string, unknown>): Record<string, unknown> => ({
  ...config,
  ...Object.fromEntries(['baseUrl', 'url'].filter((k) => typeof config[k] === 'string').map((k) => [k, hostOnly(config[k] as string)])),
  ...(config.headers ? { headers: Object.fromEntries(Object.keys(config.headers).map((k) => [k, HIDDEN])) } : {}),
});

const badAddress = (err: unknown) => (err instanceof OutboundError ? badRequest(err.code, err.message, err.details) : badRequest('bad_url', 'The address is not valid'));

export function resourceRoutes(routes: Routes, ctx: AppContext): void {
  const { db, box, now, outbound } = ctx;

  // Connections

  const Connection = z.object({ id: z.uuid(), name: z.string(), kind: z.enum(kinds), config: Anything, hasSecret: z.boolean(), enabled: z.boolean(), requireApproval: z.boolean() });
  const shown = (r: ConnectionRow) => ({ id: r.id, name: r.name, kind: r.kind, config: r.config, hasSecret: r.secret !== null, enabled: r.enabled, requireApproval: r.require_approval });
  const checked = (kind: ConnectionKind, config: unknown): Record<string, unknown> => {
    const parsed = CONNECTION_CONFIG[kind].parse(config) as Record<string, unknown>;
    const address = parsed.baseUrl ?? parsed.url;
    if (typeof address === 'string' && !ctx.config.outbound.disabled) {
      try {
        outbound.check(address);
      } catch (err) {
        throw badAddress(err);
      }
    }
    return parsed;
  };
  const checkSecret = (kind: ConnectionKind, value: string | null | undefined) => {
    if (kind === 'webhook' && value && (Buffer.from(value, 'base64').length < 16 || !/^[A-Za-z0-9+/]+=*$/.test(value))) throw badRequest('signing_key', 'The signing key must be at least 16 bytes in base64');
  };
  routes.add({
    method: 'GET', path: '/connections', tag: 'Connections', access: 'view', summary: 'Connections, without their credentials', response: z.array(Connection),
    description: 'Administrators see the settings. Auditors see them with only the host of an address and without the values of extra headers, because the rest may be secret. Others see the names and kinds.',
    handler: async ({ auth }) => (await many<ConnectionRow>(db, 'SELECT * FROM connections WHERE org_id = $1 ORDER BY name', [auth.orgId])).map((r) => ({ ...shown(r), config: can(auth.role, 'admin') ? r.config : can(auth.role, 'inspect') ? withoutSecrets(r.config) : {} })),
  });
  routes.add({
    method: 'POST', path: '/connections', tag: 'Connections', access: 'admin', summary: 'Add a connection', status: 201,
    body: z.strictObject({ name, kind: z.enum(kinds), config: Anything.default({}), secret, enabled: z.boolean().default(true), requireApproval: z.boolean().default(false) }), response: Connection,
    handler: async ({ auth, body }) => {
      const config = checked(body.kind, body.config);
      checkSecret(body.kind, body.secret);
      const row = await unique(() =>
        db.transaction(async (tx) => {
          const r = (await one<ConnectionRow>(tx, 'INSERT INTO connections (org_id, name, kind, config, enabled, require_approval, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING *', [auth.orgId, body.name, body.kind, json(config), body.enabled, body.requireApproval, now()]))!;
          if (!body.secret) return r;
          return (await one<ConnectionRow>(tx, 'UPDATE connections SET secret = $2 WHERE id = $1 RETURNING *', [r.id, box.seal(body.secret, secretContext('connections', r.id))]))!;
        }),
      );
      await audit(db, now(), auth, 'connection.created', row, { kind: row.kind });
      return shown(row);
    },
  });
  routes.add({
    method: 'PATCH', path: '/connections/{id}', tag: 'Connections', access: 'admin', summary: 'Change a connection', params: ID,
    description: 'A credential that is left out stays as it was, except when the address changes: then it has to be given again. null removes it.',
    body: z.strictObject({ name: name.optional(), config: Anything.optional(), secret, enabled: z.boolean().optional(), requireApproval: z.boolean().optional() }), response: Connection,
    handler: async ({ auth, params, body }) => {
      const old = await one<ConnectionRow>(db, 'SELECT * FROM connections WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!old) throw notFound();
      const config = body.config ? checked(old.kind, body.config) : old.config;
      checkSecret(old.kind, body.secret);
      const origin = (c: Record<string, unknown>) => {
        const address = c.baseUrl ?? c.url;
        return typeof address === 'string' ? new URL(address).origin : '';
      };
      // Otherwise the stored credential could be sent to a new address that someone chose.
      if (old.secret && body.secret === undefined && origin(config) !== origin(old.config)) throw badRequest('secret_again', 'Give the credential again when the address changes');
      const sealed = body.secret === undefined ? old.secret : body.secret === null ? null : box.seal(body.secret, secretContext('connections', old.id));
      const row = await unique(() =>
        one<ConnectionRow>(db, 'UPDATE connections SET name = $3, config = $4, secret = $5, enabled = $6, require_approval = $7, updated_at = $8 WHERE org_id = $1 AND id = $2 RETURNING *', [
          auth.orgId, old.id, body.name ?? old.name, json(config), sealed, body.enabled ?? old.enabled, body.requireApproval ?? old.require_approval, now(),
        ]),
      );
      await audit(db, now(), auth, 'connection.changed', row!, { fields: Object.keys(body) });
      return shown(row!);
    },
  });
  routes.add({
    method: 'DELETE', path: '/connections/{id}', tag: 'Connections', access: 'admin', summary: 'Delete a connection and its credential', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const used = await one(db, "SELECT 1 FROM organizations WHERE id = $1 AND settings->>'defaultConnectionId' = $2", [auth.orgId, params.id]);
      if (used) throw conflict('default_connection', 'Choose another default AI connection first');
      const row = await unique(() => one<{ id: string; name: string }>(db, 'DELETE FROM connections WHERE org_id = $1 AND id = $2 RETURNING id, name', [auth.orgId, params.id]));
      if (!row) throw notFound();
      await audit(db, now(), auth, 'connection.deleted', row);
      return okay;
    },
  });
  routes.add({
    method: 'POST', path: '/connections/{id}/test', tag: 'Connections', access: 'admin', summary: 'Try a connection', params: ID,
    description: 'Asks an AI provider for its models, and RAG Quality Studio whether the token is valid and may start runs. Other kinds of connections are not tried, because a request could have an effect.',
    response: z.object({ ok: z.boolean(), models: z.array(z.string()).optional(), expiresAt: z.string().nullable().optional(), code: z.string().optional(), message: z.string().optional(), details: Anything.optional() }),
    handler: async ({ auth, params }) => {
      const row = await one<ConnectionRow>(db, 'SELECT * FROM connections WHERE org_id = $1 AND id = $2', [auth.orgId, params.id]);
      if (!row) throw notFound();
      const studio = row.kind === 'rag-quality';
      if (!studio && !AI_KINDS.includes(row.kind)) throw badRequest('connection_kind', 'Only AI connections and RAG Quality Studio can be tried');
      try {
        if (studio) {
          const token = row.secret ? box.open(row.secret, secretContext('connections', row.id)) : undefined;
          const { program } = await ragQualityStudio(outbound, { baseUrl: String(row.config.baseUrl), ...(token ? { token } : {}) }).info(AbortSignal.timeout(20_000));
          return { ok: true, expiresAt: program?.expiresAt ?? null };
        }
        return { ok: true, models: (await aiConnection(row, outbound, box).provider.models(AbortSignal.timeout(20_000))).slice(0, 500) };
      } catch (err) {
        return asProblem(err);
      }
    },
  });

  // Agents

  interface AgentRow {
    id: string;
    name: string;
    description: string;
    definition: Record<string, unknown>;
    revision: number;
    enabled: boolean;
  }
  const Agent = z.object({ id: z.uuid(), name: z.string(), description: z.string(), definition: AgentDefinitionSchema, revision: z.number(), enabled: z.boolean() });
  const agentFields = 'id, name, description, definition, revision, enabled';
  const AgentBody = z.strictObject({ name, description: z.string().max(1000).default(''), definition: AgentDefinitionSchema, enabled: z.boolean().default(true) });
  const checkAgent = async (orgId: string, d: z.output<typeof AgentDefinitionSchema>, own?: string) => {
    const missing = async (table: string, ids: string[]) => ids.length > 0 && (await many(db, `SELECT id FROM ${table} WHERE org_id = $1 AND id = ANY($2::uuid[])`, [orgId, ids])).length !== new Set(ids).size;
    const tools = d.tools.filter((t) => !BUILTIN_TOOLS[t]);
    if (tools.some((t) => !z.uuid().safeParse(t).success) || (await missing('mcp_tools', tools))) throw badRequest('reference', 'A tool does not exist', { field: 'tools' });
    if (await missing('collections', d.collections)) throw badRequest('reference', 'A collection does not exist', { field: 'collections' });
    if (d.delegates.includes(own ?? '') || (await missing('agents', d.delegates))) throw badRequest('reference', 'An agent does not exist', { field: 'delegates' });
    if (d.connectionId !== 'default' && (!z.uuid().safeParse(d.connectionId).success || (await missing('connections', [d.connectionId])))) throw badRequest('reference', 'The connection does not exist', { field: 'connectionId' });
  };
  routes.add({
    method: 'GET', path: '/agents', tag: 'Agents', access: 'view', summary: 'Agents', response: z.array(Agent),
    handler: ({ auth }) => many<AgentRow>(db, `SELECT ${agentFields} FROM agents WHERE org_id = $1 ORDER BY name`, [auth.orgId]),
  });
  routes.add({
    method: 'POST', path: '/agents', tag: 'Agents', access: 'edit', summary: 'Make an agent', status: 201, body: AgentBody, response: Agent,
    handler: async ({ auth, body }) => {
      await checkAgent(auth.orgId, body.definition);
      const row = (await unique(() => one<AgentRow>(db, `INSERT INTO agents (org_id, name, description, definition, enabled, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING ${agentFields}`, [auth.orgId, body.name, body.description, json(body.definition), body.enabled, now()])))!;
      await audit(db, now(), auth, 'agent.created', row);
      return row;
    },
  });
  routes.add({
    method: 'PUT', path: '/agents/{id}', tag: 'Agents', access: 'edit', summary: 'Change an agent', params: ID, body: AgentBody, response: Agent,
    description: 'Runs that have started keep the agent as it was.',
    handler: async ({ auth, params, body }) => {
      await checkAgent(auth.orgId, body.definition, params.id);
      const row = await unique(() => one<AgentRow>(db, `UPDATE agents SET name = $3, description = $4, definition = $5, enabled = $6, updated_at = $7, revision = revision + 1 WHERE org_id = $1 AND id = $2 RETURNING ${agentFields}`, [auth.orgId, params.id, body.name, body.description, json(body.definition), body.enabled, now()]));
      if (!row) throw notFound();
      await audit(db, now(), auth, 'agent.changed', row, { revision: row.revision });
      return row;
    },
  });
  routes.add({
    method: 'DELETE', path: '/agents/{id}', tag: 'Agents', access: 'edit', summary: 'Delete an agent', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const row = await one<AgentRow>(db, 'DELETE FROM agents WHERE org_id = $1 AND id = $2 RETURNING id, name', [auth.orgId, params.id]);
      if (!row) throw notFound();
      await audit(db, now(), auth, 'agent.deleted', row);
      return okay;
    },
  });

  // MCP

  interface ServerRow {
    id: string;
    name: string;
    url: string;
    secret: string | null;
    enabled: boolean;
    inventory: Inventory;
    refreshed_at: Date | null;
  }
  const Tool = z.object({
    id: z.uuid(), name: z.string(), title: z.string(), description: z.string(), inputSchema: Anything, enabled: z.boolean(), requireApproval: z.boolean(),
    allowedIn: z.array(z.enum(['workflow', 'agent'])), changed: z.boolean(), missing: z.boolean(),
  });
  const Server = z.object({ id: z.uuid(), name: z.string(), url: z.string(), hasSecret: z.boolean(), enabled: z.boolean(), refreshedAt: z.date().nullable(), instructions: z.string(), resources: z.number(), prompts: z.number(), tools: z.array(Tool) });
  const toolFields = 'id, name, title, description, input_schema AS "inputSchema", enabled, require_approval AS "requireApproval", allowed_in AS "allowedIn", changed, missing';
  const showServer = async (r: ServerRow) => ({
    id: r.id, name: r.name, url: r.url, hasSecret: r.secret !== null, enabled: r.enabled, refreshedAt: r.refreshed_at,
    instructions: r.inventory.instructions ?? '', resources: r.inventory.resources?.length ?? 0, prompts: r.inventory.prompts?.length ?? 0,
    tools: await many(db, `SELECT ${toolFields} FROM mcp_tools WHERE server_id = $1 ORDER BY name`, [r.id]),
  });
  /** Stores what a server offers. New and changed tools are off until an administrator turns them on. */
  const store = async (orgId: string, serverId: string, inventory: Inventory) =>
    db.transaction(async (tx) => {
      await tx.query('UPDATE mcp_servers SET inventory = $3, refreshed_at = $4 WHERE org_id = $1 AND id = $2', [orgId, serverId, json(inventory), now()]);
      const old = await many<{ id: string; name: string; description: string; input_schema: unknown }>(tx, 'SELECT id, name, description, input_schema FROM mcp_tools WHERE server_id = $1', [serverId]);
      const names = new Set<string>();
      for (const t of inventory.tools) {
        if (names.has(t.name)) continue;
        names.add(t.name);
        const schema = t.inputSchema ?? { type: 'object' };
        const before = old.find((o) => o.name === t.name);
        if (!before) {
          await tx.query('INSERT INTO mcp_tools (org_id, server_id, name, title, description, input_schema) VALUES ($1, $2, $3, $4, $5, $6)', [orgId, serverId, t.name, t.title ?? '', t.description ?? '', json(schema)]);
        } else {
          const same = before.description === (t.description ?? '') && canonical(before.input_schema) === canonical(schema);
          await tx.query('UPDATE mcp_tools SET title = $2, description = $3, input_schema = $4, missing = false, changed = changed OR $5, enabled = enabled AND NOT $5 WHERE id = $1', [before.id, t.title ?? '', t.description ?? '', json(schema), !same]);
        }
      }
      await tx.query('UPDATE mcp_tools SET missing = true WHERE server_id = $1 AND name <> ALL($2)', [serverId, [...names]]);
    });
  const serverOf = async (orgId: string, id: string) => {
    const row = await one<ServerRow>(db, 'SELECT * FROM mcp_servers WHERE org_id = $1 AND id = $2', [orgId, id]);
    if (!row) throw notFound();
    return row;
  };
  const checkUrl = (url: string) => {
    if (!url || ctx.config.outbound.disabled) return;
    try {
      outbound.check(url);
    } catch (err) {
      throw badAddress(err);
    }
  };
  const mcpUrl = z.union([z.literal(''), z.url().max(500)]);
  routes.add({
    method: 'GET', path: '/mcp/servers', tag: 'MCP', access: 'view', summary: 'MCP servers and their tools', response: z.array(Server),
    handler: async ({ auth }) => {
      const rows = await many<ServerRow>(db, 'SELECT * FROM mcp_servers WHERE org_id = $1 ORDER BY name', [auth.orgId]);
      return Promise.all(rows.map(async (r) => ({ ...(await showServer(r)), ...(can(auth.role, 'admin') ? {} : { url: can(auth.role, 'inspect') ? hostOnly(r.url) : '' }) })));
    },
  });
  routes.add({
    method: 'POST', path: '/mcp/servers', tag: 'MCP', access: 'admin', summary: 'Register an MCP server', status: 201,
    description: 'Only servers with an address (Streamable HTTP). The inventory, in the input format of mcp-capability-registry, can be given for reviewing the tools before the server is ever contacted.',
    body: z.strictObject({ name, url: mcpUrl.default(''), secret, inventory: InventorySchema.optional() }), response: Server,
    handler: async ({ auth, body }) => {
      checkUrl(body.url);
      const row = (await unique(() => one<ServerRow>(db, 'INSERT INTO mcp_servers (org_id, name, url, created_at) VALUES ($1, $2, $3, $4) RETURNING *', [auth.orgId, body.name, body.url, now()])))!;
      if (body.secret) await db.query('UPDATE mcp_servers SET secret = $2 WHERE id = $1', [row.id, box.seal(body.secret, secretContext('mcp_servers', row.id))]);
      if (body.inventory) await store(auth.orgId, row.id, body.inventory);
      await audit(db, now(), auth, 'mcp_server.created', row);
      return showServer(await serverOf(auth.orgId, row.id));
    },
  });
  routes.add({
    method: 'PATCH', path: '/mcp/servers/{id}', tag: 'MCP', access: 'admin', summary: 'Change an MCP server or turn it on or off', params: ID,
    body: z.strictObject({ name: name.optional(), url: mcpUrl.optional(), secret, enabled: z.boolean().optional(), inventory: InventorySchema.optional() }), response: Server,
    handler: async ({ auth, params, body }) => {
      const old = await serverOf(auth.orgId, params.id);
      if (body.url !== undefined) checkUrl(body.url);
      const url = body.url ?? old.url;
      if (old.secret && body.secret === undefined && (url ? new URL(url).origin : '') !== (old.url ? new URL(old.url).origin : '')) throw badRequest('secret_again', 'Give the credential again when the address changes');
      const sealed = body.secret === undefined ? old.secret : body.secret === null ? null : box.seal(body.secret, secretContext('mcp_servers', old.id));
      await unique(() => db.query('UPDATE mcp_servers SET name = $2, url = $3, secret = $4, enabled = $5 WHERE id = $1', [old.id, body.name ?? old.name, url, sealed, body.enabled ?? old.enabled]));
      if (body.inventory) await store(auth.orgId, old.id, body.inventory);
      await audit(db, now(), auth, 'mcp_server.changed', { id: old.id, name: body.name ?? old.name }, { fields: Object.keys(body) });
      return showServer(await serverOf(auth.orgId, old.id));
    },
  });
  routes.add({
    method: 'DELETE', path: '/mcp/servers/{id}', tag: 'MCP', access: 'admin', summary: 'Delete an MCP server and its tools', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const old = await serverOf(auth.orgId, params.id);
      await db.query('DELETE FROM mcp_servers WHERE id = $1', [old.id]);
      await audit(db, now(), auth, 'mcp_server.deleted', old);
      return okay;
    },
  });
  routes.add({
    method: 'POST', path: '/mcp/servers/{id}/refresh', tag: 'MCP', access: 'admin', summary: 'Ask the server what it offers now', params: ID,
    description: 'Calls no tool. New and changed tools stay off until someone turns them on.',
    response: z.object({ ok: z.boolean(), code: z.string().optional(), message: z.string().optional(), details: Anything.optional(), server: Server.optional() }),
    handler: async ({ auth, params }) => {
      const row = await serverOf(auth.orgId, params.id);
      if (!row.url) throw badRequest('bad_url', 'The server has no address');
      try {
        const token = row.secret ? box.open(row.secret, secretContext('mcp_servers', row.id)) : undefined;
        await store(auth.orgId, row.id, await discover(outbound, { url: row.url, ...(token ? { token } : {}) }, AbortSignal.timeout(40_000)));
      } catch (err) {
        return asProblem(mcpError(err));
      }
      await audit(db, now(), auth, 'mcp_server.refreshed', row);
      return { ok: true, server: await showServer(await serverOf(auth.orgId, row.id)) };
    },
  });
  routes.add({
    method: 'GET', path: '/mcp/servers/{id}/inventory', tag: 'MCP', access: 'inspect', summary: 'The inventory, in the input format of mcp-capability-registry', params: ID, response: InventorySchema,
    handler: async ({ auth, params }) => (await serverOf(auth.orgId, params.id)).inventory,
  });
  routes.add({
    method: 'PATCH', path: '/mcp/tools/{id}', tag: 'MCP', access: 'admin', summary: 'Turn a tool on or off, and say where it may be used and whether a person must allow each call', params: ID,
    body: z.strictObject({ enabled: z.boolean().optional(), requireApproval: z.boolean().optional(), allowedIn: z.array(z.enum(['workflow', 'agent'])).max(2).optional() }), response: Tool,
    handler: async ({ auth, params, body }) => {
      const row = await one<{ id: string; name: string }>(
        db,
        `UPDATE mcp_tools SET enabled = coalesce($3, enabled), require_approval = coalesce($4, require_approval), allowed_in = coalesce($5, allowed_in), changed = CASE WHEN $3 THEN false ELSE changed END
          WHERE org_id = $1 AND id = $2 RETURNING ${toolFields}`,
        [auth.orgId, params.id, body.enabled ?? null, body.requireApproval ?? null, body.allowedIn ?? null],
      );
      if (!row) throw notFound();
      await audit(db, now(), auth, 'mcp_tool.changed', row, { ...body });
      return row;
    },
  });
  routes.add({
    method: 'GET', path: '/tool-calls', tag: 'MCP', access: 'view', summary: 'Calls of tools by agents and workflows, the newest first',
    description: 'Sensitive values are hidden.',
    query: z.strictObject({ ...LIST, status: z.enum(['', 'ok', 'error', 'denied', 'rejected', 'simulated']).default(''), runId: z.uuid().optional() }),
    response: z.object({ total: z.number(), items: z.array(z.object({ id: z.uuid(), runId: z.uuid(), agent: z.string().nullable(), tool: z.string(), arguments: z.unknown(), status: z.string(), result: z.unknown(), durationMs: z.number().nullable(), at: z.date(), workflow: z.string() })) }),
    handler: async ({ auth, query }) => {
      const where = "c.org_id = $1 AND ($2 = '' OR c.status = $2) AND ($3::uuid IS NULL OR c.run_id = $3)";
      const values = [auth.orgId, query.status, query.runId ?? null];
      const items = await many<{ arguments: unknown; result: unknown }>(
        db,
        `SELECT c.id, c.run_id AS "runId", c.agent, c.tool, c.arguments, c.status, c.result, c.duration_ms AS "durationMs", c.at, w.name AS workflow
           FROM tool_calls c JOIN runs r ON r.id = c.run_id JOIN workflows w ON w.id = r.workflow_id WHERE ${where} ORDER BY c.at DESC, c.id DESC LIMIT $4 OFFSET $5`,
        [...values, query.limit, query.offset],
      );
      return { total: (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM tool_calls c WHERE ${where}`, values))!.n, items: items.map((i) => ({ ...i, arguments: redact(i.arguments), result: redact(i.result) })) };
    },
  });

  // Knowledge

  const Collection = z.object({ id: z.uuid(), name: z.string(), description: z.string(), connectionId: z.uuid(), model: z.string(), sources: z.array(z.object({ source: z.string(), passages: z.number() })) });
  const collections = (orgId: string, id: string | null) =>
    many(
      db,
      `SELECT c.id, c.name, c.description, c.connection_id AS "connectionId", c.model,
              coalesce((SELECT jsonb_agg(jsonb_build_object('source', s.source, 'passages', s.n) ORDER BY s.source) FROM (SELECT source, count(*)::int AS n FROM passages p WHERE p.collection_id = c.id GROUP BY source) s), '[]') AS sources
         FROM collections c WHERE c.org_id = $1 AND ($2::uuid IS NULL OR c.id = $2) ORDER BY c.name`,
      [orgId, id],
    );
  const ai = aiAccess(db, outbound, box, false);
  const embedding = (key: string) => ({ key, timeoutMs: 120_000, signal: AbortSignal.timeout(180_000) });
  const asHttp = (err: unknown): never => {
    if (err instanceof StepError || err instanceof OutboundError) throw badRequest(err.code, err.message, err.details);
    throw err;
  };
  routes.add({ method: 'GET', path: '/collections', tag: 'Knowledge', access: 'view', summary: 'Knowledge collections and their sources', response: z.array(Collection), handler: ({ auth }) => collections(auth.orgId, null) });
  routes.add({
    method: 'POST', path: '/collections', tag: 'Knowledge', access: 'edit', summary: 'Make a knowledge collection', status: 201,
    description: 'The connection makes the embeddings. Without one, the default AI connection is used.',
    body: z.strictObject({ name, description: z.string().max(1000).default(''), connectionId: z.uuid().optional(), model: z.string().trim().max(200).default('') }), response: Collection,
    handler: async ({ auth, body }) => {
      const connection = await ai.open(auth.orgId, body.connectionId ?? 'default').catch(asHttp);
      const row = (await unique(() => one<{ id: string; name: string }>(db, 'INSERT INTO collections (org_id, name, description, connection_id, model, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name', [auth.orgId, body.name, body.description, connection!.id, body.model, now()])))!;
      await audit(db, now(), auth, 'collection.created', row);
      return (await collections(auth.orgId, row.id))[0];
    },
  });
  routes.add({
    method: 'DELETE', path: '/collections/{id}', tag: 'Knowledge', access: 'edit', summary: 'Delete a collection and its passages', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const row = await one<{ id: string; name: string }>(db, 'DELETE FROM collections WHERE org_id = $1 AND id = $2 RETURNING id, name', [auth.orgId, params.id]);
      if (!row) throw notFound();
      await audit(db, now(), auth, 'collection.deleted', row);
      return okay;
    },
  });
  routes.add({
    method: 'POST', path: '/collections/{id}/sources', tag: 'Knowledge', access: 'edit', summary: 'Add a document or a text to a collection', params: ID,
    description: 'A source with the same name is replaced.',
    body: z.union([z.strictObject({ documentId: z.uuid() }), z.strictObject({ source: name, text: z.string().min(1).max(2_000_000) })]), response: z.object({ passages: z.number() }),
    handler: async ({ auth, params, body }) => {
      const { source, text } = 'documentId' in body ? await documentText(db, auth.orgId, body.documentId).then((d) => ({ source: d.name, text: d.text })).catch(asHttp) as { source: string; text: string } : body;
      const passages = await addToCollection(db, ai, auth.orgId, params.id, source, text, embedding(`collection:${params.id}`)).catch(asHttp);
      await audit(db, now(), auth, 'collection.source_added', { id: params.id, name: source });
      return { passages };
    },
  });
  routes.add({
    method: 'DELETE', path: '/collections/{id}/sources', tag: 'Knowledge', access: 'edit', summary: 'Remove a source from a collection', params: ID, query: z.strictObject({ source: z.string().min(1).max(200) }), response: Ok,
    handler: async ({ auth, params, query }) => {
      const { rowCount } = await db.query('DELETE FROM passages WHERE org_id = $1 AND collection_id = $2 AND source = $3', [auth.orgId, params.id, query.source]);
      if (!rowCount) throw notFound();
      await audit(db, now(), auth, 'collection.source_removed', { id: params.id, name: query.source });
      return okay;
    },
  });
  routes.add({
    method: 'POST', path: '/collections/{id}/search', tag: 'Knowledge', access: 'run', summary: 'Search a collection', params: ID,
    body: z.strictObject({ question: z.string().trim().min(1).max(4000), topK: z.number().int().min(1).max(50).default(5) }),
    response: z.object({ passages: z.array(z.object({ id: z.string(), source: z.string(), text: z.string(), score: z.number() })) }),
    handler: async ({ auth, params, body }) => {
      const found = await searchCollection(db, ai, auth.orgId, params.id, body.question, body.topK, embedding(`search:${params.id}`)).catch(asHttp);
      return { passages: found!.passages };
    },
  });
  routes.add({
    method: 'POST', path: '/collections/{id}/evaluate', tag: 'Knowledge', access: 'run', summary: 'Search in the contract rag-evaluation/1', params: ID,
    description: 'For rag-quality-studio: give this address and an API key as its REST endpoint to measure how well the collection finds the right passages. Gives no written answer.',
    body: z.looseObject({ contract: z.literal('rag-evaluation/1'), question: z.string().min(1).max(4000), topK: z.number().int().min(1).max(100).default(10) }),
    response: z.object({ retrieved: z.array(z.object({ id: z.string(), rank: z.number(), score: z.number() })), answer: z.null(), citations: z.array(z.object({ id: z.string() })), abstained: z.boolean() }),
    handler: async ({ auth, params, body }) => {
      const found = await searchCollection(db, ai, auth.orgId, params.id, body.question, body.topK, embedding(`search:${params.id}`)).catch(asHttp);
      return { retrieved: found!.passages.map((p, i) => ({ id: p.id, rank: i + 1, score: p.score })), answer: null, citations: [], abstained: found!.passages.length === 0 };
    },
  });
}
