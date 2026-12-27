import { hasErrors, validateDefinition } from '@awt/shared';
import { describe, expect, it } from 'vitest';
import { TEMPLATES } from '../src/samples/templates.ts';
import { documentText } from '../src/services/documents.ts';
import { rawNames, world, show, statuses, step, type Org, type World } from './helpers.ts';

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

  it.each(TEMPLATES.map((t) => t(language)).map((t) => [t.key, t] as const))('%s runs to the end with the mock provider', async (key, template) => {
    expect(hasErrors(validateDefinition(template.definition))).toBe(false);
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
});
