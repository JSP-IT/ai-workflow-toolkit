import { type Definition } from '@awt/shared';
import { many, one, type Queryable } from '../db/database.ts';
import type { AgentDefinition } from '../services/agents.ts';
import type { Pins } from './types.ts';

/** The agents that a definition names. Agents that these can ask are added when the pins are made. */
export const agentsIn = (d: Definition): string[] => d.nodes.filter((n) => n.type === 'ai.agent').map((n) => String(n.config.agentId ?? ''));
export const workflowsIn = (d: Definition): string[] => d.nodes.filter((n) => n.type === 'flow.subworkflow').map((n) => String(n.config.workflowId ?? ''));

const isId = (v: string) => /^[0-9a-f-]{36}$/.test(v);

/**
 * Fixes, at the start of a run, everything that people can edit and that the run will use: the agents and the published
 * versions of the other workflows, also those that these use. Later edits do not touch a run that has begun. Connections
 * and permissions of tools are not fixed on purpose, so that turning one off works at once.
 */
export async function resolvePins(db: Queryable, orgId: string, workflowId: string, definition: Definition): Promise<Pins> {
  const pins: Pins = { agents: {}, workflows: {} };
  const agents = agentsIn(definition);
  const queue = workflowsIn(definition);
  const seen = new Set([workflowId]);
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (!isId(id) || pins.workflows[id]) continue;
    const row = await one<{ id: string; definition: Definition }>(
      db,
      'SELECT v.id, v.definition FROM workflows w JOIN workflow_versions v ON v.id = w.published_version_id WHERE w.org_id = $1 AND w.id = $2 AND w.archived_at IS NULL',
      [orgId, id],
    );
    if (!row) continue;
    pins.workflows[id] = row.id;
    if (seen.has(id)) continue;
    seen.add(id);
    agents.push(...agentsIn(row.definition));
    queue.push(...workflowsIn(row.definition));
  }
  let wanted = [...new Set(agents)].filter(isId);
  while (wanted.length > 0) {
    const rows = await many<{ id: string; name: string; revision: number; definition: AgentDefinition }>(
      db,
      'SELECT id, name, revision, definition FROM agents WHERE org_id = $1 AND enabled AND id = ANY($2)',
      [orgId, wanted],
    );
    for (const r of rows) pins.agents[r.id] = r;
    wanted = [...new Set(rows.flatMap((r) => r.definition.delegates))].filter((id) => !pins.agents[id]);
  }
  return pins;
}
