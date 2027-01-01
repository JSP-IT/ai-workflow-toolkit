import { describe, expect, it } from 'vitest';
import { one } from '../src/db/database.ts';
import { flow, node, publish, runNow, start, world, type Org, type World } from './helpers.ts';

const PAGE = 'https://start.example.com';
const w: World = await world({ SUMMARY_ORIGIN: `${PAGE}/`, SESSION_IDLE_MINUTES: '30' });
const o: Org = await w.organization('Summary');
const value = (body: { items: { key: string; value: number }[] }, key: string) => body.items.find((i) => i.key === key)?.value;

describe('the summary for a common start page', () => {
  it('counts what this person may decide, what goes on and what failed', async () => {
    expect((await o.operator('GET', '/summary')).body).toEqual({
      version: 1,
      items: [
        { key: 'approvals.pending', value: 0, unit: 'count', attention: false, path: '/approvals' },
        { key: 'runs.active', value: 0, unit: 'count', attention: false, path: '/runs' },
        { key: 'runs.failed', value: 0, unit: 'count', attention: false, path: '/runs?status=failed' },
      ],
    });
    const asking = (name: string, role: string) => publish(o, name, flow([start(), node('ask', 'human.approval', { title: 'Secret title', role })], 'start>ask'));
    await runNow(w, o, await asking('Anyone', 'operator'));
    await runNow(w, o, await asking('Boss', 'admin'));
    const failing = await publish(o, 'Fails', flow([start(), node('bad', 'doc.read', { documents: '[]' })], 'start>bad'));
    const failed = await runNow(w, o, failing);
    expect(failed.status).toBe('failed');
    await runNow(w, o, failing, {}, { dryRun: true });

    const operator = (await o.operator('GET', '/summary')).body;
    expect([value(operator, 'approvals.pending'), value(operator, 'runs.active'), value(operator, 'runs.failed')]).toEqual([1, 2, 1]);
    expect(operator.items.map((i: { attention: boolean }) => i.attention)).toEqual([true, false, true]);
    expect(value((await o.admin('GET', '/summary')).body, 'approvals.pending')).toBe(2);
    for (const who of [o.viewer, o.auditor]) {
      const { body } = await who('GET', '/summary');
      expect(value(body, 'approvals.pending')).toBeUndefined();
      expect(value(body, 'runs.active')).toBe(2);
    }
    expect(JSON.stringify((await o.admin('GET', '/summary')).body)).not.toMatch(/Secret|Summary|@|Fails/);

    // A failure that has been tried again is no longer waiting for anyone. The new run failed as well, so there is still one.
    await o.operator('POST', `/runs/${failed.id}/retry`);
    await w.drain();
    expect(value((await o.operator('GET', '/summary')).body, 'runs.failed')).toBe(1);
    const other = await w.organization('Others');
    expect((await other.admin('GET', '/summary')).body.items.map((i: { value: number }) => i.value)).toEqual([0, 0, 0]);
  });

  it('tells only administrators which API keys end, without the keys', async () => {
    const made = (await o.admin('POST', '/api-keys', { name: 'Reporting', role: 'viewer', days: 10 })).body;
    await o.admin('POST', '/api-keys', { name: 'Endless', role: 'viewer', days: null });
    const gone = (await o.admin('POST', '/api-keys', { name: 'Gone', role: 'viewer', days: 5 })).body;
    await o.admin('DELETE', `/api-keys/${gone.id}`);
    const { body } = await o.admin('GET', '/summary');
    expect(body.keys).toEqual([{ key: 'apiKey', name: 'Reporting', expiresOn: new Date(w.clock.now.getTime() + 10 * 86_400_000).toISOString().slice(0, 10), path: '/settings?tab=keys' }]);
    expect(JSON.stringify(body)).not.toContain(made.key);
    for (const who of [o.editor, o.operator, o.viewer, o.auditor]) expect((await who('GET', '/summary')).body).not.toHaveProperty('keys');
    expect((await w.key(made.key)('GET', '/summary')).status).toBe(403);
  });

  it('can be read by the page that the setting names, and by no other', async () => {
    const cors = async (who: typeof o.viewer, method: string, path: string, origin: string) => {
      const { status, headers } = await who(method, path, undefined, { origin });
      return [status, headers['access-control-allow-origin'], headers['access-control-allow-credentials'], headers.vary];
    };
    expect(await cors(o.viewer, 'GET', '/summary', PAGE)).toEqual([200, PAGE, 'true', 'Origin']);
    // The page can tell that nobody is signed in.
    expect(await cors(w.anonymous, 'GET', '/summary', PAGE)).toEqual([401, PAGE, 'true', 'Origin']);
    for (const origin of ['https://start.example.com.evil.example', 'http://start.example.com', 'https://example.com', 'null']) expect(await cors(o.viewer, 'GET', '/summary', origin), origin).toEqual([200, undefined, undefined, 'Origin']);
    for (const [method, path] of [['GET', '/runs'], ['GET', '/me'], ['GET', '/summary/x'], ['GET', '/summary?x=1'], ['POST', '/summary'], ['OPTIONS', '/summary']] as const) expect((await cors(o.viewer, method, path, PAGE)).slice(1, 3), path).toEqual([undefined, undefined]);
    const off = await world();
    expect((await (await off.organization('Off')).viewer('GET', '/summary', undefined, { origin: PAGE })).headers).not.toHaveProperty('access-control-allow-origin');
  });

  it('does not keep the session alive', async () => {
    const p = await w.person(o.id, 'Idle One', 'viewer');
    for (let i = 0; i < 2; i++) {
      w.clock.forward(14 * 60);
      expect((await p('GET', '/summary')).status).toBe(200);
    }
    expect((await one<{ n: number }>(w.db, "SELECT count(*)::int AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.name = 'Idle One' AND s.last_seen_at = s.created_at"))!.n).toBe(1);
    w.clock.forward(3 * 60);
    expect((await p('GET', '/summary')).status).toBe(401);
  });

  it('does not start with a setting that is not one address', async () => {
    for (const bad of ['*', 'start.example.com', 'https://start.example.com/page', 'https://a.example.com,https://b.example.com', 'https://user@start.example.com']) await expect(world({ SUMMARY_ORIGIN: bad }), bad).rejects.toThrow('SUMMARY_ORIGIN must be one address');
  });
});
