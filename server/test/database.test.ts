import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadMigrations, many, migrate, one } from '../src/db/database.ts';
import type { RouteSpec } from '../src/http.ts';
import { addSampleData } from '../src/samples/sample-data.ts';
import { emptyDatabase, world } from './helpers.ts';

describe('the database', () => {
  it('is brought up to date once, also when two servers start together', async () => {
    const { db } = await emptyDatabase();
    const both = await Promise.all([migrate(db), migrate(db)]);
    expect(both.flat()).toEqual(loadMigrations().map((m) => m.version));
    expect(await migrate(db)).toEqual([]);
  });

  it('keeps the people of version 0.1.0 and their roles, and then allows an auditor', async () => {
    const { db } = await emptyDatabase();
    await migrate(db, loadMigrations().filter((m) => m.version === 1));
    const org = (await one<{ id: string }>(db, "INSERT INTO organizations (name, created_at) VALUES ('Old', now()) RETURNING id"))!.id;
    const join = async (role: string) => {
      const user = (await one<{ id: string }>(db, "INSERT INTO users (email, name, password_hash, created_at) VALUES ($1, 'x', 'x', now()) RETURNING id", [`${role}@example.com`]))!.id;
      await db.query('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ($1, $2, $3, now())', [org, user, role]);
    };
    for (const role of ['viewer', 'operator', 'editor', 'admin']) await join(role);
    await expect(join('auditor')).rejects.toThrow('memberships_role_check');
    await migrate(db);
    await db.query("DELETE FROM users WHERE email = 'auditor@example.com'");
    await join('auditor');
    expect((await many<{ role: string }>(db, 'SELECT role FROM memberships ORDER BY role')).map((r) => r.role)).toEqual(['admin', 'auditor', 'editor', 'operator', 'viewer']);
    await expect(join('owner')).rejects.toThrow('memberships_role_check');
  });

  it('has the organisation in every table that is about one', async () => {
    const w = await world();
    const tables = await many<{ name: string }>(w.db, "SELECT t.table_name AS name FROM information_schema.tables t WHERE t.table_schema = 'public' AND NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_name = t.table_name AND c.column_name = 'org_id') ORDER BY 1");
    expect(tables.map((t) => t.name)).toEqual(['organizations', 'schema_migrations', 'users']);
  });

  // The time goes to the sample data, which is a month of real runs.
  it('answers in the form that the documentation promises', { timeout: 60_000 }, async () => {
    const sample = await world();
    const specs = (sample.app as unknown as { specs: RouteSpec[] }).specs;
    await addSampleData(sample.app.context, 'en');
    const login = await sample.anonymous('POST', '/auth/login', { email: 'aino@example.com', password: 'sample-password' });
    const cookie = { cookie: String(login.headers['set-cookie']) };
    const get = async (path: string) => (await sample.anonymous('GET', path, undefined, cookie)).body;
    const first = { '/workflows/{id}': (await get('/workflows'))[0].id, '/runs/{id}': (await get('/runs')).items[0].id, '/approvals/{id}': (await get('/approvals')).items[0].id, '/mcp/servers/{id}': (await get('/mcp/servers'))[0].id } as Record<string, string>;
    let checked = 0;
    for (const r of specs.filter((s) => s.method === 'GET' && s.response)) {
      const key = Object.keys(first).find((k) => r.path.startsWith(k));
      if (r.path.includes('{id}') && !key) continue;
      const body = await get(r.path.replace('{id}', first[key ?? ''] ?? '').replace('{number}', '1'));
      // Dates travel as text.
      const revive = (v: unknown): unknown => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) ? new Date(v) : Array.isArray(v) ? v.map(revive) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)])) : v);
      const loose = r.response!.safeParse(revive(body));
      const issues = loose.success ? [] : loose.error.issues.filter((i) => !(i.code === 'invalid_type' && i.message.includes('received Date')));
      expect(issues, `${r.path} ${z.prettifyError({ issues } as never)}`).toEqual([]);
      checked++;
    }
    expect(checked).toBeGreaterThan(25);
  });
});
