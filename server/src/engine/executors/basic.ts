import { asText, casesOf, evaluate, itemFieldsOf, truthy, type Locale } from '@awt/shared';
import { parse } from 'csv-parse/sync';
import { StepError } from '../../errors.ts';
import { correctedDraft, draftFile, draftForm, draftProblems, readDraft, type DraftContent, type DraftFormat } from '../../integrations/business-drafts.ts';
import { readSecurityReport } from '../../integrations/security-report.ts';
import { documentIds, documentText, markdownToHtml, markdownToPdf, safeFileName, storeDocument, toCsv } from '../../services/documents.ts';
import type { ApprovalRequest, Executor, Item, ItemDecision, StepContext, StepResult } from '../types.ts';

const expression = (c: StepContext, source: unknown): unknown => evaluate(asText(source), c.scope, c.now());

// Flow

const start: Executor = async (c) => ({ done: true, output: c.run.input });

const condition: Executor = async (c) => {
  const result = truthy(expression(c, c.node.config.condition));
  c.showInput({ condition: c.node.config.condition });
  return { done: true, output: { result }, outputs: [String(result)] };
};

const choose: Executor = async (c) => {
  const found = casesOf(c.node.config.cases).find((x) => truthy(expression(c, x.condition)));
  return { done: true, output: { branch: found?.name ?? null }, outputs: [found?.id ?? 'default'] };
};

const delay: Executor = async (c) => {
  if (c.state.until) return { done: true, output: { waitedUntil: c.state.until } };
  const seconds = Number(c.node.config.seconds);
  c.showInput({ seconds });
  // A dry run shows the way, so it does not wait.
  return c.run.dry_run ? { done: true, output: { simulated: true } } : { wait: 'time', until: new Date(c.now().getTime() + seconds * 1000) };
};

const subworkflow: Executor = async (c) => {
  const child = c.state.child;
  if (!child) {
    const input = c.value('input') as Record<string, unknown>;
    c.showInput(input);
    return { wait: 'run', workflowId: asText(c.node.config.workflowId), input: input ?? {} };
  }
  if (child.status === 'succeeded') return { done: true, output: { output: child.output ?? {}, runId: child.runId } };
  throw new StepError(child.status === 'cancelled' ? 'child_cancelled' : 'child_failed', `The other workflow ended with the status ${child.status}`, { details: { runId: child.runId, error: child.error } });
};

const output: Executor = async (c) => {
  const values = c.value('values') as Record<string, unknown>;
  return { done: true, output: values, runOutput: values };
};

// People

const approvalOf = (c: StepContext, kind: ApprovalRequest['kind'], data: Record<string, unknown>, editable: boolean): ApprovalRequest => {
  const due = c.node.config.dueHours;
  return {
    kind,
    title: c.text('title'),
    instructions: c.text('instructions'),
    data,
    editable,
    role: (c.node.config.role as ApprovalRequest['role']) ?? 'operator',
    ...(typeof due === 'number' && due > 0 ? { dueHours: due } : {}),
  };
};

function decided(c: StepContext, shown: Record<string, unknown>) {
  const d = c.state.decision ?? { decision: 'approved' as const, comment: '', decidedBy: '' };
  if (d.decision === 'expired' && c.node.config.onTimeout === 'fail') throw new StepError('approval_expired', 'Nobody decided within the time limit');
  const decision: 'approved' | 'rejected' = d.decision === 'approved' ? 'approved' : 'rejected';
  return {
    decision,
    data: d.data ?? shown,
    comment: d.comment,
    decidedBy: d.decidedBy,
    ...(d.decision === 'expired' ? { expired: true } : {}),
    ...(c.run.dry_run ? { simulated: true } : {}),
  };
}

const approval: Executor = async (c) => {
  if (asText(c.node.config.items).trim()) return approveItems(c);
  // What the person saw is what goes on, even if a variable has changed while they were thinking.
  const data = (c.state.own ?? c.value('data') ?? {}) as Record<string, unknown>;
  c.showInput(data);
  if (!c.state.decision && !c.run.dry_run) return { wait: 'approval', approval: approvalOf(c, 'approval', data, c.node.config.editable === true), own: data };
  const result = decided(c, data);
  return { done: true, output: result, outputs: [result.decision] };
};

const MAX_DECISIONS = 200;
const isItem = (v: unknown): v is Item => !!v && typeof v === 'object' && !Array.isArray(v);

function itemsOf(value: unknown): Item[] {
  const list = value === null ? [] : Array.isArray(value) ? value : [value];
  if (!list.every(isItem)) throw new StepError('items_type', 'The items to decide must be a list of objects');
  if (list.length > MAX_DECISIONS) throw new StepError('too_many', `At most ${MAX_DECISIONS} items can be decided in one approval`);
  return list;
}

/** A decision about each item. Codes, severities and sources come from the list of the step: a person can change only the fields that the step allows. */
async function approveItems(c: StepContext): Promise<StepResult> {
  const { data, items } = (c.state.own ?? { data: c.value('data') ?? {}, items: itemsOf(expression(c, c.node.config.items)) }) as { data: Record<string, unknown>; items: Item[] };
  c.showInput({ ...data, items });
  if (!c.state.decision && !c.run.dry_run) {
    const fields = itemFieldsOf(c.node.config.itemFields).map((f) => ({ name: f.name, editable: f.editable === true }));
    return {
      wait: 'approval',
      approval: { ...approvalOf(c, 'approval', data, c.node.config.editable === true), items: { list: items, title: asText(c.node.config.itemTitle) || 'title', fields } },
      own: { data, items },
    };
  }
  const result = decided(c, data);
  // Without decisions of their own the items go with the whole: nobody decided in time, all were rejected at once, or a dry run.
  const decisions = c.state.decision?.items ?? items.map((): ItemDecision => ({ decision: result.decision, comment: '', changes: {} }));
  const list = items.map((item, index) => ({ item, index, ...decisions[index]! }));
  return {
    done: true,
    output: {
      ...result,
      approvedItems: list.filter((x) => x.decision === 'approved').map((x) => ({ ...x.item, ...x.changes })),
      rejectedItems: list.filter((x) => x.decision === 'rejected').map((x) => x.item),
      itemDecisions: list.map((x) => ({ index: x.index, decision: x.decision, comment: x.comment, before: Object.fromEntries(Object.keys(x.changes).map((k) => [k, x.item[k] ?? null])) })),
    },
    outputs: [result.decision],
  };
}

const review: Executor = async (c) => {
  const text = c.state.own ? asText(c.state.own.text) : c.text('text');
  c.showInput({ text });
  if (!c.state.decision && !c.run.dry_run) return { wait: 'approval', approval: approvalOf(c, 'review', { text }, true), own: { text } };
  const { data, ...result } = decided(c, { text });
  return { done: true, output: { text: asText((data as { text?: unknown }).text ?? text), ...result }, outputs: [result.decision] };
};

const notify: Executor = async (c) => {
  const [title, message] = [c.text('title'), c.text('message')];
  c.showInput({ title, message });
  if (c.run.dry_run) return { done: true, output: { simulated: true } };
  await c.db.query(
    `INSERT INTO notifications (org_id, role, kind, title, message, run_id, step_key, created_at) VALUES ($1, $2, 'workflow', $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, step_key) DO NOTHING`,
    [c.run.org_id, asText(c.node.config.role ?? 'viewer'), title.slice(0, 200), message.slice(0, 5000), c.run.id, c.key, c.now()],
  );
  return { done: true, output: { sent: true } };
};

// Documents

const read: Executor = async (c) => {
  const ids = documentIds(expression(c, c.node.config.documents));
  if (ids.length === 0) throw new StepError('document_missing', 'There is no document to read');
  if (ids.length > 100) throw new StepError('too_many', 'At most 100 documents at a time');
  c.showInput({ documents: ids });
  const documents = [];
  for (const id of ids) documents.push(await documentText(c.db, c.run.org_id, id, Number(c.node.config.maxCharacters ?? 100_000)));
  return { done: true, output: { documents, text: documents.length === 1 ? documents[0]!.text : documents.map((d) => `# ${d.name}\n\n${d.text}`).join('\n\n') } };
};

const MIME: Record<string, string> = { pdf: 'application/pdf', md: 'text/markdown', html: 'text/html', txt: 'text/plain', csv: 'text/csv', json: 'application/json', eml: 'message/rfc822' };

async function save(c: StepContext, name: string, extension: string, content: Buffer) {
  const clean = safeFileName(name);
  const full = clean.toLowerCase().endsWith(`.${extension}`) ? clean : `${clean}.${extension}`;
  return storeDocument(c.db, { orgId: c.run.org_id, name: full, mime: MIME[extension]!, content, origin: 'generated', runId: c.run.id, stepKey: c.key, now: c.now() });
}

const createDocument: Executor = async (c) => {
  const [name, content, format] = [c.text('fileName'), c.text('content'), asText(c.node.config.format ?? 'pdf')];
  c.showInput({ fileName: name, format, content });
  const body = format === 'pdf' ? await markdownToPdf(content, name, c.now()) : Buffer.from(format === 'html' ? markdownToHtml(content, name) : content, 'utf8');
  return { done: true, output: { document: await save(c, name, format, body) } };
};

const exportFile: Executor = async (c) => {
  const [name, format, data] = [c.text('fileName'), asText(c.node.config.format ?? 'csv'), expression(c, c.node.config.data)];
  c.showInput({ fileName: name, format, data });
  const text = format === 'csv' ? toCsv(data) : format === 'json' ? `${JSON.stringify(data, null, 2)}\n` : asText(data);
  return { done: true, output: { document: await save(c, name, format, Buffer.from(text, 'utf8')) } };
};

/**
 * A file that another application opens. Values that the format does not allow are never written: a person corrects them, as
 * many times as is needed. Until then there is no file, and a dry run makes none.
 */
const saveDraft: Executor = async (c) => {
  const format = asText(c.node.config.format) as DraftFormat;
  const l = (c.node.config.language as Locale | undefined) ?? 'en';
  const decision = c.state.decision;
  let content = (c.state.own?.content as DraftContent | undefined) ?? readDraft(format, (c.value('data') ?? {}) as Record<string, unknown>, l);
  if (decision && decision.decision !== 'approved') return { done: true, output: { document: null, decision: 'rejected', comment: decision.comment }, outputs: ['rejected'] };
  if (decision?.data) content = correctedDraft(format, content, decision.data, l);
  c.showInput({ format, ...content });
  const errors = draftProblems(format, content, l);
  if (c.run.dry_run) return { done: true, output: { simulated: true, document: null, errors }, outputs: ['saved'] };
  if (errors.length > 0) {
    const [title, instructions] = l === 'fi' ? ['Luonnosta pitää korjata ennen tallennusta', 'Tiedostoa ei ole vielä tehty. Korjaa nämä:'] : ['The draft needs correcting before it is saved', 'The file has not been made yet. Correct these:'];
    const role = (c.node.config.role as ApprovalRequest['role']) ?? 'operator';
    return { wait: 'approval', approval: { kind: 'approval', title, instructions: `${instructions}\n\n${errors.map((e) => `- ${e}`).join('\n')}`, data: draftForm(format, content, l), editable: true, role }, own: { content } };
  }
  // The run is the draft. Only when one workflow makes two files of the same kind, they need ids that tell them apart.
  const alone = c.definition.nodes.filter((n) => n.type === c.node.type && n.config.format === format).length === 1;
  const text = draftFile(format, content, { id: alone ? c.run.id : `${c.run.id}:${c.node.id}`, now: c.now() });
  return { done: true, output: { document: await save(c, c.text('fileName'), 'json', Buffer.from(text, 'utf8')) }, outputs: ['saved'] };
};

const header = (s: string) => {
  const line = s.replace(/[\r\n]+/g, ' ').trim();
  return /^[\x20-\x7e]*$/.test(line) ? line : `=?UTF-8?B?${Buffer.from(line, 'utf8').toString('base64')}?=`;
};

const email: Executor = async (c) => {
  const [to, subject, body] = [c.text('to'), c.text('subject'), c.text('body')];
  c.showInput({ to, subject, body });
  const lines = Buffer.from(body.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const eml = [
    ...(to ? [`To: ${to.replace(/[\r\n]+/g, ' ').trim()}`] : []),
    `Subject: ${header(subject)}`,
    `Date: ${c.now().toUTCString()}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    lines,
    '',
  ].join('\r\n');
  return { done: true, output: { to, subject, body, document: await save(c, subject || 'email', 'eml', Buffer.from(eml, 'utf8')) } };
};

// Data

const transform: Executor = async (c) => ({ done: true, output: c.value('values') });

const variables: Executor = async (c) => {
  const values = c.value('values') as Record<string, unknown>;
  return { done: true, output: values, variables: values };
};

const csv: Executor = async (c) => {
  const text = asText(expression(c, c.node.config.text));
  if (text.length > 20_000_000) throw new StepError('too_large', 'The CSV text is too large');
  const chosen = asText(c.node.config.delimiter ?? 'auto');
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (d: string) => first.split(d).length;
  const delimiter = chosen === 'tab' ? '\t' : chosen === 'auto' ? [';', ',', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a)) : chosen;
  let rows: Record<string, string>[];
  try {
    rows = parse(text, { bom: true, columns: (names: string[]) => names.map((n) => n.trim()), delimiter, skip_empty_lines: true, trim: true, relax_column_count: true, to: 100_000 });
  } catch (err) {
    throw new StepError('csv', `The CSV text is not valid: ${err instanceof Error ? err.message.slice(0, 200) : ''}`);
  }
  // Names such as __proto__ in a header line must stay plain data.
  rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k && !['__proto__', 'constructor', 'prototype'].includes(k))));
  const filter = asText(c.node.config.filter).trim();
  if (filter) rows = rows.filter((it, index) => truthy(evaluate(filter, { ...c.scope, it, index }, c.now())));
  const wanted = (c.node.config.columns as string[] | undefined)?.map((s) => s.trim()).filter(Boolean) ?? [];
  if (wanted.length > 0) rows = rows.map((r) => Object.fromEntries(wanted.map((k) => [k, r[k] ?? null]))) as Record<string, string>[];
  return { done: true, output: { rows, count: rows.length, columns: wanted.length > 0 ? wanted : Object.keys(rows[0] ?? {}) } };
};

const check: Executor = async (c) => {
  const errors = casesOf(c.node.config.rules).filter((r) => !truthy(expression(c, r.condition))).map((r) => r.name);
  return { done: true, output: { valid: errors.length === 0, errors }, outputs: [errors.length === 0 ? 'valid' : 'invalid'] };
};

const securityReport: Executor = async (c) => {
  const value = expression(c, c.node.config.report);
  const result = readSecurityReport(value);
  c.showInput({ format: result.format, risks: result.all });
  const { all: _all, ...rest } = result;
  return { done: true, output: rest };
};

export const basicExecutors: Record<string, Executor> = {
  start,
  'flow.condition': condition,
  'flow.switch': choose,
  'flow.delay': delay,
  'flow.subworkflow': subworkflow,
  'flow.output': output,
  'human.approval': approval,
  'ai.review': review,
  notify,
  'doc.read': read,
  'doc.generate': createDocument,
  'file.export': exportFile,
  'draft.save': saveDraft,
  'email.prepare': email,
  'data.transform': transform,
  'data.variables': variables,
  'data.csv': csv,
  'data.validate': check,
  'data.security_report': securityReport,
};

