import { asNumber, asText, inputsOf, nodeType, validateDefinition, type ConnectionKind, type Definition, type InputField, type Issue, type Requirement, type Resources } from '@awt/shared';
import { many, one, type Queryable } from '../db/database.ts';
import { badRequest } from '../errors.ts';
import { documentIds, findDocuments } from './documents.ts';

export async function resourcesOf(db: Queryable, orgId: string): Promise<Resources> {
  const list = <T extends object>(sql: string) => many<T>(db, sql, [orgId]);
  return {
    connections: await list<{ id: string; kind: ConnectionKind; enabled: boolean }>('SELECT id, kind, enabled FROM connections WHERE org_id = $1'),
    agents: await list('SELECT id, enabled FROM agents WHERE org_id = $1'),
    workflows: await list('SELECT id, true AS enabled FROM workflows WHERE org_id = $1 AND published_version_id IS NOT NULL AND archived_at IS NULL'),
    collections: await list('SELECT id, true AS enabled FROM collections WHERE org_id = $1'),
    tools: await list("SELECT t.id, t.enabled AND s.enabled AND NOT t.missing AND 'workflow' = ANY(t.allowed_in) AS enabled FROM mcp_tools t JOIN mcp_servers s ON s.id = t.server_id WHERE t.org_id = $1"),
  };
}

export async function validateFor(db: Queryable, orgId: string, definition: Definition, workflowId?: string): Promise<Issue[]> {
  const issues = validateDefinition(definition, await resourcesOf(db, orgId));
  for (const n of definition.nodes) {
    if (workflowId && n.type === 'flow.subworkflow' && n.config.workflowId === workflowId) issues.push({ severity: 'error', code: 'cycle', nodeId: n.id, field: 'workflowId' });
  }
  return issues;
}

/** What a workflow uses, by name, for the exported file. */
export async function requirementsOf(db: Queryable, orgId: string, definition: Definition): Promise<Requirement[]> {
  const tables = { connection: 'connections', agent: 'agents', workflow: 'workflows', collection: 'collections', tool: 'mcp_tools' } as const;
  const found = new Map<string, Requirement>();
  for (const n of definition.nodes) {
    for (const f of nodeType(n.type)?.fields ?? []) {
      const table = tables[f.kind as keyof typeof tables];
      const id = n.config[f.key];
      if (!table || typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || found.has(id)) continue;
      const row = await one<{ name: string }>(db, `SELECT name FROM ${table} WHERE org_id = $1 AND id = $2`, [orgId, id]);
      if (row) found.set(id, { kind: f.kind as Requirement['kind'], id, name: row.name });
    }
  }
  return [...found.values()];
}

/**
 * Fits an imported definition to this organisation: a thing with the same id stays, one with the same name replaces it,
 * and what is not found is cleared, so that the editor shows where to choose.
 */
export async function fitReferences(db: Queryable, orgId: string, definition: Definition, requires: Requirement[]): Promise<Requirement[]> {
  const tables = { connection: 'connections', agent: 'agents', workflow: 'workflows', collection: 'collections', tool: 'mcp_tools' } as const;
  const missing: Requirement[] = [];
  for (const n of definition.nodes) {
    for (const f of nodeType(n.type)?.fields ?? []) {
      const table = tables[f.kind as keyof typeof tables];
      const id = n.config[f.key];
      if (!table || typeof id !== 'string' || id === '' || id === 'default') continue;
      const required = requires.find((r) => r.id === id && r.kind === f.kind);
      const row =
        (/^[0-9a-f-]{36}$/.test(id) ? await one<{ id: string }>(db, `SELECT id FROM ${table} WHERE org_id = $1 AND id = $2`, [orgId, id]) : null) ??
        (required ? await one<{ id: string }>(db, `SELECT id FROM ${table} WHERE org_id = $1 AND name = $2 LIMIT 1`, [orgId, required.name]) : null);
      if (row) n.config[f.key] = row.id;
      else {
        n.config[f.key] = '';
        missing.push(required ?? { kind: f.kind as Requirement['kind'], id, name: '' });
      }
    }
  }
  return missing;
}

/** Checks what a run is given against the inputs of the workflow, and turns ids of documents into documents. */
export async function checkInputs(db: Queryable, orgId: string, definition: Definition, raw: Record<string, unknown>): Promise<Record<string, unknown>> {
  const problems: { field: string; problem: string }[] = [];
  const out: Record<string, unknown> = {};
  for (const f of inputsOf(definition)) {
    const given = Object.hasOwn(raw, f.name) ? raw[f.name] : undefined;
    const value = given === undefined || given === null || given === '' ? f.default : given;
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
      if (f.required) problems.push({ field: f.name, problem: 'required' });
      out[f.name] = f.type === 'files' ? [] : null;
      continue;
    }
    const read = await readInput(db, orgId, f, value);
    if (read === undefined) problems.push({ field: f.name, problem: 'type' });
    else out[f.name] = read;
  }
  if (problems.length > 0) throw badRequest('input', 'The inputs are not valid', problems);
  if (JSON.stringify(out).length > 5_000_000) throw badRequest('input_size', 'The inputs are too large');
  return out;
}

async function readInput(db: Queryable, orgId: string, f: InputField, value: unknown): Promise<unknown> {
  switch (f.type) {
    case 'text':
    case 'longtext':
      return asText(value);
    case 'number':
      return asNumber(value) ?? undefined;
    case 'boolean':
      return typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : undefined;
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(asText(value)) && !Number.isNaN(Date.parse(asText(value))) ? value : undefined;
    case 'json':
      if (typeof value !== 'string') return value;
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return undefined;
      }
    case 'file':
    case 'files': {
      const ids = documentIds(value);
      const found = await findDocuments(db, orgId, ids);
      if (ids.length === 0 || found.length !== ids.length || ids.length > 100 || (f.type === 'file' && ids.length !== 1)) return undefined;
      return f.type === 'file' ? found[0] : found;
    }
  }
}

/** Keeps the draft as it is now for one test run. The same draft gives the same version. */
export async function testVersion(tx: Queryable, orgId: string, workflow: { id: string; revision: number; draft: Definition }, userId: string | null, now: Date): Promise<string> {
  const row = await one<{ id: string }>(
    tx,
    `INSERT INTO workflow_versions (org_id, workflow_id, number, kind, definition, created_by, created_at) VALUES ($1, $2, $3, 'test', $4, $5, $6)
     ON CONFLICT (workflow_id, kind, number) DO UPDATE SET note = workflow_versions.note RETURNING id`,
    [orgId, workflow.id, workflow.revision, JSON.stringify(workflow.draft), userId, now],
  );
  return row!.id;
}
