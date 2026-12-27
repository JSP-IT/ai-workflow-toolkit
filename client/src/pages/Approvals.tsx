import { labelAt, nameOf } from '@awt/shared';
import { ArrowLeft, ClipboardCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, qs } from '../api/client.ts';
import type { Approval, List } from '../api/types.ts';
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
  const broken = (key: string) => {
    try {
      parseLike(a.data[key], edited[key]!);
      return false;
    } catch {
      return true;
    }
  };
  const anyBroken = Object.keys(edited).some(broken);
  const decide = (decision: 'approved' | 'rejected') =>
    void run(async () => {
      const changed = Object.entries(edited).filter(([k, v]) => v !== asInput(a.data[k]));
      await api.post(`/approvals/${a.id}/decide`, {
        decision,
        comment,
        ...(decision === 'approved' && changed.length > 0 ? { data: { ...a.data, ...Object.fromEntries(changed.map(([k, v]) => [k, parseLike(a.data[k], v)])) } } : {}),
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
          {Object.entries(a.data).map(([k, v]) => {
            const value = edited[k] ?? asInput(v);
            const set = (e: { target: { value: string } }) => setEdited({ ...edited, [k]: e.target.value });
            const structured = !!v && typeof v === 'object';
            return (
              <Field key={k} label={field(k) ?? k} error={edited[k] !== undefined && broken(k) ? t('editor.badJson') : undefined}>
                {(p) =>
                  typeof v === 'boolean' ? (
                    <select {...p} value={value} onChange={set}><option value="true">{t('common.yes')}</option><option value="false">{t('common.no')}</option></select>
                  ) : structured || value.length > 80 || value.includes('\n') ? (
                    <textarea {...p} rows={Math.min(16, Math.max(4, value.split('\n').length + 1, Math.ceil(value.length / 90)))} className={structured ? 'mono' : ''} value={value} onChange={set} />
                  ) : (
                    <input {...p} value={value} onChange={set} />
                  )
                }
              </Field>
            );
          })}
        </div>
      ) : (
        <ValueView value={a.kind === 'review' ? a.data.text : a.data} names={{ field, value: (path, value) => (a.kind === 'action' && path === 'tool' ? toolName(value) : null) }} />
      )}
      {a.mayDecide ? (
        <>
          <Field label={t('approvals.comment')} optional>{(p) => <textarea {...p} rows={2} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
          <ErrorNotice error={error} />
          <div className="row">
            <button type="button" className="btn btn--primary" disabled={busy || anyBroken} onClick={() => decide('approved')}>{t('approvals.approve')}</button>
            <button type="button" className="btn btn--danger" disabled={busy} onClick={() => decide('rejected')}>{t('approvals.reject')}</button>
          </div>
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
                  <span className="muted">{a.workflow} · {dateTime(a.decidedAt ?? a.createdAt)}</span>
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
