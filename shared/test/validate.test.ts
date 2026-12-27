import { describe, expect, it } from 'vitest';
import { defaultConfig, NODE_TYPES, nodeType, outputsOf, readDefinition, validateDefinition, type Definition, type IssueCode, type Resources, type WorkflowNode } from '../src/index.ts';

const node = (id: string, type: string, config: Record<string, unknown> = {}, settings?: WorkflowNode['settings']): WorkflowNode => ({
  id,
  type,
  name: id,
  position: { x: 0, y: 0 },
  config: { ...defaultConfig(type), ...config },
  ...(settings ? { settings } : {}),
});
const edge = (source: string, target: string, output = 'out') => ({ id: `${source}-${output}-${target}`, source, output, target });
const good = (): Definition => ({
  nodes: [
    node('start', 'start', { inputs: [{ name: 'text', label: 'Text', type: 'longtext', required: true }] }),
    node('sum', 'ai.summarize', { text: '{{ input.text }}' }),
    node('ok', 'human.approval', { title: 'Check {{ steps.sum.text }}' }),
    node('end', 'flow.output', { values: { text: '{{ steps.sum.text }}' } }),
  ],
  edges: [edge('start', 'sum'), edge('sum', 'ok'), edge('ok', 'end', 'approved')],
  variables: [],
});
const codes = (d: Definition, r?: Resources): IssueCode[] => validateDefinition(d, r).filter((i) => i.severity === 'error').map((i) => i.code);
const changed = (change: (d: Definition) => void) => {
  const d = good();
  change(d);
  return codes(d);
};

describe('validation', () => {
  it('accepts a good workflow and warns about an open way out', () => {
    expect(codes(good())).toEqual([]);
    expect(validateDefinition(good())).toEqual([{ severity: 'warning', code: 'output_open', nodeId: 'ok', detail: 'rejected' }]);
  });

  it.each<[IssueCode, (d: Definition) => void]>([
    ['one_start', (d) => void d.nodes.push(node('start2', 'start'))],
    ['cycle', (d) => void d.edges.push(edge('ok', 'sum', 'rejected'))],
    ['unreachable', (d) => void d.nodes.push(node('alone', 'flow.delay'))],
    ['edge_node', (d) => void d.edges.push(edge('sum', 'ghost'))],
    ['edge_output', (d) => void d.edges.push(edge('sum', 'end', 'approved'))],
    ['duplicate_edge', (d) => void d.edges.push(edge('start', 'sum'))],
    ['duplicate_id', (d) => void d.nodes.push(node('sum', 'ai.summarize', { text: 'x' }))],
    ['start_has_input', (d) => void d.edges.push(edge('sum', 'start'))],
    ['unknown_type', (d) => void (d.nodes[1]!.type = 'shell.exec')],
    ['node_id', (d) => void d.nodes.push(node('has space', 'flow.delay'))],
    ['required', (d) => void (d.nodes[1]!.config.text = '')],
    ['expression', (d) => void (d.nodes[1]!.config.text = '{{ input. }}')],
    ['unknown_name', (d) => void (d.nodes[1]!.config.text = '{{ process.env }}')],
    ['unknown_step', (d) => void (d.nodes[1]!.config.text = '{{ steps.ghost.text }}')],
    ['later_step', (d) => void (d.nodes[1]!.config.text = '{{ steps.ok.comment }}')],
    ['range', (d) => void (d.nodes[1]!.config.sentences = 1000)],
    ['option', (d) => void (d.nodes[2]!.config.role = 'root')],
    ['value_type', (d) => void (d.nodes[1]!.config.text = 5)],
    ['repeat_waits', (d) => void (d.nodes[2]!.settings = { forEach: 'input.text' })],
    ['variable_name', (d) => void d.variables.push({ name: 'has space', value: 1 })],
    ['input_name', (d) => void (d.nodes[0]!.config.inputs = [{ name: '1x', type: 'text' }])],
  ])('finds %s', (code, change) => expect(changed(change)).toContain(code));

  it('checks connections, agents, workflows, collections and tools against the organisation', () => {
    const d = good();
    d.nodes[1]!.config.connectionId = 'c1';
    const none: Resources = { connections: [], agents: [], workflows: [], collections: [], tools: [] };
    expect(codes(d, none)).toEqual(['reference']);
    expect(codes(d, { ...none, connections: [{ id: 'c1', kind: 'http', enabled: true }] })).toEqual(['connection_kind']);
    expect(codes(d, { ...none, connections: [{ id: 'c1', kind: 'ollama', enabled: true }] })).toEqual([]);
  });

  it('gives a switch and an error branch their own ways out', () => {
    const n = node('s', 'flow.switch', { cases: [{ id: 'big', name: 'Big', condition: 'input.x > 1' }] }, { onError: 'branch' });
    expect(outputsOf(n).map((o) => o.id)).toEqual(['big', 'default', 'error']);
  });

  it('reads only known fields from unknown JSON', () => {
    expect(readDefinition(null)).toBeNull();
    expect(readDefinition({ nodes: [{}], edges: [] })).toBeNull();
    const d = readDefinition({ nodes: [{ id: 'a', type: 'start', evil: 1, settings: { maxAttempts: 9999, x: 1 } }], edges: [], extra: true });
    expect(d).toEqual({ nodes: [{ id: 'a', type: 'start', name: 'a', position: { x: 0, y: 0 }, config: {}, settings: { maxAttempts: 10 } }], edges: [], variables: [] });
  });

  it('has a catalogue with texts in both languages and unique types', () => {
    expect(new Set(NODE_TYPES.map((n) => n.type)).size).toBe(NODE_TYPES.length);
    for (const n of NODE_TYPES) {
      for (const text of [n.label, n.description, ...n.fields.map((f) => f.label), ...n.results.map((r) => r.label)]) {
        expect(text.en.trim() && text.fi.trim(), n.type).toBeTruthy();
      }
    }
    expect(nodeType('human.approval')?.waits).toBe(true);
  });
});
