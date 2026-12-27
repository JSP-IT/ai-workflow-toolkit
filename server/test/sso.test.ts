import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { ssoOrganization } from '../src/auth/link.ts';
import { localPath, roleOf } from '../src/auth/oidc.ts';
import { preferred } from '../src/auth/sso-page.ts';
import { loadConfig } from '../src/config.ts';
import { many, one } from '../src/db/database.ts';
import { cleanup, world, type Reply, type World } from './helpers.ts';
import { CLIENT, person, SECRET, startIssuer, type Claims, type Issuer } from './issuer.ts';

const PUBLIC = 'https://workflows.example.com';
const password = 'correct horse battery';
const issuer: Issuer = await startIssuer(PUBLIC);
cleanup(() => issuer.close());
beforeEach(() => void Object.assign(issuer, { person: null, sid: 'session-1', change: (c: Claims) => c, unknownKey: false, down: null, signedOut: null }));

const settings = { OIDC_ISSUER: issuer.url, OIDC_ALLOW_HTTP: 'true', OIDC_CLIENT_ID: CLIENT, OIDC_CLIENT_SECRET: SECRET, PUBLIC_URL: PUBLIC };
const sso = (env: Record<string, string> = {}) => world({ ...settings, ...env });

/** A browser: keeps cookies like one, but sends them all everywhere. */
function browser(w: Pick<World, 'anonymous'>, first: Record<string, string> = {}) {
  const jar = new Map(Object.entries(first));
  const go = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const reply = await w.anonymous(method, path, body, { ...(jar.size > 0 ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...headers });
    for (const line of [reply.headers['set-cookie'] ?? []].flat() as string[]) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (line.includes('Max-Age=0')) jar.delete(name!);
      else jar.set(name!, value!);
    }
    return reply;
  };
  const back = (reply: Reply) => issuer.visit(String(reply.headers.location)).slice(PUBLIC.length);
  return {
    jar, go, back,
    /** The whole way: to the issuer and back. */
    signIn: async (who: Claims | null, query = '', headers: Record<string, string> = {}) => {
      issuer.person = who;
      const begun = await go('GET', `/auth/oidc/login${query}`, undefined, headers);
      expect(begun.status, String(begun.body)).toBe(303);
      return go('GET', back(begun), undefined, headers);
    },
    me: () => go('GET', '/me'),
  };
}
const refusedWith = (reply: Reply, status: number, text: RegExp) => {
  expect(reply.status).toBe(status);
  expect(reply.body).toMatch(text);
  expect(String(reply.headers['set-cookie'])).not.toContain('awt_session=');
};
const withPassword = async (w: World, by: { admin: World['anonymous'] }, email: string, role = 'operator') => {
  const made = await by.admin('POST', '/members', { name: 'Local name', email, role, password });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const b = browser(w);
  expect((await b.go('POST', '/auth/login', { email, password })).status).toBe(200);
  return { id: made.body.id as string, browser: b };
};

describe('the parts', () => {
  it('take the role with the most rights, whatever the letter case, and ignore others', () => {
    expect(roleOf(['viewer', ' Editor', 'operator', 'root'])).toBe('editor');
    expect(roleOf(['AUDITOR', 'viewer'])).toBe('auditor');
    expect(roleOf(['auditor', 'operator'])).toBe('operator');
    expect(roleOf(['admin', 'viewer'])).toBe('admin');
    expect(roleOf(['superuser', ''])).toBeNull();
    expect(roleOf([])).toBeNull();
  });

  it('go back only to a page of this application', () => {
    for (const ok of ['/', '/runs?status=failed', '/runs/1#step', '/#/runs/1?x=1', '/ty%C3%B6nkulku']) expect(localPath(ok)).toBe(ok);
    expect(localPath('/työ')).toBe('/ty%C3%B6');
    for (const bad of ['', 'runs', 'https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', '\\/evil.example', '/x/..//evil.example', '/auth/oidc/login', `/${'x'.repeat(2001)}`, undefined, ['/a']]) expect(localPath(bad), String(bad).slice(0, 30)).toBe('/');
  });

  it('choose the language of the browser', () => {
    expect(preferred('sv, fi;q=0.8, en;q=0.9')).toBe('en');
    expect(preferred('fi-FI,fi;q=0.9,en;q=0.8')).toBe('fi');
    expect(preferred('de')).toBe('en');
    expect(preferred(undefined)).toBe('en');
    expect(preferred('en ; q=0.5 , fi\t;\tq=0.7')).toBe('fi');
    expect(preferred('fi;q=0, en;q=0.1')).toBe('en');
  });

  it('read a long header of white space at once', () => {
    const tabs = '\t'.repeat(200_000);
    const before = performance.now();
    for (const header of [`en${tabs}x`, `fi;${tabs}x`, `fi${tabs};q=0.9`, `${tabs};${tabs}`]) preferred(header);
    expect(preferred(`fi${tabs};${tabs}q=0.9,en;q=0.1`)).toBe('fi');
    expect(performance.now() - before).toBeLessThan(1000);
  });
});

describe('signing in', () => {
  it('goes to the service with PKCE, state and nonce, and comes back to the wanted page with a session', async () => {
    const w = await sso();
    const o = await w.organization('Flow');
    const b = browser(w);
    issuer.person = person('liisa', ['editor', 'viewer']);
    const begun = await b.go('GET', '/auth/oidc/login?next=%2F%23%2Fruns%3Fstatus%3Dfailed&ui_locales=fi');
    expect(begun.status).toBe(303);
    const to = new URL(String(begun.headers.location));
    expect(to.origin + to.pathname).toBe(`${issuer.url}/auth`);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ client_id: CLIENT, response_type: 'code', redirect_uri: `${PUBLIC}/auth/oidc/callback`, scope: 'openid profile email', code_challenge_method: 'S256', ui_locales: 'fi' });
    for (const secret of ['state', 'nonce', 'code_challenge']) expect(to.searchParams.get(secret)!.length).toBeGreaterThan(40);
    expect(String(begun.headers['set-cookie'])).toMatch(/^awt_oidc_[\w-]{8}=v1\.[\w-]+; Path=\/auth\/oidc; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);

    const done = await b.go('GET', b.back(begun));
    expect(done.status, String(done.body)).toBe(303);
    expect(done.headers.location).toBe('/#/runs?status=failed');
    expect(done.headers['cache-control']).toBe('no-store');
    // Lax, so that the first page after the visit to another site has it. A change also needs the header, as before.
    expect((done.headers['set-cookie'] as string[]).find((c) => c.startsWith('awt_session='))).toMatch(/^awt_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    expect([...b.jar.keys()]).toEqual(['awt_session']);
    expect((await b.me()).body).toMatchObject({ user: { name: 'Liisa Example', email: 'liisa@example.com', locale: 'fi', sso: true, password: false, platformAdmin: false }, organization: { id: o.id, role: 'editor' }, localLogin: true });
    expect((await b.go('POST', '/workflows', { name: 'x' }, { 'x-requested-with': '' })).body.error).toBe('csrf');
    expect((await b.go('POST', '/workflows', { name: 'x' })).status).toBe(201);
  });

  it('refuses an ID token that is not for this sign-in', async () => {
    const w = await sso();
    await w.organization('Tokens');
    const now = Math.floor(Date.now() / 1000);
    const wrong: Record<string, (c: Claims) => Claims> = {
      nonce: (c) => ({ ...c, nonce: 'other' }), 'no nonce': ({ nonce: _, ...c }) => c, audience: (c) => ({ ...c, aud: 'other' }), issuer: (c) => ({ ...c, iss: 'https://other.example' }), time: (c) => ({ ...c, iat: now - 700, exp: now - 400 }),
    };
    for (const [what, change] of Object.entries(wrong)) {
      issuer.change = change;
      const b = browser(w);
      refusedWith(await b.signIn(person('matti', ['admin'])), 400, /did not succeed/);
      expect(b.jar.size, what).toBe(0);
    }
    issuer.change = (c) => c;
    issuer.unknownKey = true;
    refusedWith(await browser(w).signIn(person('matti', ['admin'])), 400, /did not succeed/);
    expect(await one(w.db, "SELECT 1 FROM users WHERE email = 'matti@example.com'")).toBeNull();
  });

  it('takes an answer only in the browser that began, once, and within ten minutes', async () => {
    const w = await sso();
    await w.organization('States');
    issuer.person = person('matti', ['viewer']);
    const [mine, other] = [browser(w), browser(w)];
    const [first, second] = [await mine.go('GET', '/auth/oidc/login?next=/runs'), await mine.go('GET', '/auth/oidc/login?next=/agents')];
    const answer = mine.back(first);
    refusedWith(await other.go('GET', answer), 400, /did not succeed/);
    // Two tabs that began at the same time both get in.
    expect((await mine.go('GET', answer)).headers.location).toBe('/runs');
    expect((await mine.go('GET', mine.back(second))).headers.location).toBe('/agents');
    refusedWith(await mine.go('GET', answer), 400, /did not succeed/);
    refusedWith(await mine.go('GET', '/auth/oidc/callback'), 400, /did not succeed/);
    const late = await other.go('GET', '/auth/oidc/login');
    w.clock.forward(601);
    refusedWith(await other.go('GET', other.back(late)), 400, /did not succeed/);
    refusedWith(await other.signIn(null, '?lang=fi'), 400, /Kertakirjautuminen ei onnistunut/);
    // The cookies of those that were never finished do not pile up.
    for (let i = 0; i < 12; i++) await other.go('GET', '/auth/oidc/login');
    expect(other.jar.size).toBeLessThanOrEqual(5);
  });

  it('tells in the language of the person why there is no way in, and makes nothing', async () => {
    const w = await sso();
    const o = await w.organization('Refusals');
    const refused = async (who: Claims, status: number, en: RegExp, fi: RegExp) => {
      refusedWith(await browser(w).signIn(who), status, en);
      const reply = await browser(w).signIn(who, '', { 'accept-language': 'fi-FI,fi;q=0.9' });
      refusedWith(reply, status, fi);
      expect(reply.body).toContain('<html lang="fi">');
      expect(reply.body).toContain('Tekoälytyönkulut');
    };
    await refused(person('matti', []), 403, /do not have access/, /ei ole pääsyä/);
    await refused(person('matti', ['superuser']), 403, /do not have access/, /ei ole pääsyä/);
    await refused(person('matti', ['admin'], { resource_access: { other: { roles: ['admin'] } } }), 403, /do not have access/, /ei ole pääsyä/);
    await refused(person('matti', ['admin'], { resource_access: null }), 403, /do not have access/, /ei ole pääsyä/);
    await refused(person('matti', ['admin'], { email: undefined }), 403, /no email address/, /ei ole sähköpostiosoitetta/);
    expect(await one(w.db, 'SELECT 1 FROM users WHERE oidc_subject IS NOT NULL')).toBeNull();
    expect((await browser(w).signIn(person('matti', ['viewer']))).status).toBe(303);
    await w.db.query("UPDATE users SET disabled = true WHERE email = 'matti@example.com'");
    await refused(person('matti', ['admin']), 403, /is closed/, /on suljettu/);
    expect((await o.admin('GET', '/members')).body.find((m: { email: string }) => m.email === 'matti@example.com')).toMatchObject({ role: 'viewer', disabled: true });
    expect((await browser(w).go('GET', '/auth/oidc/page.css')).headers['content-type']).toContain('text/css');
  });

  it('says so when the service does not answer, and works when it does again', async () => {
    const w = await sso();
    await w.organization('Down');
    issuer.down = 'discovery';
    refusedWith(await browser(w).go('GET', '/auth/oidc/login?ui_locales=fi'), 503, /Kirjautumispalvelu ei nyt vastaa/);
    issuer.down = null;
    expect((await browser(w).signIn(person('matti', ['viewer']))).status).toBe(303);
  });

  it('leaves no token in the log or readable in the database', async () => {
    const w = await sso();
    await w.organization('Quiet');
    const tokens: string[] = [];
    const sign = issuer.sign;
    issuer.sign = async (...a) => {
      tokens.push(await sign(...a));
      return tokens.at(-1)!;
    };
    const b = browser(w);
    await b.signIn(person('matti', ['viewer']));
    issuer.change = (c) => ({ ...c, nonce: 'wrong' });
    await browser(w).signIn(person('matti', ['viewer']));
    issuer.sign = sign;
    expect(tokens).toHaveLength(2);
    const kept = JSON.stringify([w.logs, await many(w.db, 'SELECT to_jsonb(s) FROM sessions s', []), await many(w.db, 'SELECT to_jsonb(a) FROM audit_log a', [])]);
    for (const secret of [...tokens.flatMap((t) => t.split('.').slice(1)), SECRET, b.jar.get('awt_session')!, 'opaque-access-token']) expect(kept).not.toContain(secret);
  });

  it('replaces the earlier session of the same browser, and API keys go on working', async () => {
    const w = await sso();
    const o = await w.organization('Again');
    const key = w.key((await o.admin('POST', '/api-keys', { name: 'Program', role: 'viewer' })).body.key);
    const b = browser(w);
    await b.signIn(person('matti', ['viewer']));
    const old = b.jar.get('awt_session')!;
    await b.signIn(person('matti', ['operator']), '?next=/runs');
    expect((await b.me()).body.organization.role).toBe('operator');
    expect((await browser(w, { awt_session: old }).me()).status).toBe(401);
    expect((await key('GET', '/workflows')).status).toBe(200);
    expect((await o.admin('GET', '/audit')).body.items.map((i: { action: string }) => i.action)).toEqual(expect.arrayContaining(['member.added', 'member.role_changed', 'sign_in']));
  });
});

describe('the account', () => {
  const account = (w: World, email: string) => one<{ id: string; oidc_subject: string | null; password_hash: string | null }>(w.db, 'SELECT * FROM users WHERE email = $1', [email]);

  it('is found by the subject, and otherwise by an address that the service has verified', async () => {
    const w = await sso();
    const o = await w.organization('Link');
    const local = await withPassword(w, o, 'matti@example.com');
    refusedWith(await browser(w).signIn(person('matti', ['admin'], { email_verified: false })), 403, /has not verified/);
    expect((await local.browser.me()).body.organization.role).toBe('operator');

    expect((await browser(w).signIn(person('matti', ['editor'], { email: 'Matti@Example.com', email_verified: 'true' }))).status).toBe(303);
    expect(await account(w, 'matti@example.com')).toMatchObject({ id: local.id, oidc_subject: 'sub-matti', name: 'Matti Example' });
    const b = browser(w);
    await b.signIn(person('matti', ['auditor'], { name: '  New\u0000 name ' }));
    expect((await b.me()).body).toMatchObject({ user: { id: local.id, name: 'New name' }, organization: { role: 'auditor' } });
    const members = (await o.admin('GET', '/members')).body as { id: string; managed: boolean }[];
    expect(members.filter((m) => m.managed)).toMatchObject([{ id: local.id, role: 'auditor' }]);
  });

  it('loses at the first linking the password that an administrator of any organisation may know, and its sessions', async () => {
    const w = await sso({ OIDC_ORGANIZATION: 'Main' });
    const [main, other] = [await w.organization('Main'), await w.organization('Other')];
    // The administrator of the other organisation makes the account beforehand, keeps the password and waits.
    const trap = await withPassword(w, other, 'liisa@example.com', 'viewer');
    const b = browser(w);
    await b.signIn(person('liisa', ['admin']));
    expect((await b.me()).body).toMatchObject({ user: { id: trap.id, password: false }, organization: { id: main.id, role: 'admin' } });
    expect((await trap.browser.me()).status).toBe(401);
    const tries = async () => (await browser(w).go('POST', '/auth/login', { email: 'liisa@example.com', password })).status;
    expect(await tries()).toBe(401);
    expect((await other.admin('POST', '/members', { name: 'L', email: 'liisa@example.com', role: 'viewer', password })).body.error).toBe('already_member');
    expect(await tries()).toBe(401);
    expect((await b.go('POST', '/me/password', { current: password, password: 'another long password' })).body.error).toBe('no_password');
    for (const o of [main, other]) expect((await o.admin('GET', '/audit')).body.items.find((i: { action: string }) => i.action === 'sign_in.linked')).toMatchObject({ targetId: trap.id });
    // The membership and the role in the other organisation stay as they were.
    expect((await b.me()).body.organizations).toEqual([{ id: main.id, name: 'Main', role: 'admin' }, { id: other.id, name: 'Other', role: 'viewer' }]);
  });

  it('cannot be prepared for somebody else with an address that is not verified', async () => {
    const w = await sso();
    const o = await w.organization('Attack');
    const mallory = browser(w);
    await mallory.signIn(person('mallory', ['viewer']));
    const { id } = (await mallory.me()).body.user;
    // An unverified change of the address lets the person in but does not take the address.
    const claims = person('mallory', ['viewer'], { email: 'boss@example.com', email_verified: false });
    expect((await mallory.signIn(claims)).status).toBe(303);
    expect((await mallory.me()).body.user).toMatchObject({ id, email: 'mallory@example.com' });
    // A new account can have an unverified address. Here it also got a password in some way, and waits for the owner.
    const trap = browser(w);
    expect((await trap.signIn({ ...claims, sub: 'sub-mallory-2' })).status).toBe(303);
    expect((await trap.me()).body.user.email).toBe('boss@example.com');
    await w.db.query("UPDATE users SET password_hash = 'x' WHERE email = 'boss@example.com'");
    // The owner of the address comes: everything that was there before ends.
    const boss = browser(w);
    expect((await boss.signIn(person('boss', ['admin']))).status).toBe(303);
    expect((await boss.me()).body).toMatchObject({ user: { email: 'boss@example.com' }, organization: { role: 'admin' } });
    expect((await trap.me()).status).toBe(401);
    expect(await account(w, 'boss@example.com')).toMatchObject({ oidc_subject: 'sub-boss', password_hash: null });
    refusedWith(await trap.signIn({ ...claims, sub: 'sub-mallory-2' }), 403, /already has your email address/);
    expect((await trap.me()).status).toBe(401);
    expect((await mallory.me()).body.organization.role).toBe('viewer');
    expect((await o.admin('GET', '/members')).body.find((m: { email: string }) => m.email === 'boss@example.com').role).toBe('admin');
  });

  it('takes a new address when it is verified and free', async () => {
    const w = await sso();
    await w.organization('Addresses');
    const b = browser(w);
    await b.signIn(person('matti', ['viewer']));
    await b.signIn(person('matti', ['viewer'], { email: 'matti.new@example.com' }));
    expect((await b.me()).body.user.email).toBe('matti.new@example.com');
    await browser(w).signIn(person('liisa', ['viewer']));
    await b.signIn(person('matti', ['viewer'], { email: 'liisa@example.com' }));
    expect((await b.me()).body.user.email).toBe('matti.new@example.com');
    expect(await account(w, 'liisa@example.com')).toMatchObject({ oidc_subject: 'sub-liisa' });
  });

  it('is made only once, also when the first requests come at the same time', async () => {
    const w = await sso({ OIDC_ORGANIZATION: 'Fresh' });
    const all = await Promise.all(Array.from({ length: 5 }, () => browser(w).signIn(person('matti', ['admin']))));
    expect(all.map((r) => r.status)).toEqual([303, 303, 303, 303, 303]);
    expect(await many(w.db, 'SELECT name FROM organizations', [])).toEqual([{ name: 'Fresh' }]);
    expect(await many(w.db, 'SELECT email FROM users', [])).toEqual([{ email: 'matti@example.com' }]);
  });

  it('can be the last administrator and lose the role in the service, but not here', async () => {
    const w = await sso();
    const b = browser(w);
    await b.signIn(person('matti', ['admin']));
    const { id } = (await b.me()).body.user;
    expect((await b.go('PATCH', `/members/${id}`, { role: 'viewer' })).body.error).toBe('last_admin');
    await b.signIn(person('matti', ['viewer']));
    expect((await b.me()).body.organization.role).toBe('viewer');
  });
});

describe('the organisation', () => {
  it('is made by the first administrator who comes, without a setup in the browser', async () => {
    const w = await sso({ OIDC_ORGANIZATION: 'Firm Ltd', AUTH_LOCAL_LOGIN: 'false' });
    expect((await browser(w).go('GET', '/auth/status')).body).toMatchObject({ setupRequired: false });
    refusedWith(await browser(w).signIn(person('liisa', ['editor'])), 403, /has not been set up yet/);
    refusedWith(await browser(w).signIn(person('liisa', ['editor']), '?lang=fi'), 403, /ei ole vielä otettu käyttöön/);
    expect(await many(w.db, 'SELECT 1 FROM users', [])).toEqual([]);
    const b = browser(w);
    await b.signIn(person('matti', ['admin']), '?lang=fi');
    expect((await b.me()).body).toMatchObject({ organization: { name: 'Firm Ltd', role: 'admin' }, user: { locale: 'fi', platformAdmin: false } });
    expect((await b.go('GET', '/connections')).body).toMatchObject([{ kind: 'mock', name: 'Jäljitelmätekoäly (ei kielimallia)' }]);
    // Renamed here, it is still the same organisation.
    await b.go('PATCH', '/settings', { name: 'Firm Group' });
    const other = browser(w);
    await other.signIn(person('liisa', ['editor']));
    expect((await other.me()).body.organization).toMatchObject({ name: 'Firm Group', role: 'editor' });
  });

  it('is the only one without the setting, and one of several has to be named', async () => {
    const w = await sso();
    const config = w.config.oidc!;
    expect(await ssoOrganization(w.db, config)).toBeNull();
    const only = await w.organization('Only');
    expect(await ssoOrganization(w.db, config)).toBe(only.id);
    const boss = await w.person(only.id, 'Platform', 'admin', true);
    // A second one would keep the server from starting the next time.
    expect((await boss('POST', '/organizations', { name: 'Second' })).body.error).toBe('sso_organization');
    const second = await w.organization('Second');
    await expect(ssoOrganization(w.db, config)).rejects.toThrow(/Set OIDC_ORGANIZATION/);
    expect(await ssoOrganization(w.db, { ...config, organization: 'Second' })).toBe(second.id);
    await w.organization('Twin');
    await w.organization('Twin2');
    await w.db.query("UPDATE organizations SET name = 'Twin' WHERE name = 'Twin2'");
    await expect(ssoOrganization(w.db, { ...config, organization: 'Twin' })).rejects.toThrow(/several organisations with the name/);
  });
});

describe('the language', () => {
  it('of the link is used on the way and saved, an unknown one changes nothing, and that of a common start page goes to the service', async () => {
    const w = await sso();
    await w.organization('Languages');
    const b = browser(w);
    const locale = async () => (await b.me()).body.user.locale;
    const asked = async (query: string, cookies = {}) => new URL(String((await browser(w, cookies).go('GET', `/auth/oidc/login${query}`)).headers.location)).searchParams.get('ui_locales');
    await b.signIn(person('matti', ['viewer']), '?lang=en');
    expect(await locale()).toBe('en');
    await b.signIn(person('matti', ['viewer']), '?lang=fi');
    expect(await locale()).toBe('fi');
    await b.signIn(person('matti', ['viewer']), '?lang=sv');
    expect(await locale()).toBe('fi');
    // Only the language of the page: what the person has saved stays.
    await b.signIn(person('matti', ['viewer']), '?ui_locales=en');
    expect(await locale()).toBe('fi');
    expect(await asked('?lang=fi&ui_locales=en')).toBe('fi');
    expect(await asked('?lang=sv')).toBeNull();
    expect(await asked('?ui_locales=en', { workbench_preferences: 'theme=dark&language=fi&domain=example.com' })).toBe('fi');
  });
});

describe('the sign-in page', () => {
  it('has both ways when passwords are allowed, and does not go anywhere by itself', async () => {
    const w = await sso({ OIDC_PROVIDER_NAME: 'Firm account' });
    expect((await browser(w).go('GET', '/auth/status')).body).toEqual({ setupRequired: true, localLogin: true, sso: { providerName: 'Firm account' }, auto: false, signedOut: false });
    const o = await w.organization('Both');
    const local = await withPassword(w, o, 'local@example.com');
    expect((await local.browser.go('POST', '/auth/logout')).body).toEqual({ ok: true, url: null });
    expect((await local.browser.go('GET', '/auth/status')).body).toMatchObject({ setupRequired: false, auto: false, signedOut: false });
  });

  it('goes to the service by itself when there are no passwords, but not round and round and not after signing out', async () => {
    const w = await sso({ AUTH_LOCAL_LOGIN: 'false' });
    await w.organization('Straight');
    const b = browser(w);
    const first = await b.go('GET', '/auth/status');
    expect(first.body).toEqual({ setupRequired: false, localLogin: false, sso: { providerName: '' }, auto: true, signedOut: false });
    expect(String(first.headers['set-cookie'])).toBe('awt_sso_tried=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=60; Secure');
    expect((await b.go('GET', '/auth/status')).body).toMatchObject({ auto: false, signedOut: false });
    await b.signIn(person('matti', ['viewer']));
    expect([...b.jar.keys()]).toEqual(['awt_session']);
    const out = await b.go('POST', '/auth/logout');
    expect(String(out.headers['set-cookie'])).toContain('awt_signed_out=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=300; Secure');
    expect((await b.go('GET', '/auth/status')).body).toMatchObject({ auto: false, signedOut: true });
  });

  it('has no passwords and no setup then, and people are not added here', async () => {
    const w = await sso({ AUTH_LOCAL_LOGIN: 'false' });
    expect((await w.anonymous('POST', '/auth/setup', { code: w.app.context.setupCode, organization: 'X', name: 'X', email: 'x@example.com', password })).body.error).toBe('sso_only');
    const o = await w.organization('Only');
    expect((await w.anonymous('POST', '/auth/login', { email: 'x@example.com', password })).body.error).toBe('sso_only');
    expect((await o.admin('POST', '/members', { name: 'X', email: 'x@example.com', role: 'viewer', password })).body.error).toBe('sso_only');
    expect((await o.admin('POST', '/me/password', { current: password, password })).body.error).toBe('sso_only');
    expect((await o.admin('GET', '/me')).body).toMatchObject({ user: { password: false }, localLogin: false });
  });
});

describe('signing out', () => {
  it('ends the session here and at the service', async () => {
    const w = await sso();
    await w.organization('Out');
    const b = browser(w);
    await b.signIn(person('matti', ['viewer']));
    const session = b.jar.get('awt_session')!;
    const to = new URL((await b.go('POST', '/auth/logout')).body.url);
    expect(to.origin + to.pathname).toBe(`${issuer.url}/logout`);
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${PUBLIC}/`);
    // The service sends a browser only to the addresses that are registered for this application.
    const visit = async (address: URL) => {
      const reply = await fetch(address, { redirect: 'manual' });
      return [reply.status, reply.headers.get('location')];
    };
    expect(await visit(to)).toEqual([302, `${PUBLIC}/`]);
    const signIn = new URL(String((await browser(w).go('GET', '/auth/oidc/login')).headers.location));
    expect(await visit(signIn)).toEqual([302, expect.stringMatching(/^https:\/\/workflows\.example\.com\/auth\/oidc\/callback\?/)]);
    for (const [address, parameter] of [[to, 'post_logout_redirect_uri'], [signIn, 'redirect_uri']] as const) {
      address.searchParams.set(parameter, 'https://workflows.example.com.evil.example/');
      expect(await visit(address)).toEqual([400, null]);
    }
    expect(JSON.parse(Buffer.from(to.searchParams.get('id_token_hint')!.split('.')[1]!, 'base64url').toString())).toMatchObject({ sub: 'sub-matti', sid: 'session-1' });
    expect((await browser(w, { awt_session: session }).me()).status).toBe(401);
  });
});

describe('a sign-out at the service', () => {
  // From inside a network: another host name, plain HTTP and none of the headers of this application's own pages.
  const post = (w: World, token: string) => w.app.inject({ method: 'POST', url: '/auth/oidc/backchannel-logout', headers: { host: 'workflows:8530', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ logout_token: token }).toString() });
  const people = async (w: World) => {
    const o = await w.organization('Elsewhere');
    const [one, two, other] = [browser(w), browser(w), browser(w)];
    await one.signIn(person('matti', ['viewer']));
    issuer.sid = 'session-2';
    await two.signIn(person('matti', ['viewer']));
    issuer.sid = 'session-3';
    await other.signIn(person('liisa', ['viewer']));
    // The same person with the password that the command line gives.
    await w.db.query("INSERT INTO sessions (token_hash, user_id, org_id, created_at, last_seen_at, expires_at) SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex'), id, $2, $3, $3, $3::timestamptz + interval '1 day' FROM users WHERE oidc_subject = 'sub-matti'", ['p'.repeat(43), o.id, w.clock.now]);
    const all = [one, two, other, browser(w, { awt_session: 'p'.repeat(43) })];
    const alive = () => Promise.all(all.map(async (b) => (await b.me()).status === 200));
    expect(await alive()).toEqual([true, true, true, true]);
    return alive;
  };

  it('ends the session that came from that session, and no other', async () => {
    const w = await sso();
    const alive = await people(w);
    const reply = await post(w, await issuer.logoutToken({ sub: 'sub-matti', sid: 'session-1' }));
    expect([reply.statusCode, reply.body, reply.headers['cache-control']]).toEqual([200, '', 'no-store']);
    expect(await alive()).toEqual([false, true, true, true]);
    for (const sid of ['session-1', 'never-seen']) expect((await post(w, await issuer.logoutToken({ sid }))).statusCode).toBe(200);
    expect(await alive()).toEqual([false, true, true, true]);
  });

  it('ends all sessions of the person from single sign-on when no session is named', async () => {
    const w = await sso();
    const alive = await people(w);
    expect((await post(w, await issuer.logoutToken({ sub: 'sub-matti' }))).statusCode).toBe(200);
    expect(await alive()).toEqual([false, false, true, true]);
  });

  it('is refused without a valid logout token, and then nothing ends', async () => {
    const w = await sso();
    const alive = await people(w);
    const now = Math.floor(Date.now() / 1000);
    const sid = 'session-1';
    const signed = (await issuer.logoutToken({ sid })).split('.');
    const none = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const bad: Record<string, string> = {
      empty: '', nonsense: 'a.b.c', signature: `${signed[0]}.${signed[1]}.${'A'.repeat(signed[2]!.length)}`, unsigned: `${none}.${signed[1]}.`, key: await issuer.logoutToken({ sid }, true),
      issuer: await issuer.logoutToken({ sid, iss: 'https://other.example' }), audience: await issuer.logoutToken({ sid, aud: 'other' }), expired: await issuer.logoutToken({ sid, iat: now - 900, exp: now - 600 }), future: await issuer.logoutToken({ sid, iat: now + 600, exp: now + 900 }),
      'no time': await issuer.logoutToken({ sid, exp: undefined }), 'no events': await issuer.sign({ sid, sub: 'sub-matti' }), 'other event': await issuer.sign({ sid, events: { 'https://example.com/other': {} } }), 'event is not an object': await issuer.sign({ sid, events: { 'http://schemas.openid.net/event/backchannel-logout': true } }),
      nonce: await issuer.logoutToken({ sid, nonce: 'n' }), nobody: await issuer.logoutToken({}), 'an ID token': await issuer.sign({ ...person('matti', ['viewer']), sid, nonce: 'n' }),
    };
    for (const [what, token] of Object.entries(bad)) {
      const reply = await post(w, token);
      expect([reply.statusCode, reply.json(), reply.headers['cache-control']], what).toEqual([400, { error: 'invalid_request' }, 'no-store']);
    }
    expect((await post(w, 'x'.repeat(70_000))).statusCode).toBe(413);
    expect(await alive()).toEqual([true, true, true, true]);
    expect(w.logs.join('')).not.toContain(signed[1]);
    // Forms are taken only here.
    expect((await w.anonymous('POST', '/auth/login', 'email=x', { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
  });

  it('can be tried again when the keys cannot be read, and an unknown key does not make them be read over and over', async () => {
    const w = await sso();
    issuer.down = 'keys';
    const token = await issuer.logoutToken({ sid: 'x' });
    expect([(await post(w, token)).statusCode, (await post(w, token)).json()]).toEqual([503, { error: 'unavailable' }]);
    issuer.down = null;
    expect((await post(w, token)).statusCode).toBe(200);
    const before = issuer.asked['/keys']!;
    for (let i = 0; i < 5; i++) expect((await post(w, await issuer.logoutToken({ sid: 'x' }, true))).statusCode).toBe(400);
    expect(issuer.asked['/keys']! - before).toBeLessThanOrEqual(1);
  });
});

it('does not exist without its settings', async () => {
  const w = await world();
  expect((await w.anonymous('GET', '/auth/status')).body).toEqual({ setupRequired: true, localLogin: true, sso: null, auto: false, signedOut: false });
  for (const path of ['login', 'callback', 'page.css']) expect((await w.anonymous('GET', `/auth/oidc/${path}`)).body).toMatchObject({ error: 'not_found' });
  const reply = await w.app.inject({ method: 'POST', url: '/auth/oidc/backchannel-logout', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'logout_token=x' });
  expect(reply.statusCode).toBe(404);
});

it('leaves a way in from the server when the service is lost and every administrator is linked', { timeout: 60_000 }, async () => {
  const w = await sso({ AUTH_LOCAL_LOGIN: 'false' });
  await browser(w).signIn(person('matti', ['admin']));
  const { stdout } = await promisify(execFile)(process.execPath, [join(import.meta.dirname, '../src/reset-password.ts'), 'matti@example.com'], { env: { ...process.env, DATABASE_URL: w.url } });
  const given = /New password: (\S+)/.exec(stdout)![1]!;
  // The same database, without the settings of single sign-on.
  const app = await buildApp({ config: loadConfig({ DATABASE_URL: w.url, SECRET_KEY: w.config.secretKey.toString('base64') }), db: w.db, now: () => w.clock.now });
  cleanup(() => app.close());
  const alone = browser({ anonymous: async (method, url, body, headers) => {
    const res = await app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { 'x-requested-with': 'ai-workflow-toolkit', ...headers }, ...(body ? { payload: body as object } : {}) });
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  } });
  expect((await alone.go('POST', '/auth/login', { email: 'matti@example.com', password: given })).status).toBe(200);
  expect((await alone.me()).body).toMatchObject({ user: { sso: false, password: true }, organization: { role: 'admin' } });
});
