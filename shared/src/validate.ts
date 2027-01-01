import { casesOf, DEFAULT_CONNECTION, nodeType, outputsOf, type ConfigField, type ConnectionKind } from './catalogue.ts';
import { INPUT_TYPES, type Definition, type InputField, type NodeSettings, type Variable, type WorkflowEdge, type WorkflowNode } from './definition.ts';
import { ExpressionError, expressionsIn, parseTemplate, references } from './expression.ts';

export type IssueCode =
  | 'too_large'
  | 'node_id'
  | 'duplicate_id'
  | 'unknown_type'
  | 'one_start'
  | 'start_has_input'
  | 'edge_node'
  | 'edge_output'
  | 'duplicate_edge'
  | 'cycle'
  | 'unreachable'
  | 'no_steps'
  | 'required'
  | 'option'
  | 'range'
  | 'value_type'
  | 'label'
  | 'expression'
  | 'unknown_name'
  | 'unknown_step'
  | 'later_step'
  | 'unknown_input'
  | 'unknown_variable'
  | 'input_name'
  | 'variable_name'
  | 'repeat_waits'
  | 'output_open'
  | 'reference'
  | 'reference_disabled'
  | 'connection_kind';

export interface Issue {
  severity: 'error' | 'warning';
  code: IssueCode;
  nodeId?: string;
  edgeId?: string;
  field?: string;
  detail?: string;
}

/** What exists in the organisation. Without it, only the workflow itself is checked. */
export interface Resources {
  connections: { id: string; kind: ConnectionKind; enabled: boolean }[];
  agents: { id: string; enabled: boolean }[];
  /** Workflows with a published version. */
  workflows: { id: string; enabled: boolean }[];
  collections: { id: string; enabled: boolean }[];
  tools: { id: string; enabled: boolean }[];
}

export const MAX_NODES = 200;
const MAX_EDGES = 600;
export const MAX_LABEL = 200;
const ID = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const NAME = /^[\p{L}_][\p{L}\p{N}_]{0,59}$/u;
const RESERVED = new Set(['__proto__', 'prototype', 'constructor']);
const ROOTS = new Set(['input', 'vars', 'steps', 'run', 'trigger', 'item', 'index', 'it']);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const number = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, min), max) : undefined;

function settingsOf(v: unknown): NodeSettings | undefined {
  if (!isObject(v)) return undefined;
  const s: NodeSettings = {};
  const attempts = number(v.maxAttempts, 1, 10);
  const backoff = number(v.backoffSeconds, 0, 3600);
  const timeout = number(v.timeoutSeconds, 1, 3600);
  if (attempts !== undefined) s.maxAttempts = Math.trunc(attempts);
  if (backoff !== undefined) s.backoffSeconds = backoff;
  if (timeout !== undefined) s.timeoutSeconds = timeout;
  if (v.onError === 'branch' || v.onError === 'continue' || v.onError === 'fail') s.onError = v.onError;
  if (typeof v.forEach === 'string' && v.forEach.trim()) s.forEach = v.forEach.slice(0, 4000);
  return Object.keys(s).length > 0 ? s : undefined;
}

/** Turns unknown JSON into a definition: only known fields, with the right types. Null when it is not a definition at all. */
export function readDefinition(v: unknown): Definition | null {
  if (!isObject(v) || !Array.isArray(v.nodes) || !Array.isArray(v.edges)) return null;
  if (v.nodes.length > MAX_NODES || v.edges.length > MAX_EDGES) return null;
  const nodes: WorkflowNode[] = [];
  for (const n of v.nodes) {
    if (!isObject(n) || typeof n.id !== 'string' || typeof n.type !== 'string') return null;
    const p = isObject(n.position) ? n.position : {};
    const settings = settingsOf(n.settings);
    nodes.push({
      id: n.id.slice(0, 60),
      type: n.type.slice(0, 60),
      name: text(n.name, 120) || n.id.slice(0, 60),
      position: { x: number(p.x, -1e6, 1e6) ?? 0, y: number(p.y, -1e6, 1e6) ?? 0 },
      config: isObject(n.config) ? n.config : {},
      ...(settings ? { settings } : {}),
    });
  }
  const edges: WorkflowEdge[] = [];
  for (const e of v.edges) {
    if (!isObject(e) || typeof e.source !== 'string' || typeof e.target !== 'string') return null;
    const output = text(e.output, 60) || 'out';
    edges.push({ id: text(e.id, 200) || `${e.source}:${output}-${e.target}`, source: e.source, output, target: e.target });
  }
  const variables: Variable[] = [];
  for (const x of Array.isArray(v.variables) ? v.variables.slice(0, 100) : []) {
    if (isObject(x) && typeof x.name === 'string') variables.push({ name: x.name.slice(0, 60), ...(text(x.label, MAX_LABEL).trim() ? { label: text(x.label, MAX_LABEL) } : {}), value: x.value ?? null });
  }
  return { nodes, edges, variables };
}

export function inputsOf(definition: Definition): InputField[] {
  const raw = definition.nodes.find((n) => n.type === 'start')?.config.inputs;
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObject).map((i) => ({
    name: text(i.name, 60),
    label: text(i.label, MAX_LABEL) || text(i.name, 60),
    type: INPUT_TYPES.includes(i.type as InputField['type']) ? (i.type as InputField['type']) : 'text',
    required: i.required === true,
    ...(i.default === undefined || i.default === null || i.default === '' ? {} : { default: i.default }),
  }));
}

/** For each node, every node that is always finished before it starts. */
export function ancestorsOf(definition: Definition): Map<string, Set<string>> {
  const incoming = new Map<string, string[]>();
  for (const e of definition.edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  const result = new Map<string, Set<string>>();
  for (const n of definition.nodes) {
    const seen = new Set<string>();
    const queue = [...(incoming.get(n.id) ?? [])];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(incoming.get(id) ?? []));
    }
    result.set(n.id, seen);
  }
  return result;
}

const isEmpty = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0) || (isObject(v) && Object.keys(v).length === 0);

/** A label is optional. When there is one, it is a short text. */
/** A field of the items that a person decides about one by one. Only an editable one can be corrected. */
export interface ItemField {
  name: string;
  label?: string;
  editable?: boolean;
}
export const itemFieldsOf = (value: unknown): ItemField[] =>
  (Array.isArray(value) ? value : []).filter((x): x is ItemField => isObject(x) && typeof x.name === 'string' && (x.editable === undefined || typeof x.editable === 'boolean'));

const isLabel = (v: unknown): boolean => v === undefined || (typeof v === 'string' && v.length <= MAX_LABEL);

/** Whether the field is in use, given the other fields. */
export function isShown(field: ConfigField, config: Record<string, unknown>): boolean {
  return !field.when || field.when.is.includes(config[field.when.key]);
}

export function validateDefinition(definition: Definition, resources?: Resources): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue['severity'], code: IssueCode, where: Omit<Issue, 'severity' | 'code'> = {}) => issues.push({ severity, code, ...where });
  const { nodes, edges } = definition;
  if (nodes.length > MAX_NODES || edges.length > MAX_EDGES) add('error', 'too_large');

  const byId = new Map<string, WorkflowNode>();
  for (const n of nodes) {
    if (!ID.test(n.id) || RESERVED.has(n.id)) add('error', 'node_id', { nodeId: n.id });
    if (byId.has(n.id)) add('error', 'duplicate_id', { nodeId: n.id });
    byId.set(n.id, n);
    if (!nodeType(n.type)) add('error', 'unknown_type', { nodeId: n.id, detail: n.type });
  }
  const starts = nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) add('error', 'one_start');
  if (nodes.length === 1) add('error', 'no_steps');

  const seenEdges = new Set<string>();
  const usedOutputs = new Set<string>();
  for (const e of edges) {
    const [source, target] = [byId.get(e.source), byId.get(e.target)];
    if (!source || !target) {
      add('error', 'edge_node', { edgeId: e.id });
      continue;
    }
    if (target.type === 'start') add('error', 'start_has_input', { edgeId: e.id, nodeId: target.id });
    if (nodeType(source.type) && !outputsOf(source).some((o) => o.id === e.output)) add('error', 'edge_output', { edgeId: e.id, nodeId: source.id, detail: e.output });
    const key = `${e.source}\n${e.output}\n${e.target}`;
    if (seenEdges.has(key)) add('error', 'duplicate_edge', { edgeId: e.id });
    seenEdges.add(key);
    usedOutputs.add(`${e.source}\n${e.output}`);
  }

  const ancestors = ancestorsOf(definition);
  for (const n of nodes) {
    if (ancestors.get(n.id)?.has(n.id)) add('error', 'cycle', { nodeId: n.id });
    else if (n.type !== 'start' && starts[0] && !ancestors.get(n.id)?.has(starts[0].id)) add('error', 'unreachable', { nodeId: n.id });
  }

  const inputs = inputsOf(definition);
  const names = new Set<string>();
  for (const i of inputs) {
    if (!NAME.test(i.name) || RESERVED.has(i.name) || names.has(i.name)) add('error', 'input_name', { nodeId: starts[0]?.id, field: 'inputs', detail: i.name });
    names.add(i.name);
  }
  const variables = new Set<string>();
  for (const v of definition.variables) {
    if (!NAME.test(v.name) || RESERVED.has(v.name) || variables.has(v.name)) add('error', 'variable_name', { detail: v.name });
    variables.add(v.name);
  }

  const checkExpression = (source: string, n: WorkflowNode, field: string) => {
    let paths: string[][];
    try {
      paths = references(source);
    } catch (err) {
      add('error', 'expression', { nodeId: n.id, field, detail: err instanceof ExpressionError ? err.message : String(err) });
      return;
    }
    for (const [root, second] of paths) {
      if (!ROOTS.has(root!)) add('error', 'unknown_name', { nodeId: n.id, field, detail: root });
      else if (root === 'steps' && second) {
        if (!byId.has(second)) add('error', 'unknown_step', { nodeId: n.id, field, detail: second });
        else if (!ancestors.get(n.id)?.has(second)) add('error', 'later_step', { nodeId: n.id, field, detail: byId.get(second)!.name });
      } else if (root === 'input' && second && !names.has(second)) add('warning', 'unknown_input', { nodeId: n.id, field, detail: second });
      else if (root === 'vars' && second && !variables.has(second)) add('warning', 'unknown_variable', { nodeId: n.id, field, detail: second });
    }
  };
  const checkTemplate = (value: unknown, n: WorkflowNode, field: string) => {
    try {
      if (typeof value === 'string') parseTemplate(value);
      for (const source of expressionsIn(value)) checkExpression(source, n, field);
    } catch (err) {
      add('error', 'expression', { nodeId: n.id, field, detail: err instanceof ExpressionError ? err.message : String(err) });
    }
  };

  const checkReference = (n: WorkflowNode, field: ConfigField, value: string) => {
    if (!resources) return;
    if (field.kind === 'connection') {
      if (value === DEFAULT_CONNECTION) return;
      const c = resources.connections.find((x) => x.id === value);
      if (!c) add('error', 'reference', { nodeId: n.id, field: field.key });
      else if (field.connectionKinds && !field.connectionKinds.includes(c.kind)) add('error', 'connection_kind', { nodeId: n.id, field: field.key });
      else if (!c.enabled) add('warning', 'reference_disabled', { nodeId: n.id, field: field.key });
      return;
    }
    const pool = { agent: resources.agents, workflow: resources.workflows, collection: resources.collections, tool: resources.tools }[field.kind as 'agent'];
    const found = pool?.find((x) => x.id === value);
    if (!found) add('error', 'reference', { nodeId: n.id, field: field.key });
    else if (!found.enabled) add('warning', 'reference_disabled', { nodeId: n.id, field: field.key });
  };

  for (const n of nodes) {
    const type = nodeType(n.type);
    if (!type) continue;
    for (const f of type.fields) {
      if (!isShown(f, { ...Object.fromEntries(type.fields.map((x) => [x.key, x.default])), ...n.config })) continue;
      const value = n.config[f.key];
      if (isEmpty(value)) {
        if (f.required) add('error', 'required', { nodeId: n.id, field: f.key });
        continue;
      }
      const wrong = () => add('error', 'value_type', { nodeId: n.id, field: f.key });
      switch (f.kind) {
        case 'expression':
          if (typeof value === 'string') checkExpression(value, n, f.key);
          else wrong();
          break;
        case 'template':
        case 'longtemplate':
          if (typeof value === 'string') checkTemplate(value, n, f.key);
          else wrong();
          break;
        case 'values':
          if (!isObject(value)) wrong();
          else {
            for (const key of Object.keys(value)) if (RESERVED.has(key) || key.trim() === '') add('error', 'value_type', { nodeId: n.id, field: f.key, detail: key });
            checkTemplate(value, n, f.key);
            if (n.type === 'data.variables') {
              for (const key of Object.keys(value)) if (!variables.has(key)) add('error', 'unknown_variable', { nodeId: n.id, field: f.key, detail: key });
            }
          }
          break;
        case 'labels':
          if (!isObject(value)) wrong();
          else for (const [name, label] of Object.entries(value)) if (RESERVED.has(name) || !isLabel(label)) add('error', 'label', { nodeId: n.id, field: f.key, detail: name });
          break;
        case 'cases': {
          const cases = casesOf(value);
          if (!Array.isArray(value) || cases.length !== value.length) wrong();
          if (new Set(cases.map((c) => c.id)).size !== cases.length) add('error', 'duplicate_id', { nodeId: n.id, field: f.key });
          for (const c of cases) {
            if (!c.name?.trim() || !c.condition?.trim()) add('error', 'required', { nodeId: n.id, field: f.key });
            else checkExpression(c.condition, n, f.key);
          }
          break;
        }
        case 'fields':
          if (!Array.isArray(value)) wrong();
          else {
            for (const x of value) if (isObject(x) && !isLabel(x.label)) add('error', 'label', { nodeId: n.id, field: f.key, detail: String(x.name) });
            for (const x of value) if (!isObject(x) || !NAME.test(String(x.name)) || RESERVED.has(String(x.name))) add('error', 'value_type', { nodeId: n.id, field: f.key, detail: isObject(x) ? String(x.name) : '' });
          }
          break;
        case 'itemFields': {
          const names = itemFieldsOf(value).map((x) => x.name);
          if (!Array.isArray(value) || names.length !== value.length || value.some((x) => isObject(x) && !isLabel(x.label))) wrong();
          for (const [i, name] of names.entries()) if (name.trim() === '' || RESERVED.has(name) || names.indexOf(name) !== i) add('error', 'value_type', { nodeId: n.id, field: f.key, detail: name });
          break;
        }
        case 'strings':
          if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) wrong();
          break;
        case 'number':
          if (typeof value !== 'number') wrong();
          else if ((f.min !== undefined && value < f.min) || (f.max !== undefined && value > f.max)) add('error', 'range', { nodeId: n.id, field: f.key, detail: `${f.min}–${f.max}` });
          break;
        case 'boolean':
          if (typeof value !== 'boolean') wrong();
          break;
        case 'select':
          if (!f.options?.some((o) => o.value === value)) add('error', 'option', { nodeId: n.id, field: f.key });
          break;
        case 'text':
          if (typeof value !== 'string') wrong();
          break;
        case 'json':
          if (!isObject(value)) wrong();
          break;
        case 'inputs':
          if (!Array.isArray(value)) wrong();
          else for (const x of value) if (isObject(x) && !isLabel(x.label)) add('error', 'label', { nodeId: n.id, field: f.key, detail: String(x.name) });
          break;
        default:
          if (typeof value !== 'string') wrong();
          else checkReference(n, f, value);
      }
    }
    // The items have this name beside the other values of the step.
    if (type.type === 'human.approval' && !isEmpty(n.config.items) && isObject(n.config.data) && Object.hasOwn(n.config.data, 'items')) add('error', 'value_type', { nodeId: n.id, field: 'data', detail: 'items' });
    if (n.settings?.forEach) {
      if (type.waits || type.outputs.length !== 1 || type.type === 'start') add('error', 'repeat_waits', { nodeId: n.id, field: 'forEach' });
      else checkExpression(n.settings.forEach, n, 'forEach');
    }
    const outputs = outputsOf(n);
    if (outputs.length > 1) for (const o of outputs) if (!usedOutputs.has(`${n.id}\n${o.id}`) && usedOutputs.size > 0) add('warning', 'output_open', { nodeId: n.id, detail: o.id });
  }
  return issues;
}

export const hasErrors = (issues: Issue[]): boolean => issues.some((i) => i.severity === 'error');
