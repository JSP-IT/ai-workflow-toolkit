import { asText, type Locale, type Text } from '@awt/shared';
import { StepError } from '../errors.ts';

/**
 * Writes the two files that applications of Business Suite can open: a draft of a quotation and a draft of the minutes of a
 * meeting (docs/business-suite-files.md). What comes in may be the words of a model or of a person, so the values are first
 * tidied in ways that do not change what they mean, and then checked against every limit of the format. A file is made only
 * when nothing is wrong. Otherwise the step shows what is wrong, and a person corrects it.
 */
export const DRAFT_FORMATS = ['quotation-draft', 'meeting-minutes-draft'] as const;
export type DraftFormat = (typeof DRAFT_FORMATS)[number];

type Kind = 'line' | 'text' | 'day' | 'quantity' | 'unit';
interface Field { kind: Kind; max: number; required?: boolean; label: Text }
type Item = Record<string, string>;
interface ListField {
  label: Text;
  /** What one of the list is called. */
  one: Text;
  max: number;
  required?: boolean;
  fields: Record<string, Field>;
  /** How one is written on a line, and read from it. */
  form: Text;
  write(item: Item): string;
  read(line: string, l: Locale): Item;
}
interface Format { fields: Record<string, Field>; lists: Record<string, ListField>; needsOneOf?: string[] }
export type DraftContent = Record<string, string | Item[]>;

const t = (en: string, fi: string): Text => ({ en, fi });
const field = (kind: Kind, label: Text, max: number, required = false): Field => ({ kind, label, max, required });
const MAX_BYTES = 1_000_000;
const MAX_QUANTITY = 1_000_000;

// Reading

/** Marks that turn or hide text. Nobody writes them on purpose, and a reader could be misled by them. */
const INVISIBLE = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const oneLine = (s: string) => s.toWellFormed().replace(INVISIBLE, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
const lines = (s: string) => s.toWellFormed().replace(INVISIBLE, '').replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n').replaceAll('\t', ' ').replace(/(?!\n)\p{Cc}/gu, '').trim();

const isDay = (s: string): boolean => {
  if (!/^(19|20)\d{2}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};
/** 26.2.2027 and 2027-02-26T00:00:00Z become 2027-02-26. Anything else stays as it is, for a person to correct. */
function day(s: string): string {
  const finnish = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/.exec(s);
  const iso = finnish ? `${finnish[3]}-${finnish[2]!.padStart(2, '0')}-${finnish[1]!.padStart(2, '0')}` : s.replace(/^(\d{4}-\d{2}-\d{2})T.*$/, '$1');
  return isDay(iso) ? iso : s;
}

const isQuantity = (s: string): boolean => /^\d{1,7}(\.\d{1,3})?$/.test(s) && Number(s) > 0 && Number(s) <= MAX_QUANTITY;
/** "1 200,50" becomes "1200.5". In English 1,200 may be a thousand or only a little over one, so it stays for a person. */
function quantity(s: string, l: Locale): string {
  const number = /^(\d+)(?:([.,])(\d+))?$/.exec(s.replace(/(?<=\d) (?=\d{3}(?!\d))/g, ''));
  if (!number || (l === 'en' && number[2] === ',' && number[3]!.length === 3 && Number(number[1]) > 0)) return s;
  const decimals = (number[3] ?? '').replace(/0+$/, '');
  const plain = `${number[1]!.replace(/^0+(?=\d)/, '')}${decimals ? `.${decimals}` : ''}`;
  return isQuantity(plain) ? plain : s;
}

const tidied = (kind: Kind, value: unknown, l: Locale): string => {
  const s = kind === 'text' ? lines(asText(value)) : oneLine(asText(value));
  return kind === 'day' ? day(s) : kind === 'quantity' ? quantity(s, l) : s;
};

// A model writes such words in place of what it did not find.
const EMPTY = /^([-–—?.…_]+|null|none|n\/a|unknown|not (set|agreed|specified)|ei (tiedossa|sovittu|määritelty|mainittu))$/i;
function parts(line: string): string[] {
  const p = line.split(';').map((x) => x.trim()).map((x) => (EMPTY.test(x) ? '' : x));
  while (p.length > 3 && p.at(-1) === '') p.pop();
  return p;
}
/** A semicolon separates the parts, so one inside a text becomes a comma. */
const written = (first: string, ...others: string[]) => [first.replaceAll(';', ','), ...others].join('; ').replace(/(; )+$/, '');
const only = (name: string) => ({ write: (x: Item) => x[name]!, read: (line: string): Item => ({ [name]: line }) });

const UNIT_OF_TIME = /^(h|hr|hrs|hour|hours|t|tunti|tuntia)\.?$/i;
/** The file has no prices, so a sum of money is not a quantity. */
const MONEY = /[€$£]|^(eur|euros?|euroa|usd|gbp)$/i;

// The formats

const TITLE = t('Title', 'Otsikko');
const FORMATS: Record<DraftFormat, Format> = {
  'quotation-draft': {
    fields: {
      title: field('line', TITLE, 200, true),
      customer: field('line', t('Customer', 'Asiakas'), 200),
      description: field('text', t('Description', 'Kuvaus'), 4000),
      deadline: field('day', t('Wanted by', 'Toivottu valmistuminen'), 10),
    },
    lists: {
      rows: {
        label: t('Rows', 'Rivit'), one: t('Row', 'Rivi'), form: t('description; quantity; unit', 'kuvaus; määrä; yksikkö'), max: 100, required: true,
        fields: { description: field('line', t('description', 'kuvaus'), 300, true), quantity: field('quantity', t('quantity', 'määrä'), 11, true), unit: field('unit', t('unit', 'yksikkö'), 20, true) },
        write: (x) => written(x.description!, x.quantity!, x.unit!),
        read: (line) => {
          const p = parts(line);
          if (p.length > 2) return { description: p.slice(0, -2).join('; '), quantity: p.at(-2)!, unit: p.at(-1)! };
          const together = /^([\d ]+(?:[.,]\d+)?) ?([^\d\s.,].*)$/.exec(p[1] ?? '');
          return { description: p[0]!, quantity: together ? together[1]!.trim() : (p[1] ?? ''), unit: together?.[2] ?? '' };
        },
      },
    },
  },
  'meeting-minutes-draft': {
    fields: {
      title: field('line', TITLE, 200, true),
      date: field('day', t('Date', 'Päivä'), 10),
      summary: field('text', t('Summary', 'Yhteenveto'), 4000),
    },
    lists: {
      participants: { label: t('Participants', 'Osallistujat'), one: t('Participant', 'Osallistuja'), form: t('name', 'nimi'), max: 100, fields: { name: field('line', t('name', 'nimi'), 120, true) }, ...only('name') },
      topics: {
        label: t('Topics', 'Asiakohdat'), one: t('Topic', 'Asiakohta'), form: t('heading: notes', 'otsikko: muistiinpanot'), max: 50,
        fields: { title: field('line', t('heading', 'otsikko'), 200, true), notes: field('text', t('notes', 'muistiinpanot'), 8000) },
        write: (x) => (x.notes ? `${x.title}: ${oneLine(x.notes)}` : x.title!),
        read: (line) => {
          const [, title = line, notes = ''] = /^(.*?):(?:\s+(.*))?$/.exec(line) ?? [];
          return { title, notes };
        },
      },
      decisions: { label: t('Decisions', 'Päätökset'), one: t('Decision', 'Päätös'), form: t('what was decided', 'mitä päätettiin'), max: 50, fields: { text: field('line', t('text', 'teksti'), 1000, true) }, ...only('text') },
      actions: {
        label: t('Actions', 'Tehtävät'), one: t('Action', 'Tehtävä'), form: t('what to do; who; by which day', 'mitä tehdään; kuka; mihin päivään mennessä'), max: 50,
        fields: { title: field('line', t('what to do', 'mitä tehdään'), 300, true), assignee: field('line', t('who', 'kuka'), 120), dueOn: field('day', t('day', 'päivä'), 10) },
        write: (x) => written(x.title!, x.assignee!, x.dueOn!),
        read: (line) => {
          const p = parts(line);
          if (p.length > 2) return { title: p.slice(0, -2).join('; '), assignee: p.at(-2)!, dueOn: p.at(-1)! };
          const second = p[1] ?? '';
          return isDay(day(second)) ? { title: p[0]!, assignee: '', dueOn: second } : { title: p[0]!, assignee: second, dueOn: '' };
        },
      },
    },
    needsOneOf: ['topics', 'decisions', 'actions'],
  },
};

/** A list can be a text with one on each line, a list of such lines or a list of objects. What is empty is left out. */
function readList(list: ListField, value: unknown, l: Locale): Item[] {
  const given = typeof value === 'string' ? lines(value).split('\n') : Array.isArray(value) ? (value as unknown[]) : value === null || value === undefined ? [] : [value];
  return given
    .map((x) => {
      const from = x && typeof x === 'object' ? (x as Record<string, unknown>) : list.read(oneLine(asText(x)).replace(/^[-*•–] /, ''), l);
      const item = Object.fromEntries(Object.entries(list.fields).map(([name, f]) => [name, tidied(f.kind, Object.hasOwn(from, name) ? from[name] : '', l)]));
      // Only a row of a quotation has a kind, and the one that the workflow gives comes first.
      return from.kind === 'hour' || from.kind === 'unit' ? { ...item, kind: from.kind } : item;
    })
    .filter((item) => Object.keys(list.fields).some((name) => item[name] !== ''));
}

/** The content of a draft, tidied but not yet checked. A name that the format does not have is a mistake in the workflow. */
export function readDraft(format: DraftFormat, data: Record<string, unknown>, l: Locale): DraftContent {
  const { fields, lists } = FORMATS[format];
  const names = [...Object.keys(fields), ...Object.keys(lists)];
  const unknown = Object.keys(data).filter((k) => !names.includes(k));
  if (unknown.length > 0) throw new StepError('draft', `The file has no place for ${unknown.join(', ')}. It can have ${names.join(', ')}`, { details: unknown });
  return {
    ...Object.fromEntries(Object.entries(fields).map(([name, f]) => [name, tidied(f.kind, data[name], l)])),
    ...Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, readList(list, data[name], l)])),
  };
}

// Checking

const RULES: Record<Kind, (f: Field, l: Locale) => string> = {
  line: (f, l) => t(`${f.required ? '1–' : 'at most '}${f.max} characters`, `${f.required ? '1–' : 'enintään '}${f.max} merkkiä`)[l],
  text: (f, l) => t(`at most ${f.max} characters`, `enintään ${f.max} merkkiä`)[l],
  day: (_, l) => t('a day such as 2027-01-20, or empty', 'päivä, esimerkiksi 20.1.2027, tai tyhjä')[l],
  quantity: (_, l) => t('a number over 0 and at most 1000000, such as 40 or 1.5', 'luku, joka on yli 0 ja enintään 1000000, esimerkiksi 40 tai 1,5')[l],
  unit: (f, l) => t(`1–${f.max} characters such as h or pcs, and not money`, `1–${f.max} merkkiä, esimerkiksi h tai kpl, eikä rahaa`)[l],
};
function fits(f: Field, value: string): boolean {
  if (value === '') return !f.required;
  return value.length <= f.max && (f.kind === 'day' ? isDay(value) : f.kind === 'quantity' ? isQuantity(value) : f.kind === 'unit' ? !MONEY.test(value) : true);
}

/** What is wrong, in words for the person who corrects it. Empty when the file can be made. */
export function draftProblems(format: DraftFormat, content: DraftContent, l: Locale): string[] {
  const { fields, lists, needsOneOf } = FORMATS[format];
  const wrong: string[] = [];
  const check = (f: Field, value: string, place: string) => {
    if (fits(f, value)) return;
    const now = value ? ` (${t('now', 'nyt')[l]}: ${value.length > 60 ? `${value.slice(0, 60).toWellFormed()}…, ${value.length} ${t('characters', 'merkkiä')[l]}` : value})` : ` (${t('now empty', 'nyt tyhjä')[l]})`;
    wrong.push(`${place}: ${RULES[f.kind](f, l)}${now}`);
  };
  for (const [name, f] of Object.entries(fields)) check(f, content[name] as string, f.label[l]);
  for (const [name, list] of Object.entries(lists)) {
    const items = content[name] as Item[];
    if (items.length > list.max) wrong.push(`${list.label[l]}: ${t(`at most ${list.max}`, `enintään ${list.max}`)[l]} (${t('now', 'nyt')[l]}: ${items.length})`);
    if (list.required && items.length === 0) wrong.push(`${list.label[l]}: ${t('at least one is needed', 'tarvitaan vähintään yksi')[l]}`);
    for (const [i, item] of items.entries()) for (const [key, f] of Object.entries(list.fields)) check(f, item[key]!, `${list.one[l]} ${i + 1}, ${f.label[l]}`);
  }
  if (needsOneOf?.every((name) => (content[name] as Item[]).length === 0)) wrong.push(`${needsOneOf.map((name) => lists[name]!.label[l]).join(', ')}: ${t('at least one of these is needed', 'tarvitaan vähintään yksi näistä')[l]}`);
  if (wrong.length === 0 && Buffer.byteLength(draftFile(format, content, { id: 'x'.repeat(80), now: new Date(0) })) > MAX_BYTES) wrong.push(t('The whole: at most 1 MB of text', 'Koko sisältö: enintään 1 Mt tekstiä')[l]);
  return wrong;
}

// Correcting

const labelOf = (list: ListField, l: Locale) => `${list.label[l]} (${t('one on each line', 'yksi rivillä')[l]}: ${list.form[l]})`;

/** The content as fields that a person can correct. The names are in the language of the person, because people see them. */
export function draftForm(format: DraftFormat, content: DraftContent, l: Locale): Record<string, string> {
  const { fields, lists } = FORMATS[format];
  return {
    // A line break at the end gives a field several lines also when it is empty.
    ...Object.fromEntries(Object.entries(fields).map(([name, f]) => [f.label[l], `${content[name] as string}${f.kind === 'text' ? '\n' : ''}`])),
    ...Object.fromEntries(Object.entries(lists).map(([name, list]) => [labelOf(list, l), `${(content[name] as Item[]).map((x) => list.write(x)).join('\n')}\n`])),
  };
}

/** The content after the corrections. What the person did not touch stays exactly as it was. */
export function correctedDraft(format: DraftFormat, content: DraftContent, form: Record<string, unknown>, l: Locale): DraftContent {
  const { fields, lists } = FORMATS[format];
  const before = draftForm(format, content, l);
  const changed = (label: string) => Object.hasOwn(form, label) && form[label] !== before[label];
  const next = { ...content };
  for (const [name, f] of Object.entries(fields)) if (changed(f.label[l])) next[name] = tidied(f.kind, form[f.label[l]], l);
  for (const [name, list] of Object.entries(lists)) if (changed(labelOf(list, l))) next[name] = readList(list, form[labelOf(list, l)], l);
  return next;
}

// Writing

const orNull = (s: unknown) => (s === '' ? null : s);

/** The file. Give only content in which nothing is wrong. */
export function draftFile(format: DraftFormat, c: DraftContent, of: { id: string; now: Date }): string {
  const list = (name: string) => c[name] as Item[];
  const body =
    format === 'quotation-draft'
      ? {
          title: c.title, customer: c.customer, description: c.description, deadline: orNull(c.deadline),
          rows: list('rows').map((x) => ({ description: x.description, kind: x.kind ?? (UNIT_OF_TIME.test(x.unit!) ? 'hour' : 'unit'), quantity: x.quantity, unit: x.unit })),
        }
      : {
          title: c.title, date: orNull(c.date), summary: c.summary,
          participants: [...new Set(list('participants').map((x) => x.name))],
          topics: list('topics').map((x) => ({ title: x.title, notes: x.notes })),
          decisions: list('decisions').map((x) => x.text),
          actions: list('actions').map((x) => ({ title: x.title, assignee: x.assignee, dueOn: orNull(x.dueOn) })),
        };
  const head = { format: `business-suite/${format}`, version: 1, source: 'ai-workflow-toolkit', exportedAt: of.now.toISOString().replace(/\.\d{3}Z$/, 'Z'), id: of.id };
  return `${JSON.stringify({ ...head, ...body }, null, 2)}\n`;
}
