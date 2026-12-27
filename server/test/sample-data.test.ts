import { describe, expect, it } from 'vitest';
import { many, one } from '../src/db/database.ts';
import { addSampleData, SAMPLE_PASSWORD } from '../src/samples/sample-data.ts';
import { rawNames, world } from './helpers.ts';

describe.each(['en', 'fi'] as const)('sample data in %s', (language) => {
  it('fills an empty database once with real runs of the mock provider', { timeout: 60_000 }, async () => {
    const w = await world();
    expect(await addSampleData(w.app.context, language)).toBe(true);
    expect(await addSampleData(w.app.context, language)).toBe(false);
    const status = Object.fromEntries((await many<{ status: string; n: number }>(w.db, 'SELECT status, count(*)::int AS n FROM runs GROUP BY status')).map((r) => [r.status, r.n]));
    expect(status.succeeded).toBeGreaterThan(10);
    expect(status.failed).toBeGreaterThan(0);
    expect(status.waiting).toBe(3);
    // The only failures are the ones where the wrong file was given on purpose.
    expect(await many(w.db, "SELECT DISTINCT node_id FROM steps WHERE status = 'failed'")).toEqual([{ node_id: 'risks' }]);
    expect((await one<{ n: number }>(w.db, "SELECT count(*)::int AS n FROM steps WHERE provider <> 'mock'"))!.n).toBe(0);
    const login = await w.anonymous('POST', '/auth/login', { email: 'aino@example.com', password: SAMPLE_PASSWORD });
    expect(login.status).toBe(200);
    const as: Record<string, string> = { cookie: String(login.headers['set-cookie']).split(';')[0]! };
    for (const { id } of await many<{ id: string }>(w.db, 'SELECT DISTINCT ON (workflow_id, status) id FROM runs')) {
      const run = await w.anonymous('GET', `/runs/${id}`, undefined, as);
      expect(run.status).toBe(200);
      expect(rawNames(run.body)).toEqual([]);
    }
    // The example of Ollama works when the server allows its host, and until then the answer tells which host to allow.
    const ollama = (await one<{ id: string }>(w.db, "SELECT id FROM connections WHERE kind = 'ollama'"))!;
    expect((await w.anonymous('POST', `/connections/${ollama.id}/test`, undefined, { ...as, 'x-requested-with': 'ai-workflow-toolkit' })).body).toMatchObject({ ok: false, code: 'https_required', details: { host: 'ollama' } });
  });
});
