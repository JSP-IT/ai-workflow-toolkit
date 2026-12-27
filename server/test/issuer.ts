import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Claims = JWTPayload & Record<string, unknown>;
export const CLIENT = 'ai-workflow-toolkit';
export const SECRET = 'client-secret-of-the-tests';

/** A small OpenID Connect provider for the tests: it signs in whoever is `person` without asking anything. */
export interface Issuer {
  url: string;
  /** Who signs in next. Null: the person says no. */
  person: Claims | null;
  /** The id of the session that the next sign-ins get. */
  sid: string;
  /** Changes the ID token of the next answers. */
  change: (claims: Claims) => Claims;
  /** Which key signs the next ID tokens. */
  unknownKey: boolean;
  /** discovery or keys: that address answers with an error. */
  down: 'discovery' | 'keys' | null;
  /** How many times each address has been asked. */
  asked: Record<string, number>;
  sign: (claims: Claims, unknownKey?: boolean) => Promise<string>;
  logoutToken: (claims: Claims, unknownKey?: boolean) => Promise<string>;
  /** What a browser gets from the sign-in address: the way back to the application. */
  visit: (signIn: string) => string;
  /** What the browser brought when it signed out of the provider. */
  signedOut: URLSearchParams | null;
  close: () => Promise<void>;
}

export const person = (id: string, roles: string[], more: Claims = {}): Claims => ({ sub: `sub-${id}`, email: `${id}@example.com`, email_verified: true, name: `${id[0]!.toUpperCase()}${id.slice(1)} Example`, resource_access: { [CLIENT]: { roles }, other: { roles: ['admin'] } }, ...more });

/** The provider knows the addresses of one application, as a real one does, and sends the browser only to them. */
export async function startIssuer(application: string): Promise<Issuer> {
  const registered = { signIn: `${application}/auth/oidc/callback`, signOut: `${application}/` };
  const [known, unknown] = [await generateKeyPair('RS256', { extractable: true }), await generateKeyPair('RS256')];
  const jwk = { ...(await exportJWK(known.publicKey)), kid: 'known', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { claims: Claims; challenge: string; redirect: string }>();

  const issuer: Issuer = {
    url: '', person: null, sid: 'session-1', change: (c) => c, unknownKey: false, down: null, asked: {}, signedOut: null,
    sign: (claims, other = false) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ iss: issuer.url, aud: CLIENT, iat: now, exp: now + 300, ...claims }).setProtectedHeader({ alg: 'RS256', kid: other ? 'unknown' : 'known' }).sign(other ? unknown.privateKey : known.privateKey);
    },
    logoutToken: (claims, other) => issuer.sign({ jti: randomUUID(), events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...claims }, other),
    visit: (address) => {
      const q = new URL(address).searchParams;
      if (q.get('client_id') !== CLIENT || q.get('redirect_uri') !== registered.signIn) throw new Error(`Not registered: ${q.get('redirect_uri')}`);
      const back = new URL(registered.signIn);
      back.searchParams.set('state', q.get('state')!);
      back.searchParams.set('iss', issuer.url);
      if (issuer.person) {
        const code = randomUUID();
        codes.set(code, { claims: { sid: issuer.sid, nonce: q.get('nonce'), ...issuer.person }, challenge: q.get('code_challenge')!, redirect: registered.signIn });
        back.searchParams.set('code', code);
      } else back.searchParams.set('error', 'access_denied');
      return back.href;
    },
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url!, issuer.url);
    issuer.asked[pathname] = (issuer.asked[pathname] ?? 0) + 1;
    const json = (status: number, body: unknown) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const go = (address: string) => response.writeHead(302, { Location: address }).end();
    if (pathname === '/.well-known/openid-configuration') {
      return issuer.down === 'discovery' ? json(503, {}) : json(200, {
        issuer: issuer.url, authorization_endpoint: `${issuer.url}/auth`, token_endpoint: `${issuer.url}/token`, jwks_uri: `${issuer.url}/keys`, end_session_endpoint: `${issuer.url}/logout`,
        response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
      });
    }
    if (pathname === '/keys') return issuer.down === 'keys' ? json(503, {}) : json(200, { keys: [jwk] });
    if (pathname === '/auth') {
      let back: string;
      try {
        back = issuer.visit(`${issuer.url}${request.url}`);
      } catch {
        return json(400, { error: 'invalid_request' });
      }
      return go(back);
    }
    if (pathname === '/logout') {
      if (searchParams.get('post_logout_redirect_uri') !== registered.signOut) return json(400, { error: 'invalid_request' });
      issuer.signedOut = searchParams;
      return go(registered.signOut);
    }
    if (pathname === '/token') {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      const form = new URLSearchParams(body);
      const code = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (!code || code.challenge !== challenge || code.redirect !== form.get('redirect_uri') || form.get('client_id') !== CLIENT || form.get('client_secret') !== SECRET) return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: 'opaque-access-token', token_type: 'Bearer', expires_in: 300, id_token: await issuer.sign(issuer.change(code.claims), issuer.unknownKey) });
    }
    return json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return issuer;
}
