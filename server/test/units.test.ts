import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/auth/password.ts';
import { loadConfig } from '../src/config.ts';
import { explain, type StudioQuestion } from '../src/integrations/rag-quality.ts';
import { readSecurityReport } from '../src/integrations/security-report.ts';
import { HIDDEN, redact } from '../src/redact.ts';
import { SecretBox } from '../src/secrets.ts';
import { checkedMime, documentText, htmlToText, markdownToHtml, markdownToPdf, safeFileName, storeDocument, toCsv, wordToText } from '../src/services/documents.ts';
import { splitPassages } from '../src/services/knowledge.ts';
import { schemaErrors } from '../src/services/schema.ts';
import { inlineCode } from '../../scripts/inline-code.ts';
import { cleanup, world } from './helpers.ts';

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
  it('takes a setup code that is long enough, and never shows a wrong one', () => {
    expect(loadConfig({ ...good, SETUP_CODE: ' 0123456789abcdef ' }).setupCode).toBe('0123456789abcdef');
    expect(loadConfig({ ...good, SETUP_CODE: '' }).setupCode).toBe('');
    expect(() => loadConfig({ ...good, SETUP_CODE: 'too-short' })).toThrow(/SETUP_CODE must have 16 to 100 characters/);
    expect(() => loadConfig({ ...good, SETUP_CODE: 'too-short' })).not.toThrow(/too-short/);
  });
  it('takes single sign-on whole or not at all', () => {
    const sso = { OIDC_ISSUER: 'https://auth.example.com/realms/firm', OIDC_CLIENT_ID: 'ai-workflow-toolkit', OIDC_CLIENT_SECRET: 'hush-hush', PUBLIC_URL: 'https://workflows.example.com/' };
    expect(loadConfig(good)).toMatchObject({ oidc: null, localLogin: true, cookieSecure: false });
    // Compose passes every setting on, also the empty ones. Without an issuer there must be a way in.
    expect(loadConfig({ ...good, OIDC_ISSUER: '', OIDC_CLIENT_ID: '', OIDC_CLIENT_SECRET: '', OIDC_ORGANIZATION: '', AUTH_LOCAL_LOGIN: 'false' })).toMatchObject({ oidc: null, localLogin: true });
    // The address of the application tells that the cookies need HTTPS.
    expect(loadConfig({ ...good, ...sso, COOKIE_SECURE: 'false' })).toMatchObject({ oidc: { issuer: sso.OIDC_ISSUER, publicUrl: 'https://workflows.example.com', organization: '' }, localLogin: true, cookieSecure: true });
    expect(loadConfig({ ...good, ...sso, AUTH_LOCAL_LOGIN: 'false' }).localLogin).toBe(false);
    for (const name of ['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'PUBLIC_URL']) expect(() => loadConfig({ ...good, ...sso, [name]: '' }), name).toThrow(new RegExp(`half set: OIDC_ISSUER also needs ${name}$`));
    for (const name of ['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_ORGANIZATION']) expect(() => loadConfig({ ...good, [name]: 'hush-hush' }), name).toThrow(new RegExp(`half set: ${name} without OIDC_ISSUER$`));
    for (const PUBLIC_URL of ['workflows.example.com', 'ftp://example.com', 'https://example.com/workflows', 'https://a:b@example.com']) expect(() => loadConfig({ ...good, ...sso, PUBLIC_URL }), PUBLIC_URL).toThrow(/PUBLIC_URL must be an address without a path/);
    expect(() => loadConfig({ ...good, ...sso, OIDC_ISSUER: 'auth.example.com' })).toThrow(/OIDC_ISSUER must be an address/);
    const issuer = (OIDC_ISSUER: string, more = {}) => () => loadConfig({ ...good, ...sso, OIDC_ISSUER, ...more }).oidc?.issuer;
    for (const ok of ['http://localhost:8080/realms/firm', 'http://auth.workbench.localhost/realms/firm']) expect(issuer(ok)()).toBe(ok);
    for (const bad of ['http://auth.example.com', 'http://10.0.0.5', 'http://localhost.example.com', 'http://notlocalhost']) expect(issuer(bad), bad).toThrow(/OIDC_ISSUER must begin with https/);
    expect(issuer('http://keycloak:8080/realms/firm', { OIDC_ALLOW_HTTP: 'true' })()).toBe('http://keycloak:8080/realms/firm');
  });
  it('reads secrets from files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'awt-'));
    cleanup(() => rm(dir, { recursive: true }));
    const file = async (name: string, content: string) => {
      await writeFile(join(dir, name), content);
      return join(dir, name);
    };
    const { DATABASE_URL, SECRET_KEY } = good;
    const files = { DATABASE_URL_FILE: await file('db', `${DATABASE_URL}\n`), SECRET_KEY_FILE: await file('key', `${SECRET_KEY}\n`), SETUP_CODE_FILE: await file('code', '0123456789abcdef\n'), OIDC_CLIENT_SECRET_FILE: await file('client', 'hush-hush\n') };
    const sso = { OIDC_ISSUER: 'https://auth.example.com', OIDC_CLIENT_ID: 'x', OIDC_CLIENT_SECRET: '', PUBLIC_URL: 'https://workflows.example.com' };
    expect(loadConfig({ ...files, ...sso })).toMatchObject({ databaseUrl: DATABASE_URL, secretKey: Buffer.from(SECRET_KEY, 'base64'), setupCode: '0123456789abcdef', oidc: { clientSecret: 'hush-hush' } });
    expect(() => loadConfig({ ...good, SETUP_CODE: '0123456789abcdef', SETUP_CODE_FILE: files.SETUP_CODE_FILE })).toThrow(/SETUP_CODE and SETUP_CODE_FILE are both set/);
    expect(() => loadConfig({ ...good, SETUP_CODE_FILE: join(dir, 'missing') })).toThrow(/SETUP_CODE_FILE cannot be read \(ENOENT\)/);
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
  it('leaves no tag in the text of a page or a Word document, however the markup is broken', () => {
    const tag = /<[a-z/!?]/i;
    const broken = ['<<b>script>alert(1)<</b>/script>', '<scr<script>ipt>x</script>ipt>', '<<<b>b>script>', '<<!-- -->script>', '< <b>script>', '<\n<b>script>', '<b', '<!-- open', '<script>open', '<a title="1>2" href=\'>\'>ok</a>', '</ b>', '<!-->x-->'];
    for (const s of broken) {
      expect(htmlToText(s), s).not.toMatch(tag);
      expect(wordToText(`<w:p><w:t>${s}</w:t></w:p>`), s).not.toMatch(tag);
    }
    expect(htmlToText('<a title="1>2" href=\'>\'>ok</a>')).toBe('ok');
    expect(htmlToText('<p>1 < 2, x <5 and don\'t</p><P CLASS=a>Two</P >three<br/>four')).toBe("1 < 2, x <5 and don't\nTwo\nthree\nfour");
    expect(htmlToText('a<SCRIPT type="x">if (a</b/.test(c)) {}</SCRIPT\n>b<style>p{}</style foo>c<!-- <p>no</p> -->d<scripted>e')).toBe('a b cd e');
  });
  it('reads the text runs of a Word document, not its field codes, deleted text or tab stops', () => {
    expect(wordToText('<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t xml:space="preserve">One </w:t><w:tab/><w:t>two</w:t><w:t/><w:br/><w:t>&lt;b&gt;</w:t></w:r></w:p><w:p><w:r><w:instrText>HYPERLINK "x"</w:instrText><w:delText>gone</w:delText></w:r><w:r><w:t>three</w:t></w:r></w:p>')).toBe('One \ttwo\n<b>\nthree');
  });
  it('reads broken markup in a time that grows with its length only', () => {
    for (const part of ['<', '<!--', '<script>', '<a b="', "<a b='x' ", '<a =   ', '</', '<a', '<b>'])
      for (const read of [htmlToText, wordToText]) {
        const start = performance.now();
        read(part.repeat(Math.ceil(2_000_000 / part.length)));
        expect(performance.now() - start, `${read.name} ${part}`).toBeLessThan(5000);
      }
  });
  it('finds inline scripts and styles in a page, however they are written', () => {
    for (const s of ['<script>', '<script >', '<SCRIPT>', '<script type="module">', '<Script\n>', '<script data-src="x">', '<style>', '<STYLE media="a">', '<p style="x">', "<p STYLE = 'x'>"]) expect(inlineCode(`<div></div>${s}`), s).toHaveLength(1);
    expect(inlineCode('<!doctype html><script src="/a.js"></script><SCRIPT type="module" crossorigin SRC="/b.js"></SCRIPT><link rel="stylesheet" href="/style.css"><div id="root"></div>')).toEqual([]);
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

describe('what got worse in a question, in words', () => {
  const q = (reasons: string[], more: Partial<StudioQuestion> = {}): StudioQuestion => ({ ref: 'q', kind: 'answerable', status: 'regressed', reasons, baseline: { firstRelevantRank: 2, recall: { 5: 1 }, citationIssues: 0 }, candidate: { firstRelevantRank: null, recall: { 5: 1 / 3 }, citationIssues: 2 }, ...more });
  it.each<[StudioQuestion, string, string]>([
    [q(['rr_down', 'recall_down@5']), 'No right source was found any more (place 2 before). 33% of the right sources were among the first 5 (100% before).', 'Oikeaa lähdettä ei enää löytynyt (ennen sija 2). Oikeista lähteistä 33 % oli 5 ensimmäisen joukossa (ennen 100 %).'],
    [q(['recall_down@1'], { baseline: { recall: { 1: 0.5 } }, candidate: { recall: { 1: 0 } } }), 'The first place had 0% of the right sources (50% before).', 'Ensimmäisellä sijalla oli 0 % oikeista lähteistä (ennen 50 %).'],
    // The rest follows from the failure.
    [q(['error_new', 'rr_down', 'recall_down@5']), 'The search system failed to answer.', 'Hakujärjestelmä ei vastannut kysymykseen.'],
    [q(['citations_worse', 'abstention_worse']), 'Problems in citations: 2 (0 before). Declined although there is an answer.', 'Virheitä viittauksissa 2 (ennen 0). Jätti vastaamatta, vaikka vastaus olisi löytynyt.'],
    [q(['abstention_worse'], { kind: 'abstain' }), 'Answered although it should have declined.', 'Vastasi, vaikka olisi pitänyt jättää vastaamatta.'],
    [q(['something_new'], { baseline: null, candidate: null }), 'something_new.', 'something_new.'],
  ])('%o', (question, en, fi) => {
    expect(explain(question, 'en')).toBe(en);
    expect(explain(question, 'fi')).toBe(fi);
  });
});
