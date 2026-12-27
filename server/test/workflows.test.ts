import { describe, expect, it } from 'vitest';
import { flow, node, publish, start, world, type Org, type World } from './helpers.ts';

const w: World = await world();
const o: Org = await w.organization('Flows');
const simple = (v: string) => flow([start(), node('a', 'data.transform', { values: { v } })], 'start>a');

describe('workflows', () => {
  it('lets a draft be unfinished, but publishes only a whole one', async () => {
    const { body } = await o.editor('POST', '/workflows', { name: 'Draft', definition: flow([start(), node('ask', 'human.approval', {})], 'start>ask') });
    expect(body).toMatchObject({ publishedNumber: null, revision: 1 });
    expect(body.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([{ severity: 'error', code: 'required', nodeId: 'ask', field: 'title' }]);
    const publishing = await o.editor('POST', `/workflows/${body.id}/publish`, {});
    expect(publishing).toMatchObject({ status: 400, body: { error: 'not_valid' } });
    expect((await o.operator('POST', `/workflows/${body.id}/runs`, {})).body.error).toBe('not_published');
    expect((await o.editor('POST', `/workflows/${body.id}/runs`, { draft: true })).body.error).toBe('not_valid');
  });

  it('does not let two people overwrite each other', async () => {
    const { id } = (await o.editor('POST', '/workflows', { name: 'Shared', definition: simple('1') })).body;
    expect((await o.editor('PUT', `/workflows/${id}/draft`, { revision: 1, definition: simple('2') })).body.revision).toBe(2);
    expect(await o.admin('PUT', `/workflows/${id}/draft`, { revision: 1, definition: simple('3') })).toMatchObject({ status: 409, body: { error: 'revision', details: { revision: 2 } } });
    expect((await o.editor('GET', `/workflows/${id}`)).body.draft.nodes[1].config.values).toEqual({ v: '2' });
  });

  it('keeps versions and can take an old one back', async () => {
    const id = await publish(o, 'Versions', simple('1'));
    await o.editor('PUT', `/workflows/${id}/draft`, { revision: 1, definition: simple('2') });
    expect((await o.editor('GET', `/workflows/${id}`)).body).toMatchObject({ publishedNumber: 1, changed: true });
    await o.editor('POST', `/workflows/${id}/publish`, { note: 'Second' });
    expect((await o.viewer('GET', `/workflows/${id}/versions`)).body.map((v: object) => v)).toMatchObject([{ number: 2, note: 'Second', published: true }, { number: 1, published: false }]);
    await o.editor('POST', `/workflows/${id}/versions/1/restore`);
    const now = (await o.editor('GET', `/workflows/${id}`)).body;
    expect(now).toMatchObject({ publishedNumber: 2, changed: true, revision: 3 });
    expect(now.draft.nodes[1].config.values).toEqual({ v: '1' });
  });

  it('runs a draft as a test without publishing it', async () => {
    const { id } = (await o.editor('POST', '/workflows', { name: 'Test me', definition: simple('t') })).body;
    expect((await o.operator('POST', `/workflows/${id}/runs`, { draft: true })).status).toBe(400);
    const run = await o.editor('POST', `/workflows/${id}/runs`, { draft: true });
    await w.drain();
    expect((await o.viewer('GET', `/runs/${run.body.id}`)).body).toMatchObject({ status: 'succeeded', test: true });
    expect((await o.viewer('GET', '/dashboard')).body.succeeded).toBe(0);
  });

  it('exports without credentials and imports by name into another organisation', async () => {
    const connection = { name: 'Shop', kind: 'http', config: { baseUrl: 'https://shop.example.com' }, secret: 'very-secret' };
    const mine = (await o.admin('POST', '/connections', connection)).body.id;
    const id = await publish(o, 'Travels', flow([start(), node('call', 'http.request', { connectionId: mine, path: '/x' })], 'start>call'));
    const file = (await o.viewer('GET', `/workflows/${id}/export`)).body;
    expect(file).toMatchObject({ format: 'ai-workflow', version: 1, requires: [{ kind: 'connection', id: mine, name: 'Shop' }] });
    expect(JSON.stringify(file)).not.toContain('very-secret');

    const other = await w.organization('Second');
    const missing = await other.editor('POST', '/workflows/import', file);
    expect(missing.body.missing).toEqual(file.requires);
    expect(missing.body.workflow.issues).toMatchObject([{ code: 'required', field: 'connectionId' }]);
    const theirs = (await other.admin('POST', '/connections', connection)).body.id;
    const found = await other.editor('POST', '/workflows/import', file);
    expect(found.body.missing).toEqual([]);
    expect(found.body.workflow).toMatchObject({ name: 'Travels (2)', issues: [] });
    expect(found.body.workflow.draft.nodes[1].config.connectionId).toBe(theirs);
    expect((await o.editor('POST', '/workflows/import', { ...file, version: 2 })).status).toBe(400);
    expect((await o.editor('POST', '/workflows/import', { ...file, definition: { nodes: [{ id: 'x' }], edges: [] } })).status).toBe(400);
  });

  it('copies, archives and deletes', async () => {
    const id = await publish(o, 'Original', simple('1'));
    const copy = (await o.editor('POST', `/workflows/${id}/duplicate`, {})).body;
    expect(copy).toMatchObject({ name: 'Original (2)', publishedNumber: null });
    expect((await o.editor('DELETE', `/workflows/${id}`)).body.error).toBe('not_archived');
    await o.editor('PATCH', `/workflows/${id}`, { archived: true });
    expect((await o.operator('POST', `/workflows/${id}/runs`, {})).body.error).toBe('archived');
    expect((await o.viewer('GET', '/workflows')).body.map((x: { id: string }) => x.id)).not.toContain(id);
    expect((await o.viewer('GET', '/workflows?archived=true')).body.map((x: { id: string }) => x.id)).toEqual([id]);
    expect((await o.editor('DELETE', `/workflows/${id}`)).status).toBe(200);
  });

  it('checks what a run is given', async () => {
    const inputs = ['number', 'date', 'json', 'boolean', 'file'].map((type) => ({ name: type, label: type, type, required: type !== 'file' }));
    const id = await publish(o, 'Inputs', flow([node('start', 'start', { inputs }), node('a', 'data.transform', { values: { v: '1' } })], 'start>a'));
    const bad = await o.operator('POST', `/workflows/${id}/runs`, { input: { number: 'x', date: '2026-02-31x', json: '{', file: id } });
    expect(bad.body).toMatchObject({ error: 'input', details: [{ field: 'number', problem: 'type' }, { field: 'date', problem: 'type' }, { field: 'json', problem: 'type' }, { field: 'boolean', problem: 'required' }, { field: 'file', problem: 'type' }] });
    expect((await o.operator('POST', `/workflows/${id}/runs`, { input: { number: '1 200,5', date: '2026-02-03', json: '{"a":1}', boolean: 'false' } })).status).toBe(202);
  });
});
