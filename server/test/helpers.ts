import type { Definition, NodeSettings, Role, WorkflowNode } from '@awt/shared';
import { defaultConfig, nameOf } from '@awt/shared';
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, expect } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createSession, SESSION_COOKIE } from '../src/auth/sessions.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { connect, migrate, one, type Db } from '../src/db/database.ts';
import { drain } from '../src/engine/worker.ts';
import { createOrganization } from '../src/routes/account.ts';

/** A PostgreSQL server where the tests may create databases. See CONTRIBUTING.md. */
const SERVER = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:8539/postgres';

const cleanups: (() => Promise<unknown>)[] = [];
afterAll(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
export const cleanup = (fn: () => Promise<unknown>) => void cleanups.push(fn);

/** A database of its own for the caller, dropped after the test file. */
export async function emptyDatabase(): Promise<{ db: Db; url: string }> {
  const name = `awt_test_${randomBytes(8).toString('hex')}`;
  const server = connect({ url: SERVER, maxConnections: 1 });
  await server.query(`CREATE DATABASE ${name}`);
  const url = new URL(SERVER);
  url.pathname = `/${name}`;
  const db = connect({ url: url.href, maxConnections: 8 });
  cleanup(async () => {
    await db.close();
    await server.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await server.close();
  });
  return { db, url: url.href };
}

export interface Reply {
  status: number;
  // The tests check the content themselves.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  headers: Record<string, unknown>;
}
export type Api = (method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<Reply>;

export interface Org {
  id: string;
  admin: Api;
  editor: Api;
  operator: Api;
  viewer: Api;
  auditor: Api;
}

export interface World {
  app: FastifyInstance;
  db: Db;
  url: string;
  config: Config;
  clock: { now: Date; forward: (seconds: number) => void };
  logs: string[];
  anonymous: Api;
  /** An organisation with a person in every role. */
  organization: (name: string) => Promise<Org>;
  person: (orgId: string | null, name: string, role: Role, platformAdmin?: boolean) => Promise<Api>;
  key: (key: string) => Api;
  /** Does the work that is due now. */
  drain: () => Promise<number>;
}

const HASH = 'scrypt$2$8$1$AAAA$AAAA';

export async function world(env: Record<string, string> = {}): Promise<World> {
  const { db, url } = await emptyDatabase();
  await migrate(db);
  const clock = { now: new Date('2026-12-28T10:00:00Z'), forward: (s: number) => void (clock.now = new Date(clock.now.getTime() + s * 1000)) };
  const logs: string[] = [];
  const config = loadConfig({ DATABASE_URL: url, SECRET_KEY: Buffer.alloc(32, 7).toString('base64'), OUTBOUND_PRIVATE_HOSTS: '127.0.0.1', SESSION_IDLE_MINUTES: '43200', SESSION_MAX_HOURS: '8760', ...env });
  const app = await buildApp({ config, db, now: () => clock.now, logTo: { write: (l) => void logs.push(l) } });
  cleanup(async () => {
    await app.close();
    await app.context.outbound.close();
  });
  const client =
    (headers: Record<string, string>): Api =>
    async (method, path, body, extra = {}) => {
      const res = await app.inject({
        method: method as 'GET',
        url: path.startsWith('/hooks/') || path.startsWith('/api/') || path.startsWith('/auth/oidc/') ? path : `/api/v1${path}`,
        headers: { 'x-requested-with': 'ai-workflow-toolkit', ...headers, ...extra },
        ...(body === undefined ? {} : { payload: body as object }),
      });
      const isJson = String(res.headers['content-type']).includes('json') && res.body;
      return { status: res.statusCode, body: isJson ? res.json() : res.body, headers: res.headers };
    };
  const person: World['person'] = async (orgId, name, role, platformAdmin = false) => {
    const { id } = (await one<{ id: string }>(db, 'INSERT INTO users (email, name, password_hash, platform_admin, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id', [`${name.toLowerCase().replace(/\W/g, '')}@example.com`, name, HASH, platformAdmin, clock.now]))!;
    if (orgId) await db.query('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [orgId, id, role, clock.now]);
    return client({ cookie: `${SESSION_COOKIE}=${await createSession(db, id, config, clock.now)}` });
  };
  return {
    app, db, url, config, clock, logs, person,
    anonymous: client({}),
    key: (key) => client({ authorization: `Bearer ${key}` }),
    drain: () => drain(app.context.engine),
    organization: async (name) => {
      const boss = (await one<{ id: string }>(db, 'INSERT INTO users (email, name, password_hash, created_at) VALUES ($1, $2, $3, $4) RETURNING id', [`${name.toLowerCase()}-owner@example.com`, `${name} owner`, HASH, clock.now]))!.id;
      const id = await db.transaction((tx) => createOrganization(tx, name, boss, clock.now));
      return { id, admin: await person(id, `${name} admin`, 'admin'), editor: await person(id, `${name} editor`, 'editor'), operator: await person(id, `${name} operator`, 'operator'), viewer: await person(id, `${name} viewer`, 'viewer'), auditor: await person(id, `${name} auditor`, 'auditor') };
    },
  };
}

export const node = (id: string, type: string, config: Record<string, unknown> = {}, settings?: NodeSettings): WorkflowNode => ({ id, type, name: id, position: { x: 0, y: 0 }, config: { ...defaultConfig(type), ...config }, ...(settings ? { settings } : {}) });
/** "start>a, a>b, b:true>c" */
export const edges = (text: string): Definition['edges'] =>
  text.split(',').map((e) => {
    const [from, target] = e.trim().split('>') as [string, string];
    const [source, output = 'out'] = from.split(':') as [string, string?];
    return { id: e.trim(), source, output, target };
  });
export const start = (...inputs: string[]) => node('start', 'start', { inputs: inputs.map((i) => ({ name: i.replace('!', ''), label: i, type: i.startsWith('!') ? 'json' : 'text', required: false })) });
export const flow = (nodes: WorkflowNode[], links: string, variables: Definition['variables'] = []): Definition => ({ nodes, edges: edges(links), variables });

/** Creates and publishes a workflow, and gives its id. */
export async function publish(o: Org, name: string, definition: Definition): Promise<string> {
  const made = await o.editor('POST', '/workflows', { name, definition });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const published = await o.editor('POST', `/workflows/${made.body.id}/publish`, {});
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return made.body.id as string;
}

/** Starts a run and does all the work that can be done now. */
export async function runNow(w: World, o: Org, workflowId: string, input: object = {}, options: object = {}): Promise<Reply['body']> {
  const started = await o.operator('POST', `/workflows/${workflowId}/runs`, { input, ...options });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await w.drain();
  return show(o, started.body.id);
}
export const show = async (o: Org, runId: string): Promise<Reply['body']> => (await o.editor('GET', `/runs/${runId}?reveal=true`)).body;
export const step = (run: Reply['body'], id: string): Reply['body'] => run.steps.find((s: { nodeId: string }) => s.nodeId === id);
export const statuses = (run: Reply['body']): Record<string, string> => Object.fromEntries(run.steps.map((s: { nodeId: string; status: string }) => [s.nodeId, s.status]));

/** The names in a run that a person would see as they are, because neither the application nor the workflow has words for them. */
export function rawNames(run: Reply['body']): string[] {
  const found = new Set<string>();
  const walk = (value: unknown, path: string, place: string, known: (path: string) => boolean) => {
    if (Array.isArray(value)) for (const v of value) walk(v, path, place, known);
    // A document is shown by its name.
    else if (value && typeof value === 'object' && !('mime' in value && 'size' in value)) {
      for (const [k, v] of Object.entries(value)) {
        const at = path ? `${path}.${k}` : k;
        if (!known(at)) found.add(`${place}: ${at}`);
        walk(v, at, place, known);
      }
    }
  };
  for (const part of ['input', 'output', 'variables'] as const) walk(run[part], '', part, (p) => Object.hasOwn(run.labels[part], p));
  for (const s of run.steps) {
    const repeats = !!run.definition.nodes.find((n: { id: string }) => n.id === s.nodeId).settings?.forEach;
    for (const side of ['input', 'output'] as const) walk(s[side], '', `${s.nodeId} ${side}`, (p) => !!nameOf(s.type, side, p, repeats) || Object.hasOwn(run.labels.steps[s.nodeId][side], p));
  }
  return [...found].sort();
}

export interface Received {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}

/** A small HTTP server that plays the outside world. */
export async function outside(answer: (r: Received, res: ServerResponse) => unknown): Promise<{ url: string; received: Received[]; server: Server }> {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const r = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      received.push(r);
      const value = answer(r, res);
      if (value !== undefined && !res.writableEnded) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received, server };
}
