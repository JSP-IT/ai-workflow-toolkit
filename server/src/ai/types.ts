/** What every AI provider can do. The steps and the agents know only this. */

export interface ToolCall {
  id: string;
  name: string;
  /** As the model gave them. Not to be trusted. */
  arguments: unknown;
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** The same job in a form that needs no language model. Only the mock provider and the distributed framework read it. */
export type Task =
  | { kind: 'generate'; prompt: string }
  | { kind: 'summarize'; text: string; sentences: number; language: string }
  | { kind: 'classify'; text: string; labels: { label: string; keywords: string[] }[] }
  | { kind: 'translate'; text: string; language: string }
  | { kind: 'extract'; text: string; fields: ExtractField[] }
  | { kind: 'agent'; task: string };

export interface ExtractField {
  name: string;
  type: 'text' | 'number' | 'boolean' | 'date' | 'list';
  required: boolean;
  description: string;
}

export interface ChatRequest {
  model: string;
  messages: Message[];
  tools?: ToolSpec[];
  /** The answer must be JSON of this form. */
  schema?: Record<string, unknown>;
  temperature?: number;
  maxTokens?: number;
  task: Task;
  /** The same for a repeated attempt of the same work. */
  idempotencyKey: string;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface Usage {
  tokensIn: number;
  tokensOut: number;
  /** The provider did not count them, so they are an estimate from the length of the text. */
  estimated?: boolean;
}

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  model: string;
  usage: Usage;
}

export interface EmbedRequest {
  model: string;
  texts: string[];
  idempotencyKey: string;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface EmbedResult {
  vectors: number[][];
  model: string;
  usage: Usage;
}

export interface AiProvider {
  chat(r: ChatRequest): Promise<ChatResult>;
  embed(r: EmbedRequest): Promise<EmbedResult>;
  /** The models that the provider offers now. */
  models(signal: AbortSignal): Promise<string[]>;
}

/** A rough count for providers that do not report one. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
