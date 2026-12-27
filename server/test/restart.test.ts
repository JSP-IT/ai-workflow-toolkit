import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/db/database.ts';
import { cleanup, emptyDatabase, flow, node, start } from './helpers.ts';

/** The real server in a process of its own, over HTTP. Nothing is shared between two of them but the database. */
class Server {
  private child: ChildProcess | null = null;
  private out = '';
  private readonly env: Record<string, string>;
  url = '';
  cookie = '';

  constructor(databaseUrl: string, more: Record<string, string> = {}) {
    this.env = { ...more, PATH: process.env.PATH ?? '', DATABASE_URL: databaseUrl, SECRET_KEY: Buffer.alloc(32, 3).toString('base64'), PORT: '0' };
  }

  async start(): Promise<void> {
    this.out = '';
    this.child = spawn(process.execPath, [join(import.meta.dirname, '../src/index.ts')], { env: this.env });
    this.child.stdout!.on('data', (d: Buffer) => (this.out += d));
    this.child.stderr!.on('data', (d: Buffer) => (this.out += d));
    this.url = await this.wait(() => /Server listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(this.out)?.[1]);
  }

  async stop(signal: 'SIGTERM' | 'SIGKILL'): Promise<number | null> {
    const child = this.child!;
    this.child = null;
    if (child.exitCode !== null) return child.exitCode;
    const ended = new Promise<number | null>((resolve) => child.once('exit', resolve));
    child.kill(signal);
    return ended;
  }

  end = async () => void (this.child && (await this.stop('SIGKILL')));

  said = () => this.out;

  setupCode = () => this.wait(() => /setup code: (\S+)/.exec(this.out)?.[1]);

  async wait<T>(look: () => T | undefined | Promise<T | undefined>): Promise<T> {
    for (let i = 0; i < 300; i++) {
      const found = await look();
      if (found !== undefined) return found;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Nothing happened. The server said: ${this.out.slice(-2000)}`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async call(method: string, path: string, body?: object): Promise<any> {
    const res = await fetch(`${this.url}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'ai-workflow-toolkit', cookie: this.cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (res.headers.has('set-cookie')) this.cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    const json = await res.json();
    expect(res.ok, JSON.stringify(json)).toBe(true);
    return json;
  }
}

const settle = (s: Server, id: string, status: string) => s.wait(async () => { const run = await s.call('GET', `/runs/${id}`); return run.status === status ? run : undefined; });

describe('a server that stops while a run waits for a person', () => {
  it.each(['SIGTERM', 'SIGKILL'] as const)('continues after %s and a new start', { timeout: 60_000 }, async (signal) => {
    const { url } = await emptyDatabase();
    const server = new Server(url);
    cleanup(server.end);
    await server.start();
    await server.call('POST', '/auth/setup', { code: await server.setupCode(), organization: 'Firm', name: 'Admin', email: 'admin@example.com', password: 'a long password' });
    const definition = flow([
      start('text'),
      node('ai', 'ai.summarize', { text: '{{ input.text }}' }),
      node('ask', 'human.approval', { title: 'Publish?', data: { summary: '{{ steps.ai.text }}' } }),
      node('end', 'flow.output', { values: { text: '{{ steps.ask.data.summary }}', by: '{{ steps.ask.decidedBy }}' } }),
    ], 'start>ai, ai>ask, ask:approved>end');
    const w = await server.call('POST', '/workflows', { name: 'Restart', definition });
    await server.call('POST', `/workflows/${w.id}/publish`, {});
    const { id } = await server.call('POST', `/workflows/${w.id}/runs`, { input: { text: 'The meeting decided to order ten chairs.' } });
    await settle(server, id, 'waiting');

    expect(await server.stop(signal)).toBe(signal === 'SIGTERM' ? 0 : null);
    await expect(fetch(server.url)).rejects.toThrow();
    await server.start();

    const [approval] = (await server.call('GET', '/approvals')).items;
    expect(approval).toMatchObject({ runId: id, title: 'Publish?' });
    await server.call('POST', `/approvals/${approval.id}/decide`, { decision: 'approved', comment: 'After the restart' });
    const run = await settle(server, id, 'succeeded');
    expect(run.output).toEqual({ text: 'The meeting decided to order ten chairs.', by: 'Admin' });
    // The steps before the stop were done once.
    expect(run.events.filter((e: { type: string }) => e.type === 'step_started')).toHaveLength(4);
    expect(run.steps.map((s: { attempt: number }) => s.attempt)).toEqual([1, 1, 1, 1]);
  });

  it('takes the setup code from its settings, and does not write it to the log', { timeout: 60_000 }, async () => {
    const { url } = await emptyDatabase();
    const code = 'a-code-of-my-own-42';
    const server = new Server(url, { SETUP_CODE: code });
    cleanup(server.end);
    await server.start();
    await server.wait(() => (server.said().includes('SETUP_CODE') ? true : undefined));
    const wrong = await fetch(`${server.url}/api/v1/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'ai-workflow-toolkit' }, body: JSON.stringify({ code: 'a-code-of-my-own-43', organization: 'Firm', name: 'Admin', email: 'admin@example.com', password: 'a long password' }) });
    expect(wrong.status).toBe(403);
    await server.call('POST', '/auth/setup', { code, organization: 'Firm', name: 'Admin', email: 'admin@example.com', password: 'a long password' });
    expect((await server.call('GET', '/me')).organization.role).toBe('admin');
    expect(server.said()).not.toContain('a-code-of-my-own');
  });

  it('does not start with single sign-on when it is not clear which organisation it is for', { timeout: 60_000 }, async () => {
    const { url, db } = await emptyDatabase();
    await migrate(db);
    for (const name of ['One', 'Two']) await db.query('INSERT INTO organizations (name, created_at) VALUES ($1, now())', [name]);
    const sso = { OIDC_ISSUER: 'https://auth.example.com', OIDC_CLIENT_ID: 'x', OIDC_CLIENT_SECRET: 'hush-hush', PUBLIC_URL: 'https://workflows.example.com' };
    const unclear = new Server(url, sso);
    cleanup(unclear.end);
    void unclear.start().catch(() => undefined);
    await unclear.wait(() => (/There are several organisations\. Set OIDC_ORGANIZATION/.test(unclear.said()) ? true : undefined));
    expect(unclear.said()).not.toMatch(/listening|hush-hush/);
    // The service does not have to be there when this server starts.
    const clear = new Server(url, { ...sso, OIDC_ORGANIZATION: 'Two', AUTH_LOCAL_LOGIN: 'false' });
    cleanup(clear.end);
    await clear.start();
    expect(await clear.call('GET', '/auth/status')).toMatchObject({ setupRequired: false, auto: true });
    expect(clear.said()).not.toMatch(/setup code/);
  });

  it('finishes a step that a killed server left in the middle', { timeout: 90_000 }, async () => {
    const { url, db } = await emptyDatabase();
    const server = new Server(url);
    cleanup(server.end);
    await server.start();
    await server.call('POST', '/auth/setup', { code: await server.setupCode(), organization: 'Firm', name: 'Admin', email: 'admin@example.com', password: 'a long password' });
    const slow = await server.call('POST', '/connections', { name: 'Slow', kind: 'mock', config: { delayMs: 3000 } });
    const w = await server.call('POST', '/workflows', { name: 'Slow', definition: flow([start(), node('ai', 'ai.generate', { connectionId: slow.id, prompt: 'Write a letter.' })], 'start>ai') });
    await server.call('POST', `/workflows/${w.id}/publish`, {});
    const { id } = await server.call('POST', `/workflows/${w.id}/runs`, {});
    await server.wait(async () => (await server.call('GET', `/runs/${id}`)).steps.find((s: { nodeId: string; status: string }) => s.nodeId === 'ai' && s.status === 'running'));
    await server.stop('SIGKILL');
    // The lease of the dead server runs out in half a minute. The test does not wait for it.
    await db.query("UPDATE jobs SET leased_until = now() - interval '1 second'");
    await server.start();
    const run = await settle(server, id, 'succeeded');
    expect(run.events.map((e: { type: string }) => e.type)).toContain('step_recovered');
    expect(run.steps.find((s: { nodeId: string }) => s.nodeId === 'ai').attempt).toBe(2);
  });
});
