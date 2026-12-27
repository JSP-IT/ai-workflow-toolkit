import { DEFAULT_CONNECTION } from '@awt/shared';
import { z } from 'zod';

const jsonSchema = z.record(z.string(), z.unknown()).nullable().default(null);

/**
 * What an agent is and what it may do. The limits are enforced by the engine in every turn: the model only sees the
 * tools that it may use, and a call to any other tool is refused and recorded.
 */
export const AgentDefinitionSchema = z.strictObject({
  responsibilities: z.array(z.string().trim().min(1).max(500)).max(30).default([]),
  instructions: z.string().max(20_000).default(''),
  connectionId: z.string().max(60).default(DEFAULT_CONNECTION),
  model: z.string().trim().max(200).default(''),
  /** The models that may be used. Empty: only the one above. */
  allowedModels: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  /** Ids of MCP tools, and the built-in tools as builtin:<name>. */
  tools: z.array(z.string().max(80)).max(50).default([]),
  /** Knowledge collections that the agent can search. */
  collections: z.array(z.uuid()).max(20).default([]),
  /** Other agents that it can give a part of the work to. */
  delegates: z.array(z.uuid()).max(10).default([]),
  inputSchema: jsonSchema,
  outputSchema: jsonSchema,
  maxSteps: z.number().int().min(1).max(50).default(8),
  maxToolCalls: z.number().int().min(0).max(100).default(10),
  maxTokens: z.number().int().min(100).max(2_000_000).default(50_000),
  timeoutSeconds: z.number().int().min(5).max(3600).default(300),
  /** none: only what the tool itself needs. tools: before every tool call. answer: before the answer is used. all: both. */
  approval: z.enum(['none', 'tools', 'answer', 'all']).default('none'),
});
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;
