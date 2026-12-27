import { many } from '../db/database.ts';
import type { Engine } from '../engine/engine.ts';

/**
 * Deletes what is older than each organisation keeps: finished runs with everything about them (steps, history,
 * approvals, tool calls, documents that they made), uploaded documents that no remaining run was given, old notifications,
 * events and unused test versions. The audit log stays for as long again, and at least a year.
 */
export async function applyRetention(engine: Engine): Promise<{ runs: number; documents: number }> {
  const { db, config, now } = engine.deps;
  const total = { runs: 0, documents: 0 };
  for (const org of await many<{ id: string; days: number | null }>(db, "SELECT id, (settings->>'retentionDays')::int AS days FROM organizations")) {
    const days = org.days ?? config.retentionDays;
    const before = new Date(now().getTime() - days * 86_400_000);
    const runs = await db.query("DELETE FROM runs WHERE org_id = $1 AND parent_run_id IS NULL AND finished_at < $2", [org.id, before]);
    const documents = await db.query(
      `DELETE FROM documents d WHERE org_id = $1 AND origin = 'upload' AND created_at < $2
         AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.org_id = $1 AND position(d.id::text IN r.input::text) > 0)`,
      [org.id, before],
    );
    await db.query('DELETE FROM notifications WHERE org_id = $1 AND created_at < $2', [org.id, before]);
    await db.query('DELETE FROM events WHERE org_id = $1 AND received_at < $2', [org.id, before]);
    await db.query("DELETE FROM workflow_versions v WHERE org_id = $1 AND kind = 'test' AND created_at < $2 AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.version_id = v.id)", [org.id, before]);
    await db.query('DELETE FROM audit_log WHERE org_id = $1 AND at < $2', [org.id, new Date(now().getTime() - Math.max(days * 2, 365) * 86_400_000)]);
    total.runs += runs.rowCount ?? 0;
    total.documents += documents.rowCount ?? 0;
  }
  await db.query('DELETE FROM sessions WHERE expires_at < $1', [now()]);
  return total;
}
