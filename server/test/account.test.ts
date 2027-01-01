import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { flow, node, publish, runNow, show, start, world } from './helpers.ts';

const password = 'correct horse battery';
const setup = { organization: 'Firm', name: 'First', email: 'First@Example.com', password };
const cookieOf = (headers: Record<string, unknown>) => String(headers['set-cookie']);

describe('accounts', () => {
  it('makes the first administrator with the code from the log, and only once', async () => {
    const w = await world();
    const code = w.app.context.setupCode;
    expect((await w.anonymous('GET', '/auth/status')).body).toMatchObject({ setupRequired: true, sso: null });
    expect((await w.anonymous('POST', '/auth/setup', { ...setup, code: 'guess' })).status).toBe(403);
    expect((await w.anonymous('POST', '/auth/setup', { ...setup, code, password: 'short' })).status).toBe(400);
    const done = await w.anonymous('POST', '/auth/setup', { ...setup, code });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(cookieOf(done.headers)).toMatch(/^awt_session=[\w-]+; Path=\/; HttpOnly; SameSite=Lax/);
    expect((await w.anonymous('POST', '/auth/setup', { ...setup, code })).body.error).toBe('already_set_up');
    const me = await w.anonymous('GET', '/me', undefined, { cookie: cookieOf(done.headers) });
    expect(me.body).toMatchObject({ user: { email: 'first@example.com', platformAdmin: true }, organization: { name: 'Firm', role: 'admin' } });
    expect((await w.anonymous('GET', '/connections', undefined, { cookie: cookieOf(done.headers) })).body).toMatchObject([{ kind: 'mock' }]);
  });

  it('signs in and out, and slows guessing down', async () => {
    const w = await world({ COOKIE_SECURE: 'true' });
    await w.anonymous('POST', '/auth/setup', { ...setup, code: w.app.context.setupCode });
    const login = (p: string, email = setup.email) => w.anonymous('POST', '/auth/login', { email, password: p });
    const ok = await login(password);
    expect(cookieOf(ok.headers)).toContain('; Secure');
    const cookie = { cookie: cookieOf(ok.headers) };
    expect((await w.anonymous('POST', '/auth/logout', {}, cookie)).status).toBe(200);
    expect((await w.anonymous('GET', '/me', undefined, cookie)).status).toBe(401);
    const [wrong, unknown] = [await login('wrong'), await login('wrong', 'nobody@example.com')];
    expect(wrong.body).toEqual(unknown.body);
    let last = wrong;
    for (let i = 0; i < 12; i++) last = await login('wrong');
    expect(last.status).toBe(429);
    expect((await login(password)).status).toBe(429);
    w.clock.forward(3600);
    expect((await login(password)).status).toBe(200);
  });

  it('ends a session after a pause and at its longest time', async () => {
    const w = await world({ SESSION_IDLE_MINUTES: '30', SESSION_MAX_HOURS: '1' });
    const o = await w.organization('Sessions');
    for (let i = 0; i < 2; i++) {
      w.clock.forward(29 * 60);
      expect((await o.admin('GET', '/me')).status).toBe(200);
    }
    w.clock.forward(3 * 60);
    expect((await o.admin('GET', '/me')).status).toBe(401);
    const late = await w.person(o.id, 'Late', 'viewer');
    w.clock.forward(31 * 60);
    expect((await late('GET', '/me')).status).toBe(401);
  });

  it('refuses a change that another site could have sent', async () => {
    const w = await world();
    const o = await w.organization('Csrf');
    expect((await o.editor('POST', '/workflows', { name: 'x' }, { 'x-requested-with': 'XMLHttpRequest' })).body.error).toBe('csrf');
    expect((await o.editor('POST', '/workflows', 'name=x', { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
    expect((await o.editor('POST', '/workflows', { name: 'x' })).status).toBe(201);
  });

  it('manages people, and always keeps an administrator', async () => {
    const w = await world();
    const o = await w.organization('People');
    const added = await o.admin('POST', '/members', { name: 'New', email: 'new@example.com', role: 'viewer', password });
    expect((await o.admin('POST', '/members', { name: 'New', email: 'NEW@example.com', role: 'viewer', password })).body.error).toBe('already_member');
    const other = await w.organization('Elsewhere');
    expect((await other.admin('POST', '/members', { name: 'Other name', email: 'new@example.com', role: 'admin', password: 'a different password' })).body.id).toBe(added.body.id);
    const login = await w.anonymous('POST', '/auth/login', { email: 'new@example.com', password });
    expect(login.status).toBe(200);
    expect((await w.anonymous('POST', '/auth/login', { email: 'new@example.com', password: 'a different password' })).status).toBe(401);

    const admins = (await o.admin('GET', '/members')).body.filter((m: { role: string }) => m.role === 'admin');
    const statuses = [];
    for (const m of admins.reverse()) statuses.push((await o.admin('PATCH', `/members/${m.id}`, { role: 'viewer' })).body.error ?? 'ok');
    expect(statuses.filter((s) => s === 'ok')).toHaveLength(1);
    expect((await o.admin('GET', '/me')).status).toBe(200);
  });

  it('changes a password and ends the other sessions', async () => {
    const w = await world();
    const o = await w.organization('Passwords');
    await o.admin('POST', '/members', { name: 'P', email: 'p@example.com', role: 'viewer', password });
    const session = async (p: string) => ({ cookie: cookieOf((await w.anonymous('POST', '/auth/login', { email: 'p@example.com', password: p })).headers) });
    const [one, two] = [await session(password), await session(password)];
    expect((await w.anonymous('POST', '/me/password', { current: 'wrong', password: 'something else long' }, one)).body.error).toBe('current_password');
    expect((await w.anonymous('POST', '/me/password', { current: password, password: 'something else long' }, one)).status).toBe(200);
    expect((await w.anonymous('GET', '/me', undefined, one)).status).toBe(200);
    expect((await w.anonymous('GET', '/me', undefined, two)).status).toBe(401);
  });

  it('writes down what matters, without secrets', async () => {
    const w = await world();
    const o = await w.organization('Audit');
    const c = (await o.admin('POST', '/connections', { name: 'Shop', kind: 'http', config: { baseUrl: 'https://shop.example.com' }, secret: 'very-secret-key' })).body;
    expect(JSON.stringify(c)).not.toContain('very-secret-key');
    expect((await o.admin('PATCH', `/connections/${c.id}`, { config: { baseUrl: 'https://evil.example.com' } })).body.error).toBe('secret_again');
    const run = await runNow(w, o, await publish(o, 'W', flow([start('password', 'to'), node('a', 'data.transform', { values: { note: 'Paid to {{ input.to }}' } })], 'start>a')), { password: 'hunter2', to: 'FI21 1234 5600 0007 85' });
    const hidden = (await o.viewer('GET', `/runs/${run.id}`)).body;
    expect(JSON.stringify(hidden)).not.toMatch(/hunter2|FI21/);
    expect((await o.operator('GET', `/runs/${run.id}?reveal=true`)).status).toBe(403);
    expect(JSON.stringify(await show(o, run.id))).toMatch(/hunter2[\s\S]*FI21/);
    const log = (await o.admin('GET', '/audit')).body.items;
    expect(log.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['connection.created', 'workflow.published', 'run.revealed']));
    const { rows } = await w.db.query('SELECT to_jsonb(c)::text AS row FROM connections c UNION ALL SELECT to_jsonb(a)::text FROM audit_log a');
    expect(JSON.stringify([rows, w.logs])).not.toContain('very-secret-key');
  });

  it('gives a new password on the command line, and ends the sessions', async () => {
    const w = await world();
    const o = await w.organization('Forgotten');
    const email = (await o.admin('GET', '/me')).body.user.email as string;
    const reset = (who: string) => promisify(execFile)(process.execPath, [join(import.meta.dirname, '../src/reset-password.ts'), who], { env: { ...process.env, DATABASE_URL: w.url } });
    const { stdout } = await reset(email.toUpperCase());
    expect((await o.admin('GET', '/me')).status).toBe(401);
    expect((await w.anonymous('POST', '/auth/login', { email, password: /New password: (\S+)/.exec(stdout)![1] })).status).toBe(200);
    await expect(reset('nobody@example.com')).rejects.toMatchObject({ code: 1 });
  });

  it('serves only its health when a process does nothing but background work', async () => {
    const w = await world({ MODE: 'worker' });
    expect((await w.anonymous('GET', '/api/health')).status).toBe(200);
    for (const path of ['/auth/status', '/openapi.json', '/runs']) expect((await w.anonymous('GET', path)).status).toBe(404);
  });

  it('has a health check, security headers and no answers about its inside', async () => {
    const w = await world();
    const health = await w.anonymous('GET', '/api/health');
    expect(health.body).toEqual({ status: 'ok', version: '0.4.0' });
    expect(health.headers['content-security-policy']).toContain("default-src 'self'");
    expect(String(health.headers['content-security-policy'])).not.toContain('unsafe');
    expect(health.headers).toMatchObject({ 'x-content-type-options': 'nosniff' });
    expect((await w.anonymous('GET', '/api/v1/nothing')).body).toEqual({ error: 'not_found', message: expect.any(String) });
    const o = await w.organization('Errors');
    expect((await o.viewer('GET', '/runs?limit=abc')).body.error).toBe('validation');
    expect((await o.editor('POST', '/workflows', '{"a":', { 'content-type': 'application/json' })).body.error).toBe('json');
    const query = w.db.query;
    w.db.query = (async () => { throw new Error('secret detail of the database'); }) as never;
    const broken = await w.anonymous('GET', '/api/health');
    w.db.query = query;
    expect(broken.status).toBe(503);
    expect(JSON.stringify(broken.body)).not.toContain('secret detail');
  });
});
