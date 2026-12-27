import { Play } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, qs } from '../api/client.ts';
import type { List, RunStatus, RunSummary, WorkflowSummary } from '../api/types.ts';
import { Status } from '../components/status.tsx';
import { Empty, ErrorNotice, Loading, PageHeader, SearchBox, useLoader, useSearch } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

const STATUSES: RunStatus[] = ['running', 'waiting', 'paused', 'succeeded', 'failed', 'cancelled'];

export const runSeconds = (r: { startedAt: string; finishedAt: string | null }) => (new Date(r.finishedAt ?? Date.now()).getTime() - new Date(r.startedAt).getTime()) / 1000;

export function RunTable({ runs, hideWorkflow }: { runs: RunSummary[]; hideWorkflow?: boolean }) {
  const { t, dateTime, duration } = useI18n();
  return (
    <div className="table-wrap" tabIndex={0} role="group" aria-label={t('runs.title')}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{t(hideWorkflow ? 'runs.started' : 'runs.workflow')}</th>
            <th scope="col">{t('common.status')}</th>
            {!hideWorkflow && <th scope="col">{t('runs.started')}</th>}
            <th scope="col">{t('runs.duration')}</th>
            <th scope="col">{t('runs.source')}</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id}>
              <th scope="row">
                <Link to={`/runs/${r.id}`}>{hideWorkflow ? dateTime(r.startedAt) : r.workflow}</Link>
                <span className="muted small"> {r.test ? t('run.testVersion') : t('run.version', { n: r.version })}{r.dryRun && ` · ${t('run.dryRun')}`}</span>
              </th>
              <td><Status status={r.status} small /></td>
              {!hideWorkflow && <td>{dateTime(r.startedAt)}</td>}
              <td>{duration(runSeconds(r))}</td>
              <td>{r.source === 'manual' && r.startedBy ? r.startedBy : t(`source.${r.source}` as 'source.manual')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Runs() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const workflowId = params.get('workflow') ?? '';
  const [text, search, setText] = useSearch();
  const [limit, setLimit] = useState(50);
  const { data: workflows } = useLoader(() => api.get<WorkflowSummary[]>('/workflows'), []);
  const { data, error, reload } = useLoader(() => api.get<List<RunSummary>>(`/runs${qs({ status, workflowId, search, limit })}`), [status, workflowId, search, limit], (d) => (d?.items.some((r) => r.status === 'running') ? 3000 : 15_000));
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  return (
    <>
      <PageHeader title={t('runs.title')} />
      <div className="filters">
        <SearchBox value={text} onChange={setText} label={t('runs.search')} />
        <select aria-label={t('common.status')} value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">{t('common.status')}: {t('common.all')}</option>
          {STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
        </select>
        <select aria-label={t('runs.workflow')} value={workflowId} onChange={(e) => set('workflow', e.target.value)}>
          <option value="">{t('runs.workflow')}: {t('common.all')}</option>
          {workflows?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </div>
      {error ? <ErrorNotice error={error} retry={() => void reload()} /> : !data && <Loading />}
      {data?.items.length === 0 && <Empty icon={<Play size={32} />}>{t(status || search || workflowId ? 'workflows.noMatch' : 'runs.empty')}</Empty>}
      {data && data.items.length > 0 && <RunTable runs={data.items} />}
      {data && data.total > data.items.length && limit < 200 && <button type="button" className="btn" onClick={() => setLimit(Math.min(200, limit + 50))}>{t('common.more')}</button>}
    </>
  );
}
