import { ROLES, type Locale } from '@awt/shared';
import { z } from 'zod';
import { AttemptLimiter } from '../auth/limiter.ts';
import { ssoOrganization } from '../auth/link.ts';
import { getDummyHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from '../auth/password.ts';
import { createSession, KEY_PREFIX, SESSION_COOKIE } from '../auth/sessions.ts';
import { many, one, type Queryable } from '../db/database.ts';
import { badRequest, conflict, HttpError, notFound } from '../errors.ts';
import { audit, cookie, ID, LIST, Ok, okay, parseCookies, SIGNED_OUT_COOKIE, TRIED_COOKIE, type AppContext, type Auth, type Routes } from '../http.ts';
import { newToken, sameText, sha256 } from '../secrets.ts';

const locale = z.enum(['en', 'fi']);
const email = z.email().max(254).transform((v) => v.toLowerCase());
const password = z.string().min(MIN_PASSWORD_LENGTH).max(200);
const name = z.string().trim().min(1).max(120);
const role = z.enum(ROLES as [string, ...string[]]);
const OrgSettings = z.object({
  retentionDays: z.number().int().min(1).max(3650).optional(),
  defaultConnectionId: z.uuid().nullable().optional(),
  /** The integration events that this organisation accepts. */
  eventTypes: z.array(z.string().trim().regex(/^[A-Za-z0-9._:-]{1,100}$/)).max(100).optional(),
});
const Me = z.object({
  user: z.object({ id: z.uuid().nullable(), name: z.string(), email: z.string(), locale, platformAdmin: z.boolean(), onboarding: z.record(z.string(), z.unknown()), sso: z.boolean(), password: z.boolean() }),
  organization: z.object({ id: z.uuid(), name: z.string(), role, settings: OrgSettings }).nullable(),
  organizations: z.array(z.object({ id: z.uuid(), name: z.string(), role })),
  localLogin: z.boolean(),
});

/** Taken when accounts are made, so that two first administrators cannot be made at the same time. */
export const ACCOUNTS_LOCK = 8_530_002;

/** Makes an organisation with a mock AI connection, so that workflows can be tried at once without any account elsewhere. */
export async function createOrganization(tx: Queryable, orgName: string, userId: string, now: Date, locale: Locale = 'en'): Promise<string> {
  const org = (await one<{ id: string }>(tx, 'INSERT INTO organizations (name, created_at) VALUES ($1, $2) RETURNING id', [orgName, now]))!;
  await tx.query("INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ($1, $2, 'admin', $3)", [org.id, userId, now]);
  const mock = (await one<{ id: string }>(tx, "INSERT INTO connections (org_id, name, kind, created_at, updated_at) VALUES ($1, $2, 'mock', $3, $3) RETURNING id", [org.id, locale === 'fi' ? 'Jäljitelmätekoäly (ei kielimallia)' : 'Mock AI (no language model)', now]))!;
  await tx.query("UPDATE organizations SET settings = jsonb_build_object('defaultConnectionId', $2::text) WHERE id = $1", [org.id, mock.id]);
  return org.id;
}

export function accountRoutes(routes: Routes, ctx: AppContext): void {
  const { db, config, now, oidc, box } = ctx;
  const limiter = new AttemptLimiter();
  const signedIn = async (userId: string) => cookie(config, SESSION_COOKIE, await createSession(db, userId, config, now()), config.sessionMaxHours * 3600);
  const isEmpty = async () => !(await one(db, 'SELECT 1 FROM users LIMIT 1'));
  const needsPasswords = () => {
    if (!config.localLogin) throw new HttpError(403, 'sso_only', 'People sign in with single sign-on only');
  };

  routes.add({
    method: 'GET', path: '/auth/status', tag: 'Account', access: 'public', summary: 'How people sign in here, and whether the first administrator has to be made',
    description: 'For the sign-in page. `sso` is null without single sign-on. With `auto` the page goes to the sign-in service by itself; that is said at most once a minute, and not after signing out.',
    response: z.object({ setupRequired: z.boolean(), localLogin: z.boolean(), sso: z.object({ providerName: z.string() }).nullable(), auto: z.boolean(), signedOut: z.boolean() }),
    handler: async ({ request, reply }) => {
      const cookies = parseCookies(request.headers.cookie);
      const only = oidc !== null && !config.localLogin;
      const signedOut = only && cookies[SIGNED_OUT_COOKIE] === '1';
      const auto = only && !signedOut && cookies[TRIED_COOKIE] !== '1';
      if (auto) reply.header('set-cookie', cookie(config, TRIED_COOKIE, '1', 60));
      return { setupRequired: config.localLogin && (await isEmpty()), localLogin: config.localLogin, sso: oidc ? { providerName: oidc.config.providerName } : null, auto, signedOut };
    },
  });
  routes.add({
    method: 'POST', path: '/auth/setup', tag: 'Account', access: 'public', summary: 'Make the first administrator and organisation',
    description: 'Works only while there are no accounts. The code is that of the setting SETUP_CODE, or in the log of the server.',
    body: z.strictObject({ code: z.string().max(100), organization: name, name, email, password, locale: locale.default('en') }), response: Ok,
    handler: async ({ body, request, reply }) => {
      needsPasswords();
      if (limiter.blocked(request.ip, now())) throw new HttpError(429, 'too_many_attempts', 'Too many attempts. Try again later.');
      if (!sameText(body.code.trim(), ctx.setupCode)) {
        limiter.fail(request.ip, now());
        throw new HttpError(403, 'setup_code', 'The setup code is not right');
      }
      const hash = await hashPassword(body.password);
      const userId = await db.transaction(async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock($1)', [ACCOUNTS_LOCK]);
        await tx.query('LOCK TABLE users IN EXCLUSIVE MODE');
        if (await one(tx, 'SELECT 1 FROM users LIMIT 1')) throw conflict('already_set_up', 'The first administrator has been made already');
        const user = (await one<{ id: string }>(tx, 'INSERT INTO users (email, name, password_hash, locale, platform_admin, created_at) VALUES ($1, $2, $3, $4, true, $5) RETURNING id', [body.email, body.name, hash, body.locale, now()]))!;
        const orgId = await createOrganization(tx, body.organization, user.id, now(), body.locale);
        await audit(tx, now(), { userId: user.id, name: body.name, orgId }, 'organization.created', { name: body.organization, id: orgId });
        return user.id;
      });
      reply.header('set-cookie', await signedIn(userId));
      return okay;
    },
  });
  routes.add({
    method: 'POST', path: '/auth/login', tag: 'Account', access: 'public', summary: 'Sign in',
    body: z.strictObject({ email, password: z.string().max(200) }), response: Ok,
    handler: async ({ body, request, reply }) => {
      needsPasswords();
      const keys = [`ip:${request.ip}`, `email:${body.email}`];
      if (keys.some((k) => limiter.blocked(k, now()))) throw new HttpError(429, 'too_many_attempts', 'Too many attempts. Try again later.');
      const user = await one<{ id: string; name: string; password_hash: string | null; disabled: boolean }>(db, 'SELECT id, name, password_hash, disabled FROM users WHERE lower(email) = $1', [body.email]);
      // The same work for an unknown address and an account without a password, so that the time does not tell which accounts exist.
      const ok = await verifyPassword(body.password, user?.password_hash ?? (await getDummyHash()));
      if (!user || !ok || user.disabled) {
        keys.forEach((k) => limiter.fail(k, now()));
        if (user) await auditEverywhere(user.id, user.name, 'sign_in.failed');
        throw new HttpError(401, 'sign_in', 'The email address or the password is not right');
      }
      keys.forEach((k) => limiter.succeed(k));
      await auditEverywhere(user.id, user.name, 'sign_in');
      reply.header('set-cookie', await signedIn(user.id));
      return okay;
    },
  });
  const auditEverywhere = async (userId: string, userName: string, action: string) => {
    for (const m of await many<{ org_id: string }>(db, 'SELECT org_id FROM memberships WHERE user_id = $1', [userId])) await audit(db, now(), { userId, name: userName, orgId: m.org_id }, action);
  };
  routes.add({
    method: 'POST', path: '/auth/logout', tag: 'Account', access: 'session', peopleOnly: true, summary: 'Sign out',
    description: 'When the session came from single sign-on, `url` is where the browser goes next to end the session of the sign-in service too.', response: z.object({ ok: z.literal(true), url: z.string().nullable() }),
    handler: async ({ auth, reply }) => {
      const hash = sha256(auth.token);
      const session = await one<{ oidc_id_token: string | null }>(db, 'DELETE FROM sessions WHERE token_hash = $1 RETURNING oidc_id_token', [hash]);
      reply.header('set-cookie', [cookie(config, SESSION_COOKIE, '', 0), ...(config.localLogin ? [] : [cookie(config, SIGNED_OUT_COOKIE, '1', 300)])]);
      return { ...okay, url: oidc && session?.oidc_id_token ? await oidc.signOutUrl(box.open(session.oidc_id_token, `session:${hash}`)) : null };
    },
  });

  const me = async (auth: Auth) => {
    const user = auth.userId ? await one<{ locale: Locale; onboarding: object; sso: boolean; password: boolean }>(db, 'SELECT locale, onboarding, oidc_subject IS NOT NULL AS sso, password_hash IS NOT NULL AS password FROM users WHERE id = $1', [auth.userId]) : null;
    const org = auth.orgId ? await one<{ name: string; settings: object }>(db, 'SELECT name, settings FROM organizations WHERE id = $1', [auth.orgId]) : null;
    return {
      user: { id: auth.userId, name: auth.name, email: auth.email, locale: user?.locale ?? 'en', platformAdmin: auth.platformAdmin, onboarding: user?.onboarding ?? {}, sso: oidc !== null && user?.sso === true, password: config.localLogin && user?.password === true },
      organization: org && auth.orgId ? { id: auth.orgId, name: org.name, role: auth.role, settings: org.settings } : null,
      organizations: auth.userId ? await many(db, 'SELECT o.id, o.name, m.role FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = $1 ORDER BY o.name', [auth.userId]) : [],
      localLogin: config.localLogin,
    };
  };
  routes.add({ method: 'GET', path: '/me', tag: 'Account', access: 'session', summary: 'Who is signed in, and in which organisation', response: Me, handler: ({ auth }) => me(auth) });
  routes.add({
    method: 'PATCH', path: '/me', tag: 'Account', access: 'session', peopleOnly: true, summary: 'Change your own name, language or onboarding state',
    body: z.strictObject({ name: name.optional(), locale: locale.optional(), onboarding: z.record(z.string().max(40), z.union([z.boolean(), z.string().max(100)])).optional() }), response: Me,
    handler: async ({ auth, body }) => {
      await db.query('UPDATE users SET name = coalesce($2, name), locale = coalesce($3, locale), onboarding = onboarding || $4::jsonb WHERE id = $1', [auth.userId, body.name ?? null, body.locale ?? null, JSON.stringify(body.onboarding ?? {})]);
      return me({ ...auth, name: body.name ?? auth.name });
    },
  });
  routes.add({
    method: 'POST', path: '/me/password', tag: 'Account', access: 'session', peopleOnly: true, summary: 'Change your own password',
    description: 'Ends your other sessions.', body: z.strictObject({ current: z.string().max(200), password }), response: Ok,
    handler: async ({ auth, body }) => {
      needsPasswords();
      if (limiter.blocked(`user:${auth.userId}`, now())) throw new HttpError(429, 'too_many_attempts', 'Too many attempts. Try again later.');
      const user = await one<{ password_hash: string | null }>(db, 'SELECT password_hash FROM users WHERE id = $1', [auth.userId]);
      if (!user?.password_hash) throw new HttpError(403, 'no_password', 'The account has no password here');
      if (!(await verifyPassword(body.current, user.password_hash))) {
        limiter.fail(`user:${auth.userId}`, now());
        throw badRequest('current_password', 'The current password is not right');
      }
      await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [auth.userId, await hashPassword(body.password)]);
      await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [auth.userId, sha256(auth.token)]);
      await auditEverywhere(auth.userId!, auth.name, 'password.changed');
      return okay;
    },
  });
  routes.add({
    method: 'POST', path: '/me/organization', tag: 'Account', access: 'session', peopleOnly: true, summary: 'Change to another of your organisations',
    body: z.strictObject({ organizationId: z.uuid() }), response: Ok,
    handler: async ({ auth, body }) => {
      if (!(await one(db, 'SELECT 1 FROM memberships WHERE user_id = $1 AND org_id = $2', [auth.userId, body.organizationId]))) throw notFound();
      await db.query('UPDATE sessions SET org_id = $2 WHERE token_hash = $1', [sha256(auth.token), body.organizationId]);
      return okay;
    },
  });

  const Organization = z.object({ id: z.uuid(), name: z.string(), createdAt: z.date(), members: z.number() });
  routes.add({
    method: 'GET', path: '/organizations', tag: 'Organisations', access: 'platform', peopleOnly: true, summary: 'All organisations on this server',
    response: z.array(Organization),
    handler: () => many(db, 'SELECT o.id, o.name, o.created_at AS "createdAt", (SELECT count(*)::int FROM memberships m WHERE m.org_id = o.id) AS members FROM organizations o ORDER BY o.name'),
  });
  routes.add({
    method: 'POST', path: '/organizations', tag: 'Organisations', access: 'platform', peopleOnly: true, summary: 'Make an organisation, with yourself as its administrator', status: 201,
    body: z.strictObject({ name }), response: z.object({ id: z.uuid() }),
    description: 'With single sign-on, the setting OIDC_ORGANIZATION must first tell which organisation it is for.',
    handler: ({ auth, body }) => {
      if (oidc && !oidc.config.organization) throw conflict('sso_organization', 'Set OIDC_ORGANIZATION first: with several organisations it tells which one single sign-on is for');
      return db.transaction(async (tx) => {
        const id = await createOrganization(tx, body.name, auth.userId!, now());
        await audit(tx, now(), auth, 'organization.created', { name: body.name, id }, {}, id);
        return { id };
      });
    },
  });
  routes.add({
    method: 'PATCH', path: '/settings', tag: 'Organisations', access: 'admin', summary: "Change the organisation's name and settings",
    body: z.strictObject({ name: name.optional(), ...OrgSettings.shape }), response: Ok,
    handler: async ({ auth, body }) => {
      const { name: orgName, ...settings } = body;
      if (settings.defaultConnectionId && !(await one(db, "SELECT 1 FROM connections WHERE org_id = $1 AND id = $2 AND kind IN ('mock', 'ollama', 'openai', 'confidentialpath', 'distributed-ai')", [auth.orgId, settings.defaultConnectionId]))) {
        throw badRequest('connection_kind', 'Choose an AI connection');
      }
      await db.query('UPDATE organizations SET name = coalesce($2, name), settings = settings || $3::jsonb WHERE id = $1', [auth.orgId, orgName ?? null, JSON.stringify(settings)]);
      await audit(db, now(), auth, 'settings.changed', {}, { fields: Object.keys(body) });
      return okay;
    },
  });

  const Person = z.object({ id: z.uuid(), name: z.string(), email: z.string(), role, disabled: z.boolean(), managed: z.boolean() });
  routes.add({
    method: 'GET', path: '/members', tag: 'People', access: 'inspect', summary: 'People of the organisation', response: z.array(Person),
    description: 'The name and the role of a person who is `managed` come from the sign-in service at every sign-in.',
    handler: async ({ auth }) => many(db, 'SELECT u.id, u.name, u.email, m.role, u.disabled, ($2 AND u.oidc_subject IS NOT NULL) AS managed FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.name', [auth.orgId, oidc !== null && (await ssoOrganization(db, oidc.config)) === auth.orgId]),
  });
  routes.add({
    method: 'POST', path: '/members', tag: 'People', access: 'admin', peopleOnly: true, summary: 'Add a person', status: 201,
    description: 'Someone who already has an account keeps their name and password, and gets this organisation too.',
    body: z.strictObject({ name, email, role, password }), response: z.object({ id: z.uuid() }),
    handler: async ({ auth, body }) => {
      needsPasswords();
      const hash = await hashPassword(body.password);
      return db.transaction(async (tx) => {
        const user = (await one<{ id: string }>(tx, 'INSERT INTO users (email, name, password_hash, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (lower(email)) DO UPDATE SET email = users.email RETURNING id', [body.email, body.name, hash, now()]))!;
        const { rowCount } = await tx.query('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [auth.orgId, user.id, body.role, now()]);
        if (!rowCount) throw conflict('already_member', 'This person is already in the organisation');
        await audit(tx, now(), auth, 'member.added', { name: body.name, id: user.id }, { role: body.role });
        return { id: user.id };
      });
    },
  });
  /** There must always be someone who can manage the organisation. */
  const keepAdmin = async (tx: Queryable, orgId: string, userId: string) => {
    await tx.query('SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE', [orgId]);
    if (!(await one(tx, "SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.role = 'admin' AND m.user_id <> $2 AND NOT u.disabled", [orgId, userId]))) {
      throw conflict('last_admin', 'The organisation needs at least one administrator');
    }
  };
  routes.add({
    method: 'PATCH', path: '/members/{id}', tag: 'People', access: 'admin', peopleOnly: true, summary: "Change a person's role", params: ID, body: z.strictObject({ role }), response: Ok,
    handler: ({ auth, params, body }) =>
      db.transaction(async (tx) => {
        const m = await one<{ role: string; name: string }>(tx, 'SELECT m.role, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.user_id = $2', [auth.orgId, params.id]);
        if (!m) throw notFound();
        if (m.role === 'admin' && body.role !== 'admin') await keepAdmin(tx, auth.orgId, params.id);
        await tx.query('UPDATE memberships SET role = $3 WHERE org_id = $1 AND user_id = $2', [auth.orgId, params.id, body.role]);
        await audit(tx, now(), auth, 'member.role_changed', { name: m.name, id: params.id }, { from: m.role, to: body.role });
        return okay;
      }),
  });
  routes.add({
    method: 'DELETE', path: '/members/{id}', tag: 'People', access: 'admin', peopleOnly: true, summary: 'Remove a person from the organisation', params: ID, response: Ok,
    handler: ({ auth, params }) =>
      db.transaction(async (tx) => {
        const m = await one<{ role: string; name: string }>(tx, 'SELECT m.role, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.user_id = $2', [auth.orgId, params.id]);
        if (!m) throw notFound();
        if (m.role === 'admin') await keepAdmin(tx, auth.orgId, params.id);
        await tx.query('DELETE FROM memberships WHERE org_id = $1 AND user_id = $2', [auth.orgId, params.id]);
        await tx.query('UPDATE sessions SET org_id = NULL WHERE org_id = $1 AND user_id = $2', [auth.orgId, params.id]);
        await audit(tx, now(), auth, 'member.removed', { name: m.name, id: params.id });
        return okay;
      }),
  });

  routes.add({
    method: 'GET', path: '/api-keys', tag: 'API keys', access: 'inspect', peopleOnly: true, summary: 'API keys that are in use',
    response: z.array(z.object({ id: z.uuid(), name: z.string(), role, createdAt: z.date(), expiresAt: z.date().nullable(), lastUsedAt: z.date().nullable() })),
    handler: ({ auth }) => many(db, 'SELECT id, name, role, created_at AS "createdAt", expires_at AS "expiresAt", last_used_at AS "lastUsedAt" FROM api_keys WHERE org_id = $1 AND revoked_at IS NULL ORDER BY name', [auth.orgId]),
  });
  routes.add({
    method: 'POST', path: '/api-keys', tag: 'API keys', access: 'admin', peopleOnly: true, summary: 'Make an API key', status: 201,
    description: 'The key is shown only in this answer. A key can be a viewer, an operator or an editor, never an administrator.',
    body: z.strictObject({ name, role: z.enum(['viewer', 'operator', 'editor']), days: z.number().int().min(1).max(3650).nullable().default(365) }), response: z.object({ id: z.uuid(), key: z.string() }),
    handler: async ({ auth, body }) => {
      const key = newToken(KEY_PREFIX);
      const row = (await one<{ id: string }>(db, 'INSERT INTO api_keys (org_id, name, token_hash, role, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [
        auth.orgId, body.name, sha256(key), body.role, auth.userId, now(), body.days ? new Date(now().getTime() + body.days * 86_400_000) : null,
      ]))!;
      await audit(db, now(), auth, 'api_key.created', { name: body.name, id: row.id }, { role: body.role });
      return { id: row.id, key };
    },
  });
  routes.add({
    method: 'DELETE', path: '/api-keys/{id}', tag: 'API keys', access: 'admin', peopleOnly: true, summary: 'Revoke an API key', params: ID, response: Ok,
    handler: async ({ auth, params }) => {
      const row = await one<{ name: string }>(db, 'UPDATE api_keys SET revoked_at = $3 WHERE org_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING name', [auth.orgId, params.id, now()]);
      if (!row) throw notFound();
      await audit(db, now(), auth, 'api_key.revoked', { name: row.name, id: params.id });
      return okay;
    },
  });

  routes.add({
    method: 'GET', path: '/audit', tag: 'Audit log', access: 'inspect', summary: 'Who did what, the newest first',
    query: z.strictObject({ ...LIST, search: z.string().max(100).default('') }),
    response: z.object({ total: z.number(), items: z.array(z.object({ id: z.number(), actor: z.string(), action: z.string(), target: z.string(), targetId: z.string().nullable(), details: z.record(z.string(), z.unknown()), at: z.date() })) }),
    handler: async ({ auth, query }) => {
      const where = "org_id = $1 AND ($2 = '' OR strpos(lower(actor || ' ' || action || ' ' || target), lower($2)) > 0)";
      const items = await many(db, `SELECT id, actor, action, target, target_id AS "targetId", details, at FROM audit_log WHERE ${where} ORDER BY id DESC LIMIT $3 OFFSET $4`, [auth.orgId, query.search, query.limit, query.offset]);
      return { total: (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM audit_log WHERE ${where}`, [auth.orgId, query.search]))!.n, items };
    },
  });
}

