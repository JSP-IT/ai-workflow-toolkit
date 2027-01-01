import { can, type Permission, type Role } from '@awt/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { OidcClient } from './auth/oidc.ts';
import type { Config } from './config.ts';
import type { Db, Queryable } from './db/database.ts';
import type { Engine } from './engine/engine.ts';
import { HttpError } from './errors.ts';
import type { Outbound } from './outbound.ts';
import type { SecretBox } from './secrets.ts';

export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'ai-workflow-toolkit';
export const API = '/api/v1';

/** Who sends the request: a person with a session, or a program with an API key. */
export interface Auth {
  kind: 'user' | 'key';
  userId: string | null;
  name: string;
  email: string;
  platformAdmin: boolean;
  orgId: string | null;
  role: Role | null;
  /** The session token, for ending this session. */
  token: string;
}

export interface AppContext {
  config: Config;
  db: Db;
  box: SecretBox;
  outbound: Outbound;
  engine: Engine;
  now: () => Date;
  setupCode: string;
  /** The sign-in service, or null without single sign-on. */
  oidc: OidcClient | null;
}

/**
 * Who may use a route. `public`: anyone. `session`: anyone who is signed in, about themselves. `platform`: those who
 * manage organisations. A permission: a member of the organisation whose role gives it.
 */
export type Access = 'public' | 'session' | 'platform' | Permission;

/** What a handler of an organisation's route gets: the organisation and the role are always there. */
export interface Member extends Auth {
  orgId: string;
  role: Role;
}

type Shape = z.ZodType;
type Out<T> = T extends Shape ? z.output<T> : undefined;

export interface RouteSpec<A extends Access = Access, P extends Shape | undefined = Shape | undefined, Q extends Shape | undefined = Shape | undefined, B extends Shape | undefined = Shape | undefined> {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  tag: string;
  summary: string;
  description?: string;
  access: A;
  params?: P;
  query?: Q;
  body?: B;
  /** What a success looks like. Documentation, and checked in the tests. */
  response?: Shape;
  status?: number;
  /** A file or another answer that is not JSON. */
  raw?: string;
  multipart?: boolean;
  /** People only, not API keys. */
  peopleOnly?: boolean;
  /** Does not keep the session alive. For what a page asks again and again by itself. */
  quiet?: boolean;
  handler: (r: {
    params: Out<P>;
    query: Out<Q>;
    body: Out<B>;
    auth: A extends 'public' ? Auth | null : A extends 'session' | 'platform' ? Auth : Member;
    request: FastifyRequest;
    reply: FastifyReply;
  }) => Promise<unknown>;
}

export const ID = z.strictObject({ id: z.uuid() });
export const LIST = { limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).max(100_000).default(0) };
export const Ok = z.object({ ok: z.literal(true) });
export const okay = { ok: true } as const;
/** An object whose form the documentation describes only in words. */
export const Anything = z.record(z.string(), z.unknown());

export class Routes {
  readonly all: RouteSpec[] = [];
  private readonly app: FastifyInstance;
  private readonly authenticate: (r: FastifyRequest, quiet: boolean) => Promise<Auth | null>;

  constructor(app: FastifyInstance, authenticate: (r: FastifyRequest, quiet: boolean) => Promise<Auth | null>) {
    this.app = app;
    this.authenticate = authenticate;
  }

  add<A extends Access, P extends Shape | undefined = undefined, Q extends Shape | undefined = undefined, B extends Shape | undefined = undefined>(spec: RouteSpec<A, P, Q, B>): void {
    const route = spec as unknown as RouteSpec;
    this.all.push(route);
    this.app.route({
      method: route.method,
      url: `${API}${route.path.replace(/\{(\w+)\}/g, ':$1')}`,
      handler: async (request, reply) => {
        const auth = route.access === 'public' ? null : await this.authenticate(request, route.quiet ?? false);
        authorize(route, auth);
        // Cookies come along with any request, so a change also needs a header that other sites cannot send.
        if (route.method !== 'GET' && auth?.kind !== 'key' && request.headers[CSRF_HEADER] !== CSRF_VALUE) throw new HttpError(403, 'csrf', `The header ${CSRF_HEADER} is missing`);
        const read = (shape: Shape | undefined, value: unknown) => (shape ? shape.parse(value) : undefined);
        const result = await route.handler({
          params: read(route.params, request.params) as never,
          query: read(route.query, request.query) as never,
          body: route.multipart ? (undefined as never) : (read(route.body, request.body ?? {}) as never),
          auth: auth as never,
          request,
          reply,
        });
        if (route.raw) return result;
        reply.status(route.status ?? 200);
        return result;
      },
    });
  }
}

function authorize(route: RouteSpec, auth: Auth | null): void {
  if (route.access === 'public') return;
  if (!auth) throw new HttpError(401, 'unauthenticated', 'Sign in first');
  if (route.peopleOnly && auth.kind === 'key') throw new HttpError(403, 'people_only', 'API keys cannot do this');
  if (route.access === 'session') return;
  if (route.access === 'platform') {
    if (!auth.platformAdmin) throw new HttpError(403, 'forbidden', 'Only a platform administrator can do this');
    return;
  }
  if (!auth.orgId || !auth.role) throw new HttpError(403, 'no_organization', 'Choose an organisation first');
  if (!can(auth.role, route.access)) throw new HttpError(403, 'forbidden', 'Your role does not allow this');
}

export async function audit(db: Queryable, now: Date, auth: Pick<Auth, 'userId' | 'name' | 'orgId'>, action: string, target: { name?: string; id?: string } = {}, details: Record<string, unknown> = {}, orgId = auth.orgId): Promise<void> {
  await db.query('INSERT INTO audit_log (org_id, actor, actor_id, action, target, target_id, details, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
    orgId, auth.name, auth.userId, action, (target.name ?? '').slice(0, 200), target.id ?? null, JSON.stringify(details), now,
  ]);
}

/** Says for a few minutes that the person has just signed out, so that the sign-in page does not sign in again by itself. */
export const SIGNED_OUT_COOKIE = 'awt_signed_out';
/** Says for a minute that this browser was already sent to the sign-in service, so that it does not go round and round. */
export const TRIED_COOKIE = 'awt_sso_tried';

/** SameSite=Lax: the browser sends the cookie also on the first page after a visit to the sign-in service, but never with a change that another site starts. */
export const cookie = (config: Pick<Config, 'cookieSecure'>, name: string, value: string, seconds: number, path = '/'): string =>
  `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${seconds}${config.cookieSecure ? '; Secure' : ''}`;

export function parseCookies(header: string | undefined): Record<string, string> {
  return Object.fromEntries(
    (header ?? '').split(';').flatMap((part) => {
      const at = part.indexOf('=');
      return at > 0 ? [[part.slice(0, at).trim(), part.slice(at + 1).trim()]] : [];
    }),
  );
}
