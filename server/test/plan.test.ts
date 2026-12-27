import { describe, expect, it } from 'vitest';
import { planNext, type StepStatus } from '../src/engine/plan.ts';
import { edges, node } from './helpers.ts';

const plan = (links: string, states: Record<string, StepStatus | [StepStatus, string[]]>) => {
  const e = edges(links);
  const ids = [...new Set(e.flatMap((x) => [x.source, x.target]))];
  return planNext(
    { nodes: ids.map((id) => node(id, 'data.transform')), edges: e, variables: [] },
    ids.map((id) => {
      const s = states[id] ?? 'pending';
      return Array.isArray(s) ? { nodeId: id, status: s[0], outputs: s[1] } : { nodeId: id, status: s, outputs: s === 'succeeded' ? ['out'] : null };
    }),
  );
};

describe('what comes next', () => {
  it('begins with the step that nothing leads to', () => expect(plan('a>b, b>c', {})).toEqual({ ready: ['a'], skipped: [], finished: false }));
  it('starts parallel branches together', () => expect(plan('a>b, a>c, b>d, c>d', { a: 'succeeded' }).ready).toEqual(['b', 'c']));
  it('waits for all branches before a join', () => {
    expect(plan('a>b, a>c, b>d, c>d', { a: 'succeeded', b: 'succeeded', c: 'running' })).toEqual({ ready: [], skipped: [], finished: false });
    expect(plan('a>b, a>c, b>d, c>d', { a: 'succeeded', b: 'succeeded', c: 'succeeded' }).ready).toEqual(['d']);
  });
  it('skips the branch that was not chosen, to its end', () => expect(plan('a:true>b, a:false>c, c>d', { a: ['succeeded', ['true']] })).toMatchObject({ ready: ['b'], skipped: ['c', 'd'] }));
  it('joins when only one of the branches was taken', () => expect(plan('a:true>b, a:false>c, b>d, c>d', { a: ['succeeded', ['true']], b: 'succeeded' })).toMatchObject({ ready: ['d'], skipped: ['c'] }));
  it('goes from a failed step only along its error branch', () => expect(plan('a>b, a:error>c', { a: ['failed', ['error']] })).toMatchObject({ ready: ['c'], skipped: ['b'] }));
  it('is finished when every step has ended, and only then', () => {
    expect(plan('a>b, a:error>c', { a: 'succeeded', b: 'succeeded' })).toEqual({ ready: [], skipped: ['c'], finished: true });
    expect(plan('a>b', { a: 'succeeded', b: 'waiting' }).finished).toBe(false);
    expect(plan('a>b', { a: 'succeeded', b: 'retrying' }).finished).toBe(false);
  });
});
