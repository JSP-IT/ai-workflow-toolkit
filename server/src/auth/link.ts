import type { Locale } from '@awt/shared';
import type { OidcConfig } from '../config.ts';
import { many, one, type Db, type Queryable } from '../db/database.ts';
import { audit, type AppContext } from '../http.ts';
import { ACCOUNTS_LOCK, createOrganization } from '../routes/account.ts';
import { roleOf, type Identity } from './oidc.ts';

/** Why a person does not get in. Each has a text in both languages. */
export type Refusal = 'no_access' | 'no_email' | 'email_conflict' | 'inactive' | 'not_ready';
export type Linked = { ok: true; userId: string; orgId: string } | { ok: false; reason: Refusal };

interface Account {
  id: string;
  email: string;
  name: string;
  disabled: boolean;
  oidc_subject: string | null;
}

/**
 * The organisation that the roles of the sign-in service are for, or null when it has not been made yet. Its name is
 * looked up once and then remembered, so it can be renamed. Throws when the settings do not tell which one is meant.
 */
export async function ssoOrganization(db: Queryable, { organization }: OidcConfig): Promise<string | null> {
  if (!organization) {
    const all = await many<{ id: string }>(db, 'SELECT id FROM organizations LIMIT 2', []);
    if (all.length > 1) throw new Error('There are several organisations. Set OIDC_ORGANIZATION to the name of the one that single sign-on is for');
    return all[0]?.id ?? null;
  }
  const known = await one<{ id: string }>(db, 'SELECT id FROM organizations WHERE oidc_name = $1', [organization]);
  if (known) return known.id;
  const named = await many<{ id: string }>(db, 'SELECT id FROM organizations WHERE name = $1 LIMIT 2', [organization]);
  if (named.length > 1) throw new Error('There are several organisations with the name in OIDC_ORGANIZATION. Rename the others first');
  if (!named[0]) return null;
  await db.query('UPDATE organizations SET oidc_name = $2 WHERE id = $1', [named[0].id, organization]);
  return named[0].id;
}

/**
 * Finds the account of a person who comes from the sign-in service, or makes one:
 *
 * 1. The account of the token's subject.
 * 2. Otherwise the account with the same email address, but only if the service has verified the address. Until now
 *    somebody else may have known the password of that account or been signed in to it, so both end here.
 * 3. Otherwise a new account without a password.
 *
 * The name and the role come from the service every time, and the email address when the service has verified it. An
 * address that is not verified never replaces one: with it, a person could take the address of somebody else beforehand
 * and wait. The rule of the last administrator does not apply to roles of the service.
 */
export async function linkPerson(ctx: Pick<AppContext, 'now'> & { db: Db }, config: OidcConfig, identity: Identity, language: { chosen: Locale | null; first: Locale }): Promise<Linked> {
  const role = roleOf(identity.roles);
  if (!role) return { ok: false, reason: 'no_access' };
  const { subject, email, emailVerified } = identity;
  // Not stricter than this: a service inside a company can have addresses such as admin@localhost.
  if (!/^\P{Cc}{1,255}$/u.test(subject) || !/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(email) || email.length > 254) return { ok: false, reason: 'no_email' };
  const name = identity.name.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 120).trim() || email.slice(0, 120);
  const now = ctx.now();

  return ctx.db.transaction(async (tx) => {
    // A new person's browser can send several sign-ins at once, and the first administrator may be made at the same time.
    await tx.query('SELECT pg_advisory_xact_lock($1)', [ACCOUNTS_LOCK]);
    const found = await many<Account>(tx, 'SELECT id, email, name, disabled, oidc_subject FROM users WHERE oidc_subject = $1 OR lower(email) = $2 FOR UPDATE', [subject, email]);
    const own = found.find((a) => a.oidc_subject === subject);
    const account = own ?? found[0];
    if (!own && account && !emailVerified) return { ok: false, reason: 'email_conflict' };
    if (account?.disabled) return { ok: false, reason: 'inactive' };
    const existing = await ssoOrganization(tx, config);
    if (!existing && role !== 'admin') return { ok: false, reason: 'not_ready' };

    let userId: string;
    if (!account) {
      userId = (await one<{ id: string }>(tx, 'INSERT INTO users (email, name, locale, oidc_subject, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id', [email, name, language.chosen ?? language.first, subject, now]))!.id;
    } else {
      userId = account.id;
      // An address that another account has stays there.
      const address = emailVerified && found.length === 1 ? email : account.email;
      await tx.query('UPDATE users SET name = $2, email = $3, locale = coalesce($4, locale), oidc_subject = $5 WHERE id = $1', [userId, name, address, language.chosen, subject]);
    }
    const orgId = existing ?? (await createOrganization(tx, config.organization || (language.first === 'fi' ? 'Organisaatio' : 'Organisation'), userId, now, language.first));
    const person = { userId, name, orgId };
    if (!existing) {
      if (config.organization) await tx.query('UPDATE organizations SET oidc_name = $2 WHERE id = $1', [orgId, config.organization]);
      await audit(tx, now, person, 'organization.created', { name: config.organization, id: orgId });
    }
    const member = await one<{ role: string }>(tx, 'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
    if (member?.role !== role) {
      await tx.query('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id, user_id) DO UPDATE SET role = $3', [orgId, userId, role, now]);
      await audit(tx, now, person, member ? 'member.role_changed' : 'member.added', { name, id: userId }, member ? { from: member.role, to: role } : { role });
    }
    if (account && !own) {
      await tx.query('UPDATE users SET password_hash = NULL WHERE id = $1', [userId]);
      await tx.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      // Every organisation of the account sees that its password has ended.
      for (const m of await many<{ org_id: string }>(tx, 'SELECT org_id FROM memberships WHERE user_id = $1', [userId])) await audit(tx, now, { ...person, orgId: m.org_id }, 'sign_in.linked', { name, id: userId });
    }
    await audit(tx, now, person, 'sign_in');
    return { ok: true, userId, orgId };
  });
}
