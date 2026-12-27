import { AI_KINDS, DEFAULT_CONNECTION, type ConnectionKind } from '@awt/shared';
import { z } from 'zod';
import { distributedProvider } from '../ai/distributed.ts';
import { mockProvider } from '../ai/mock.ts';
import { ollamaProvider } from '../ai/ollama.ts';
import { openAiProvider } from '../ai/openai.ts';
import type { AiProvider, Usage } from '../ai/types.ts';
import { one, type Queryable } from '../db/database.ts';
import { StepError } from '../errors.ts';
import type { Outbound } from '../outbound.ts';
import type { SecretBox } from '../secrets.ts';

/** What an administrator sets for a connection. Credentials are not here: they go to their own encrypted column. */
const url = z.string().trim().url().max(500);
const price = z.number().min(0).max(100_000).optional();
const classification = z.enum(['public', 'internal', 'confidential', 'restricted']).optional();
const ai = {
  defaultModel: z.string().trim().max(200).default(''),
  embeddingModel: z.string().trim().max(200).default(''),
  /** Empty: any model that the provider has. */
  allowedModels: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  /** Per million tokens, for the estimate of costs. */
  priceIn: price,
  priceOut: price,
};
export const CONNECTION_CONFIG = {
  mock: z.strictObject({ delayMs: z.number().int().min(0).max(10_000).default(0) }),
  ollama: z.strictObject({ baseUrl: url, ...ai }),
  openai: z.strictObject({ baseUrl: url, ...ai }),
  confidentialpath: z.strictObject({ baseUrl: url, dataClassification: classification, ...ai }),
  'distributed-ai': z.strictObject({ baseUrl: url, dataClassification: classification, ...ai }),
  http: z.strictObject({
    baseUrl: url,
    allowedMethods: z.array(z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])).min(1).default(['GET']),
    authHeader: z.string().regex(/^[A-Za-z0-9-]{1,60}$/).default('Authorization'),
    authPrefix: z.string().max(40).default('Bearer '),
    headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,60}$/), z.string().max(500).regex(/^[^\r\n]*$/)).default({}),
  }),
  webhook: z.strictObject({ url }),
  rag: z.strictObject({ url }),
  /** Security Audit Toolkit, without /api/v1. The credential is an import token. */
  'security-audit': z.strictObject({ baseUrl: url }),
  /** RAG Quality Studio, without /api/v1. The credential is a token of the level operator. */
  'rag-quality': z.strictObject({ baseUrl: url }),
} satisfies Record<ConnectionKind, z.ZodType>;

export interface AiConfig {
  baseUrl?: string;
  defaultModel?: string;
  embeddingModel?: string;
  allowedModels?: string[];
  priceIn?: number;
  priceOut?: number;
  dataClassification?: string;
  delayMs?: number;
}

export interface ConnectionRow {
  id: string;
  org_id: string;
  name: string;
  kind: ConnectionKind;
  config: Record<string, unknown>;
  secret: string | null;
  enabled: boolean;
  require_approval: boolean;
}

export const secretContext = (table: 'connections' | 'mcp_servers' | 'triggers', id: string): string => `${table}:${id}`;

/** The connection of a step, or an error that tells what is wrong with it. */
export async function useConnection(db: Queryable, orgId: string, id: unknown, kinds: readonly ConnectionKind[]): Promise<ConnectionRow> {
  const wanted =
    id === DEFAULT_CONNECTION
      ? (await one<{ id: string | null }>(db, "SELECT settings->>'defaultConnectionId' AS id FROM organizations WHERE id = $1", [orgId]))?.id
      : id;
  const row =
    typeof wanted === 'string' && /^[0-9a-f-]{36}$/.test(wanted)
      ? await one<ConnectionRow>(db, 'SELECT * FROM connections WHERE org_id = $1 AND id = $2', [orgId, wanted])
      : null;
  if (!row) throw new StepError('connection_missing', id === DEFAULT_CONNECTION ? 'The organisation has no default AI connection' : 'The connection no longer exists');
  if (!row.enabled) throw new StepError('connection_disabled', `The connection ${row.name} is turned off`);
  if (!kinds.includes(row.kind)) throw new StepError('connection_kind', `The connection ${row.name} is of the wrong kind`);
  return row;
}

export interface AiConnection {
  id: string;
  name: string;
  kind: ConnectionKind;
  provider: AiProvider;
  /** The model to use for what a step asks. Refuses one that the administrator has not allowed. */
  model(wanted: string, use: 'chat' | 'embed'): string;
  cost(u: Usage): number | null;
}

export function aiConnection(row: ConnectionRow, outbound: Outbound, box: SecretBox): AiConnection {
  const c = row.config as AiConfig;
  const secret = () => (row.secret ? box.open(row.secret, secretContext('connections', row.id)) : undefined);
  const provider = (): AiProvider => {
    if (row.kind === 'mock') return mockProvider(c.delayMs);
    const baseUrl = c.baseUrl ?? '';
    if (row.kind === 'ollama') return ollamaProvider(outbound, baseUrl);
    if (row.kind === 'distributed-ai') return distributedProvider(outbound, { baseUrl, token: secret(), classification: c.dataClassification });
    return openAiProvider(outbound, { baseUrl, apiKey: secret(), ...(row.kind === 'confidentialpath' ? { dataClassification: c.dataClassification } : {}) });
  };
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    provider: provider(),
    model(wanted, use) {
      if (row.kind === 'mock') return wanted || 'mock-1';
      const model = wanted.trim() || (use === 'embed' ? c.embeddingModel : c.defaultModel) || '';
      if (!model) throw new StepError('model_missing', `Choose a model: the connection ${row.name} has no default model`);
      if (c.allowedModels?.length && !c.allowedModels.includes(model)) throw new StepError('model_not_allowed', `The model ${model} is not allowed on the connection ${row.name}`);
      return model;
    },
    cost: (u) => (c.priceIn === undefined && c.priceOut === undefined ? null : (u.tokensIn * (c.priceIn ?? 0) + u.tokensOut * (c.priceOut ?? 0)) / 1e6),
  };
}

const MOCK_ROW = { id: '', org_id: '', name: 'Mock', kind: 'mock', config: {}, secret: null, enabled: true, require_approval: false } satisfies ConnectionRow;

export interface AiAccess {
  open(orgId: string, connectionId: unknown): Promise<AiConnection>;
}

/** In a dry run every AI step uses the mock provider, whatever its connection is, so nothing leaves the server. */
export function aiAccess(db: Queryable, outbound: Outbound, box: SecretBox, dryRun: boolean): AiAccess {
  return {
    async open(orgId, connectionId) {
      const row = await useConnection(db, orgId, connectionId, AI_KINDS);
      return aiConnection(dryRun ? { ...MOCK_ROW, name: row.name } : row, outbound, box);
    },
  };
}
