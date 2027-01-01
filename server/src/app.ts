import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { ZodError } from 'zod';
import { OidcClient } from './auth/oidc.ts';
import { resolveApiKey, resolveSession, SESSION_COOKIE } from './auth/sessions.ts';
import type { Config } from './config.ts';
import { one, type Db } from './db/database.ts';
import { Engine } from './engine/engine.ts';
import { HttpError, notFound, StepError } from './errors.ts';
import { API, parseCookies, Routes, type AppContext, type Auth, type RouteSpec } from './http.ts';
import { verifySignature } from './integrations/webhook.ts';
import { openApi } from './openapi.ts';
import { createIssuerFetch, createOutbound, type Outbound } from './outbound.ts';
import { accountRoutes } from './routes/account.ts';
import { resourceRoutes } from './routes/resources.ts';
import { runRoutes } from './routes/runs.ts';
import { ssoRoutes } from './routes/sso.ts';
import { summaryRoutes } from './routes/summary.ts';
import { workflowRoutes } from './routes/workflows.ts';
import { sameText, SecretBox, sha256 } from './secrets.ts';
import { secretContext } from './services/connections.ts';
import { fire, type TriggerRow } from './services/triggers.ts';
import { VERSION } from './version.ts';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every route of the interface. The tests go through them all. */
    specs: RouteSpec[];
    context: AppContext;
  }
}

export interface AppDeps {
  config: Config;
  db: Db;
  now?: () => Date;
  outbound?: Outbound;
  /** Where log lines go. No logging without it. */
  logTo?: { write(line: string): void };
}

const HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/** A database error repeats stored values in its details, so only what identifies the fault goes to the log. */
export function loggableError(err: unknown): object {
  if (err instanceof pg.DatabaseError) return { type: 'DatabaseError', code: err.code, table: err.table, constraint: err.constraint, routine: err.routine };
  return err instanceof Error ? { type: err.name, message: err.message, stack: err.stack } : { type: typeof err };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const now = deps.now ?? (() => new Date());
  const outbound = deps.outbound ?? createOutbound(config.outbound);
  const box = new SecretBox(config.secretKey);
  const app = Fastify({
    // Only the nearest proxy is believed about the address of the client.
    trustProxy: config.trustProxy ? (_address: string, hop: number) => hop === 0 : false,
    bodyLimit: 6 * 1024 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
    logger: deps.logTo ? { level: 'info', stream: deps.logTo } : false,
  });
  const engine = new Engine({ db, config, box, outbound, now, log: (level, message, data) => app.log[level](data ?? {}, message) });
  const issuer = config.oidc ? createIssuerFetch(config.oidc.issuer) : null;
  if (issuer) app.addHook('onClose', () => issuer.close());
  const context: AppContext = {
    config, db, box, outbound, engine, now, setupCode: config.setupCode || randomBytes(9).toString('base64url'), oidc: config.oidc && issuer ? new OidcClient(config.oidc, issuer.fetch) : null,
  };
  app.decorate('context', context);

  // The raw text of a webhook is needed for its signature, so JSON is read here.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (request.url.startsWith('/hooks/')) return done(null, body);
    try {
      done(null, body === '' ? {} : JSON.parse(body as string));
    } catch {
      done(new HttpError(400, 'json', 'The body is not valid JSON'));
    }
  });

  // A process that only does background work tells whether it is well, and nothing else.
  if (config.mode === 'worker') {
    app.addHook('onRequest', async (request) => {
      if (request.url !== '/api/health') throw notFound();
    });
  }
  app.addHook('onRequest', async (request, reply) => {
    for (const [k, v] of Object.entries(HEADERS)) reply.header(k, v);
    if (config.cookieSecure) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (request.url.startsWith('/api/') || request.url.startsWith('/hooks/') || request.url.startsWith('/auth/')) reply.header('Cache-Control', 'no-store');
    // One page elsewhere may read one address, with the cookies of the person. It may also read that nobody is signed in.
    if (config.summaryOrigin && request.method === 'GET' && request.url === `${API}/summary`) {
      reply.header('Vary', 'Origin');
      if (request.headers.origin === config.summaryOrigin) reply.header('Access-Control-Allow-Origin', config.summaryOrigin).header('Access-Control-Allow-Credentials', 'true');
    }
  });
  await app.register(rateLimit, { max: 1200, timeWindow: '1 minute', errorResponseBuilder: () => new HttpError(429, 'too_many_requests', 'Too many requests. Try again in a moment.') });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message, ...(err.details === undefined ? {} : { details: err.details }) });
    if (err instanceof ZodError) return reply.status(400).send({ error: 'validation', message: 'The request is not valid', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (err instanceof StepError) return reply.status(400).send({ error: err.code, message: err.message, ...(err.details === undefined ? {} : { details: err.details }) });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.status(status).send({ error: status === 413 ? 'too_large' : 'request', message: (err as Error).message });
    app.log.error(loggableError(err), 'A request failed');
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong on the server' });
  });

  const authenticate = async (request: FastifyRequest, quiet: boolean): Promise<Auth | null> => {
    const header = request.headers.authorization;
    if (header) return header.startsWith('Bearer ') ? resolveApiKey(db, header.slice(7).trim(), now()) : null;
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    return token ? resolveSession(db, token, config, now(), quiet) : null;
  };
  const routes = new Routes(app, authenticate);
  accountRoutes(routes, context);
  ssoRoutes(app, context);
  workflowRoutes(routes, context);
  await runRoutes(app, routes, context);
  resourceRoutes(routes, context);
  summaryRoutes(routes, context);
  app.decorate('specs', routes.all);

  const document = openApi(routes.all);
  app.get(`${API}/openapi.json`, async () => document);
  app.get('/api/health', async (_request, reply) => {
    try {
      await db.query('SELECT 1');
      return { status: 'ok', version: VERSION };
    } catch {
      return reply.status(503).send({ status: 'database', version: VERSION });
    }
  });

  // Webhooks from other systems. Each trigger has its own address and secret; an unknown address and a wrong secret give the same answer.
  app.post('/hooks/:id', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } }, bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const refused = new HttpError(401, 'webhook', 'The webhook is not known or its signature is not right');
    const trigger = /^[0-9a-f-]{36}$/.test(id) ? await one<TriggerRow>(db, "SELECT * FROM triggers WHERE id = $1 AND kind = 'webhook' AND enabled", [id]) : null;
    if (!trigger?.secret || typeof request.body !== 'string') throw refused;
    const secret = box.open(trigger.secret, secretContext('triggers', trigger.id));
    const body = request.body;
    const header = request.headers;
    const ok = trigger.config.auth === 'token' ? sameText(header.authorization ?? '', `Bearer ${secret}`) : verifySignature(secret, header, body, now());
    if (!ok) throw refused;
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      throw new HttpError(400, 'json', 'The body is not valid JSON');
    }
    const event = typeof header['webhook-event'] === 'string' ? header['webhook-event'] : '';
    // Without a key from the sender, each request counts as its own.
    const key = typeof header['idempotency-key'] === 'string' ? sha256(header['idempotency-key']) : randomBytes(16).toString('hex');
    const { runId } = await fire(engine, trigger, { body: data, event }, { key, detail: event ? { event } : {} });
    return reply.status(202).send({ id: runId });
  });

  const client = config.clientDir;
  if (client && existsSync(join(client, 'index.html'))) {
    await app.register(fastifyStatic, { root: client, wildcard: false, index: false, setHeaders: (res, path) => void res.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache') });
    app.get('/', (_request, reply) => reply.header('Cache-Control', 'no-cache').sendFile('index.html'));
  }
  app.setNotFoundHandler((request, reply) => {
    const page = request.method === 'GET' && !request.url.startsWith('/api/') && !request.url.startsWith('/hooks/') && !/\.\w+$/.test(request.url.split('?')[0]!);
    if (client && page && existsSync(join(client, 'index.html'))) return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    const { status, code, message } = notFound();
    return reply.status(status).send({ error: code, message });
  });
  return app;
}
