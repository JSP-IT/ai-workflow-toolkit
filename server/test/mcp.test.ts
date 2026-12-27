import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { cleanup, flow, node, publish, runNow, show, start, step, world, type Org, type World } from './helpers.ts';

/** A real server made with the official SDK. */
let version = 1;
const called: unknown[] = [];
const authorization: (string | undefined)[] = [];
const http = createServer((req, res) => {
  authorization.push(req.headers.authorization);
  const server = new McpServer({ name: 'stock', version: `${version}.0.0` }, { instructions: 'Look before you reserve.' });
  server.registerTool('look', { description: 'Looks up a product', inputSchema: { sku: z.string() }, outputSchema: { count: z.number() } }, async ({ sku }) => {
    called.push({ look: sku });
    return { content: [{ type: 'text', text: `${sku}: 5` }], structuredContent: { count: 5 } };
  });
  server.registerTool('reserve', { description: version === 1 ? 'Reserves a product' : 'Reserves and pays', inputSchema: { sku: z.string() } }, async ({ sku }) => {
    called.push({ reserve: sku });
    return sku === 'none' ? { content: [{ type: 'text', text: 'Out of stock' }], isError: true } : { content: [{ type: 'text', text: 'Reserved' }] };
  });
  if (version === 1) server.registerTool('old', { description: 'Will be gone' }, async () => ({ content: [] }));
  server.registerResource('list', 'stock://list', {}, async () => ({ contents: [] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  void server.connect(transport as never).then(() => transport.handleRequest(req, res));
});
await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
cleanup(async () => void (http.closeAllConnections(), http.close()));

const w: World = await world();
const o: Org = await w.organization('Mcp');
const made = await o.admin('POST', '/mcp/servers', { name: 'Stock', url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`, secret: 'mcp-secret-value' });
const serverId = made.body.id as string;
type Tool = { id: string; name: string; enabled: boolean; changed: boolean; missing: boolean; requireApproval: boolean };
const refresh = async (): Promise<Tool[]> => {
  const res = await o.admin('POST', `/mcp/servers/${serverId}/refresh`);
  expect(res.body.ok, JSON.stringify(res.body)).toBe(true);
  return res.body.server.tools;
};
const use = async (toolId: string, sku: string) => runNow(w, o, await publish(o, `Use ${Math.random()}`, flow([start(), node('tool', 'mcp.tool', { toolId, arguments: { sku } })], 'start>tool')));

describe('MCP', () => {
  it('finds what a server offers with every tool off, and calls nothing', async () => {
    const tools = await refresh();
    expect(tools.map((t) => [t.name, t.enabled, t.requireApproval])).toEqual([['look', false, true], ['old', false, true], ['reserve', false, true]]);
    expect(authorization.every((a) => a === 'Bearer mcp-secret-value')).toBe(true);
    expect(called).toEqual([]);
    expect(JSON.stringify([made.body, (await o.admin('GET', '/mcp/servers')).body])).not.toContain('mcp-secret-value');
    const inventory = (await o.admin('GET', `/mcp/servers/${serverId}/inventory`)).body;
    expect(inventory).toMatchObject({ serverInfo: { name: 'stock' }, instructions: 'Look before you reserve.', resources: [{ uri: 'stock://list' }] });
    // The same file can be imported again, for reviewing without a connection.
    const copy = await o.admin('POST', '/mcp/servers', { name: 'Copy', inventory });
    expect(copy.body.tools).toHaveLength(3);
  });

  it('warns about a workflow that uses a tool which is off, and the step does not call it', async () => {
    const [look] = await refresh();
    const w1 = await o.editor('POST', '/workflows', { name: 'Off', definition: flow([start(), node('tool', 'mcp.tool', { toolId: look!.id })], 'start>tool') });
    expect(w1.body.issues).toMatchObject([{ severity: 'warning', nodeId: 'tool', field: 'toolId' }]);
    await o.editor('POST', `/workflows/${w1.body.id}/publish`, {});
    expect((await runNow(w, o, w1.body.id)).error.code).toBe('tool_disabled');
    expect(called).toEqual([]);
  });

  it('calls a tool after a person has allowed it, and writes the call down', async () => {
    const tools = await refresh();
    await o.admin('PATCH', `/mcp/servers/${serverId}`, { enabled: true });
    for (const t of tools) await o.admin('PATCH', `/mcp/tools/${t.id}`, { enabled: true, requireApproval: t.name !== 'look' });
    const looked = await use(tools[0]!.id, 'A1');
    expect(step(looked, 'tool').output).toEqual({ text: 'A1: 5', data: { count: 5 } });

    const run = await use(tools[2]!.id, 'B2');
    expect(run.status).toBe('waiting');
    expect(called).toEqual([{ look: 'A1' }]);
    const [approval] = (await o.operator('GET', '/approvals')).body.items;
    expect(approval).toMatchObject({ kind: 'action', data: { arguments: { sku: 'B2' } } });
    await o.operator('POST', `/approvals/${approval.id}/decide`, { decision: 'approved' });
    await w.drain();
    expect((await show(o, run.id)).status).toBe('succeeded');
    expect(called).toEqual([{ look: 'A1' }, { reserve: 'B2' }]);
    expect((await o.viewer('GET', '/tool-calls')).body.items).toMatchObject([{ tool: 'Stock: reserve', status: 'ok' }, { tool: 'Stock: look', status: 'ok' }]);
  });

  it('fails the step when the tool reports an error', async () => {
    const reserve = (await refresh())[2]!;
    await o.admin('PATCH', `/mcp/tools/${reserve.id}`, { requireApproval: false });
    expect((await use(reserve.id, 'none')).error.code).toBe('tool_error');
  });

  it('turns a tool off again when its definition changes, and marks one that is gone', async () => {
    version = 2;
    const tools = await refresh();
    expect(tools.map((t) => [t.name, t.enabled, t.changed, t.missing])).toEqual([['look', true, false, false], ['old', true, false, true], ['reserve', false, true, false]]);
  });

  it('obeys at once when a tool or its server is turned off or kept for agents', async () => {
    const look = (await refresh())[0]!;
    const id = await publish(o, 'Later off', flow([start(), node('tool', 'mcp.tool', { toolId: look.id, arguments: { sku: 'A' } })], 'start>tool'));
    await o.admin('PATCH', `/mcp/tools/${look.id}`, { allowedIn: ['agent'] });
    expect((await runNow(w, o, id)).error.code).toBe('tool_not_allowed');
    await o.admin('PATCH', `/mcp/tools/${look.id}`, { allowedIn: ['workflow'] });
    await o.admin('PATCH', `/mcp/servers/${serverId}`, { enabled: false });
    expect((await runNow(w, o, id)).error.code).toBe('tool_disabled');
  });

  it('asks for the credential again when the address changes', async () => {
    expect((await o.admin('PATCH', `/mcp/servers/${serverId}`, { url: 'http://127.0.0.1:1/mcp' })).body.error).toBe('secret_again');
  });
});
