import { one, type Queryable } from '../db/database.ts';
import { StepError } from '../errors.ts';

export interface ToolRow {
  id: string;
  server_id: string;
  server_name: string;
  name: string;
  title: string;
  description: string;
  input_schema: Record<string, unknown>;
  enabled: boolean;
  require_approval: boolean;
  allowed_in: string[];
  missing: boolean;
  server_enabled: boolean;
  url: string;
  secret: string | null;
}

/** The tool as it is allowed right now. Read again before every call, so turning a tool off takes effect at once. */
export async function allowedTool(db: Queryable, orgId: string, id: string, use: 'workflow' | 'agent'): Promise<ToolRow> {
  const row = /^[0-9a-f-]{36}$/.test(id)
    ? await one<ToolRow>(
        db,
        `SELECT t.*, s.name AS server_name, s.enabled AS server_enabled, s.url, s.secret FROM mcp_tools t JOIN mcp_servers s ON s.id = t.server_id
          WHERE t.org_id = $1 AND t.id = $2`,
        [orgId, id],
      )
    : null;
  if (!row) throw new StepError('tool_missing', 'The tool no longer exists');
  if (!row.server_enabled) throw new StepError('tool_disabled', `The server ${row.server_name} is turned off`);
  if (!row.enabled || row.missing) throw new StepError('tool_disabled', `The tool ${row.name} is turned off`);
  if (!row.allowed_in.includes(use)) throw new StepError('tool_not_allowed', `The tool ${row.name} is not allowed ${use === 'agent' ? 'for agents' : 'in workflows'}`);
  if (!row.url) throw new StepError('tool_disabled', `The server ${row.server_name} has no address`);
  return row;
}
