/** The workflow definition: the format of the editor, of the versions in the database and of the exported files. */

export const DEFINITION_FORMAT = 'ai-workflow';
export const DEFINITION_VERSION = 1;

export type Locale = 'en' | 'fi';
export type Text = Readonly<Record<Locale, string>>;

export type InputType = 'text' | 'longtext' | 'number' | 'boolean' | 'date' | 'json' | 'file' | 'files';
export const INPUT_TYPES: readonly InputType[] = ['text', 'longtext', 'number', 'boolean', 'date', 'json', 'file', 'files'];

export interface InputField {
  name: string;
  /** What people see. The name is what expressions, files and programs use. */
  label: string;
  type: InputType;
  required: boolean;
  default?: unknown;
}

export type OnError = 'fail' | 'branch' | 'continue';

export interface NodeSettings {
  /** How many times in all, the first one included. */
  maxAttempts?: number;
  /** The wait before the second attempt. It doubles for each one after that, up to an hour. */
  backoffSeconds?: number;
  timeoutSeconds?: number;
  onError?: OnError;
  /** An expression that gives a list: the step then does its work for each item. */
  forEach?: string;
}

export interface WorkflowNode {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
  settings?: NodeSettings;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  /** Which way out of the source node. */
  output: string;
  target: string;
}

export interface Variable {
  name: string;
  /** What people see instead of the name. */
  label?: string;
  value: unknown;
}

export interface Definition {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  variables: Variable[];
}

/** What other things of the organisation a workflow uses, with their names, so that an import can point at what is missing. */
export interface Requirement {
  kind: 'connection' | 'agent' | 'workflow' | 'collection' | 'tool';
  id: string;
  name: string;
}

export interface WorkflowFile {
  format: typeof DEFINITION_FORMAT;
  version: typeof DEFINITION_VERSION;
  name: string;
  description: string;
  tags: string[];
  definition: Definition;
  requires: Requirement[];
}

export const emptyDefinition = (startName = 'Start'): Definition => ({
  nodes: [{ id: 'start', type: 'start', name: startName, position: { x: 0, y: 120 }, config: { inputs: [] } }],
  edges: [],
  variables: [],
});
