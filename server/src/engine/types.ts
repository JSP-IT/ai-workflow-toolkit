import type { Definition, Requirement, WorkflowNode } from '@awt/shared';
import type { Config } from '../config.ts';
import type { Db } from '../db/database.ts';
import type { Outbound } from '../outbound.ts';
import type { SecretBox } from '../secrets.ts';
import type { AiAccess } from '../services/connections.ts';
import type { AgentDefinition } from '../services/agents.ts';
import type { StepStatus } from './plan.ts';

export type { StepStatus };

export interface Pins {
  agents: Record<string, PinnedAgent>;
  /** Workflow id to version id. */
  workflows: Record<string, string>;
}

export interface PinnedAgent {
  id: string;
  name: string;
  revision: number;
  definition: AgentDefinition;
}

export interface RunRow {
  id: string;
  org_id: string;
  workflow_id: string;
  version_id: string;
  status: 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';
  paused: boolean;
  dry_run: boolean;
  source: string;
  source_detail: Record<string, unknown>;
  input: Record<string, unknown>;
  variables: Record<string, unknown>;
  output: unknown;
  error: { code: string; message: string; nodeId?: string } | null;
  pins: Pins;
  parent_run_id: string | null;
  parent_step_id: string | null;
  depth: number;
  retry_of: string | null;
  started_by: string | null;
  started_at: Date;
  finished_at: Date | null;
}

export interface StepRow {
  id: string;
  org_id: string;
  run_id: string;
  node_id: string;
  node_type: string;
  node_name: string;
  status: StepStatus;
  attempt: number;
  outputs: string[] | null;
  input: unknown;
  output: unknown;
  error: { code: string; message: string } | null;
  state: StepState;
  tokens_in: number;
  tokens_out: number;
  cost: number | null;
  provider: string | null;
  model: string | null;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface Decision {
  decision: 'approved' | 'rejected' | 'expired';
  comment: string;
  decidedBy: string;
  data?: Record<string, unknown>;
  /** One for each item, in the order of the items. */
  items?: ItemDecision[];
}

/** What a person decided about one item. `changes` has only the fields that were corrected, with their new values. */
export interface ItemDecision {
  decision: 'approved' | 'rejected';
  comment: string;
  changes: Record<string, unknown>;
}

export type Item = Record<string, unknown>;

/** What a step remembers while it is unfinished. The engine writes the first ones; `own` belongs to the kind of step. */
export interface StepState {
  decision?: Decision;
  child?: { runId: string; status: string; output: unknown; error: unknown };
  until?: string;
  /** Results of the items that are ready, when the step repeats for a list. */
  items?: unknown[];
  /** The places in `items` that are not ready, when some items of a list failed. Without it the items are the first ones of the list. */
  missing?: number[];
  /** How many times what was asked from an AI has ended without a usable result. */
  round?: number;
  own?: Record<string, unknown>;
}

export interface ApprovalRequest {
  kind: 'approval' | 'review' | 'action';
  title: string;
  instructions?: string;
  data: Record<string, unknown>;
  editable?: boolean;
  role?: 'operator' | 'editor' | 'admin';
  dueHours?: number;
  /** What is decided one by one. */
  items?: { list: Item[]; title: string; fields: { name: string; editable: boolean }[] };
}

export type StepResult =
  | { done: true; output: unknown; outputs?: string[]; variables?: Record<string, unknown>; runOutput?: Record<string, unknown> }
  | { wait: 'approval'; approval: ApprovalRequest; own?: Record<string, unknown> }
  | { wait: 'time'; until: Date }
  | { wait: 'run'; workflowId: string; input: Record<string, unknown> };

/** Everything a step may use. In a dry run the way out refuses and the AI is the mock, so the steps need not remember it. */
export interface StepContext {
  db: Db;
  config: Config;
  box: SecretBox;
  outbound: Outbound;
  ai: AiAccess;
  run: RunRow;
  step: StepRow;
  node: WorkflowNode;
  definition: Definition;
  scope: Record<string, unknown>;
  state: StepState;
  now: () => Date;
  signal: AbortSignal;
  timeoutMs: number;
  /** Saves the state at once, so that a restart continues from here. */
  save(own: Record<string, unknown>): Promise<void>;
  /** A template or an expression of the step's settings, filled in. */
  value(key: string): unknown;
  text(key: string): string;
  usage(u: { provider: string; model: string; tokensIn: number; tokensOut: number; cost: number | null }): void;
  /** What people see as the input of the step. */
  showInput(input: unknown): void;
  /** Different for each item of a repeated step. The same for each attempt. */
  key: string;
  /** For questions to an AI: the same while an attempt may find the answer to the earlier request, and a new one after that. */
  askKey: string;
  event(type: string, data: Record<string, unknown>): Promise<void>;
}

export type Executor = (c: StepContext) => Promise<StepResult>;
export type { Requirement };
