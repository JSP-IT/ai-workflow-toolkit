import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { StepError } from '../errors.ts';
import { OutboundError, type Outbound } from '../outbound.ts';
import { VERSION } from '../version.ts';

/** What a server offers, in the input format of mcp-capability-registry, so that its snapshots and comparisons work on the same file. */
const named = z.looseObject({ name: z.string().min(1).max(200), description: z.string().max(20_000).optional(), title: z.string().max(500).optional() });
export const InventorySchema = z.looseObject({
  protocolVersion: z.string().max(40).optional(),
  serverInfo: z.looseObject({ name: z.string().max(200).optional(), title: z.string().max(200).optional(), version: z.string().max(100).optional() }).optional(),
  name: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  version: z.string().max(100).optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  instructions: z.string().max(50_000).optional(),
  tools: z.array(named.extend({ inputSchema: z.record(z.string(), z.unknown()).optional() })).max(500).default([]),
  resources: z.array(z.looseObject({ uri: z.string().max(2000) })).max(2000).default([]),
  resourceTemplates: z.array(z.looseObject({ uriTemplate: z.string().max(2000) })).max(2000).default([]),
  prompts: z.array(named).max(500).default([]),
});
export type Inventory = z.infer<typeof InventorySchema>;

export interface McpEndpoint {
  url: string;
  token?: string;
}

async function withClient<T>(outbound: Outbound, server: McpEndpoint, timeoutMs: number, signal: AbortSignal, work: (c: Client) => Promise<T>): Promise<T> {
  // Only servers behind an address: starting a program on this computer is not offered.
  const url = outbound.check(server.url);
  const client = new Client({ name: 'ai-workflow-toolkit', version: VERSION });
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: outbound.fetch,
    requestInit: server.token ? { headers: { Authorization: `Bearer ${server.token}` } } : {},
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
  });
  try {
    await client.connect(transport, { timeout: Math.min(timeoutMs, 15_000), signal });
    return await work(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

export function mcpError(err: unknown): StepError {
  for (let e = err as { cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e instanceof OutboundError) return new StepError(e.code, e.message, { details: e.details });
    if (e instanceof StepError) return e;
  }
  return new StepError('mcp', 'The MCP server did not answer as expected');
}

/** Asks a server what it offers. Calls no tool. */
export function discover(outbound: Outbound, server: McpEndpoint, signal: AbortSignal): Promise<Inventory> {
  return withClient(outbound, server, 30_000, signal, async (client) => {
    const has = client.getServerCapabilities() ?? {};
    const all = async <T>(list: (cursor?: string) => Promise<{ items: T[]; next?: string }>): Promise<T[]> => {
      const out: T[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        const { items, next } = await list(cursor);
        out.push(...items);
        if (!next) break;
        cursor = next;
      }
      return out;
    };
    const page = (cursor?: string) => (cursor ? { cursor } : {});
    const inventory = {
      serverInfo: client.getServerVersion(),
      capabilities: has as Record<string, unknown>,
      instructions: client.getInstructions(),
      tools: has.tools ? await all(async (c) => client.listTools(page(c), { signal }).then((r) => ({ items: r.tools, next: r.nextCursor }))) : [],
      resources: has.resources ? await all(async (c) => client.listResources(page(c), { signal }).then((r) => ({ items: r.resources, next: r.nextCursor }))) : [],
      resourceTemplates: has.resources
        ? await all(async (c) => client.listResourceTemplates(page(c), { signal }).then((r) => ({ items: r.resourceTemplates, next: r.nextCursor }))).catch(() => [])
        : [],
      prompts: has.prompts ? await all(async (c) => client.listPrompts(page(c), { signal }).then((r) => ({ items: r.prompts, next: r.nextCursor }))) : [],
    };
    return InventorySchema.parse(JSON.parse(JSON.stringify(inventory)));
  });
}

export interface ToolAnswer {
  text: string;
  data: unknown;
  isError: boolean;
}

/** Calls one tool. The caller has checked that it is allowed. */
export function callTool(outbound: Outbound, server: McpEndpoint, tool: string, args: Record<string, unknown>, timeoutMs: number, signal: AbortSignal): Promise<ToolAnswer> {
  return withClient(outbound, server, timeoutMs, signal, async (client) => {
    const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: timeoutMs, signal });
    const content = Array.isArray(result.content) ? (result.content as { type: string; text?: string }[]) : [];
    const text = content.map((c) => (c.type === 'text' ? (c.text ?? '') : `[${c.type}]`)).join('\n').slice(0, 200_000);
    return { text, data: result.structuredContent ?? null, isError: result.isError === true };
  });
}
