import { describe, expect, it } from 'vitest';
import { flow, node, publish, rawNames, runNow, show, step, world, type Org, type World } from './helpers.ts';

const w: World = await world();
const o: Org = await w.organization('Labels');

const invoice = (labels: { net?: string; input?: string; variable?: string; file?: string }) => {
  const label = (x: string | undefined) => (x === undefined ? {} : { label: x });
  return flow(
    [
      node('start', 'start', { inputs: [{ name: 'text', ...label(labels.input), type: 'text', required: true }] }),
      node('read', 'ai.extract', { text: '{{ input.text }}', fields: [{ name: 'net', ...label(labels.net), type: 'number', required: true, description: 'Net' }, { name: 'due', type: 'date', required: true, description: 'Due' }] }),
      node('ok', 'human.approval', { title: 'Ok?', data: { net: '{{ steps.read.data.net }}', due: '{{ steps.read.data.due }}' }, editable: true }),
      node('end', 'flow.output', { values: { net: '{{ steps.ok.data.net }}', file: 'x' }, ...(labels.file ? { labels: { file: labels.file } } : {}) }),
    ],
    'start>read, read>ok, ok:approved>end',
    [{ name: 'rate', ...label(labels.variable), value: 1 }],
  );
};
const waiting = async (runId: string) => {
  const { id } = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === runId);
  return (await o.operator('GET', `/approvals/${id}`)).body;
};
const errors = (workflow: { issues: { severity: string }[] }) => workflow.issues.filter((i) => i.severity === 'error');
const input = { text: 'Net: 100' };
const all = { net: 'Veroton summa', input: 'Laskun teksti', variable: 'Kerroin', file: 'Tiedosto' };

describe('labels of fields', () => {
  it('reach the approval and the run, while the data keeps the names', async () => {
    const run = await runNow(w, o, await publish(o, 'Labelled', invoice(all)), input);
    const a = await waiting(run.id);
    expect(a).toMatchObject({ data: { net: 100, due: null }, labels: { net: 'Veroton summa' } });
    expect(a.labels).toEqual({ net: 'Veroton summa' });
    // The names are what programs send. A label is not a name.
    expect((await o.operator('POST', `/approvals/${a.id}/decide`, { decision: 'approved', data: { 'Veroton summa': 1, due: null } })).body.error).toBe('not_editable');
    expect((await o.operator('POST', `/approvals/${a.id}/decide`, { decision: 'approved', data: { net: 90, due: null } })).status).toBe(200);
    await w.drain();
    const done = await show(o, run.id);
    expect(done).toMatchObject({ status: 'succeeded', output: { net: 90, file: 'x' }, labels: { input: { text: 'Laskun teksti' }, variables: { rate: 'Kerroin' }, output: { net: 'Veroton summa', file: 'Tiedosto' } } });
    expect(done.labels.steps.read.output).toEqual({ 'data.net': 'Veroton summa', 'missing.net': 'Veroton summa' });
    expect(done.labels.steps.ok).toEqual({ input: { net: 'Veroton summa' }, output: { 'data.net': 'Veroton summa' } });
    expect(done).not.toHaveProperty('pins');
    expect((await waiting(run.id).catch(() => null))).toBeNull();
  });

  it('are not needed: a workflow without them works as before', async () => {
    const run = await runNow(w, o, await publish(o, 'Plain', invoice({})), input);
    const a = await waiting(run.id);
    expect(a).toMatchObject({ data: { net: 100, due: null }, labels: {} });
    await o.operator('POST', `/approvals/${a.id}/decide`, { decision: 'approved' });
    await w.drain();
    expect(await show(o, run.id)).toMatchObject({ status: 'succeeded', output: { net: 100 }, labels: { input: {}, variables: {}, output: {} } });
  });

  it('belong to the version of the run: a later label does not change an open approval', async () => {
    const id = await publish(o, 'Versioned', invoice({ ...all, net: 'Old label' }));
    const run = await runNow(w, o, id, input);
    expect((await o.editor('PUT', `/workflows/${id}/draft`, { revision: 1, definition: invoice({ ...all, net: 'New label' }) })).status).toBe(200);
    expect((await o.editor('POST', `/workflows/${id}/publish`, {})).body.number).toBe(2);
    expect((await waiting(run.id)).labels).toEqual({ net: 'Old label' });
    expect((await waiting((await runNow(w, o, id, input)).id)).labels).toEqual({ net: 'New label' });
  });

  it('come from the version of a sub-workflow that was fixed at the start', async () => {
    const child = (label: string) => flow([node('start', 'start', { inputs: [{ name: 'a', label: `${label} in`, type: 'text', required: false }] }), node('end', 'flow.output', { values: { b: '1' }, labels: { b: `${label} out` } })], 'start>end');
    const childId = await publish(o, 'Child', child('Old'));
    const parent = await publish(o, 'Parent', flow([node('start', 'start', { inputs: [] }), node('sub', 'flow.subworkflow', { workflowId: childId, input: { a: 'x' } }), node('ok', 'human.approval', { title: 'Ok?', data: { result: '{{ steps.sub.output.b }}' } })], 'start>sub, sub>ok'));
    const run = await runNow(w, o, parent);
    await o.editor('PUT', `/workflows/${childId}/draft`, { revision: 1, definition: child('New') });
    await o.editor('POST', `/workflows/${childId}/publish`, {});
    expect((await waiting(run.id)).labels).toEqual({ result: 'Old out' });
    expect((await show(o, run.id)).labels.steps.sub).toEqual({ input: { a: 'Old in' }, output: { 'output.b': 'Old out' } });
    expect(step(await show(o, run.id), 'sub').output.output).toEqual({ b: '1' });
  });

  it('are kept by an export, an import and a copy', async () => {
    const id = await publish(o, 'Travels', invoice(all));
    const file = (await o.viewer('GET', `/workflows/${id}/export`)).body;
    expect(file).toMatchObject({ format: 'ai-workflow', version: 1 });
    const other = await w.organization('Elsewhere');
    const imported = (await other.editor('POST', '/workflows/import', file)).body.workflow;
    expect(imported.draft).toEqual(invoice(all));
    expect(errors(imported)).toEqual([]);
    expect((await o.editor('GET', `/workflows/${(await o.editor('POST', `/workflows/${id}/duplicate`, {})).body.id}`)).body.draft).toEqual(invoice(all));
    // A file from before the labels.
    const old = (await other.editor('POST', '/workflows/import', { ...file, name: 'Old', definition: invoice({}) })).body.workflow;
    expect(old.draft).toEqual(invoice({}));
    expect(errors(old)).toEqual([]);
  });

  it('are not needed for the names of the application itself: every step has words for them', async () => {
    const run = await runNow(w, o, await publish(o, 'All kinds', flow(
      [
        node('start', 'start', { inputs: [] }),
        node('csv', 'data.csv', { text: '"mine;b\\n1;2"' }),
        node('embed', 'ai.embed', { texts: '["a", "b"]' }),
        node('translate', 'ai.translate', { text: 'Hello', language: 'fi' }),
        node('valid', 'ai.validate', { value: '{ mine: 1 }', schema: { type: 'object' } }),
        node('choose', 'flow.switch', { cases: [{ id: 'a', name: 'A', condition: 'true' }] }),
        node('wait', 'flow.delay', { seconds: 1 }),
        node('risks', 'data.security_report', { report: '{ risks: [{ title: "x", severity: "high" }] }' }),
        node('mail', 'email.prepare', { to: 'a@example.com', subject: 'x', body: 'y' }),
        node('each', 'ai.summarize', { text: '{{ item }}' }, { forEach: '["One.", "Two."]' }),
        node('fails', 'doc.read', { documents: '[]' }, { onError: 'continue' }),
        node('tell', 'notify', { title: 'Hello' }),
      ],
      'start>csv, csv>embed, embed>translate, translate>valid, valid:valid>choose, choose:a>wait, wait>risks, risks>mail, mail>each, each>fails, fails>tell',
    )));
    w.clock.forward(5);
    await w.drain();
    const done = await show(o, run.id);
    expect(done.status, JSON.stringify(done.error)).toBe('succeeded');
    expect(rawNames(done)).toEqual(['csv output: rows.b', 'csv output: rows.mine', 'valid input: value.mine', 'valid output: value.mine']);
  });

  it('are refused at publishing when they are not short texts', async () => {
    const { body } = await o.editor('POST', '/workflows', { name: 'Bad', definition: invoice({ net: 5 as never }) });
    expect(errors(body)).toMatchObject([{ severity: 'error', code: 'label', nodeId: 'read', field: 'fields', detail: 'net' }]);
    expect((await o.editor('POST', `/workflows/${body.id}/publish`, {})).body.error).toBe('not_valid');
  });
});
