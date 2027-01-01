import type { Definition } from '@awt/shared';
import { describe, expect, it } from 'vitest';
import { one } from '../src/db/database.ts';
import { correctedDraft, draftFile, draftForm, draftProblems, readDraft, type DraftFormat } from '../src/integrations/business-drafts.ts';
import { TEMPLATES } from '../src/samples/templates.ts';
import { flow, node, outside, publish, rawNames, runNow, show, start, statuses, step, world, type Org, type World } from './helpers.ts';

/**
 * Every rule of the two formats in docs/business-suite-files.md, written again and apart from the code that makes the files.
 * Gives the places that break a rule, so a receiver would refuse a file that gives any.
 */
function brokenRules(content: string): string[] {
  const broken: string[] = [];
  const rule = (ok: boolean, place: string) => void (ok || broken.push(place));
  const keys = (x: object, names: string, place: string) => rule(Object.keys(x).join() === names, `${place} keys: ${Object.keys(x).join()}`);
  const line = (v: unknown, min: number, max: number, place: string) => rule(typeof v === 'string' && v.length >= min && v.length <= max && !/[\p{Cc}\u2028\u2029]/u.test(v) && v === v.trim() && v.isWellFormed(), place);
  const text = (v: unknown, max: number, place: string) => rule(typeof v === 'string' && v.length <= max && !/[^\P{Cc}\n]/u.test(v) && v.isWellFormed(), place);
  const day = (v: unknown, place: string) => rule(v === null || (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v), place);
  const list = (v: unknown, min: number, max: number, place: string): Record<string, unknown>[] => (rule(Array.isArray(v) && v.length >= min && v.length <= max, place), v as Record<string, unknown>[]);

  rule(Buffer.byteLength(content) <= 1_000_000, 'size');
  const f = JSON.parse(content) as Record<string, unknown>;
  rule(f.version === 1 && f.source === 'ai-workflow-toolkit', 'head');
  rule(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(String(f.exportedAt)), 'exportedAt');
  rule(/^[A-Za-z0-9_.:-]{1,80}$/.test(String(f.id)), 'id');
  line(f.title, 1, 200, 'title');
  if (f.format === 'business-suite/quotation-draft') {
    keys(f, 'format,version,source,exportedAt,id,title,customer,description,deadline,rows', 'file');
    line(f.customer, 0, 200, 'customer');
    text(f.description, 4000, 'description');
    day(f.deadline, 'deadline');
    for (const [i, r] of list(f.rows, 1, 100, 'rows').entries()) {
      // Above all no price and no cost.
      keys(r, 'description,kind,quantity,unit', `rows ${i}`);
      line(r.description, 1, 300, `rows ${i} description`);
      rule(r.kind === 'hour' || r.kind === 'unit', `rows ${i} kind`);
      rule(typeof r.quantity === 'string' && /^\d+(\.\d{1,3})?$/.test(r.quantity) && Number(r.quantity) > 0 && Number(r.quantity) <= 1_000_000, `rows ${i} quantity`);
      line(r.unit, 1, 20, `rows ${i} unit`);
    }
  } else if (f.format === 'business-suite/meeting-minutes-draft') {
    keys(f, 'format,version,source,exportedAt,id,title,date,summary,participants,topics,decisions,actions', 'file');
    day(f.date, 'date');
    text(f.summary, 4000, 'summary');
    for (const [i, p] of list(f.participants, 0, 100, 'participants').entries()) line(p, 1, 120, `participants ${i}`);
    for (const [i, x] of list(f.topics, 0, 50, 'topics').entries()) {
      keys(x, 'title,notes', `topics ${i}`);
      line(x.title, 1, 200, `topics ${i} title`);
      text(x.notes, 8000, `topics ${i} notes`);
    }
    for (const [i, d] of list(f.decisions, 0, 50, 'decisions').entries()) line(d, 1, 1000, `decisions ${i}`);
    for (const [i, a] of list(f.actions, 0, 50, 'actions').entries()) {
      keys(a, 'title,assignee,dueOn', `actions ${i}`);
      line(a.title, 1, 300, `actions ${i} title`);
      line(a.assignee, 0, 120, `actions ${i} assignee`);
      day(a.dueOn, `actions ${i} dueOn`);
    }
    rule([f.topics, f.decisions, f.actions].some((x) => (x as unknown[]).length > 0), 'nothing in it');
  } else broken.push('format');
  return broken;
}

const OF = { id: '01a2d2ae-24a3-7e3a-a608-aedf9b08b2d3', now: new Date('2027-01-15T09:30:00.123Z') };
/** The file, or what is wrong. Whenever nothing is wrong, the file must keep every rule. */
function make(format: DraftFormat, data: Record<string, unknown>, l: 'en' | 'fi' = 'en') {
  const content = readDraft(format, data, l);
  const wrong = draftProblems(format, content, l);
  if (wrong.length > 0) return { wrong, file: null };
  const text = draftFile(format, content, OF);
  expect(brokenRules(text), text.slice(0, 2000)).toEqual([]);
  return { wrong, file: JSON.parse(text) as never };
}

describe('the content of a draft', () => {
  it('becomes the file of the format', () => {
    expect(make('quotation-draft', { title: 'Website', customer: 'Green Valley Bakery', description: 'A website.\r\n\r\nWith orders.', deadline: '26.2.2027', rows: 'Design; 40; h\n- Logo; 1; pcs\n\nHosting; 1 200,50; GB' }).file).toEqual({
      format: 'business-suite/quotation-draft', version: 1, source: 'ai-workflow-toolkit', exportedAt: '2027-01-15T09:30:00Z', id: OF.id,
      title: 'Website', customer: 'Green Valley Bakery', description: 'A website.\n\nWith orders.', deadline: '2027-02-26',
      rows: [{ description: 'Design', kind: 'hour', quantity: '40', unit: 'h' }, { description: 'Logo', kind: 'unit', quantity: '1', unit: 'pcs' }, { description: 'Hosting', kind: 'unit', quantity: '1200.5', unit: 'GB' }],
    });
    expect(make('meeting-minutes-draft', { title: 'Production', date: null, participants: ['Aino Example', 'Mikko Example', 'Aino Example'], topics: 'New line: 1,200 parcels: a record\nOther matters', decisions: ['Wait'], actions: 'Ask; Mikko Example; 2027-01-20\nOrder; 21.1.2027\nClean; Aino Example\nRest; null; –' }).file).toEqual({
      format: 'business-suite/meeting-minutes-draft', version: 1, source: 'ai-workflow-toolkit', exportedAt: '2027-01-15T09:30:00Z', id: OF.id,
      title: 'Production', date: null, summary: '', participants: ['Aino Example', 'Mikko Example'],
      topics: [{ title: 'New line', notes: '1,200 parcels: a record' }, { title: 'Other matters', notes: '' }], decisions: ['Wait'],
      actions: [{ title: 'Ask', assignee: 'Mikko Example', dueOn: '2027-01-20' }, { title: 'Order', assignee: '', dueOn: '2027-01-21' }, { title: 'Clean', assignee: 'Aino Example', dueOn: null }, { title: 'Rest', assignee: '', dueOn: null }],
    });
  });

  it.each([['.'], ['...'], ['…'], ['-'], ['–'], ['null'], ['None'], ['not set'], ['ei sovittu']])('takes %s as a part that is not known', (given) => {
    expect(make('meeting-minutes-draft', { title: 'A', actions: `Ask; ${given}; ${given}` }).file).toMatchObject({ actions: [{ title: 'Ask', assignee: '', dueOn: null }] });
  });

  it('can come as objects, which keep their line breaks and the kind of a row, and lose other fields such as a price', () => {
    expect(make('quotation-draft', { title: 'A', rows: [{ description: 'Visit', kind: 'hour', quantity: 2.5, unit: 'visit', unitPrice: 75, cost: 40 }] }).file).toMatchObject({ rows: [{ description: 'Visit', kind: 'hour', quantity: '2.5', unit: 'visit' }] });
    expect(make('meeting-minutes-draft', { title: 'A', topics: [{ title: 'B', notes: 'one\ntwo' }] }).file).toMatchObject({ topics: [{ title: 'B', notes: 'one\ntwo' }] });
  });

  it.each([
    ['40', '40'], ['1.5', '1.5'], ['2,5', '2.5'], ['007.50', '7.5'], ['0,125', '0.125'], ['1 200', '1200'], ['1000000', '1000000'],
    ['1,125', { en: null, fi: '1.125' }], ['0', null], ['0.0004', null], ['1.2345', null], ['1000001', null], ['1000000.5', null], ['-4', null], ['1e3', null], ['forty', null], ['', null], ['12 34', null], ['٤', null], ['NaN', null],
  ] as const)('the quantity %s is %j', (given, expected) => {
    for (const l of ['en', 'fi'] as const) {
      const wanted = expected && typeof expected === 'object' ? expected[l] : expected;
      const { file, wrong } = make('quotation-draft', { title: 'A', rows: [{ description: 'B', quantity: given, unit: 'pcs' }] }, l);
      if (wanted === null) expect(wrong, l).toHaveLength(1);
      else expect(file, l).toMatchObject({ rows: [{ quantity: wanted }] });
    }
  });

  it.each([['2027-02-29'], ['31.4.2027'], ['next Friday'], ['2027-1-5'], ['0001-01-01']])('%s is not a day', (given) => {
    expect(make('quotation-draft', { title: 'A', deadline: given, rows: 'B; 1; h' }).wrong).toEqual([`Wanted by: a day such as 2027-01-20, or empty (now: ${given})`]);
  });

  it('tells plainly what is wrong, in both languages', () => {
    const data = { title: ' ', rows: 'Design; about 40; h\nLogo; 200; €\nHosting' };
    expect(make('quotation-draft', data).wrong).toEqual([
      'Title: 1–200 characters (now empty)',
      'Row 1, quantity: a number over 0 and at most 1000000, such as 40 or 1.5 (now: about 40)',
      'Row 2, unit: 1–20 characters such as h or pcs, and not money (now: €)',
      'Row 3, quantity: a number over 0 and at most 1000000, such as 40 or 1.5 (now empty)',
      'Row 3, unit: 1–20 characters such as h or pcs, and not money (now empty)',
    ]);
    expect(make('quotation-draft', data, 'fi').wrong.slice(0, 2)).toEqual(['Otsikko: 1–200 merkkiä (nyt tyhjä)', 'Rivi 1, määrä: luku, joka on yli 0 ja enintään 1000000, esimerkiksi 40 tai 1,5 (nyt: about 40)']);
    expect(make('quotation-draft', { title: 'A' }).wrong).toEqual(['Rows: at least one is needed']);
    expect(make('meeting-minutes-draft', { title: 'A', summary: 'B', participants: 'C' }, 'fi').wrong).toEqual(['Asiakohdat, Päätökset, Tehtävät: tarvitaan vähintään yksi näistä']);
    expect(() => readDraft('quotation-draft', { title: 'A', price: 5 }, 'en')).toThrow('The file has no place for price');
  });

  it('keeps every limit to the last character', () => {
    const many = (n: number, x: unknown) => Array.from({ length: n }, () => x);
    const row = (o: object = {}) => ({ description: 'B', quantity: '1', unit: 'h', ...o });
    const quotation = (o: object) => make('quotation-draft', { title: 'A', rows: [row()], ...o }).wrong.length;
    const minutes = (o: object) => make('meeting-minutes-draft', { title: 'A', decisions: ['B'], ...o }).wrong.length;
    for (const [check, name, max, form] of [
      [quotation, 'title', 200, (s: string) => s], [quotation, 'customer', 200, (s: string) => s], [quotation, 'description', 4000, (s: string) => s],
      [quotation, 'rows', 300, (description: string) => [row({ description })]], [quotation, 'rows', 20, (unit: string) => [row({ unit })]],
      [minutes, 'title', 200, (s: string) => s], [minutes, 'summary', 4000, (s: string) => s], [minutes, 'participants', 120, (s: string) => [s]], [minutes, 'decisions', 1000, (s: string) => [s]],
      [minutes, 'topics', 200, (title: string) => [{ title }]], [minutes, 'topics', 8000, (notes: string) => [{ title: 'T', notes }]],
      [minutes, 'actions', 300, (title: string) => [{ title }]], [minutes, 'actions', 120, (assignee: string) => [{ title: 'T', assignee }]],
    ] as const) expect([check({ [name]: form('x'.repeat(max)) }), check({ [name]: form('x'.repeat(max + 1)) })], `${name} ${max}`).toEqual([0, 1]);
    expect([quotation({ rows: many(100, row()) }), quotation({ rows: many(101, row()) })]).toEqual([0, 1]);
    for (const [name, max] of [['participants', 100], ['topics', 50], ['decisions', 50], ['actions', 50]] as const) expect([minutes({ [name]: many(max, 'x') }), minutes({ [name]: many(max + 1, 'x') })], name).toEqual([0, 1]);
    // Each text fits, but all of them together are over a megabyte.
    expect(make('meeting-minutes-draft', { title: 'A', topics: many(50, { title: 'T', notes: '語'.repeat(8000) }) }).wrong).toEqual(['The whole: at most 1 MB of text']);
  });

  it('never makes a file that breaks a rule, whatever comes in', () => {
    const odd = [
      null, undefined, '', '  ', 0, -1, 40, 1e21, true, [], {}, [[]], [null], ['a', 5, null, { title: 'b' }], { title: ['x'] }, 'a\u0000b\u0007c', 'line\nbreak\ttab\u2028more\u0085end', '\ud800broken', '\u202eevil\ufeff', ';;;', '; ; ', 'a;b;c;d;e', ':', ': x', 'x:',
      '- ', '- x; 1; h', 'x'.repeat(9000), '2027-02-30', '2027-02-26T10:00:00Z', '26.2.2027', '1,5', '<b>x</b>', '{{ input.x }}', '__proto__', '👩‍🔧 huolto; 2; kpl', 'Työ; 1 h', JSON.stringify({ price: 5 }), { description: 'x', quantity: {}, unit: [] }, { description: 'x', quantity: '3', unit: 'h' },
    ];
    let files = 0;
    let n = 1;
    const pick = () => odd[(n = (n * 48271) % 2147483647) % odd.length];
    for (let i = 0; i < 6000; i++) {
      const l = i % 2 ? 'en' : 'fi';
      const good = i % 3 === 0;
      const quotation = i % 4 < 2;
      const data = quotation
        ? { title: good ? 'A' : pick(), customer: pick(), description: pick(), deadline: good ? null : pick(), rows: good ? ['x; 1; h', pick()] : pick() }
        : { title: good ? 'A' : pick(), date: good ? null : pick(), summary: pick(), participants: pick(), topics: pick(), decisions: good ? 'x' : pick(), actions: good ? [] : pick() };
      // make() checks every rule.
      const { file, wrong } = make(quotation ? 'quotation-draft' : 'meeting-minutes-draft', data, l);
      if (file) files++;
      else expect(wrong.join()).not.toMatch(/undefined|\[object/);
    }
    expect(files).toBeGreaterThan(300);
  });

  it('can be corrected as text, and what was not touched stays as it was', () => {
    const format = 'meeting-minutes-draft';
    const content = readDraft(format, { title: 'A', date: 'soon', topics: [{ title: 'B', notes: 'one\ntwo' }], actions: [{ title: 'C; or D', assignee: '', dueOn: '' }] }, 'en');
    const form = draftForm(format, content, 'en');
    expect(form).toEqual({
      Title: 'A', Date: 'soon', Summary: '\n', 'Participants (one on each line: name)': '\n', 'Topics (one on each line: heading: notes)': 'B: one two\n', 'Decisions (one on each line: what was decided)': '\n',
      'Actions (one on each line: what to do; who; by which day)': 'C, or D\n',
    });
    const next = correctedDraft(format, content, { ...form, Date: '14.1.2027' }, 'en');
    expect(next).toEqual({ ...content, date: '2027-01-14' });
    // What the form shows can be read again.
    const actions = form['Actions (one on each line: what to do; who; by which day)']!;
    expect(correctedDraft(format, content, { 'Actions (one on each line: what to do; who; by which day)': `${actions}E; F; 1.2.2027` }, 'en').actions).toEqual([{ title: 'C, or D', assignee: '', dueOn: '' }, { title: 'E', assignee: 'F', dueOn: '2027-02-01' }]);
  });
});

const w: World = await world();
const o: Org = await w.organization('Drafts');
const waiting = async (runId: string) => {
  const row = (await o.operator('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === runId);
  return row && (await o.operator('GET', `/approvals/${row.id}`)).body;
};
const decide = async (id: string, body: object) => {
  expect((await o.operator('POST', `/approvals/${id}/decide`, body)).status).toBe(200);
  await w.drain();
};
const contentOf = async (run: { id: string; documents: { id: string }[] }) => {
  expect(run.documents).toHaveLength(1);
  return (await one<{ content: Buffer }>(w.db, 'SELECT content FROM documents WHERE id = $1', [run.documents[0]!.id]))!.content.toString('utf8');
};

describe.each(['en', 'fi'] as const)('the templates of the drafts in %s', (language) => {
  const fi = language === 'fi';
  const template = (key: string) => TEMPLATES.map((t) => t(language)).find((t) => t.key === key)!;
  /** A workflow from the template. With an answer, a small model of Ollama gives it in place of the mock. */
  const use = async (key: string, answer?: string) => {
    const made = (await o.editor('POST', `/templates/${key}/use`, { language })).body;
    if (answer !== undefined) {
      const ollama = await outside((r) => (r.path === '/api/chat' ? { model: 'gemma3:4b', message: { content: answer } } : {}));
      const { id } = (await o.admin('POST', '/connections', { name: `Ollama ${key} ${language} ${answer.slice(0, 20)}`, kind: 'ollama', config: { baseUrl: ollama.url, defaultModel: 'gemma3:4b' } })).body;
      const definition = structuredClone(made.draft) as Definition;
      definition.nodes.find((n) => n.type === 'ai.extract')!.config.connectionId = id;
      expect((await o.editor('PUT', `/workflows/${made.id}/draft`, { definition, revision: made.revision })).status).toBe(200);
    }
    expect((await o.editor('POST', `/workflows/${made.id}/publish`, {})).status).toBe(200);
    return made.id as string;
  };

  it.each([
    ['quotation-draft', fi
      ? { title: 'Verkkosivut ja verkkotilaukset', customer: 'Vihreän laakson leipomo', description: 'Leipomolle uudet verkkosivut, joilla voi tehdä tilauksia.', deadline: '2027-02-26', rows: [{ description: 'Verkkosivujen suunnittelu ja toteutus', kind: 'hour', quantity: '40', unit: 'h' }, { description: 'Henkilökunnan koulutus', kind: 'hour', quantity: '2.5', unit: 'h' }, { description: 'Logo etusivulle', kind: 'unit', quantity: '1', unit: 'kpl' }] }
      : { title: 'Website with online orders', customer: 'Green Valley Bakery', description: 'A new website with online orders for the bakery.', deadline: '2027-02-26', rows: [{ description: 'Design and building of the website', kind: 'hour', quantity: '40', unit: 'h' }, { description: 'Training of the staff', kind: 'hour', quantity: '3', unit: 'h' }, { description: 'Logo on the front page', kind: 'unit', quantity: '1', unit: 'pcs' }] }],
    ['minutes-draft', fi
      ? { title: 'Tuotantopalaveri', date: '2027-01-14', summary: 'Uusi pakkauslinja otettiin käyttöön.', participants: ['Aino Esimerkki', 'Mikko Esimerkki'], decisions: ['Iltavuorosta päätetään ensi viikolla.'], actions: [{ title: 'Kysy tilausmäärät', assignee: 'Mikko Esimerkki', dueOn: '2027-01-20' }, { title: 'Vaihda löysä anturi', assignee: 'Aino Esimerkki', dueOn: null }] }
      : { title: 'Production meeting', date: '2027-01-14', summary: 'The new packing line was taken into use.', participants: ['Aino Example', 'Mikko Example'], decisions: ['The evening shift is decided next week.'], actions: [{ title: 'Ask for the order numbers', assignee: 'Mikko Example', dueOn: '2027-01-20' }, { title: 'Change the loose sensor', assignee: 'Aino Example', dueOn: null }] }],
  ])('%s gives a file by every rule from the sample data, only after a person has approved it', async (key, expected) => {
    const run = await runNow(w, o, await use(key), template(key).sampleInput);
    expect(run.status, JSON.stringify(run.error)).toBe('waiting');
    expect(run.documents).toEqual([]);
    await decide((await waiting(run.id)).id, { decision: 'approved' });
    const done = await show(o, run.id);
    expect(done.status, JSON.stringify(done.error)).toBe('succeeded');
    expect(rawNames(done)).toEqual([]);
    const text = await contentOf(done);
    expect(brokenRules(text)).toEqual([]);
    expect(JSON.parse(text)).toMatchObject({ ...expected, id: run.id, exportedAt: `${w.clock.now.toISOString().slice(0, 19)}Z` });
  });

  it.each(['quotation-draft', 'minutes-draft'])('%s gives empty fields to fill in when a model answers nonsense, and asks until the file is right', async (key) => {
    const run = await runNow(w, o, await use(key, 'Sure! Here is what you asked for.'), template(key).sampleInput);
    w.clock.forward(60);
    await w.drain();
    expect(statuses(await show(o, run.id))).toMatchObject(key === 'minutes-draft' ? { read: 'failed', review: 'waiting' } : { needs: 'failed', review: 'waiting' });
    const first = await waiting(run.id);
    expect(first.title).toBe(key === 'minutes-draft' ? (fi ? 'Muistio: täytä kentät' : 'Minutes: fill in the fields') : fi ? 'Tarjousluonnos: täytä kentät' : 'Quotation draft: fill in the fields');
    // Approved without filling in anything.
    await decide(first.id, { decision: 'approved' });
    const second = await waiting(run.id);
    expect(second).toMatchObject({ editable: true, title: fi ? 'Luonnosta pitää korjata ennen tallennusta' : 'The draft needs correcting before it is saved' });
    expect(second.instructions).toContain(fi ? '- Otsikko: 1–200 merkkiä (nyt tyhjä)' : '- Title: 1–200 characters (now empty)');
    const label = Object.keys(second.data).find((k) => k.startsWith(key === 'minutes-draft' ? (fi ? 'Päätökset' : 'Decisions') : fi ? 'Rivit' : 'Rows'))!;
    await decide(second.id, { decision: 'approved', data: { [fi ? 'Otsikko' : 'Title']: 'A', [label]: key === 'minutes-draft' ? 'x'.repeat(1001) : 'Work; many; h' } });
    const third = await waiting(run.id);
    expect(third.data).toMatchObject({ [fi ? 'Otsikko' : 'Title']: 'A' });
    expect((await show(o, run.id)).documents).toEqual([]);
    await decide(third.id, { decision: 'approved', data: { [label]: key === 'minutes-draft' ? 'x' : 'Work; 3; h' } });
    const done = await show(o, run.id);
    expect(done.status).toBe('succeeded');
    const text = await contentOf(done);
    expect(brokenRules(text)).toEqual([]);
    expect(JSON.parse(text)).toMatchObject(key === 'minutes-draft' ? { title: 'A', decisions: ['x'] } : { title: 'A', rows: [{ description: 'Work', quantity: '3' }] });
  });

  it('shows the odd answers of a model for a person to correct, and ends quietly when the person rejects', async () => {
    const answer = JSON.stringify({ title: 'Website\u0007', customer: null, description: 'x', rows: ['Design; 40; h; 3000 €', 'Logo, one piece', '- Photos; 12 pcs'], deadline: 'end of February' });
    const id = await use('quotation-draft', answer);
    const input = template('quotation-draft').sampleInput;
    const run = await runNow(w, o, id, input);
    const first = await waiting(run.id);
    expect(first.data).toMatchObject({ customer: null, deadline: 'end of February', rows: 'Design; 40; h; 3000 €\nLogo, one piece\n- Photos; 12 pcs\n' });
    await decide(first.id, { decision: 'approved', data: { rows: 'Design; 40; h; 3000 €\n- Photos; 12 pcs' } });
    const second = await waiting(run.id);
    // A price is not taken for a quantity or a unit.
    expect(second.instructions.split('\n').slice(2)).toEqual(fi
      ? ['- Toivottu valmistuminen: päivä, esimerkiksi 20.1.2027, tai tyhjä (nyt: end of February)', '- Rivi 1, määrä: luku, joka on yli 0 ja enintään 1000000, esimerkiksi 40 tai 1,5 (nyt: h)', '- Rivi 1, yksikkö: 1–20 merkkiä, esimerkiksi h tai kpl, eikä rahaa (nyt: 3000 €)']
      : ['- Wanted by: a day such as 2027-01-20, or empty (now: end of February)', '- Row 1, quantity: a number over 0 and at most 1000000, such as 40 or 1.5 (now: h)', '- Row 1, unit: 1–20 characters such as h or pcs, and not money (now: 3000 €)']);
    await decide(second.id, { decision: 'rejected', comment: 'Not for us' });
    const done = await show(o, run.id);
    expect(done.status).toBe('succeeded');
    expect(statuses(done)).toMatchObject({ declined: 'succeeded', result: 'skipped' });
    expect(step(done, 'declined').input.message).toBe('Not for us');
    expect(done.documents).toEqual([]);

    const refused = await runNow(w, o, id, input);
    await decide((await waiting(refused.id)).id, { decision: 'rejected', comment: 'No' });
    expect(statuses(await show(o, refused.id))).toMatchObject({ save: 'skipped', declined: 'succeeded' });
  });
});

describe('the step that saves a draft', () => {
  it('asks only those who may correct, and gives two drafts of one run their own ids', async () => {
    const draft = (id: string, config: object) => node(id, 'draft.save', { fileName: id, role: 'admin', data: { title: '{{ input.title }}', rows: 'Work; 1; h' }, ...config });
    const id = await publish(o, 'Two drafts', flow([start('title'), draft('a', {}), draft('b', {}), draft('c', { format: 'meeting-minutes-draft', data: { title: 'C', decisions: 'D' } })], 'start>a, a:saved>b, b:saved>c'));
    const run = await runNow(w, o, id, { title: '' });
    const asked = (await o.admin('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === run.id);
    expect((await o.operator('POST', `/approvals/${asked.id}/decide`, { decision: 'approved', data: { Title: 'A' } })).status).toBe(403);
    expect((await o.admin('POST', `/approvals/${asked.id}/decide`, { decision: 'approved', data: { Title: 'A' } })).status).toBe(200);
    await w.drain();
    const next = (await o.admin('GET', '/approvals')).body.items.find((a: { runId: string }) => a.runId === run.id);
    await o.admin('POST', `/approvals/${next.id}/decide`, { decision: 'approved', data: { Title: 'B' } });
    await w.drain();
    const done = await show(o, run.id);
    expect(done.status, JSON.stringify(done.error)).toBe('succeeded');
    const texts = [];
    for (const d of done.documents) texts.push((await one<{ content: Buffer }>(w.db, 'SELECT content FROM documents WHERE id = $1', [d.id]))!.content.toString('utf8'));
    expect(texts.flatMap(brokenRules)).toEqual([]);
    expect(texts.map((x) => (JSON.parse(x) as { id: string }).id).sort()).toEqual([run.id, `${run.id}:a`, `${run.id}:b`]);
  });

  it('fails when the workflow gives a value that the file has no place for', async () => {
    const run = await runNow(w, o, await publish(o, 'Priced', flow([start(), node('a', 'draft.save', { fileName: 'a', data: { title: 'A', price: '5', rows: 'Work; 1; h' } })], 'start>a')));
    expect(run).toMatchObject({ status: 'failed', error: { code: 'draft', message: expect.stringContaining('no place for price') }, documents: [] });
  });
});
