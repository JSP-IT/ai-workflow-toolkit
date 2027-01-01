import { can, levelsOf } from '@awt/shared';
import { z } from 'zod';
import { many, one } from '../db/database.ts';
import type { AppContext, Routes } from '../http.ts';

const DAY = 86_400_000;
const Item = z.object({ key: z.string(), value: z.number(), unit: z.enum(['count', 'percent']), of: z.number().optional(), attention: z.boolean(), path: z.string() });
const Key = z.object({ key: z.string(), name: z.string(), expiresOn: z.iso.date(), path: z.string() });

/**
 * A few numbers for a start page that several applications have in common. The browser asks for them with the person's own
 * session, so they are what the person could see here. There are no titles, names of people or secrets in them.
 */
export function summaryRoutes(routes: Routes, { db, now }: AppContext): void {
  routes.add({
    method: 'GET', path: '/summary', tag: 'Statistics', access: 'view', peopleOnly: true, quiet: true, summary: 'A few numbers for a common start page',
    description:
      'Approvals that this person may decide, runs that go on and runs that failed within 7 days and have not been tried again. Administrators also get the API keys that end, by the names that they gave them. It does not keep the session alive. A page of another address can read it only when SUMMARY_ORIGIN names that address.',
    response: z.object({ version: z.literal(1), items: z.array(Item), keys: z.array(Key).optional() }),
    handler: async ({ auth }) => {
      const at = now();
      const n = (await one<{ approvals: number; active: number; failed: number }>(
        db,
        `SELECT (SELECT count(*)::int FROM approvals WHERE org_id = $1 AND status = 'pending' AND role = ANY($2)) AS approvals,
                (SELECT count(*)::int FROM runs WHERE org_id = $1 AND status IN ('running', 'waiting') AND parent_run_id IS NULL) AS active,
                (SELECT count(*)::int FROM runs r WHERE org_id = $1 AND status = 'failed' AND parent_run_id IS NULL AND NOT dry_run AND finished_at >= $3
                    AND NOT EXISTS (SELECT 1 FROM runs later WHERE later.org_id = $1 AND later.retry_of = r.id)) AS failed`,
        [auth.orgId, can(auth.role, 'approve') ? levelsOf(auth.role) : [], new Date(at.getTime() - 7 * DAY)],
      ))!;
      const items: z.infer<typeof Item>[] = [
        ...(can(auth.role, 'approve') ? [{ key: 'approvals.pending', value: n.approvals, unit: 'count' as const, attention: n.approvals > 0, path: '/approvals' }] : []),
        { key: 'runs.active', value: n.active, unit: 'count', attention: false, path: '/runs' },
        { key: 'runs.failed', value: n.failed, unit: 'count', attention: n.failed > 0, path: '/runs?status=failed' },
      ];
      if (!can(auth.role, 'admin')) return { version: 1, items };
      // A key that ended lately may still be in use somewhere, so it is told until someone revokes it or a month has gone.
      const keys = await many<{ name: string; expiresAt: Date }>(
        db, 'SELECT name, expires_at AS "expiresAt" FROM api_keys WHERE org_id = $1 AND revoked_at IS NULL AND expires_at > $2 ORDER BY expires_at, name LIMIT 50', [auth.orgId, new Date(at.getTime() - 30 * DAY)],
      );
      return { version: 1, items, keys: keys.map((k) => ({ key: 'apiKey', name: k.name, expiresOn: k.expiresAt.toISOString().slice(0, 10), path: '/settings?tab=keys' })) };
    },
  });
}
