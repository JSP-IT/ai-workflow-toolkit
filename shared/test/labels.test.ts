import { describe, expect, it } from 'vitest';
import { choiceOf, defaultConfig, inputsOf, labelAt, labelsOf, nameOf, NODE_TYPES, readDefinition, validateDefinition, valuePaths, type Definition, type WorkflowNode } from '../src/index.ts';

const node = (id: string, type: string, config: Record<string, unknown> = {}, settings?: WorkflowNode['settings']): WorkflowNode => ({ id, type, name: id, position: { x: 0, y: 0 }, config: { ...defaultConfig(type), ...config }, ...(settings ? { settings } : {}) });
const flow = (nodes: WorkflowNode[], variables: Definition['variables'] = []): Definition => ({
  nodes, variables, edges: nodes.slice(1).map((n, i) => ({ id: n.id, source: nodes[i]!.id, output: nodes[i]!.type === 'human.approval' ? 'approved' : 'out', target: n.id })),
});
const field = (name: string, label?: string) => ({ name, type: 'text', required: true, description: '', ...(label === undefined ? {} : { label }) });
const start = node('start', 'start', { inputs: [{ name: 'rate', label: 'Hourly rate', type: 'number', required: true }, { name: 'note', type: 'text', required: false }] });
const extract = node('read', 'ai.extract', { text: '{{ input.note }}', fields: [field('dueDate', 'Eräpäivä'), field('net', 'Veroton summa'), field('plain')] });

describe('labels', () => {
  it('come from where the field is defined, and go along with a value that is passed on', () => {
    const d = flow([
      start, extract,
      node('sums', 'data.transform', { values: { net: '{{ coalesce(steps.read.data.net, 0) }}', total: '{{ steps.read.data.net * 1.255 }}', rate: '{{ input.rate }}' }, labels: { total: 'Yhteensä' } }),
      node('ok', 'human.approval', { title: 'Ok?', data: { due: '{{ steps.read.data.dueDate }}', net: '{{ steps.sums.net }}', total: '{{ steps.sums.total }}', plain: '{{ steps.read.data.plain }}', text: 'Net {{ steps.sums.net }}' }, labels: { net: 'Hinta ilman veroa' } }),
      node('end', 'flow.output', { values: { invoice: '{{ steps.none.data ?? steps.ok.data }}', vat: '{{ vars.vat }}' }, labels: { invoice: 'Lasku' } }),
    ], [{ name: 'vat', label: 'Verokanta', value: 25.5 }, { name: 'other', value: 1 }]);
    const l = labelsOf(d);
    expect(l.input).toEqual({ rate: 'Hourly rate' });
    expect(l.variables).toEqual({ vat: 'Verokanta' });
    expect(l.steps.read!.output).toEqual({ 'data.dueDate': 'Eräpäivä', 'data.net': 'Veroton summa', 'missing.dueDate': 'Eräpäivä', 'missing.net': 'Veroton summa' });
    // A calculated value has no label unless it is given one.
    expect(l.steps.sums!.output).toEqual({ net: 'Veroton summa', total: 'Yhteensä', rate: 'Hourly rate' });
    expect(l.steps.ok!.input).toEqual({ due: 'Eräpäivä', net: 'Hinta ilman veroa', total: 'Yhteensä' });
    expect(l.steps.ok!.output).toEqual({ 'data.due': 'Eräpäivä', 'data.net': 'Hinta ilman veroa', 'data.total': 'Yhteensä' });
    expect(l.output).toEqual({ invoice: 'Lasku', 'invoice.due': 'Eräpäivä', 'invoice.net': 'Hinta ilman veroa', 'invoice.total': 'Yhteensä', vat: 'Verokanta' });
    expect(labelAt(l.output, 'invoice.plain', 'plain')).toBe('plain');
  });

  it('are found inside a step that repeats, and in the workflow that a step runs', () => {
    const child = labelsOf(flow([start, extract, node('end', 'flow.output', { values: { due: '{{ steps.read.data.dueDate }}' } })]));
    const l = labelsOf(flow([start, { ...extract, id: 'each', settings: { forEach: '[1]' } }, node('sub', 'flow.subworkflow', { workflowId: 'x', input: { rate: '5', extra: '1' } }), node('end', 'flow.output', { values: { all: '{{ steps.sub.output }}' } })]), { sub: child });
    expect(l.steps.each!.output['items.data.net']).toBe('Veroton summa');
    expect(l.steps.sub).toEqual({ input: { rate: 'Hourly rate' }, output: { 'output.due': 'Eräpäivä' } });
    expect(l.output).toEqual({ 'all.due': 'Eräpäivä' });
  });

  it('are not needed: a workflow without them has none, and stays valid', () => {
    const d = flow([node('start', 'start', { inputs: [{ name: 'a', type: 'text', required: true }] }), node('read', 'ai.extract', { text: '{{ input.a }}', fields: [field('net')] }), node('end', 'flow.output', { values: { net: '{{ steps.read.data.net }}' } })]);
    expect(validateDefinition(d)).toEqual([]);
    expect(labelsOf(d)).toEqual({ input: {}, variables: {}, output: {}, steps: { start: { input: {}, output: {} }, read: { input: {}, output: {} }, end: { input: {}, output: {} } } });
    expect(inputsOf(d)[0]!.label).toBe('a');
  });

  it('do not trip over a draft that is broken, goes in a circle or uses the names of objects', () => {
    const d = flow([
      node('start', 'start', { inputs: 'x' }),
      node('a', 'data.transform', { values: { x: '{{ steps.b.y }}', bad: '{{ 1 + }}', open: '{{ x', toString: '{{ steps.toString.valueOf }}' }, labels: 'x' }),
      node('b', 'data.transform', { values: { y: '{{ steps.a.x }}' }, labels: { y: 5 } }),
      node('c', 'ai.extract', { fields: [null, { name: 5, label: 'x' }, { name: 'z', label: {} }] }),
    ]);
    expect(labelsOf(d).steps).toEqual({ start: { input: {}, output: {} }, a: { input: {}, output: {} }, b: { input: {}, output: {} }, c: { input: {}, output: {} } });
    expect(labelAt({}, 'toString')).toBe('toString');
  });

  it('are checked: a label is a short text', () => {
    const issues = (config: Record<string, unknown>, type = 'flow.output') => validateDefinition(flow([start, node('x', type, config)])).map((i) => [i.code, i.field, i.detail]);
    const values = { a: '1' };
    expect(issues({ values, labels: { a: 'A' } })).toEqual([]);
    expect(issues({ values, labels: { a: 5 } })).toEqual([['label', 'labels', 'a']]);
    expect(issues({ values, labels: { a: 'x'.repeat(201) } })).toEqual([['label', 'labels', 'a']]);
    expect(issues({ values, labels: ['a'] })).toEqual([['value_type', 'labels', undefined]]);
    expect(issues({ text: 'x', fields: [{ ...field('a'), label: 5 }] }, 'ai.extract')).toEqual([['label', 'fields', 'a']]);
    const d = flow([node('start', 'start', { inputs: [{ name: 'a', label: {}, type: 'text' }] }), node('x', 'flow.output', { values })]);
    expect(validateDefinition(d).map((i) => i.code)).toEqual(['label']);
  });

  it('stay with the variables when a definition is read', () => {
    const read = (variables: unknown) => readDefinition({ nodes: [], edges: [], variables })!.variables;
    expect(read([{ name: 'vat', label: 'VAT', value: 1 }, { name: 'b', label: 5, value: 2 }, { name: 'c', label: ' ' }])).toEqual([{ name: 'vat', label: 'VAT', value: 1 }, { name: 'b', value: 2 }, { name: 'c', value: null }]);
  });

  it('follow only expressions that give a value as it is', () => {
    expect(valuePaths('steps.a.data["total"]')).toEqual([['steps', 'a', 'data', 'total']]);
    expect(valuePaths('input.a ? steps.b.c : input.d')).toEqual([['steps', 'b', 'c'], ['input', 'd']]);
    for (const e of ['length(steps.a.b)', 'steps.a.b + 1', 'steps.a.b[0]', '"x"', '{ a: input.a }']) expect(valuePaths(e), e).toEqual([]);
  });
});

describe('the names that the application gives', () => {
  it('have words for every result in the library, and leave the names of people alone', () => {
    for (const n of NODE_TYPES) for (const r of n.results) expect(nameOf(n.type, 'output', r.key), `${n.type} ${r.key}`).toMatchObject({ en: expect.any(String), fi: expect.any(String) });
    expect(nameOf('ai.extract', 'output', 'data.text')).toBeNull();
    expect(nameOf('human.approval', 'input', 'title')).toBeNull();
    expect(nameOf('human.approval', 'input', 'items')).toEqual({ en: 'Items', fi: 'Kohteet' });
    expect(nameOf('human.approval', 'output', 'approvedItems.title')).toBeNull();
    expect(nameOf('human.approval', 'output', 'itemDecisions.before')).toEqual({ en: 'Before the correction', fi: 'Ennen korjausta' });
    expect(choiceOf('human.approval', 'output', 'itemDecisions.decision', 'approved')).toEqual({ en: 'Approved', fi: 'Hyväksytty' });
    expect(nameOf('data.security_report', 'output', 'open.severity')).toEqual({ en: 'Severity', fi: 'Vakavuus' });
    expect(nameOf('ai.summarize', 'output', 'items.text', true)).toMatchObject({ fi: 'Tiivistelmä' });
    expect(nameOf('data.csv', 'output', 'rows.name')).toBeNull();
    expect(nameOf('http.request', 'output', 'constructor')).toBeNull();
    expect(choiceOf('human.approval', 'output', 'decision', 'rejected')).toEqual({ en: 'Rejected', fi: 'Hylätty' });
    expect(choiceOf('ai.translate', 'input', 'language', 'fi')).toEqual({ en: 'Finnish', fi: 'Suomi' });
    expect(choiceOf('human.approval', 'output', 'data.decision', 'rejected')).toBeNull();
    expect(choiceOf('human.approval', 'input', 'items.severity', 'high')).toEqual({ en: 'High', fi: 'Korkea' });
    expect(choiceOf('human.approval', 'output', 'approvedItems.severity', 'info')).toEqual({ en: 'For information', fi: 'Tiedoksi' });
    expect(choiceOf('human.approval', 'input', 'items.severity', 'label')).toBeNull();
    expect(choiceOf('human.approval', 'input', 'items.urgency', 'high')).toBeNull();
    expect(choiceOf('findings.send', 'input', 'findings.0.severity', 'high')).toEqual({ en: 'High', fi: 'Korkea' });
  });
});
