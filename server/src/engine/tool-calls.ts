import { json } from '../db/database.ts';
import { StepError } from '../errors.ts';
import { callTool, mcpError, type ToolAnswer } from '../services/mcp.ts';
import { secretContext } from '../services/connections.ts';
import type { ToolRow } from '../services/tools.ts';
import { performOnce } from './external.ts';
import type { StepContext } from './types.ts';

export type ToolStatus = 'ok' | 'error' | 'denied' | 'rejected' | 'simulated';

export async function recordToolCall(
  c: StepContext,
  t: { agent?: string; tool: string; arguments: unknown; status: ToolStatus; result?: unknown; startedAt?: Date },
): Promise<void> {
  const now = c.now();
  await c.db.query(
    'INSERT INTO tool_calls (org_id, run_id, step_id, agent, tool, arguments, status, result, duration_ms, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
    [c.run.org_id, c.run.id, c.step.id, t.agent ?? null, t.tool.slice(0, 300), json(t.arguments ?? {}), t.status, json(t.result), t.startedAt ? now.getTime() - t.startedAt.getTime() : null, now],
  );
}

/** Calls an MCP tool that has already been allowed. The answer is stored first, so a restart does not call it twice. */
export async function useMcpTool(c: StepContext, tool: ToolRow, args: Record<string, unknown>, options: { agent?: string; suffix?: string }): Promise<ToolAnswer> {
  const name = `${tool.server_name}: ${tool.name}`;
  const startedAt = c.now();
  if (c.run.dry_run) {
    const simulated: ToolAnswer = { text: `Dry run: ${tool.name} was not called.`, data: null, isError: false };
    await recordToolCall(c, { agent: options.agent, tool: name, arguments: args, status: 'simulated', startedAt });
    return simulated;
  }
  try {
    const answer = (await performOnce(c, { target: name, repeatable: false, ...(options.suffix ? { suffix: options.suffix } : {}) }, async () => {
      try {
        const token = tool.secret ? c.box.open(tool.secret, secretContext('mcp_servers', tool.server_id)) : undefined;
        return { effect: 'done', result: await callTool(c.outbound, { url: tool.url, ...(token ? { token } : {}) }, tool.name, args, c.timeoutMs, c.signal) };
      } catch (err) {
        const error = mcpError(err);
        // Refused before any connection: nothing has happened. Anything else may have reached the server.
        const certain = ['blocked_address', 'blocked_host', 'https_required', 'bad_url', 'disabled'].includes(error.code);
        return { effect: certain ? 'certain_failure' : 'unknown', error };
      }
    })) as ToolAnswer;
    await recordToolCall(c, { agent: options.agent, tool: name, arguments: args, status: answer.isError ? 'error' : 'ok', result: { text: answer.text.slice(0, 20_000), data: answer.data }, startedAt });
    return answer;
  } catch (err) {
    const error = err instanceof StepError ? err : new StepError('mcp', 'The tool failed');
    await recordToolCall(c, { agent: options.agent, tool: name, arguments: args, status: 'error', result: { code: error.code, message: error.message }, startedAt });
    throw error;
  }
}
