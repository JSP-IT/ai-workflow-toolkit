import { choiceOf, labelAt, nameOf } from '@awt/shared';
import { ArrowLeft, ClipboardCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, qs } from '../api/client.ts';
import type { Approval, ApprovalItem, List } from '../api/types.ts';
import { useToolName } from '../components/ToolCall.tsx';
import { Status } from '../components/status.tsx';
import { Empty, ErrorNotice, Field, Flash, Loading, PageHeader, SearchBox, Tabs, useAction, useFlash, useLoader, useSearch, ValueView } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

/** The value of an edited field, in the type that it had. Text that is not a number stays text, so nothing is lost. */
export function parseLike(before: unknown, text: string): unknown {
  if (typeof before === 'number') {
    const n = Number(text.trim().replace(/\s/g, '').replace(',', '.'));
    return text.trim() !== '' && Number.isFinite(n) ? n : text;
  }
  if (typeof before === 'boolean') return text === 'true';
  if (before && typeof before === 'object') return JSON.parse(text) as unknown;
  return text === '' && before === null ? null : text;
}
const asInput = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));

const broken = (before: unknown, text: string): boolean => {
  try {
    parseLike(before, text);
    return false;
  } catch {
    return true;
  }
};
/** What was written and differs from before, in the types that the values had. */
const corrected = (before: Record<string, unknown>, edited: Record<string, string>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(edited).filter(([k, v]) => v !== asInput(before[k])).map(([k, v]) => [k, parseLike(before[k], v)]));

/** One value that a person may correct. */
function ValueField({ label, before, edited, set }: { label: string; before: unknown; edited: string | undefined; set: (v: string) => void }) {
  const { t } = useI18n();
  const value = edited ?? asInput(before);
  const change = (e: { target: { value: string } }) => set(e.target.value);
  const structured = !!before && typeof before === 'object';
  return (
    <Field label={label} error={edited !== undefined && broken(before, edited) ? t('editor.badJson') : undefined}>
      {(p) =>
        typeof before === 'boolean' ? (
          <select {...p} value={value} onChange={change}><option value="true">{t('common.yes')}</option><option value="false">{t('common.no')}</option></select>
        ) : structured || asInput(before).length > 40 || `${asInput(before)}${value}`.includes('\n') ? (
          <textarea {...p} rows={Math.min(16, Math.max(2, value.split('\n').length + 1, Math.ceil(value.length / 45) + 1))} className={structured ? 'mono' : ''} value={value} onChange={change} />
        ) : (
          <input {...p} value={value} onChange={change} />
        )
      }
    </Field>
  );
}

interface ItemDraft { decision?: 'approved' | 'rejected'; comment: string; edited: Record<string, string> }
const NO_DRAFT: ItemDraft = { comment: '', edited: {} };

/** One item of an approval: what the workflow gave, what may be corrected, and the decision about it. */
function Item({ item, approval: a, draft, change, field }: { item: ApprovalItem; approval: Approval; draft: ItemDraft; change: (d: ItemDraft) => void; field: (path: string) => string | null }) {
  const { t, text } = useI18n();
  const names = {
    field: (path: string) => field(`items.${path}`),
    value: (path: string, v: string) => {
      const word = choiceOf('human.approval', 'input', `items.${path}`, v);
      return word && text(word);
    },
  };
  const n = item.index + 1;
  const fields = a.itemFields ?? [];
  const has = (k: string) => Object.hasOwn(item.data, k);
  const editable = new Set(a.mayDecide ? fields.filter((f) => f.editable).map((f) => f.name) : []);
  const order = [...new Set([...fields.map((f) => f.name).filter((k) => has(k) || editable.has(k)), ...Object.keys(item.data)])];
  const now = { ...item.data, ...item.changes };
  const heading = asInput(a.itemTitle ? now[a.itemTitle] : '') || t('approvals.item', { n });
  const label = (k: string) => field(`items.${k}`) ?? k;
  const fixed = order.filter((k) => !editable.has(k) && !(k === a.itemTitle && typeof now[k] === 'string'));
  const before = Object.fromEntries(Object.keys(item.changes).map((k) => [k, item.data[k] ?? null]));
  const id = `item-${item.index}`;
  return (
    <li className={`approval-item ${draft.decision ?? item.decision ? `approval-item--${draft.decision ?? item.decision}` : ''}`} aria-labelledby={id}>
      <div className="approval-item__head">
        <h3 id={id}>{n}. {heading}</h3>
        {item.decision && <Status status={item.decision} small />}
      </div>
      {fixed.length > 0 && <ValueView value={Object.fromEntries(fixed.map((k) => [k, now[k]]))} names={names} />}
      {editable.size > 0 && (
        <div className="approval__fields">
          {order.filter((k) => editable.has(k)).map((k) => (
            <div key={k}>
              <ValueField label={label(k)} before={item.data[k] ?? null} edited={draft.edited[k]} set={(v) => change({ ...draft, edited: { ...draft.edited, [k]: v } })} />
              {draft.edited[k] !== undefined && draft.edited[k] !== asInput(item.data[k]) && <p className="field__hint">{t('approvals.original')}: <span className="text-value">{asInput(item.data[k]) || '–'}</span></p>}
            </div>
          ))}
        </div>
      )}
      {Object.keys(before).length > 0 && (
        <details open>
          <summary>{t('approvals.original')}</summary>
          <ValueView value={before} names={names} />
        </details>
      )}
      {a.mayDecide ? (
        <div className="approval-item__decide">
          <div className="segmented" role="group" aria-label={t('approvals.itemDecision', { n })}>
            {(['approved', 'rejected'] as const).map((d) => (
              <button key={d} type="button" aria-pressed={draft.decision === d} onClick={() => change({ ...draft, decision: d })}>{t(d === 'approved' ? 'approvals.approve' : 'approvals.reject')}</button>
            ))}
          </div>
          <input aria-label={t('approvals.itemComment', { n })} placeholder={t('approvals.comment')} maxLength={2000} value={draft.comment} onChange={(e) => change({ ...draft, comment: e.target.value })} />
        </div>
      ) : item.comment && <p>{t('approvals.comment')}: <span className="text-value">{item.comment}</span></p>}
    </li>
  );
}

function Decide({ approval: a, onDone }: { approval: Approval; onDone: () => void }) {
  const { t, dateTime, text } = useI18n();
  const [edited, setEdited] = useState<Record<string, string>>({});
  const toolName = useToolName();
  const [comment, setComment] = useState('');
  const { busy, error, run } = useAction();
  const editing = a.editable && a.mayDecide;
  // The labels that the workflow gives. What a connection or an agent asks to do has the names of the application itself.
  const field = (path: string): string | null => {
    if (a.kind === 'review' && path === 'text') return t('approvals.text');
    const word = a.kind === 'action' && nameOf('action', 'input', path);
    return word ? text(word) : labelAt(a.labels, path, '') || null;
  };
  const items = a.items ?? null;
  const [drafts, setDrafts] = useState<Record<number, ItemDraft>>({});
  const draftOf = (i: number) => drafts[i] ?? NO_DRAFT;
  const done = (items ?? []).filter((i) => draftOf(i.index).decision);
  const approved = done.filter((i) => draftOf(i.index).decision === 'approved');
  const rest = (decision: 'approved' | 'rejected') => setDrafts(Object.fromEntries((items ?? []).map((i) => [i.index, { ...draftOf(i.index), decision: draftOf(i.index).decision ?? decision }])));
  const anyBroken = Object.entries(edited).some(([k, v]) => broken(a.data[k], v)) || approved.some((i) => Object.entries(draftOf(i.index).edited).some(([k, v]) => broken(i.data[k] ?? null, v)));
  const decide = (decision: 'approved' | 'rejected') =>
    void run(async () => {
      // Nothing goes on from a rejection, so what was written there need not be right.
      const changes = decision === 'approved' ? corrected(a.data, edited) : {};
      await api.post(`/approvals/${a.id}/decide`, {
        decision,
        comment,
        ...(Object.keys(changes).length > 0 ? { data: { ...a.data, ...changes } } : {}),
        ...(items && {
          items: items.map(({ index, data }) => {
            const d = draftOf(index);
            const fixes = d.decision === 'approved' ? corrected(Object.fromEntries(Object.keys(d.edited).map((k) => [k, data[k] ?? null])), d.edited) : {};
            return { index, decision: d.decision, comment: d.comment, ...(Object.keys(fixes).length > 0 ? { data: fixes } : {}) };
          }),
        }),
      });
      onDone();
    });
  return (
    <article className="card approval" aria-labelledby="approval-title">
      <div className="card__header">
        <div>
          <h2 id="approval-title">{a.title}</h2>
          <p className="muted">{t(`approvals.kind.${a.kind}`)} · {a.workflow}: {a.step}</p>
        </div>
        <Status status={a.status === 'pending' ? 'waiting' : a.status} />
      </div>
      <p className="muted">
        {t('approvals.asked', { time: dateTime(a.createdAt) })}
        {a.dueAt && a.status === 'pending' && <> · <strong>{t('approvals.due', { time: dateTime(a.dueAt) })}</strong></>} · <Link to={`/runs/${a.runId}`}>{t('approvals.openRun')}</Link>
      </p>
      {a.instructions && <p className="text-value">{a.instructions}</p>}
      {editing && Object.keys(a.data).length > 0 && <p className="muted">{t('approvals.editable')}</p>}
      {editing ? (
        <div className="approval__fields">
          {Object.entries(a.data).map(([k, v]) => <ValueField key={k} label={field(k) ?? k} before={v} edited={edited[k]} set={(value) => setEdited({ ...edited, [k]: value })} />)}
        </div>
      ) : (!items || Object.keys(a.data).length > 0) && (
        <ValueView value={a.kind === 'review' ? a.data.text : a.data} names={{ field, value: (path, value) => (a.kind === 'action' && path === 'tool' ? toolName(value) : null) }} />
      )}
      {items && (
        <section aria-labelledby="approval-items">
          <h3 id="approval-items">{t('approvals.items')} ({items.length})</h3>
          {a.mayDecide && items.length > 0 && <p className="muted">{t('approvals.itemsHint')}</p>}
          {items.length === 0 ? <p className="muted">{t('common.none')}</p> : (
            <ol className="plain-list approval-items">
              {items.map((i) => <Item key={i.index} item={i} approval={a} draft={draftOf(i.index)} change={(d) => setDrafts({ ...drafts, [i.index]: d })} field={field} />)}
            </ol>
          )}
        </section>
      )}
      {a.mayDecide ? (
        <>
          <Field label={t('approvals.comment')} optional>{(p) => <textarea {...p} rows={2} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
          <ErrorNotice error={error} />
          {items && items.length > 0 ? (
            <>
              <p role="status">{t('approvals.progress', { done: done.length, all: items.length, approved: approved.length })}</p>
              <div className="row">
                <button type="button" className="btn btn--primary" disabled={busy || anyBroken || done.length < items.length} onClick={() => decide(approved.length > 0 ? 'approved' : 'rejected')}>{t('approvals.send')}</button>
                {done.length < items.length && <button type="button" className="btn" disabled={busy} onClick={() => rest('approved')}>{t('approvals.approveRest')}</button>}
                {done.length < items.length && <button type="button" className="btn" disabled={busy} onClick={() => rest('rejected')}>{t('approvals.rejectRest')}</button>}
              </div>
            </>
          ) : (
            <div className="row">
              <button type="button" className="btn btn--primary" disabled={busy || anyBroken} onClick={() => decide('approved')}>{t('approvals.approve')}</button>
              <button type="button" className="btn btn--danger" disabled={busy} onClick={() => decide('rejected')}>{t('approvals.reject')}</button>
            </div>
          )}
        </>
      ) : a.status === 'pending' ? (
        <p className="muted">{t('approvals.role', { role: t(`role.${a.role}`) })}</p>
      ) : (
        <p>{a.decidedBy && a.decidedAt ? t('approvals.decidedBy', { name: a.decidedBy, time: dateTime(a.decidedAt) }) : null}{a.comment && <span className="text-value">: {a.comment}</span>}</p>
      )}
    </article>
  );
}

export function Approvals() {
  const { t, dateTime } = useI18n();
  const { id } = useParams();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'pending' | 'decided'>('pending');
  const [text, search, setText] = useSearch();
  const [message, flash] = useFlash();
  const { data, error, reload } = useLoader(() => api.get<List<Approval>>(`/approvals${qs({ status: tab, search, limit: 100 })}`), [tab, search], 10_000);
  // The chosen one is loaded by itself, so that a refresh of the list does not take away what has been written.
  const { data: chosen, error: chosenError, reload: reloadChosen } = useLoader(() => (id ? api.get<Approval>(`/approvals/${id}`) : Promise.resolve(null)), [id]);
  return (
    <>
      <PageHeader title={t('approvals.title')} actions={<Flash message={message} />} />
      <div className={id ? 'filters hide-small' : 'filters'}>
        <Tabs label={t('approvals.title')} value={tab} onChange={setTab} tabs={[{ id: 'pending', label: t('approvals.pending') }, { id: 'decided', label: t('approvals.decided') }]} />
        <SearchBox value={text} onChange={setText} />
      </div>
      {error ? <ErrorNotice error={error} retry={() => void reload()} /> : !data && <Loading />}
      {data?.items.length === 0 && !id && <Empty icon={<ClipboardCheck size={32} />}>{t(search ? 'workflows.noMatch' : tab === 'pending' ? 'approvals.empty' : 'approvals.noDecided')}</Empty>}
      {data && (data.items.length > 0 || id) && (
        <div className={id ? 'inbox inbox--open' : 'inbox'}>
          <ul className="inbox__list plain-list">
            {data.items.map((a) => (
              <li key={a.id}>
                <Link to={`/approvals/${a.id}`} aria-current={a.id === id ? 'true' : undefined}>
                  <strong>{a.title}</strong>
                  <span className="muted">{a.workflow} · {dateTime(a.decidedAt ?? a.createdAt)}{a.itemCount !== null && ` · ${t('approvals.itemCount', { n: a.itemCount })}`}</span>
                  {a.status !== 'pending' && <Status status={a.status} small />}
                </Link>
              </li>
            ))}
          </ul>
          <div className="inbox__detail">
            {id && <Link className="btn btn--small show-small" to="/approvals"><ArrowLeft size={14} aria-hidden="true" /> {t('approvals.back')}</Link>}
            {chosenError ? <ErrorNotice error={chosenError} /> : null}
            {chosen && chosen.id === id ? (
              <Decide key={chosen.id + chosen.status} approval={chosen} onDone={() => {
                flash(t('approvals.done'));
                void reload();
                void reloadChosen();
                void navigate('/approvals');
              }} />
            ) : !id && <p className="muted hide-small">{t('approvals.choose')}</p>}
          </div>
        </div>
      )}
    </>
  );
}
