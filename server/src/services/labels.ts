import { labelsOf, type Definition, type WorkflowLabels } from '@awt/shared';
import { one, type Queryable } from '../db/database.ts';
import type { Pins } from '../engine/types.ts';

/**
 * The labels of the values of a run. They come from the version that the run uses, and from the versions of the other
 * workflows that were fixed when it started, so a later edit does not change what an old run or approval shows.
 */
export async function runLabels(db: Queryable, definition: Definition, pins: Pins, above: string[] = []): Promise<WorkflowLabels> {
  const children: Record<string, WorkflowLabels> = {};
  for (const n of definition.nodes) {
    if (n.type !== 'flow.subworkflow') continue;
    const id = String(n.config.workflowId ?? '');
    const version = Object.hasOwn(pins.workflows, id) ? pins.workflows[id]! : null;
    // Workflows that run each other in a circle stop at a limit of the engine, and here at once.
    if (!version || above.includes(id) || above.length >= 5) continue;
    const row = await one<{ definition: Definition }>(db, 'SELECT definition FROM workflow_versions WHERE id = $1', [version]);
    if (row) children[n.id] = await runLabels(db, row.definition, pins, [...above, id]);
  }
  return labelsOf(definition, children);
}
