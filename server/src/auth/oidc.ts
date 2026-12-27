import { ROLES, type Locale, type Role } from '@awt/shared';
import { createRemoteJWKSet, customFetch, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import * as client from 'openid-client';
import type { OidcConfig } from '../config.ts';

/** A person as the sign-in service describes them in a token that has been checked. */
export interface Identity {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string;
  /** `resource_access.<client id>.roles` */
  roles: string[];
}

/** What a sign-in needs when the person comes back. The browser keeps it encrypted, so any process can finish the sign-in. */
export interface PendingSignIn {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  /** The language that a link asked for, or null. */
  lang: Locale | null;
  /** The language of the page that the person came from, or null. */
  page: Locale | null;
  until: number;
}

/** The sessions that have ended at the sign-in service: those of one of its sessions, or without `sid` all of the person's. */
export interface EndedSession {
  sid: string;
  subject: string;
}

/** The sign-in service does not answer. Trying again later may help. */
export class OidcUnavailableError extends Error {}

const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA', 'Ed25519'];
/** How much the clocks may differ. */
const LEEWAY_SECONDS = 30;

/** The role with the most rights among those that this application knows, or null. */
export function roleOf(roles: readonly string[]): Role | null {
  return ROLES[Math.max(-1, ...roles.map((r) => ROLES.indexOf(r.trim().toLowerCase() as Role)))] ?? null;
}

/** A page of this application to open after the sign-in. Anything else gives the first page. */
export function localPath(next: unknown): string {
  const base = 'http://here.invalid';
  if (typeof next !== 'string' || !next.startsWith('/') || next.length > 2000 || !URL.canParse(next, base)) return '/';
  const url = new URL(next, base);
  return url.origin === base && !url.pathname.startsWith('//') && !url.pathname.startsWith('/auth/') ? url.pathname + url.search + url.hash : '/';
}

function identityOf(claims: Record<string, unknown>, clientId: string): Identity {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const roles = (claims.resource_access as Record<string, { roles?: unknown } | undefined> | null | undefined)?.[clientId]?.roles;
  return {
    subject: text(claims.sub),
    email: text(claims.email).toLowerCase(),
    // Some services send it as text.
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    name: text(claims.name) || text(claims.preferred_username),
    roles: Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : [],
  };
}

const reason = (err: unknown) => (err instanceof Error ? err.message : typeof err);

/**
 * The sign-in service (OpenID Connect). Tokens are checked by openid-client and jose. What the service tells about itself
 * is read at the first use, so this application can start before the service is ready.
 */
export class OidcClient {
  readonly config: OidcConfig;
  private readonly fetch: typeof globalThis.fetch;
  private found: Promise<client.Configuration> | null = null;
  private keys: JWTVerifyGetKey | null = null;

  constructor(config: OidcConfig, fetch: OidcClient['fetch']) {
    this.config = config;
    this.fetch = fetch;
  }

  private get redirectUri(): string {
    return `${this.config.publicUrl}/auth/oidc/callback`;
  }

  private async discover(): Promise<client.Configuration> {
    // The signature of the ID token is checked too, although it comes straight from the service.
    const execute = [client.enableNonRepudiationChecks];
    // The settings accept such an issuer only for this computer or when the administrator says so.
    if (this.config.issuer.startsWith('http:')) execute.push(client.allowInsecureRequests);
    const finding = (this.found ??= client.discovery(new URL(this.config.issuer), this.config.clientId, { client_secret: this.config.clientSecret, [client.clockTolerance]: LEEWAY_SECONDS }, undefined, {
      execute, timeout: 10, [client.customFetch]: this.fetch as client.CustomFetch,
    }));
    try {
      return await finding;
    } catch (err) {
      if (this.found === finding) this.found = null;
      throw new OidcUnavailableError(`The sign-in service did not tell its settings: ${reason(err)}`);
    }
  }

  begin(next: string, lang: Locale | null, page: Locale | null, until: number): PendingSignIn {
    return { state: client.randomState(), nonce: client.randomNonce(), verifier: client.randomPKCECodeVerifier(), next, lang, page, until };
  }

  async signInUrl(p: PendingSignIn): Promise<string> {
    const locale = p.lang ?? p.page;
    return client.buildAuthorizationUrl(await this.discover(), {
      redirect_uri: this.redirectUri, scope: 'openid profile email', state: p.state, nonce: p.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(p.verifier), code_challenge_method: 'S256', ...(locale ? { ui_locales: locale } : {}),
    }).href;
  }

  /** Changes the code of the callback to an ID token and checks it: signature, issuer, audience, time and nonce. */
  async finish(query: string, p: PendingSignIn): Promise<{ identity: Identity; sid: string; idToken: string }> {
    const config = await this.discover();
    const tokens = await client.authorizationCodeGrant(config, new URL(`${this.redirectUri}?${query}`), { pkceCodeVerifier: p.verifier, expectedState: p.state, expectedNonce: p.nonce, idTokenExpected: true });
    const claims = tokens.claims();
    if (!claims || !tokens.id_token) throw new Error('The sign-in service gave no ID token');
    return { identity: identityOf(claims, this.config.clientId), sid: typeof claims.sid === 'string' ? claims.sid : '', idToken: tokens.id_token };
  }

  /** The keys of the service. jose reads them again for an unknown key, but not more often than every 30 seconds. */
  private async key(): Promise<JWTVerifyGetKey> {
    const uri = (await this.discover()).serverMetadata().jwks_uri;
    if (!uri) throw new OidcUnavailableError('The sign-in service publishes no keys');
    const remote = createRemoteJWKSet(new URL(uri), { [customFetch]: this.fetch, timeoutDuration: 10_000 });
    return async (header, token) => {
      try {
        return await remote(header, token);
      } catch (err) {
        if (err instanceof errors.JWKSNoMatchingKey || err instanceof errors.JWKSMultipleMatchingKeys || err instanceof errors.JOSENotSupported) throw err;
        throw new OidcUnavailableError(`The keys of the sign-in service cannot be read: ${reason(err)}`);
      }
    };
  }

  /** Checks a logout token (OpenID Connect Back-Channel Logout 1.0). An ID token or an access token is never taken as one. */
  async endedSession(token: string): Promise<EndedSession> {
    const { issuer } = (await this.discover()).serverMetadata();
    this.keys ??= await this.key();
    const { payload } = await jwtVerify(token, this.keys, { issuer, audience: this.config.clientId, algorithms: ALGORITHMS, requiredClaims: ['iat', 'exp'], clockTolerance: LEEWAY_SECONDS });
    const event = (payload.events as Record<string, unknown> | null | undefined)?.[LOGOUT_EVENT];
    const { sid = '', sub = '' } = payload;
    if (typeof event !== 'object' || event === null || 'nonce' in payload || payload.iat! > Date.now() / 1000 + LEEWAY_SECONDS || typeof sid !== 'string' || typeof sub !== 'string' || (!sid && !sub)) throw new Error('Not a logout token');
    return { sid, subject: sub };
  }

  /** Where the person goes to end the session of the service too, or null when that is not possible now. */
  async signOutUrl(idToken: string): Promise<string | null> {
    try {
      const config = await this.discover();
      return config.serverMetadata().end_session_endpoint ? client.buildEndSessionUrl(config, { id_token_hint: idToken, post_logout_redirect_uri: `${this.config.publicUrl}/` }).href : null;
    } catch {
      return null;
    }
  }
}
