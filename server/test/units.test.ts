import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/auth/password.ts';
import { loadConfig } from '../src/config.ts';
import { readSecurityReport } from '../src/integrations/security-report.ts';
import { HIDDEN, redact } from '../src/redact.ts';
import { SecretBox } from '../src/secrets.ts';
import { checkedMime, documentText, htmlToText, markdownToHtml, markdownToPdf, safeFileName, storeDocument, toCsv } from '../src/services/documents.ts';
import { splitPassages } from '../src/services/knowledge.ts';
import { schemaErrors } from '../src/services/schema.ts';
import { world } from './helpers.ts';

/** The smallest Word file: a ZIP with one compressed entry. */
function docx(xml: string): Buffer {
  const name = Buffer.from('word/document.xml');
  const data = deflateRawSync(Buffer.from(xml));
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(8, 4);
  common.writeUInt32LE(data.length, 14);
  common.writeUInt32LE(xml.length, 18);
  common.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, name, data]);
  const central = Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, Buffer.alloc(14), name]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

describe('hiding sensitive values', () => {
  it('hides by the name of a field and by the form of a value', () => {
    expect(redact({ password: 'x', apiKey: 'y', tokensIn: 5, nested: [{ iban: 'FI00', email: 'a@example.com' }], amount: 12 })).toEqual({ password: HIDDEN, apiKey: HIDDEN, tokensIn: 5, nested: [{ iban: HIDDEN, email: HIDDEN }], amount: 12 });
    expect(redact('Write to matti@example.com or call +358 40 123 4567, FI21 1234 5600 0007 85')).toBe(`Write to ${HIDDEN} or call ${HIDDEN}, ${HIDDEN}`);
    expect(redact('Authorization: Bearer abcdefghijk, card 4111 1111 1111 1111, 131052-308T')).toBe(`Authorization: ${HIDDEN}, card ${HIDDEN}, ${HIDDEN}`);
  });
  it('leaves dates, sums and ids alone', () => {
    const v = { date: '2026-12-28', total: 1234.5, ref: 'INV-2041', id: '0194f3a1-7c1e-7b11-8a52-1f0e9d1c2b3a' };
    expect(redact(v)).toEqual(v);
  });
});

describe('credentials', () => {
  const box = new SecretBox(Buffer.alloc(32, 1));
  it('opens only what belongs to the same row and is whole', () => {
    const sealed = box.seal('secret', 'connections:1');
    expect(sealed).not.toContain('secret');
    expect(box.open(sealed, 'connections:1')).toBe('secret');
    expect(() => box.open(sealed, 'connections:2')).toThrow();
    expect(() => new SecretBox(Buffer.alloc(32, 2)).open(sealed, 'connections:1')).toThrow();
    expect(box.seal('secret', 'connections:1')).not.toBe(sealed);
  });
  it('checks passwords', async () => {
    const hash = await hashPassword('a long password');
    expect(await verifyPassword('a long password', hash)).toBe(true);
    expect(await verifyPassword('another password', hash)).toBe(false);
    expect(await verifyPassword('x', 'nonsense')).toBe(false);
  });
});

describe('settings', () => {
  const good = { DATABASE_URL: 'postgres://x', SECRET_KEY: Buffer.alloc(32).toString('base64') };
  it('has safe defaults', () => expect(loadConfig(good)).toMatchObject({ host: '127.0.0.1', port: 8530, retentionDays: 90, sampleData: '', outbound: { disabled: false, allowedHosts: [], privateHosts: [] } }));
  it('says what is wrong without showing the value', () => {
    expect(() => loadConfig({ ...good, SECRET_KEY: 'my-secret-value' })).toThrow(/SECRET_KEY must be 32 bytes/);
    expect(() => loadConfig({ ...good, SECRET_KEY: 'my-secret-value' })).not.toThrow(/my-secret-value/);
    expect(() => loadConfig({ ...good, PORT: 'x' })).toThrow(/PORT/);
  });
});

describe('documents', () => {
  it('reads PDF, Word, HTML and text', async () => {
    const w = await world();
    const o = await w.organization('Docs');
    const read = async (name: string, content: Buffer) => {
      const { id } = await storeDocument(w.db, { orgId: o.id, name, mime: checkedMime(name, content)!, content, origin: 'upload', now: new Date() });
      return documentText(w.db, o.id, id);
    };
    const pdf = await read('a.pdf', await markdownToPdf('# Lasku\n\nYhteensä 124,00 €\n\n- äöå', 'Lasku', new Date()));
    expect(pdf.text).toMatch(/Lasku[\s\S]*Yhteensä 124,00 €[\s\S]*äöå/);
    expect((await read('a.docx', docx('<w:document><w:body><w:p><w:r><w:t>Hyvää p&#228;iv&#xE4;&#xE4;</w:t></w:r></w:p><w:p><w:t>Two &amp; three</w:t></w:p></w:body></w:document>'))).text).toBe('Hyvää päivää\nTwo & three');
    expect((await read('a.html', Buffer.from('<style>p{}</style><p>Hello</p><script>alert(1)</script><p>World</p>'))).text).toBe('Hello\nWorld');
    expect((await read('a.txt', Buffer.from('\uFEFFplain'))).text).toBe('plain');
    await expect(read('broken.pdf', Buffer.from('%PDF-1.4 nothing'))).rejects.toThrow('cannot be read');
    await expect(read('broken.docx', Buffer.from('PK nothing at all'))).rejects.toThrow('cannot be read');
  });
  it('does not trust the name', () => {
    expect(checkedMime('a.exe', Buffer.from('MZ'))).toBeNull();
    expect(checkedMime('a.pdf', Buffer.from('not a pdf'))).toBeNull();
    expect(checkedMime('a.txt', Buffer.from([1, 0, 2]))).toBeNull();
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('a\r\nb"c.txt')).toBe('a__b_c.txt');
    expect(safeFileName('..')).toBe('document');
  });
  it('writes CSV that a spreadsheet does not take for formulas, and HTML without markup from data', () => {
    expect(toCsv([{ a: '=1+1', b: 'x;y' }, { a: -5, b: 'q"q' }])).not.toMatch(/(^|[;,"\n])=1/);
    expect(markdownToHtml('# <img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))', 't')).not.toMatch(/<img|href="javascript/);
    expect(htmlToText('&lt;b&gt; &#0; x')).toContain('<b>');
  });
  it('splits long texts into passages with nothing lost', () => {
    const text = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} says something.`).join(' ');
    const parts = splitPassages(text);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((p) => p.length <= 1050)).toBe(true);
    for (let i = 0; i < 60; i++) expect(parts.some((p) => p.includes(`number ${i} `))).toBe(true);
  });
});

describe('reports and schemas', () => {
  it('reads reports of different tools and does not raise or lower a severity', () => {
    const r = readSecurityReport({ findings: [{ name: 'Old library', riskLevel: 'HIGH' }, { title: 'Done', severity: 'critical', status: 'Resolved' }, { title: 'Odd', severity: '???' }, 'junk'] });
    expect(r.open.map((x) => [x.title, x.severity])).toEqual([['Old library', 'high'], ['Odd', 'info']]);
    expect(r).toMatchObject({ closed: 1, all: 3 });
    const own = readSecurityReport({ format: 'security-audit-report', version: 1, assessment: { title: 'Yearly' }, risks: [{ number: 3, title: 'No tests', severity: 'high', status: 'inTreatment', category: 'Backup', owner: 'Aino', dueOn: '2027-01-08', remediation: 'Try it.' }, { number: 4, title: 'Known', severity: 'low', status: 'accepted' }] });
    expect(own).toMatchObject({ format: 'security-audit-report', title: 'Yearly', closed: 1, open: [{ id: '#3', severity: 'high', status: 'inTreatment', owner: 'Aino', due: '2027-01-08', recommendation: 'Try it.' }] });
    expect(() => readSecurityReport('{}')).toThrow('no list of risks');
    expect(() => readSecurityReport('nope')).toThrow('not valid JSON');
  });
  it('says where a value does not fit, and survives a schema that is not one', () => {
    expect(schemaErrors({ type: 'object', properties: { a: { type: 'number' } }, required: ['b'] }, { a: 'x' }).join(' ')).toMatch(/a.*b|b.*a/);
    expect(schemaErrors({ type: 'object' }, {})).toEqual([]);
  });
});
