import type { Definition, WorkflowNode } from './definition.ts';
import { ExpressionError, parseTemplate, valuePaths } from './expression.ts';
import { inputsOf, itemFieldsOf } from './validate.ts';

/**
 * What people see instead of the names of fields. The key is the path to the field inside a value, for example
 * "data.dueDate"; the place in a list is not a part of it. A field that has no label is not here, and is shown by its name.
 */
export type Labels = Record<string, string>;

export interface WorkflowLabels {
  input: Labels;
  variables: Labels;
  output: Labels;
  steps: Record<string, { input: Labels; output: Labels }>;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const asLabel = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const own = (o: unknown, key: string): string => (isObject(o) && Object.hasOwn(o, key) ? asLabel(o[key]) : '');
const join = (...parts: string[]) => parts.filter(Boolean).join('.');

/** The labels of what is under a path, with shorter paths. */
const under = (labels: Labels, path: string): Labels =>
  path === '' ? labels : Object.fromEntries(Object.entries(labels).filter(([k]) => k.startsWith(`${path}.`)).map(([k, v]) => [k.slice(path.length + 1), v]));
const below = (path: string, labels: Labels): Labels => Object.fromEntries(Object.entries(labels).map(([k, v]) => [join(path, k), v]));

/**
 * The labels of the values of a workflow, from where the fields are defined: the inputs, the variables, the fields that an
 * AI step extracts, and the names that a step gives to its values. A value that is passed on as it is keeps its label,
 * unless the step gives it another one. "children" has the labels of the workflows that the steps run.
 */
export function labelsOf(definition: Definition, children: Record<string, WorkflowLabels> = {}): WorkflowLabels {
  const input: Labels = {};
  const given = definition.nodes.find((n) => n.type === 'start')?.config.inputs;
  for (const i of inputsOf(definition)) {
    const label = Array.isArray(given) ? asLabel((given.find((x) => isObject(x) && x.name === i.name) as { label?: unknown } | undefined)?.label) : '';
    if (i.name && label) input[i.name] = label;
  }
  const variables: Labels = {};
  for (const v of definition.variables) if (asLabel(v.label)) variables[v.name] = asLabel(v.label);

  const nodes = new Map(definition.nodes.map((n) => [n.id, n]));
  const steps: WorkflowLabels['steps'] = {};
  const working = new Set<string>();

  /** The label of the value that an expression passes on, and the labels inside it. */
  const passed = (n: WorkflowNode, source: string): { label: string; inside: Labels } => {
    let label = '';
    const inside: Labels = {};
    let paths: string[][] = [];
    try {
      paths = valuePaths(source);
    } catch (err) {
      if (!(err instanceof ExpressionError)) throw err;
    }
    for (const [root, ...rest] of paths) {
      let from: Labels = {};
      let path = rest.join('.');
      if (root === 'input') from = input;
      else if (root === 'vars') from = variables;
      else if (root === 'steps' && rest[0] && rest[0] !== n.id) {
        from = step(rest[0]).output;
        path = rest.slice(1).join('.');
      }
      label ||= own(from, path);
      for (const [k, v] of Object.entries(under(from, path))) if (!Object.hasOwn(inside, k)) inside[k] = v;
    }
    return { label, inside };
  };
  const expression = (n: WorkflowNode, source: unknown, at: string): Labels => (typeof source === 'string' ? below(at, passed(n, source).inside) : {});

  /** The labels of a field of the kind "values". */
  const values = (n: WorkflowNode, given: unknown, names: unknown, inherited: Labels = {}): Labels => {
    const out: Labels = {};
    if (!isObject(given)) return out;
    for (const [key, value] of Object.entries(given)) {
      let from = { label: '', inside: {} as Labels };
      if (typeof value === 'string') {
        try {
          const parts = parseTemplate(value);
          if (parts.length === 1 && parts[0]!.expression !== undefined) from = passed(n, parts[0]!.expression);
        } catch (err) {
          if (!(err instanceof ExpressionError)) throw err;
        }
      }
      const label = own(names, key) || own(inherited, key) || from.label;
      if (label) out[key] = label;
      Object.assign(out, below(key, from.inside));
    }
    return out;
  };

  function find(n: WorkflowNode): { input: Labels; output: Labels } {
    const c = n.config;
    switch (n.type) {
      case 'start':
        return { input: {}, output: input };
      case 'ai.extract': {
        const fields: Labels = {};
        for (const f of Array.isArray(c.fields) ? c.fields : []) if (isObject(f) && typeof f.name === 'string' && asLabel(f.label)) fields[f.name] = asLabel(f.label);
        return { input: below('fields', fields), output: { ...below('data', fields), ...below('missing', fields) } };
      }
      case 'human.approval': {
        const data = values(n, c.data, c.labels);
        if (!c.items) return { input: data, output: below('data', data) };
        const items = passed(n, asLabel(c.items)).inside;
        for (const f of itemFieldsOf(c.itemFields)) if (asLabel(f.label)) items[f.name] = asLabel(f.label);
        return {
          input: { ...data, ...below('items', items) },
          output: { ...below('data', data), ...below('approvedItems', items), ...below('rejectedItems', items), ...below('itemDecisions.before', items) },
        };
      }
      case 'data.transform':
      case 'flow.output':
        return { input: {}, output: values(n, c.values, c.labels) };
      case 'data.variables':
        return { input: {}, output: values(n, c.values, null, variables) };
      case 'flow.subworkflow': {
        const child = Object.hasOwn(children, n.id) ? children[n.id] : undefined;
        return { input: values(n, c.input, null, child?.input), output: below('output', child?.output ?? {}) };
      }
      case 'file.export':
        return { input: expression(n, c.data, 'data'), output: {} };
      case 'ai.validate': {
        const value = expression(n, c.value, 'value');
        return { input: value, output: value };
      }
      default:
        return { input: {}, output: {} };
    }
  }
  function step(id: string): { input: Labels; output: Labels } {
    if (Object.hasOwn(steps, id)) return steps[id]!;
    const n = nodes.get(id);
    // A draft may still go in a circle.
    if (!n || working.has(id)) return { input: {}, output: {} };
    working.add(id);
    const found = find(n);
    working.delete(id);
    return (steps[id] = n.settings?.forEach ? { input: below('items', found.input), output: below('items', found.output) } : found);
  }
  for (const n of definition.nodes) step(n.id);

  const output: Labels = {};
  for (const n of definition.nodes) if (n.type === 'flow.output') Object.assign(output, steps[n.id]!.output);
  return { input, variables, output, steps };
}

/** The label of a field, or its name when it has none. */
export const labelAt = (labels: Labels | undefined, path: string, name = path): string => own(labels, path) || name;
