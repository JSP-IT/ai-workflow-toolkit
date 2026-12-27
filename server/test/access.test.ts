import { can, ROLES, type Permission, type Role } from '@awt/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { many } from '../src/db/database.ts';
import type { RouteSpec } from '../src/http.ts';
import { flow, node, publish, runNow, start, world, type Api, type Org, type World } from './helpers.ts';

const w: World = await world();
const specs = (w.app as unknown as { specs: RouteSpec[] }).specs;
const NONE = '00000000-0000-7000-8000-000000000000';
const REFUSED = ['unauthenticated', 'forbidden', 'people_only', 'no_organization'];
const send = (api: Api, r: RouteSpec, id = NONE, body: unknown = r.method === 'GET' ? undefined : {}) =>
  api(r.method, r.path.replace('{id}', id).replace('{number}', '1').replace('{key}', 'none').replace('{name}', 'none'), body);
const label = (r: RouteSpec) => `${r.method} ${r.path}`;
// These end the session or change what the others are about to do. They have tests of their own.
const members = specs.filter((r) => !['/auth/logout', '/settings'].includes(r.path));

describe('who may do what', () => {
  it('covers every route', () => expect(specs.length).toBeGreaterThan(70));

  it('needs a session or a key for everything that is not public', async () => {
    for (const r of specs) {
      const res = await send(w.anonymous, r);
      if (r.access === 'public') expect(REFUSED, label(r)).not.toContain(res.body.error);
      else expect([res.status, res.body.error], label(r)).toEqual([401, 'unauthenticated']);
    }
    expect(specs.filter((r) => r.access === 'public').map(label)).toEqual(['GET /auth/status', 'POST /auth/setup', 'POST /auth/login']);
  });

  it.each(ROLES)('gives the role %s exactly its own rights', async (role) => {
    const o = await w.organization(`Matrix ${role}`);
    const own: Record<Role, Api> = { viewer: o.viewer, auditor: o.auditor, operator: o.operator, editor: o.editor, admin: o.admin };
    for (const r of members) {
      const allowed = r.access === 'public' || r.access === 'session' || (r.access !== 'platform' && can(role, r.access as Permission));
      const res = await send(own[role], r);
      if (allowed) expect(REFUSED, `${label(r)} ${JSON.stringify(res.body)}`).not.toContain(res.body.error);
      else expect([res.status, res.body.error], label(r)).toEqual([403, 'forbidden']);
    }
  });

  it.each(['viewer', 'auditor'] as const)('lets the role %s change nothing but its own account', (role) => {
    // A new route that changes something fails here until someone has decided that these roles may use it.
    const changes = specs.filter((r) => r.method !== 'GET' && r.access !== 'public' && r.access !== 'platform' && (r.access === 'session' || can(role, r.access)));
    expect(changes.map(label).sort()).toEqual([
      'PATCH /me', 'POST /auth/logout', 'POST /me/organization', 'POST /me/password',
      // Only marks what the person has read, and only looks at a definition.
      'POST /notifications/read', 'POST /workflows/validate',
    ]);
  });

  it('shows an auditor the administration without secrets', async () => {
    const o = await w.organization('Audited');
    const config = { baseUrl: 'https://api.example.com/v1?key=abc-123&region=eu', allowedMethods: ['GET'], headers: { 'X-Api-Key': 'hush-hush' } };
    expect((await o.admin('POST', '/connections', { name: 'Shop', kind: 'http', config, secret: 'credential-1' })).status).toBe(201);
    // Webhook receivers have the secret in the path, and it cannot be written elsewhere.
    for (const [name, baseUrl] of [['Hook', 'https://hooks.example.com:8443/services/abc-123'], ['Root', 'https://plain.example.com/'], ['Root with a query', 'https://plain.example.com/?key=abc-123']]) {
      expect((await o.admin('POST', '/connections', { name, kind: 'http', config: { ...config, baseUrl } })).status).toBe(201);
    }
    await o.admin('POST', '/mcp/servers', { name: 'Tools', url: 'https://mcp.example.com/mcp/abc-123?token=abc-123' });
    await o.admin('POST', '/api-keys', { name: 'Program', role: 'viewer' });
    const seen = await o.auditor('GET', '/connections');
    const address = (name: string) => seen.body.find((c: { name: string }) => c.name === name).config.baseUrl;
    const shop = seen.body.find((c: { name: string }) => c.name === 'Shop');
    expect(shop).toMatchObject({ hasSecret: true, config: { baseUrl: 'https://api.example.com/•••', allowedMethods: ['GET'], headers: { 'X-Api-Key': '•••' } } });
    expect((await o.auditor('GET', '/mcp/servers')).body[0].url).toBe('https://mcp.example.com/•••');
    expect(['Hook', 'Root', 'Root with a query'].map(address)).toEqual(['https://hooks.example.com:8443/•••', 'https://plain.example.com', 'https://plain.example.com/•••']);
    expect((await o.auditor('GET', '/members')).body.map((m: { role: string }) => m.role)).toContain('auditor');
    expect((await o.auditor('GET', '/api-keys')).body).toMatchObject([{ name: 'Program' }]);
    expect((await o.auditor('GET', '/audit')).body.items.map((i: { action: string }) => i.action)).toContain('connection.created');
    for (const path of ['/connections', '/mcp/servers', '/api-keys', '/audit', '/members', '/me']) expect(JSON.stringify((await o.auditor('GET', path)).body), path).not.toMatch(/abc-123|hush-hush|credential-1/);
    expect((await o.viewer('GET', '/connections')).body.every((c: { config: object }) => Object.keys(c.config).length === 0)).toBe(true);
    expect((await o.admin('GET', '/connections')).body.find((c: { name: string }) => c.name === 'Shop').config).toMatchObject(config);
  });

  it('gives an auditor no more of a run than a viewer, and no decisions', async () => {
    const o = await w.organization('Decisions');
    const id = await publish(o, 'Pay', flow([start('iban'), node('ask', 'human.approval', { title: 'Pay to {{ input.iban }}', data: { iban: '{{ input.iban }}' } })], 'start>ask'));
    const run = await runNow(w, o, id, { iban: 'FI21 1234 5600 0007 85' });
    for (const path of [`/runs/${run.id}`, '/approvals']) {
      const [auditor, viewer] = [(await o.auditor('GET', path)).body, (await o.viewer('GET', path)).body];
      expect(auditor, path).toEqual(viewer);
      expect(JSON.stringify(auditor)).not.toContain('1234 5600');
    }
    expect((await o.auditor('GET', `/runs/${run.id}?reveal=true`)).status).toBe(403);
    const approval = (await o.auditor('GET', '/approvals')).body.items[0];
    expect(approval.mayDecide).toBe(false);
    expect((await o.auditor('POST', `/approvals/${approval.id}/decide`, { decision: 'approved' })).status).toBe(403);
    // The engine refuses by itself too, whoever calls it.
    await expect(w.app.context.engine.decide(o.id, approval.id, { userId: null, name: 'x', role: 'auditor' }, { decision: 'approved', comment: '' })).rejects.toMatchObject({ status: 403 });
    // Nor can a workflow name an auditor as the one who decides.
    const draft = (await o.editor('POST', '/workflows', { name: 'Wrong', definition: flow([start(), node('ask', 'human.approval', { title: 'x', role: 'auditor' })], 'start>ask') })).body.id;
    expect((await o.editor('POST', `/workflows/${draft}/publish`, {})).body.error).toBe('not_valid');
  });

  it('gives an API key no more than its role, and nothing that needs a person', async () => {
    const o = await w.organization('Keys');
    for (const role of ['viewer', 'operator', 'editor'] as const) {
      const { key } = (await o.admin('POST', '/api-keys', { name: role, role })).body;
      for (const r of members) {
        if (r.access === 'public') continue;
        const res = await send(w.key(key), r);
        const allowed = !r.peopleOnly && (r.access === 'session' || (r.access !== 'platform' && can(role, r.access as Permission)));
        if (allowed) expect(REFUSED, label(r)).not.toContain(res.body.error);
        else expect(res.status, label(r)).toBe(403);
      }
    }
    expect((await o.admin('POST', '/api-keys', { name: 'x', role: 'admin' })).status).toBe(400);
  });

  it('forgets a revoked, an expired and an unknown key', async () => {
    const o = await w.organization('Old keys');
    const make = async (days: number) => (await o.admin('POST', '/api-keys', { name: `k${days}`, role: 'viewer', days })).body;
    const [a, b] = [await make(1), await make(30)];
    expect((await w.key(a.key)('GET', '/workflows')).status).toBe(200);
    await o.admin('DELETE', `/api-keys/${b.id}`);
    expect((await w.key(b.key)('GET', '/workflows')).status).toBe(401);
    w.clock.forward(86_401);
    expect((await w.key(a.key)('GET', '/workflows')).status).toBe(401);
    expect((await w.key('awt_nothing')('GET', '/workflows')).status).toBe(401);
    expect(JSON.stringify((await o.admin('GET', '/api-keys')).body)).not.toContain('awt_');
  });

  it('gives a platform administrator no way into organisations of others', async () => {
    const boss = await w.person(null, 'Platform', 'admin', true);
    expect((await boss('GET', '/organizations')).status).toBe(200);
    expect((await boss('GET', '/workflows')).body.error).toBe('no_organization');
    const { id } = (await boss('POST', '/organizations', { name: 'New one' })).body;
    expect((await boss('POST', '/me/organization', { organizationId: id })).status).toBe(200);
    expect((await boss('GET', '/me')).body.organization).toMatchObject({ name: 'New one', role: 'admin' });
  });
});

describe('two organisations on one server', () => {
  let a: Org;
  let b: Org;
  const ids: Record<string, string> = {};
  const MARK = 'ACME-ONLY';

  beforeAll(async () => {
    [a, b] = [await w.organization('Acme'), await w.organization('Beta')];
    const made = async (path: string, body: object) => {
      const res = await a.admin('POST', path, body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body;
    };
    ids.connections = (await made('/connections', { name: MARK, kind: 'http', config: { baseUrl: 'https://acme.example.com' }, secret: 'x' })).id;
    ids.agents = (await made('/agents', { name: MARK, definition: {} })).id;
    ids.collections = (await made('/collections', { name: MARK })).id;
    await a.admin('POST', `/collections/${ids.collections}/sources`, { source: MARK, text: `${MARK} is a secret project` });
    const server = await made('/mcp/servers', { name: MARK, url: 'https://mcp.example.com', inventory: { tools: [{ name: 'tool' }] } });
    ids['mcp/servers'] = server.id;
    ids['mcp/tools'] = server.tools[0].id;
    ids['api-keys'] = (await made('/api-keys', { name: MARK, role: 'viewer' })).id;
    ids.members = (await made('/members', { name: MARK, email: 'acme-person@example.com', role: 'viewer', password: 'a long password' })).id;
    ids.workflows = await publish(a, MARK, flow([start('text'), node('file', 'doc.generate', { fileName: MARK, format: 'txt', content: '{{ input.text }}' }), node('tell', 'notify', { title: MARK }), node('ask', 'human.approval', { title: MARK })], 'start>file, file>tell, tell>ask'));
    ids.triggers = (await made(`/workflows/${ids.workflows}/triggers`, { kind: 'schedule', name: MARK, config: { cron: '0 1 * * *' } })).id;
    const run = await runNow(w, a, ids.workflows, { text: MARK });
    ids.runs = run.id;
    ids.documents = run.documents[0].id;
    ids.approvals = (await a.admin('GET', '/approvals')).body.items[0].id;
  });

  const idFor = (r: RouteSpec) => ids[Object.keys(ids).filter((k) => r.path.startsWith(`/${k}/{id}`)).sort((x, y) => y.length - x.length)[0] ?? ''];
  const withId = specs.filter((r) => r.path.includes('{id}'));

  it('has a thing to try for every route with an id, and its owner reaches it', async () => {
    for (const r of withId) {
      expect(idFor(r), label(r)).toBeDefined();
      if (r.method === 'GET') expect((await send(a.admin, r, idFor(r))).status, label(r)).toBe(200);
    }
  });

  it('gives nothing by id to the administrator of the other', async () => {
    const before = await many(w.db, 'SELECT (SELECT count(*) FROM audit_log WHERE org_id = $1) AS audit, (SELECT status FROM runs WHERE id = $2) AS run', [a.id, ids.runs]);
    const bodies: Record<string, unknown> = {
      'PATCH /workflows/{id}': { name: 'stolen' }, 'PUT /workflows/{id}/draft': { revision: 1, definition: { nodes: [], edges: [] } }, 'PUT /agents/{id}': { name: 'stolen', definition: {} }, 'PATCH /members/{id}': { role: 'admin' },
      'POST /approvals/{id}/decide': { decision: 'approved' }, 'POST /collections/{id}/sources': { source: 'x', text: 'y' }, 'POST /collections/{id}/search': { question: 'secret' }, 'POST /collections/{id}/evaluate': { contract: 'rag-evaluation/1', question: 'secret' },
      'POST /workflows/{id}/triggers': { kind: 'schedule', name: 'x', config: { cron: '0 1 * * *' } }, 'PATCH /connections/{id}': { name: 'stolen' }, 'PATCH /mcp/servers/{id}': { enabled: true }, 'PATCH /mcp/tools/{id}': { enabled: true }, 'PATCH /triggers/{id}': { enabled: false },
    };
    for (const r of withId) {
      const query = r.path.endsWith('/sources') && r.method === 'DELETE' ? `?source=${MARK}` : '';
      const res = await send(b.admin, { ...r, path: r.path + query }, idFor(r), r.method === 'GET' ? undefined : (bodies[label(r)] ?? {}));
      const missing = res.status === 404 || res.body.error === 'collection_missing' || (Array.isArray(res.body) && res.body.length === 0);
      expect(missing, `${label(r)} ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`).toBe(true);
    }
    expect(await many(w.db, 'SELECT (SELECT count(*) FROM audit_log WHERE org_id = $1) AS audit, (SELECT status FROM runs WHERE id = $2) AS run', [a.id, ids.runs])).toEqual(before);
  });

  it('shows nothing of one in the lists of the other', async () => {
    for (const r of specs.filter((s) => s.method === 'GET' && !s.path.includes('{') && s.access !== 'platform')) {
      const text = JSON.stringify((await send(b.admin, r)).body);
      expect(text, label(r)).not.toContain(MARK);
      for (const id of Object.values(ids)) expect(text, label(r)).not.toContain(id);
    }
  });

  it('does not let a workflow use things of the other, even when their ids are known', async () => {
    const run = async (n: ReturnType<typeof node>) => {
      const id = (await b.editor('POST', '/workflows', { name: 'Thief', definition: flow([start(), n], 'start>x') })).body.id;
      expect((await b.editor('POST', `/workflows/${id}/publish`, {})).body.error, n.type).toBe('not_valid');
    };
    await run(node('x', 'http.request', { connectionId: ids.connections }));
    await run(node('x', 'ai.agent', { agentId: ids.agents, task: 'x' }));
    await run(node('x', 'ai.rag', { collectionId: ids.collections, question: 'x' }));
    await run(node('x', 'mcp.tool', { toolId: ids['mcp/tools'] }));
    await run(node('x', 'flow.subworkflow', { workflowId: ids.workflows }));
    // A document cannot be checked beforehand, so the step itself refuses.
    const reads = await runNow(w, b, await publish(b, 'Reader', flow([start('doc'), node('x', 'doc.read', { documents: 'input.doc' })], 'start>x')), { doc: ids.documents });
    expect(reads.error.code).toBe('document_missing');
    expect((await b.admin('PATCH', '/settings', { defaultConnectionId: ids.connections })).status).toBe(400);
  });

  it('is kept apart by the database too', async () => {
    await expect(w.db.query('INSERT INTO workflow_versions (org_id, workflow_id, number, kind, definition, created_at) VALUES ($1, $2, 9, $3, $4, now())', [b.id, ids.workflows, 'published', '{}'])).rejects.toThrow('foreign key');
  });
});
