import type { Locale } from '@awt/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { linkPerson } from '../auth/link.ts';
import { localPath, OidcUnavailableError, type EndedSession, type PendingSignIn } from '../auth/oidc.ts';
import { createSession, endSsoSessions, SESSION_COOKIE } from '../auth/sessions.ts';
import { PAGE_CSS, preferred, problemPage, type SsoProblem } from '../auth/sso-page.ts';
import { notFound } from '../errors.ts';
import { cookie, parseCookies, SIGNED_OUT_COOKIE, TRIED_COOKIE, type AppContext } from '../http.ts';
import { sameText, sha256 } from '../secrets.ts';

/** One cookie for each sign-in that has begun, so that several tabs do not disturb each other. */
const PENDING = 'awt_oidc_';
const PENDING_SECONDS = 600;
/** The cookies must fit in the header of a request. */
const MOST_PENDING = 5;

const localeOf = (v: unknown): Locale | null => (v === 'en' || v === 'fi' ? v : null);
/** The language that the person chose on a common start page. See client/src/preferences.ts. */
const sharedLocale = (request: FastifyRequest) => localeOf(new URLSearchParams(parseCookies(request.headers.cookie).workbench_preferences).get('language'));
/** Why it failed, without anything of the token. */
const cause = (err: unknown) => (err as { error?: string }).error ?? (err as { code?: string }).code ?? (err instanceof Error ? err.name : typeof err);

/** Signing in through a sign-in service. Without single sign-on these addresses do not exist. See docs/single-sign-on.md. */
export function ssoRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { oidc, db, box, config, now } = ctx;
  if (!oidc) {
    const refuse = async () => {
      throw notFound();
    };
    app.route({ method: ['GET', 'POST'], url: '/auth/oidc/*', onRequest: refuse, handler: refuse });
    return;
  }
  const pendingCookie = (name: string, value: string, seconds: number) => cookie(config, name, value, seconds, '/auth/oidc');
  const problem = (request: FastifyRequest, reply: FastifyReply, status: number, what: SsoProblem, p: PendingSignIn | null) =>
    reply.status(status).type('text/html; charset=utf-8').send(problemPage(what, p?.lang ?? sharedLocale(request) ?? p?.page ?? preferred(request.headers['accept-language'])));

  app.get('/auth/oidc/page.css', async (_request, reply) => reply.type('text/css; charset=utf-8').send(PAGE_CSS));

  // next: the page to open afterwards. lang: a language that the person has chosen. ui_locales: only the language of the page that sent here.
  app.get('/auth/oidc/login', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const pending = oidc.begin(localPath(query.next), localeOf(query.lang), sharedLocale(request) ?? localeOf(query.ui_locales), now().getTime() + PENDING_SECONDS * 1000);
    let target: string;
    try {
      target = await oidc.signInUrl(pending);
    } catch (err) {
      request.log.warn({ reason: (err as Error).message }, 'Single sign-on is not possible now');
      return problem(request, reply, 503, 'unavailable', pending);
    }
    const waiting = Object.keys(parseCookies(request.headers.cookie)).filter((name) => name.startsWith(PENDING));
    return reply
      .header('set-cookie', [
        ...(waiting.length < MOST_PENDING ? [] : waiting.map((name) => pendingCookie(name, '', 0))),
        pendingCookie(PENDING + pending.state.slice(0, 8), box.seal(JSON.stringify(pending), `oidc:${pending.state}`), PENDING_SECONDS),
      ])
      .redirect(target, 303);
  });

  /** The sign-in that this browser began with this state, or null. */
  const begun = (request: FastifyRequest, state: string): PendingSignIn | null => {
    const sealed = parseCookies(request.headers.cookie)[PENDING + state.slice(0, 8)];
    if (!sealed || state.length < 20) return null;
    try {
      const pending = JSON.parse(box.open(sealed, `oidc:${state}`)) as PendingSignIn;
      return sameText(pending.state, state) && now().getTime() < pending.until ? pending : null;
    } catch {
      return null;
    }
  };

  app.get('/auth/oidc/callback', async (request, reply) => {
    const query = request.url.split('?').slice(1).join('?');
    const params = new URLSearchParams(query);
    const state = params.get('state') ?? '';
    const pending = begun(request, state);
    const done = pending ? [pendingCookie(PENDING + state.slice(0, 8), '', 0)] : [];
    reply.header('set-cookie', done);
    if (!pending || params.has('error')) {
      request.log.info({ reason: pending ? 'refused_by_the_service' : 'unknown_state' }, 'Single sign-on failed');
      return problem(request, reply, 400, 'failed', pending);
    }
    let result: Awaited<ReturnType<typeof oidc.finish>>;
    try {
      result = await oidc.finish(query, pending);
    } catch (err) {
      request.log.warn({ reason: cause(err) }, 'Single sign-on failed');
      return err instanceof OidcUnavailableError ? problem(request, reply, 503, 'unavailable', pending) : problem(request, reply, 400, 'failed', pending);
    }
    const linked = await linkPerson(ctx, oidc.config, result.identity, { chosen: pending.lang, first: pending.lang ?? pending.page ?? preferred(request.headers['accept-language']) });
    if (!linked.ok) {
      request.log.info({ reason: linked.reason }, 'Single sign-on was refused');
      return problem(request, reply, 403, linked.reason, pending);
    }
    // The browser gets a new session, so its earlier one has no more use.
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(parseCookies(request.headers.cookie)[SESSION_COOKIE] ?? '')]);
    const token = await createSession(db, linked.userId, config, now(), { orgId: linked.orgId, sid: result.sid, seal: (hash) => box.seal(result.idToken, `session:${hash}`) });
    return reply
      .header('set-cookie', [...done, cookie(config, SIGNED_OUT_COOKIE, '', 0), cookie(config, TRIED_COOKIE, '', 0), cookie(config, SESSION_COOKIE, token, config.sessionMaxHours * 3600)])
      .redirect(pending.next, 303);
  });

  // OpenID Connect Back-Channel Logout: the service tells that a person has signed out elsewhere. The signed token is the
  // authorization, so this reads no cookies and needs no header against forged requests.
  void app.register(async (scope) => {
    // The body is a form. The parser is only for this route, so no other route begins to accept forms.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'string' }, (_request, body, next) => next(null, body));
    // All sign-outs come from the one address of the service, also when an administrator ends the sessions of everybody.
    scope.post('/auth/oidc/backchannel-logout', { bodyLimit: 64 * 1024, config: { rateLimit: { max: 6000, timeWindow: '1 minute' } } }, async (request, reply) => {
      let ended: EndedSession;
      try {
        ended = await oidc.endedSession(new URLSearchParams(typeof request.body === 'string' ? request.body : '').get('logout_token') ?? '');
      } catch (err) {
        const unavailable = err instanceof OidcUnavailableError;
        request.log.info({ reason: unavailable ? err.message : cause(err) }, 'A sign-out from the sign-in service was refused');
        return reply.status(unavailable ? 503 : 400).send({ error: unavailable ? 'unavailable' : 'invalid_request' });
      }
      request.log.info({ sessions: await endSsoSessions(db, ended) }, 'Signed out at the sign-in service');
      return reply.status(200).send();
    });
  });
}
