import { validateDefinition } from '@awt/shared';
import { describe, expect, it } from 'vitest';
import { TEMPLATES } from '../src/samples/templates.ts';
import { documentText } from '../src/services/documents.ts';
import { outside, rawNames, runNow, world, show, statuses, step, type Org, type World } from './helpers.ts';

const w: World = await world();
const o: Org = await w.organization('Demo');

async function upload(api: Org['operator'], name: string, content: string): Promise<string> {
  const boundary = 'x-boundary-x';
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  const res = await api('POST', '/documents', body, { 'content-type': `multipart/form-data; boundary=${boundary}` });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.documents[0].id as string;
}

const LABELS = {
  en: { supplier: 'Supplier', invoiceNumber: 'Invoice number', invoiceDate: 'Invoice date', dueDate: 'Due date', net: 'Total without VAT', vat: 'VAT', total: 'Total to pay', reference: 'Payment reference' },
  fi: { supplier: 'Toimittaja', invoiceNumber: 'Laskun numero', invoiceDate: 'Laskun päivä', dueDate: 'Eräpäivä', net: 'Veroton summa', vat: 'Arvonlisävero', total: 'Maksettava yhteensä', reference: 'Viitenumero' },
};

describe.each(['en', 'fi'] as const)('example workflows in %s', (language) => {
  const expected: Record<string, (run: never) => void> = {
    invoice: (run) => {
      expect(step(run, 'extract').output.data).toMatchObject({ invoiceNumber: '2041', invoiceDate: '2026-12-01', dueDate: '2026-12-31', net: 400, vat: 102, total: 502 });
      expect(step(run, 'extract').output.missing).toEqual([]);
      expect(statuses(run)).toMatchObject({ approve: 'succeeded', fix: 'skipped', export: 'succeeded' });
    },
    inquiry: (run) => {
      expect(step(run, 'topic').output.label).toBe(language === 'fi' ? 'Vika' : 'Fault');
      expect(statuses(run)).toMatchObject({ alert: 'succeeded', review: 'succeeded', email: 'succeeded' });
    },
    documents: (run) => {
      expect(step(run, 'each').output.count).toBe(2);
      expect(step(run, 'report').output.document.mime).toBe('application/pdf');
    },
    quotation: (run) => expect(step(run, 'price').output).toEqual({ hours: 40, net: 3000, vat: 765, total: 3765 }),
    security: (run) => {
      expect(step(run, 'risks').output).toMatchObject({ closed: 1, counts: { critical: 1, high: 1, medium: 1, low: 0, info: 0 } });
      expect(step(run, 'risks').output.open.map((r: { id: string }) => r.id)).toEqual(['#2', '#1', '#3']);
    },
  };

  it.each(TEMPLATES.map((t) => t(language)).filter((t) => !t.needs).map((t) => [t.key, t] as const))('%s runs to the end with the mock provider', async (key, template) => {
    expect(validateDefinition(template.definition)).toEqual([]);
    const made = await o.editor('POST', `/templates/${key}/use`, { language });
    expect(made.status).toBe(201);
    expect(made.body.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    expect((await o.editor('POST', `/workflows/${made.body.id}/publish`, {})).status).toBe(200);

    const input: Record<string, unknown> = { ...template.sampleInput };
    for (const f of template.sampleFiles) {
      const id = await upload(o.operator, f.name, f.content);
      input[f.input] = f.input === 'documents' ? [...((input[f.input] as string[]) ?? []), id] : id;
    }
    const started = await o.operator('POST', `/workflows/${made.body.id}/runs`, { input });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    await w.drain();

    if (key !== 'documents') {
      const waiting = await show(o, started.body.id);
      expect(waiting.status, JSON.stringify(waiting.error)).toBe('waiting');
      const { id } = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === started.body.id);
      const approval = (await o.operator('GET', `/approvals/${id}`)).body;
      if (key === 'invoice') expect(approval.labels).toEqual(LABELS[language]);
      if (approval.kind === 'approval') expect(Object.keys(approval.labels).sort()).toEqual(Object.keys(approval.data).sort());
      expect(JSON.stringify(approval.data)).not.toMatch(language === 'fi' ? /\[(CRITICAL|HIGH|MEDIUM)\]/ : /\[(KRIITTINEN|KORKEA)\]/);
      expect(approval.title).not.toContain('{{');
      expect((await o.operator('POST', `/approvals/${approval.id}/decide`, { decision: 'approved' })).status).toBe(200);
      await w.drain();
    }
    const run = await show(o, started.body.id);
    expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
    expected[key]!(run as never);
    // Every name that the pages show has words in the language of the example.
    expect(rawNames(run)).toEqual([]);
    expect(run.steps.filter((s: { provider: string | null }) => s.provider).every((s: { provider: string }) => s.provider === 'mock')).toBe(true);
    for (const d of run.documents.filter((x: { mime: string }) => x.mime === 'application/pdf')) {
      const text = await documentText(w.db, o.id, d.id);
      expect(text.text).toMatch(language === 'fi' ? /[äö]/ : /[a-z]/);
      expect(text.text).not.toContain('{{');
      expect(text.pages).toBe(1);
    }
  });

  it('search-quality measures by its schedule, and sends only what a person has approved', async () => {
    const template = TEMPLATES.map((t) => t(language)).find((t) => t.key === 'search-quality')!;
    // Only the connections and the two ids are left to choose.
    expect(validateDefinition(template.definition).map((i) => `${i.nodeId} ${i.field}`).sort()).toEqual(['measure connectionId', 'measure datasetId', 'measure endpointId', 'send connectionId']);
    expect((await o.viewer('GET', `/templates?language=${language}`)).body.find((t: { key: string }) => t.key === 'search-quality').needs).toEqual(['rag-quality', 'security-audit']);
    expect((await o.editor('POST', '/templates/search-quality/use', { language, timeZone: 'Nowhere/Town' })).body.error).toBe('schedule');
    const made = (await o.editor('POST', '/templates/search-quality/use', { language, timeZone: 'Europe/Helsinki' })).body;
    const [trigger] = (await o.editor('GET', `/workflows/${made.id}/triggers`)).body;
    expect(trigger).toMatchObject({ kind: 'schedule', name: template.schedule!.name, config: { cron: '0 6 * * 1', timeZone: 'Europe/Helsinki' }, enabled: true });

    const reason = { ref: 'q-1', kind: 'answerable', status: 'regressed', reasons: ['rr_down'], baseline: { firstRelevantRank: 1 }, candidate: { firstRelevantRank: 3 } };
    let [regressed, errors, earlier] = [1, 0, true];
    const systems = await outside((r) => {
      const done = (id: string) => ({ id, datasetId: 'd1', endpointId: 'e1', label: '', status: 'completed', createdAt: '2026-12-21T06:00:00.000Z', error: null, summary: { questionCount: 10, errors } });
      if (r.path === '/api/v1/ingest') return { id: 'import-1' };
      if (r.path.startsWith('/api/v1/comparisons')) return { counts: { regressed, improved: 2 }, questions: regressed ? [reason] : [] };
      return r.path.startsWith('/api/v1/runs?') ? { items: earlier ? [done('before')] : [], nextCursor: null } : done('now');
    });
    const connect = async (kind: string) => (await o.admin('POST', '/connections', { name: `${kind} ${language}`, kind, config: { baseUrl: systems.url }, secret: 'token' })).body.id as string;
    const [studio, audit] = [await connect('rag-quality'), await connect('security-audit')];
    const definition = structuredClone(made.draft) as typeof template.definition;
    Object.assign(definition.nodes.find((x) => x.id === 'measure')!.config, { connectionId: studio, datasetId: 'd1', endpointId: 'e1' });
    definition.nodes.find((x) => x.id === 'send')!.config.connectionId = audit;
    expect((await o.editor('PUT', `/workflows/${made.id}/draft`, { definition, revision: made.revision })).status).toBe(200);
    expect((await o.editor('POST', `/workflows/${made.id}/publish`, {})).status).toBe(200);

    const go = () => runNow(w, o, made.id as string);
    const waiting = await go();
    expect(waiting.status, JSON.stringify(waiting.error)).toBe('waiting');
    expect(systems.received.some((r) => r.path === '/api/v1/ingest')).toBe(false);
    const { id } = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === waiting.id);
    const approval = (await o.operator('GET', `/approvals/${id}`)).body;
    expect(approval).toMatchObject({ title: language === 'fi' ? 'Haku huononi 1 kysymyksessä' : 'Search got worse in 1 questions', data: { worse: expect.stringMatching(/^q-1: .+3.+1/), improved: 2 } });
    await o.operator('POST', `/approvals/${id}/decide`, { decision: 'approved' });
    await w.drain();
    const run = await show(o, waiting.id);
    expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
    expect(rawNames(run)).toEqual([]);
    expect(step(run, 'send')).toMatchObject({ input: { findings: [{ severity: 'medium', code: 'q-1' }] }, output: { count: 1 } });

    const refused = await go();
    const second = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === refused.id);
    await o.operator('POST', `/approvals/${second.id}/decide`, { decision: 'rejected', comment: 'known' });
    await w.drain();
    expect(statuses(await show(o, refused.id))).toMatchObject({ declined: 'succeeded', send: 'skipped' });
    expect(systems.received.filter((r) => r.path === '/api/v1/ingest')).toHaveLength(1);

    [regressed, errors] = [0, 4];
    expect(statuses(await go())).toMatchObject({ incomplete: 'succeeded', fine: 'skipped', send: 'skipped' });
    [errors, earlier] = [0, false];
    expect(statuses(await go())).toMatchObject({ incomplete: 'skipped', fine: 'succeeded', send: 'skipped' });
    const titles = (await o.operator('GET', '/notifications')).body.items.map((x: { title: string }) => x.title);
    expect(titles).toEqual(expect.arrayContaining(language === 'fi' ? ['Haun laatu: 4 / 10 kysymystä epäonnistui', 'Haun laatu mitattiin ensimmäisen kerran'] : ['Search quality: 4 of 10 questions failed', 'Search quality was measured for the first time']));
  });

  it('critical-risk proposes actions, a person decides on each one, and the approved ones go back as one finding', async () => {
    const template = TEMPLATES.map((t) => t(language)).find((t) => t.key === 'critical-risk')!;
    expect(validateDefinition(template.definition).map((i) => `${i.nodeId} ${i.field}`).sort()).toEqual(['guideline collectionId', 'send connectionId']);
    const made = (await o.editor('POST', '/templates/critical-risk/use', { language })).body;
    const system = await outside(() => ({ id: 'import-2' }));
    const audit = (await o.admin('POST', '/connections', { name: `audit ${language}`, kind: 'security-audit', config: { baseUrl: system.url }, secret: 'token' })).body.id as string;
    const collection = (await o.editor('POST', '/collections', { name: `Guidelines ${language}` })).body.id as string;
    await o.editor('POST', `/collections/${collection}/sources`, { source: 'guide.md', text: language === 'fi' ? 'Tietokannan palautus kokeillaan neljännesvuosittain.' : 'The restore of a database is tried every quarter.' });
    const definition = structuredClone(made.draft) as typeof template.definition;
    definition.nodes.find((x) => x.id === 'guideline')!.config.collectionId = collection;
    definition.nodes.find((x) => x.id === 'send')!.config.connectionId = audit;
    expect((await o.editor('PUT', `/workflows/${made.id}/draft`, { definition, revision: made.revision })).status).toBe(200);
    expect((await o.editor('POST', `/workflows/${made.id}/publish`, {})).status).toBe(200);
    const event = template.sampleInput.event as { event: string; risk: object };
    const go = async (e: object = event) => {
      const run = await runNow(w, o, made.id as string, { event: e });
      const row = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === run.id);
      return { run, approval: row && (await o.operator('GET', `/approvals/${row.id}`)).body };
    };

    const { run, approval } = await go();
    expect(run.status, JSON.stringify(run.error)).toBe('waiting');
    expect(approval).toMatchObject({ title: expect.stringContaining('12'), data: { score: 25, due: '2026-12-31', guideline: expect.stringContaining('[guide.md#1]') } });
    expect(approval.items.length).toBeGreaterThan(2);
    expect(approval.items[0].data.code).toBe('12.1');
    const items = approval.items.map((i: { index: number }) => ({ index: i.index, decision: i.index < 2 ? 'approved' : 'rejected', ...(i.index === 0 ? { data: { title: 'Try a restore today' } } : {}) }));
    expect((await o.operator('POST', `/approvals/${approval.id}/decide`, { decision: 'approved', items })).status).toBe(200);
    await w.drain();
    const done = await show(o, run.id);
    expect(done.status, JSON.stringify(done.error)).toBe('succeeded');
    // The names inside the message belong to the sender.
    expect(rawNames(done).filter((n) => !/: event\./.test(n))).toEqual([]);
    expect(done.output).toEqual({ actions: 2, importId: 'import-2' });
    // One finding, which is not critical: what comes back never starts the workflow again.
    const sent = step(done, 'send').input.findings;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ severity: 'medium', code: language === 'fi' ? 'RISKI-12' : 'RISK-12', detail: `- Try a restore today\n- ${approval.items[1].data.title}` });

    const refused = await go();
    await o.operator('POST', `/approvals/${refused.approval.id}/decide`, { decision: 'rejected', comment: 'Known' });
    await w.drain();
    expect(statuses(await show(o, refused.run.id))).toMatchObject({ declined: 'succeeded', send: 'skipped' });
    for (const other of [{ ...event, event: 'assessment.completed' }, { ...event, risk: { ...event.risk, severity: 'high' } }, { ...event, risk: { ...event.risk, status: 'closed' } }, {}]) {
      expect(statuses((await go(other)).run), JSON.stringify(other)).toMatchObject({ other: 'succeeded', guideline: 'skipped' });
    }
    expect(system.received.filter((r) => r.path === '/api/v1/ingest')).toHaveLength(1);
  });
});
