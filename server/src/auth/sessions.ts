import type { Role } from '@awt/shared';
import { one, type Queryable } from '../db/database.ts';
import type { Auth } from '../http.ts';
import { newToken, sha256 } from '../secrets.ts';
import type { EndedSession } from './oidc.ts';

export const SESSION_COOKIE = 'awt_session';
export const KEY_PREFIX = 'awt_';

export interface SessionPolicy {
  sessionIdleMinutes: number;
  sessionMaxHours: number;
}

/** What a session that came from the sign-in service has more than others. */
export interface SsoSession {
  orgId: string;
  /** The id of the session in the service, or empty. */
  sid: string;
  /** Encrypts the ID token for the session with this hash. */
  seal: (tokenHash: string) => string;
}

/** Creates a session and returns its token. The database gets only the hash. */
export async function createSession(db: Queryable, userId: string, policy: SessionPolicy, now: Date, sso?: SsoSession): Promise<string> {
  const token = newToken();
  const hash = sha256(token);
  const org = sso ? { org_id: sso.orgId } : await one<{ org_id: string }>(db, 'SELECT m.org_id FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = $1 ORDER BY o.name LIMIT 1', [userId]);
  await db.query('INSERT INTO sessions (token_hash, user_id, org_id, created_at, last_seen_at, expires_at, oidc_id_token, oidc_session) VALUES ($1, $2, $3, $4, $4, $5, $6, $7)', [
    hash, userId, org?.org_id ?? null, now, new Date(now.getTime() + policy.sessionMaxHours * 3_600_000), sso?.seal(hash) ?? null, sso?.sid || null,
  ]);
  await db.query('DELETE FROM sessions WHERE expires_at < $1', [now]);
  return token;
}

/** Ends the sessions that the sign-in service says have ended, and tells how many. A session that began with a password stays. */
export async function endSsoSessions(db: Queryable, { sid, subject }: EndedSession): Promise<number> {
  const { rowCount } = sid
    ? await db.query('DELETE FROM sessions WHERE oidc_session = $1', [sid])
    : await db.query('DELETE FROM sessions WHERE oidc_id_token IS NOT NULL AND user_id = (SELECT id FROM users WHERE oidc_subject = $1)', [subject]);
  return rowCount ?? 0;
}

/** The person of a session. The account and the role are read on every request, so a change takes effect at once. A quiet request does not count as use. */
export async function resolveSession(db: Queryable, token: string, policy: SessionPolicy, now: Date, quiet = false): Promise<Auth | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash = sha256(token);
  const row = await one<{ id: string; email: string; name: string; platform_admin: boolean; disabled: boolean; org_id: string | null; role: Role | null; last_seen_at: Date; expires_at: Date }>(
    db,
    `SELECT u.id, u.email, u.name, u.platform_admin, u.disabled, m.org_id, m.role, s.last_seen_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN memberships m ON m.user_id = u.id AND m.org_id = s.org_id
      WHERE s.token_hash = $1`,
    [hash],
  );
  if (!row) return null;
  const idle = now.getTime() - row.last_seen_at.getTime();
  if (row.disabled || now >= row.expires_at || idle >= policy.sessionIdleMinutes * 60_000) {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [hash]);
    return null;
  }
  if (idle > 60_000 && !quiet) await db.query('UPDATE sessions SET last_seen_at = $1 WHERE token_hash = $2', [now, hash]);
  return { kind: 'user', userId: row.id, name: row.name, email: row.email, platformAdmin: row.platform_admin, orgId: row.org_id, role: row.role, token };
}

export async function resolveApiKey(db: Queryable, token: string, now: Date): Promise<Auth | null> {
  if (!token.startsWith(KEY_PREFIX) || token.length > 100) return null;
  const row = await one<{ id: string; org_id: string; name: string; role: Role; last_used_at: Date | null }>(
    db,
    'SELECT id, org_id, name, role, last_used_at FROM api_keys WHERE token_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)',
    [sha256(token), now],
  );
  if (!row) return null;
  if (!row.last_used_at || now.getTime() - row.last_used_at.getTime() > 60_000) await db.query('UPDATE api_keys SET last_used_at = $2 WHERE id = $1', [row.id, now]);
  return { kind: 'key', userId: null, name: `API: ${row.name}`, email: '', platformAdmin: false, orgId: row.org_id, role: row.role, token: '' };
}
