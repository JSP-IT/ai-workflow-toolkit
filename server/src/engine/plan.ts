import type { Definition } from '@awt/shared';

export type StepStatus = 'pending' | 'ready' | 'running' | 'retrying' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';

export interface PlanStep {
  nodeId: string;
  status: StepStatus;
  /** The ways out that a finished step chose. */
  outputs: string[] | null;
}

export interface Plan {
  /** Steps that can start now. */
  ready: string[];
  /** Steps that no chosen way leads to. */
  skipped: string[];
  /** Nothing is left to do or to wait for. */
  finished: boolean;
}

const FINAL = new Set<StepStatus>(['succeeded', 'failed', 'skipped', 'cancelled']);

/**
 * Decides what comes next. A step starts when every step before it is finished and at least one of the ways to it was
 * chosen; so parallel branches join by themselves, and a step after an untaken branch is skipped. It only looks at the
 * definition and the states, so it gives the same answer after a restart.
 */
export function planNext(definition: Definition, steps: PlanStep[]): Plan {
  const state = new Map(steps.map((s) => [s.nodeId, { ...s }]));
  const ready: string[] = [];
  const skipped: string[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of definition.nodes) {
      const step = state.get(n.id);
      if (!step || step.status !== 'pending') continue;
      const incoming = definition.edges.filter((e) => e.target === n.id);
      if (incoming.some((e) => !FINAL.has(state.get(e.source)?.status ?? 'skipped'))) continue;
      const chosen = incoming.length === 0 || incoming.some((e) => state.get(e.source)?.outputs?.includes(e.output));
      step.status = chosen ? 'ready' : 'skipped';
      step.outputs = null;
      (chosen ? ready : skipped).push(n.id);
      changed = true;
    }
  }
  return { ready, skipped, finished: [...state.values()].every((s) => FINAL.has(s.status)) };
}
