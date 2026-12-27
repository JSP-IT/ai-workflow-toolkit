import { emptyDefinition, nodeType, validateDefinition, type Definition } from '@awt/shared';
import { describe, expect, it } from 'vitest';
import { addNode, changeNode, COLUMN, connect, duplicateNode, historyReducer, mayConnect, newHistory, removeParts, renameId, tidy } from '../src/editor/model.ts';

const add = (d: Definition, type: string, after?: string) => addNode(d, nodeType(type)!, type, after ? { after } : {});
const ways = (d: Definition) => d.edges.map((e) => `${e.source}:${e.output}>${e.target}`).sort();

describe('changes of a workflow', () => {
  const one = add(emptyDefinition(), 'ai.generate', 'start');
  const two = add(one.definition, 'human.approval', one.id);

  it('adds a step after the chosen one and connects it', () => {
    expect(ways(two.definition)).toEqual(['generate:out>approval', 'start:out>generate']);
    expect(two.definition.nodes[2]!.position.x).toBe(two.definition.nodes[1]!.position.x + COLUMN);
    // The approval has two ways out: the next steps take them in turn.
    const yes = add(two.definition, 'notify', 'approval');
    const no = add(yes.definition, 'notify', 'approval');
    expect(ways(no.definition)).toEqual(expect.arrayContaining(['approval:approved>notify', 'approval:rejected>notify2']));
    const places = no.definition.nodes.map((n) => `${n.position.x},${n.position.y}`);
    expect(new Set(places).size).toBe(places.length);
  });

  it('puts a step between two others and moves the rest out of the way', () => {
    const between = add(two.definition, 'ai.summarize', 'generate');
    expect(ways(between.definition)).toEqual(['generate:out>summarize', 'start:out>generate', 'summarize:out>approval']);
    const x = (id: string) => between.definition.nodes.find((n) => n.id === id)!.position.x;
    expect(x('approval') - x('summarize')).toBe(COLUMN);
  });

  it('refuses a circle, a way to the start and the same connection twice', () => {
    expect(mayConnect(two.definition, 'approval', 'generate')).toBe(false);
    expect(mayConnect(two.definition, 'approval', 'start')).toBe(false);
    expect(mayConnect(two.definition, 'approval', 'approval')).toBe(false);
    expect(connect(two.definition, 'approval', 'approved', 'generate')).toBe(two.definition);
    expect(connect(two.definition, 'start', 'out', 'generate')).toBe(two.definition);
  });

  it('removes a step with its connections, but never the start', () => {
    expect(ways(removeParts(two.definition, ['generate', 'start'], []))).toEqual([]);
    expect(removeParts(two.definition, ['start'], []).nodes).toHaveLength(3);
  });

  it('takes away the connections of a branch that no longer exists', () => {
    const d = add(changeNode(one.definition, 'generate', { settings: { onError: 'branch' } }), 'notify', 'generate').definition;
    const both = connect(d, 'generate', 'error', add(d, 'notify').id);
    const withError = connect(add(d, 'notify').definition, 'generate', 'error', 'notify2');
    expect(both).toBeDefined();
    expect(ways(withError)).toContain('generate:error>notify2');
    expect(ways(changeNode(withError, 'generate', { settings: { onError: 'fail' } }))).not.toContain('generate:error>notify2');
  });

  it('changes the id of a step everywhere, and not words that only look like it', () => {
    let d = changeNode(two.definition, 'approval', { config: { title: 'steps.generate is not a value, {{ steps.generate.text }} is', data: { a: '{{ steps.generate.text + steps.generate2.x }}' } } });
    d = renameId(d, 'generate', 'draft');
    expect(d.nodes[2]!.config).toEqual({ title: 'steps.generate is not a value, {{ steps.draft.text }} is', data: { a: '{{ steps.draft.text + steps.generate2.x }}' } });
    expect(ways(d)).toEqual(['draft:out>approval', 'start:out>draft']);
    expect(renameId(d, 'draft', 'approval')).toBe(d);
    expect(renameId(d, 'draft', 'not an id')).toBe(d);
  });

  it('duplicates a step to a free place without its connections', () => {
    const copy = duplicateNode(two.definition, 'approval')!;
    expect(copy.id).toBe('approval2');
    expect(ways(copy.definition)).toEqual(ways(two.definition));
    expect(duplicateNode(two.definition, 'start')).toBeNull();
  });

  it('puts the steps in columns without two in the same place', () => {
    let d = two.definition;
    for (let i = 0; i < 3; i++) d = add(d, 'notify', 'approval').definition;
    d = tidy({ ...d, nodes: d.nodes.map((n) => ({ ...n, position: { x: 0, y: 0 } })) });
    expect(d.nodes.find((n) => n.id === 'approval')!.position.x).toBe(2 * COLUMN);
    expect(new Set(d.nodes.map((n) => JSON.stringify(n.position))).size).toBe(d.nodes.length);
  });

  it('gives steps whose only problems are the fields that a person has to fill in', () => {
    expect([...new Set(validateDefinition(two.definition).filter((i) => i.severity === 'error').map((i) => i.code))]).toEqual(['required']);
  });
});

describe('undo and redo', () => {
  const d = (name: string) => emptyDefinition(name);
  it('goes back and forth, and a new change ends the way forward', () => {
    let h = newHistory(d('0'));
    for (const n of ['1', '2', '3']) h = historyReducer(h, { type: 'set', definition: d(n), at: 0 });
    h = historyReducer(historyReducer(h, { type: 'undo' }), { type: 'undo' });
    expect(h.present.nodes[0]!.name).toBe('1');
    expect(historyReducer(h, { type: 'redo' }).present.nodes[0]!.name).toBe('2');
    h = historyReducer(h, { type: 'set', definition: d('4'), at: 0 });
    expect(historyReducer(h, { type: 'redo' })).toBe(h);
  });
  it('takes the typing in one field as one change', () => {
    let h = newHistory(d(''));
    for (const [i, n] of ['a', 'ab', 'abc'].entries()) h = historyReducer(h, { type: 'set', definition: d(n), key: 'name', at: i * 100 });
    h = historyReducer(h, { type: 'set', definition: d('later'), key: 'name', at: 10_000 });
    h = historyReducer(h, { type: 'undo' });
    expect(h.present.nodes[0]!.name).toBe('abc');
    expect(historyReducer(h, { type: 'undo' }).present.nodes[0]!.name).toBe('');
  });
});
