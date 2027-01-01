import type { ConnectionKind, Definition, Issue, Labels, Locale, Requirement, Role, WorkflowLabels } from '@awt/shared';

export interface OrgSettings {
  retentionDays?: number;
  defaultConnectionId?: string | null;
  eventTypes?: string[];
}
export interface Me {
  user: { id: string; name: string; email: string; locale: Locale; platformAdmin: boolean; onboarding: Record<string, unknown>; /** The name comes from single sign-on. */ sso: boolean; /** Has a password that can be changed here. */ password: boolean };
  organization: { id: string; name: string; role: Role; settings: OrgSettings } | null;
  organizations: { id: string; name: string; role: Role }[];
  localLogin: boolean;
}
export type RunStatus = 'running' | 'waiting' | 'paused' | 'succeeded' | 'failed' | 'cancelled';
export type StepStatus = 'pending' | 'ready' | 'running' | 'retrying' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';
export interface Problem {
  code: string;
  message: string;
  nodeId?: string;
  details?: unknown;
}
export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  tags: string[];
  revision: number;
  publishedNumber: number | null;
  changed: boolean;
  archived: boolean;
  updatedAt: string;
  lastRun: { id: string; status: RunStatus; startedAt: string } | null;
  steps: number;
  nodeTypes: string[];
}
export interface Workflow extends WorkflowSummary {
  draft: Definition;
  issues: Issue[];
}
export interface Version {
  id: string;
  number: number;
  note: string;
  createdAt: string;
  createdBy: string | null;
  runs: number;
  published: boolean;
}
export interface Trigger {
  id: string;
  workflowId: string;
  kind: 'schedule' | 'webhook' | 'upload' | 'event';
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  path: string | null;
  secret?: string;
}
export interface Template {
  key: string;
  name: string;
  description: string;
  tags: string[];
  definition: Definition;
  sampleInput: Record<string, unknown>;
  sampleFiles: { input: string; name: string }[];
  /** The kinds of connections that have to be made and chosen first. */
  needs: ConnectionKind[];
}
export interface Imported {
  workflow: Workflow;
  missing: Requirement[];
}
export interface RunSummary {
  id: string;
  workflowId: string;
  workflow: string;
  version: number;
  test: boolean;
  status: RunStatus;
  dryRun: boolean;
  source: string;
  startedAt: string;
  finishedAt: string | null;
  startedBy: string | null;
  error: Problem | null;
  parentRunId: string | null;
  tokens: number;
  cost: number | null;
}
export interface Step {
  id: string;
  nodeId: string;
  type: string;
  name: string;
  status: StepStatus;
  attempt: number;
  outputs: string[] | null;
  input: unknown;
  output: unknown;
  error: Problem | null;
  tokensIn: number;
  tokensOut: number;
  cost: number | null;
  provider: ConnectionKind | null;
  model: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  childRunId: string | null;
}
export interface RunEvent {
  id: number;
  stepId: string | null;
  type: string;
  data: Record<string, unknown>;
  at: string;
}
export interface ToolCall {
  id: string;
  stepId?: string;
  runId?: string;
  agent: string | null;
  tool: string;
  arguments: unknown;
  status: 'ok' | 'error' | 'denied' | 'rejected' | 'simulated';
  result: unknown;
  durationMs?: number | null;
  at: string;
  workflow?: string;
}
export interface DocumentRef {
  id: string;
  name: string;
  mime: string;
  size: number;
}
export interface Run extends RunSummary {
  definition: Definition;
  labels: WorkflowLabels;
  input: unknown;
  output: unknown;
  variables: unknown;
  sourceDetail: Record<string, unknown>;
  retryOf: string | null;
  revealed: boolean;
  steps: Step[];
  events: RunEvent[];
  documents: DocumentRef[];
  toolCalls: ToolCall[];
}
export interface ApprovalItem {
  index: number;
  /** As the workflow gave it. */
  data: Record<string, unknown>;
  decision: 'approved' | 'rejected' | null;
  comment: string;
  /** The corrected fields with their new values. */
  changes: Record<string, unknown>;
}
export interface Approval {
  id: string;
  runId: string;
  workflow: string;
  step: string;
  kind: 'approval' | 'review' | 'action';
  title: string;
  instructions: string;
  data: Record<string, unknown>;
  editable: boolean;
  role: 'operator' | 'editor' | 'admin';
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
  comment: string;
  decidedBy: string | null;
  decidedAt: string | null;
  dueAt: string | null;
  createdAt: string;
  mayDecide: boolean;
  /** How many items are decided one by one. Null: one decision about everything. */
  itemCount: number | null;
  /** The rest only when one approval is asked for by its id. */
  labels?: Labels;
  items?: ApprovalItem[] | null;
  itemTitle?: string | null;
  itemFields?: { name: string; editable: boolean }[] | null;
}
export interface StoredDocument extends DocumentRef {
  origin: 'upload' | 'generated';
  runId: string | null;
  createdAt: string;
}
export interface Connection {
  id: string;
  name: string;
  kind: ConnectionKind;
  config: Record<string, unknown>;
  hasSecret: boolean;
  enabled: boolean;
  requireApproval: boolean;
}
export interface AgentDefinition {
  responsibilities: string[];
  instructions: string;
  connectionId: string;
  model: string;
  allowedModels: string[];
  tools: string[];
  collections: string[];
  delegates: string[];
  inputSchema: Record<string, unknown> | null;
  outputSchema: Record<string, unknown> | null;
  maxSteps: number;
  maxToolCalls: number;
  maxTokens: number;
  timeoutSeconds: number;
  approval: 'none' | 'tools' | 'answer' | 'all';
}
export interface Agent {
  id: string;
  name: string;
  description: string;
  definition: AgentDefinition;
  revision: number;
  enabled: boolean;
}
export interface McpTool {
  id: string;
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  requireApproval: boolean;
  allowedIn: ('workflow' | 'agent')[];
  changed: boolean;
  missing: boolean;
}
export interface McpServer {
  id: string;
  name: string;
  url: string;
  hasSecret: boolean;
  enabled: boolean;
  refreshedAt: string | null;
  instructions: string;
  resources: number;
  prompts: number;
  tools: McpTool[];
}
export interface Collection {
  id: string;
  name: string;
  description: string;
  connectionId: string;
  model: string;
  sources: { source: string; passages: number }[];
}
export interface Notification {
  id: string;
  kind: 'approval' | 'run_failed' | 'workflow';
  title: string;
  message: string;
  runId: string | null;
  read: boolean;
  createdAt: string;
}
export interface Dashboard {
  active: number;
  waiting: number;
  paused: number;
  pendingApprovals: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  averageSeconds: number | null;
  tokensIn: number;
  tokensOut: number;
  cost: number | null;
  publishedWorkflows: number;
  daily: { day: string; succeeded: number; failed: number; cancelled: number; averageSeconds: number | null; tokens: number }[];
  failedSteps: { runId: string; workflow: string; step: string; code: string; message: string; at: string }[];
  providers: { provider: ConnectionKind; model: string; steps: number; tokens: number; cost: number | null }[];
  agents: { agent: string; calls: number; denied: number; rejected: number; errors: number; lastAt: string }[];
  workflows: { id: string; name: string; runs: number; failed: number; averageSeconds: number | null }[];
}
export interface List<T> {
  total: number;
  items: T[];
}
