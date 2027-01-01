import { describe, expect, it } from 'vitest';
import { many, one } from '../src/db/database.ts';
import { flow, node, publish, runNow, show, start, statuses, step, world, type Org, type World } from './helpers.ts';

// An approval whose items are decided one by one.
const w: World = await world();
const o: Org = await w.organization('Items');

const PROPOSALS = [
  { code: 'R-7', severity: 'critical', title: 'Patch the gateway', plan: 'Install 4.2.', source: { file: 'guide.md', section: '3.1' } },
  { code: 'R-8', severity: 'high', title: 'Turn on MFA', plan: null, source: { file: 'guide.md', section: '5' } },
  { code: 'R-9', severity: 'low', title: 'Rename the host', plan: 'Later.', source: { file: 'names.md', section: '1' } },
];
const asking = (config: object = {}) => flow([
  start('!list'),
  node('ask', 'human.approval', {
    title: 'Proposals', items: 'input.list', itemTitle: 'title', data: { from: 'Assessment 1' },
    itemFields: [{ name: 'title', label: 'Heading', editable: true }, { name: 'plan', editable: true }, { name: 'severity', label: 'Severity' }], ...config,
  }),
  node('end', 'flow.output', { values: { ok: '{{ steps.ask.approvedItems }}', no: '{{ steps.ask.rejectedItems }}', all: '{{ steps.ask.itemDecisions }}', from: '{{ steps.ask.data.from }}' } }),
  node('none', 'flow.output', { values: { no: '{{ steps.ask.rejectedItems }}' } }),
], 'start>ask, ask:approved>end, ask:rejected>none');
const id = await publish(o, 'Items', asking());
const ask = async (list: unknown = PROPOSALS, workflow = id) => {
  const run = await runNow(w, o, workflow, { list });
  const row = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === run.id);
  return { run, row, approval: row && (await o.operator('GET', `/approvals/${row.id}`)).body };
};
const send = async (approval: { id: string }, body: object) => {
  const res = await o.operator('POST', `/approvals/${approval.id}/decide`, body);
  if (res.status === 200) await w.drain();
  return res;
};

describe('an approval with items', () => {
  it('shows each item with its own fields and labels, and the list tells how many there are', async () => {
    const { run, row, approval } = await ask();
    expect(row).toMatchObject({ itemCount: 3 });
    expect(row).not.toHaveProperty('items');
    expect(approval).toMatchObject({ title: 'Proposals', data: { from: 'Assessment 1' }, itemTitle: 'title', itemFields: [{ name: 'title', editable: true }, { name: 'plan', editable: true }, { name: 'severity', editable: false }] });
    expect(approval.items).toEqual(PROPOSALS.map((data, index) => ({ index, data, decision: null, comment: '', changes: {} })));
    expect(approval.labels).toEqual({ 'items.title': 'Heading', 'items.severity': 'Severity' });
    await send(approval, { decision: 'rejected' });
    expect((await show(o, run.id)).labels.steps.ask.output).toEqual({ 'approvedItems.title': 'Heading', 'approvedItems.severity': 'Severity', 'rejectedItems.title': 'Heading', 'rejectedItems.severity': 'Severity', 'itemDecisions.before.title': 'Heading', 'itemDecisions.before.severity': 'Severity' });
  });

  it('passes on only what was approved, with corrections, and keeps what was asked', async () => {
    const { run, approval } = await ask();
    const body = {
      decision: 'approved', comment: 'Two go on',
      items: [
        { index: 2, decision: 'rejected', comment: 'Not now', data: { title: 'Ignored' } },
        { index: 0, decision: 'approved', data: { title: 'Patch the gateway first', severity: 'critical' } },
        { index: 1, decision: 'approved', comment: 'Ok', data: { plan: 'Start with administrators.' } },
      ],
    };
    expect((await send(approval, body)).status).toBe(200);
    const done = await show(o, run.id);
    expect(done.status).toBe('succeeded');
    expect(done.output).toEqual({
      from: 'Assessment 1',
      ok: [{ ...PROPOSALS[0], title: 'Patch the gateway first' }, { ...PROPOSALS[1], plan: 'Start with administrators.' }],
      no: [PROPOSALS[2]],
      all: [
        { index: 0, decision: 'approved', comment: '', before: { title: 'Patch the gateway' } },
        { index: 1, decision: 'approved', comment: 'Ok', before: { plan: null } },
        { index: 2, decision: 'rejected', comment: 'Not now', before: {} },
      ],
    });
    expect(done.events.find((e: { type: string }) => e.type === 'approval_approved').data).toMatchObject({ by: 'Items operator', comment: 'Two go on', corrected: true, items: 3, approvedItems: 2 });

    // The decisions can be read afterwards, beside what was asked.
    const after = (await o.viewer('GET', `/approvals/${approval.id}`)).body;
    expect(after).toMatchObject({ status: 'approved', decidedBy: 'Items operator', mayDecide: false });
    expect(after.items[0]).toEqual({ index: 0, data: PROPOSALS[0], decision: 'approved', comment: '', changes: { title: 'Patch the gateway first' } });
    expect(after.items[2]).toMatchObject({ decision: 'rejected', comment: 'Not now', changes: {} });
    const [entry] = await many<{ detail: unknown }>(w.db, "SELECT to_json(a) AS detail FROM audit_log a WHERE action = 'approval.approved' ORDER BY id DESC LIMIT 1");
    expect(JSON.stringify(entry)).toContain('"approvedItems":2');
  });

  it('never lets a person change a code, a severity or a source, or the kind of a value', async () => {
    const { approval } = await ask();
    const others = [{ index: 1, decision: 'rejected' }, { index: 2, decision: 'rejected' }];
    for (const [data, error] of [[{ severity: 'low' }, 'not_editable'], [{ code: 'R-1' }, 'not_editable'], [{ source: {} }, 'not_editable'], [{ extra: 1 }, 'not_editable'], [{ title: 5 }, 'wrong_kind']] as const) {
      expect((await send(approval, { decision: 'approved', items: [{ index: 0, decision: 'approved', data }, ...others] })).body, JSON.stringify(data)).toMatchObject({ error });
    }
    expect((await one<{ status: string }>(w.db, 'SELECT status FROM approvals WHERE id = $1', [approval.id]))!.status).toBe('pending');
    await send(approval, { decision: 'rejected' });
  });

  it('asks for a decision about every item, and for a whole that fits them', async () => {
    const { run, approval } = await ask();
    const all = (d: string) => [0, 1, 2].map((index) => ({ index, decision: d }));
    for (const [body, error] of [
      [{ decision: 'approved' }, 'items_undecided'],
      [{ decision: 'approved', items: all('approved').slice(1) }, 'items_undecided'],
      [{ decision: 'approved', items: [...all('approved'), { index: 0, decision: 'rejected' }] }, 'items_undecided'],
      [{ decision: 'approved', items: [...all('approved'), { index: 3, decision: 'approved' }] }, 'items_undecided'],
      [{ decision: 'approved', items: all('rejected') }, 'items_mismatch'],
      [{ decision: 'rejected', items: all('approved') }, 'items_mismatch'],
    ] as const) expect((await send(approval, body)).body, JSON.stringify(body)).toMatchObject({ error });
    expect((await send(approval, { decision: 'rejected', items: all('rejected').map((x) => ({ ...x, comment: `no ${x.index}` })) })).status).toBe(200);
    const done = await show(o, run.id);
    expect(statuses(done)).toMatchObject({ end: 'skipped', none: 'succeeded' });
    expect(done.output).toEqual({ no: PROPOSALS });
    expect(step(done, 'ask').output.itemDecisions[1]).toEqual({ index: 1, decision: 'rejected', comment: 'no 1', before: {} });
  });

  it('rejects every item when the time runs out, and approves all in a dry run', async () => {
    const timed = await ask(PROPOSALS, await publish(o, 'Timed', asking({ dueHours: 1 })));
    w.clock.forward(3601);
    await w.drain();
    expect(step(await show(o, timed.run.id), 'ask').output).toMatchObject({ decision: 'rejected', expired: true, approvedItems: [], rejectedItems: PROPOSALS });
    const late = (await o.operator('GET', `/approvals/${timed.approval.id}`)).body;
    expect(late).toMatchObject({ status: 'expired' });
    expect(late.items.map((i: { decision: unknown }) => i.decision)).toEqual([null, null, null]);

    expect(step(await runNow(w, o, id, { list: PROPOSALS }, { dryRun: true }), 'ask').output).toMatchObject({ simulated: true, approvedItems: PROPOSALS, rejectedItems: [] });
  });

  it('takes an empty list and one object, and refuses what is not a list of objects', async () => {
    const empty = await ask([]);
    expect(empty.approval.items).toEqual([]);
    expect((await send(empty.approval, { decision: 'approved' })).body).toMatchObject({ error: 'items_undecided' });
    expect((await send(empty.approval, { decision: 'approved', items: [] })).status).toBe(200);
    expect((await show(o, empty.run.id)).output).toMatchObject({ ok: [], no: [] });
    const single = await ask(PROPOSALS[0]);
    expect(single.approval.items).toHaveLength(1);
    await send(single.approval, { decision: 'rejected' });
    expect((await show(o, (await ask(['text'])).run.id)).error.code).toBe('items_type');
    expect((await show(o, (await ask(Array.from({ length: 201 }, () => ({ a: 1 })))).run.id)).error.code).toBe('too_many');
  });

  it('hides sensitive values from those who may not decide', async () => {
    const { approval } = await ask([{ title: 'Call +358 40 123 4567', contact: 'aino@example.com' }]);
    const seen = (await o.viewer('GET', `/approvals/${approval.id}`)).body;
    expect(JSON.stringify(seen.items)).not.toMatch(/4567|aino/);
    expect(JSON.stringify(approval.items)).toMatch(/4567.*aino/);
    expect((await o.viewer('POST', `/approvals/${approval.id}/decide`, { decision: 'rejected' })).status).toBe(403);
    await send(approval, { decision: 'rejected' });
  });

  it('is not what an approval without items is', async () => {
    const plain = await publish(o, 'Plain', flow([start(), node('ask', 'human.approval', { title: 'Ok?' })], 'start>ask'));
    const run = await runNow(w, o, plain);
    const row = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === run.id);
    expect(row.itemCount).toBeNull();
    expect((await o.operator('GET', `/approvals/${row.id}`)).body).toMatchObject({ items: null, itemFields: null });
    expect((await send(row, { decision: 'approved', items: [] })).body).toMatchObject({ error: 'items_unknown' });
    expect((await send(row, { decision: 'approved' })).status).toBe(200);
    expect(step(await show(o, run.id), 'ask').output).not.toHaveProperty('approvedItems');
  });

  it('is checked before it is published', async () => {
    const issues = async (config: object) => (await o.editor('POST', '/workflows', { name: `Check ${JSON.stringify(config)}`.slice(0, 90), definition: asking(config) })).body.issues.filter((i: { severity: string }) => i.severity === 'error');
    expect(await issues({})).toEqual([]);
    expect(await issues({ items: 'input.list[' })).toMatchObject([{ code: 'expression', field: 'items' }]);
    expect(await issues({ data: { items: '1' } })).toMatchObject([{ code: 'value_type', field: 'data', detail: 'items' }]);
    for (const itemFields of ['title', [null], [{ name: '' }], [{ name: '__proto__' }], [{ name: 'a' }, { name: 'a' }], [{ name: 'a', editable: 'yes' }], [{ name: 'a', label: 5 }]]) {
      expect((await issues({ itemFields })).map((i: { code: string; field: string }) => [i.code, i.field])[0], JSON.stringify(itemFields)).toEqual(['value_type', 'itemFields']);
    }
  });
});
