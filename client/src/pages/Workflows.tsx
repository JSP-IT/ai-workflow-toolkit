import { DEFINITION_FORMAT } from '@awt/shared';
import { Copy, Download, EllipsisVertical, Play, Plus, Upload, Workflow as WorkflowIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError, download } from '../api/client.ts';
import type { Imported, Workflow, WorkflowSummary } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { NodeIcon } from '../components/NodeIcon.tsx';
import { RunDialog } from '../components/RunForm.tsx';
import { Status } from '../components/status.tsx';
import { Confirm, Empty, ErrorNotice, Loading, Notice, PageHeader, SearchBox, useAction, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

const fileName = (name: string) => `${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'workflow'}.json`;

/** The rarer actions of a workflow, in a menu of buttons. */
function More({ workflow, onAction, onDelete }: { workflow: WorkflowSummary; onAction: (work: () => Promise<unknown>) => void; onDelete: () => void }) {
  const { t } = useI18n();
  const { may } = useAuth();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current?.open && !(e.type === 'keydown' ? (e as KeyboardEvent).key !== 'Escape' : ref.current.contains(e.target as Node))) ref.current.open = false;
    };
    for (const type of ['pointerdown', 'focusin', 'keydown']) document.addEventListener(type, close);
    return () => {
      for (const type of ['pointerdown', 'focusin', 'keydown']) document.removeEventListener(type, close);
    };
  }, []);
  const act = (work: () => Promise<unknown>) => () => {
    ref.current!.open = false;
    onAction(work);
  };
  const patch = (archived: boolean) => act(() => api.patch(`/workflows/${workflow.id}`, { archived }));
  return (
    <details className="menu" ref={ref}>
      <summary className="icon-btn" aria-label={t('workflows.menu', { name: workflow.name })}>
        <EllipsisVertical size={18} aria-hidden="true" />
      </summary>
      <div className="popup popup--menu">
        <button type="button" onClick={act(() => download(`/workflows/${workflow.id}/export`, fileName(workflow.name)))}><Download size={16} aria-hidden="true" /> {t('workflows.export')}</button>
        {may('edit') && !workflow.archived && <button type="button" onClick={act(() => api.post(`/workflows/${workflow.id}/duplicate`))}><Copy size={16} aria-hidden="true" /> {t('workflows.duplicate')}</button>}
        {may('edit') && <button type="button" onClick={patch(!workflow.archived)}>{t(workflow.archived ? 'workflows.restore' : 'workflows.archive')}</button>}
        {may('edit') && workflow.archived && <button type="button" onClick={onDelete}>{t('common.delete')}</button>}
      </div>
    </details>
  );
}

export function Workflows() {
  const { t, dateTime } = useI18n();
  const { may } = useAuth();
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState<'updated' | 'name' | 'run'>('updated');
  const [running, setRunning] = useState<Workflow | null>(null);
  const [deleting, setDeleting] = useState<WorkflowSummary | null>(null);
  const [missing, setMissing] = useState<{ id: string; names: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const { data, error, reload } = useLoader(() => api.get<WorkflowSummary[]>(`/workflows?archived=${archived}`), [archived], 20_000);
  const { busy, error: failed, run } = useAction();

  const tags = useMemo(() => [...new Set(data?.flatMap((w) => w.tags) ?? [])].sort((a, b) => a.localeCompare(b)), [data]);
  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return (data ?? [])
      .filter((w) => (!tag || w.tags.includes(tag)) && words.every((x) => `${w.name} ${w.description} ${w.tags.join(' ')}`.toLowerCase().includes(x)))
      .sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'run' ? (b.lastRun?.startedAt ?? '').localeCompare(a.lastRun?.startedAt ?? '') : b.updatedAt.localeCompare(a.updatedAt)));
  }, [data, search, tag, sort]);

  const importFile = (f: File) =>
    run(async () => {
      let body: unknown;
      try {
        body = JSON.parse(await f.text());
      } catch {
        throw new ApiError(400, 'definition', 'The file is not JSON');
      }
      if ((body as { format?: unknown } | null)?.format !== DEFINITION_FORMAT) throw new ApiError(400, 'definition', `The format of the file is not ${DEFINITION_FORMAT}`);
      const { workflow, missing: gone } = await api.post<Imported>('/workflows/import', body);
      if (gone.length === 0) return navigate(`/workflows/${workflow.id}`);
      setMissing({ id: workflow.id, names: gone.map((g) => g.name).join(', ') });
      await reload();
    });

  return (
    <>
      <PageHeader
        title={t('workflows.title')}
        actions={
          may('edit') && (
            <>
              <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void importFile(f);
              }} />
              <button type="button" className="btn" disabled={busy} onClick={() => file.current?.click()}><Upload size={16} aria-hidden="true" /> {t('workflows.import')}</button>
              <Link className="btn btn--primary" to="/templates"><Plus size={16} aria-hidden="true" /> {t('workflows.new')}</Link>
            </>
          )
        }
      />
      <div className="filters">
        <SearchBox value={search} onChange={setSearch} />
        {tags.length > 0 && (
          <select aria-label={t('workflows.tag')} value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">{t('workflows.tag')}: {t('common.all')}</option>
            {tags.map((x) => <option key={x}>{x}</option>)}
          </select>
        )}
        <select aria-label={t('workflows.sort')} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          {(['updated', 'name', 'run'] as const).map((s) => <option key={s} value={s}>{t(`workflows.sort.${s}`)}</option>)}
        </select>
        <button type="button" className="btn btn--quiet" aria-pressed={archived} onClick={() => setArchived(!archived)}>{t('workflows.showArchived')}</button>
      </div>
      <ErrorNotice error={failed ?? error} />
      {missing && <Notice kind="warning"><p>{t('workflows.importMissing', { names: missing.names })}</p><Link to={`/workflows/${missing.id}`}>{t('common.edit')}</Link></Notice>}
      {!data && !error && <Loading />}
      {data && shown.length === 0 && (
        <Empty icon={<WorkflowIcon size={32} />} action={!archived && data.length === 0 && may('edit') ? <Link className="btn btn--primary" to="/templates">{t('nav.templates')}</Link> : undefined}>
          {t(data.length === 0 && !archived ? 'workflows.empty' : 'workflows.noMatch')}
        </Empty>
      )}
      <ul className="cards">
        {shown.map((w) => (
          <li key={w.id} className="card workflow-card">
            <div className="card__header">
              <h2><Link to={`/workflows/${w.id}`}>{w.name}</Link></h2>
              <More workflow={w} onAction={(work) => void run(async () => {
                await work();
                await reload();
              })} onDelete={() => setDeleting(w)} />
            </div>
            <p className="muted clamp">{w.description}</p>
            <div className="node-strip">{w.nodeTypes.filter((x) => x !== 'start').slice(0, 8).map((x) => <NodeIcon key={x} type={x} />)}<span className="muted">{t('workflows.steps', { count: w.steps })}</span></div>
            <div className="chips">
              {w.archived ? <span className="chip">{t('workflows.archived')}</span> : <span className={w.publishedNumber ? 'chip chip--on' : 'chip'}>{w.publishedNumber ? t('workflows.published', { n: w.publishedNumber }) : t('workflows.draft')}</span>}
              {w.publishedNumber !== null && w.changed && <span className="chip chip--warn">{t('workflows.changed')}</span>}
              {w.tags.map((x) => <span key={x} className="chip chip--tag">{x}</span>)}
            </div>
            <div className="workflow-card__end">
              {w.lastRun ? <Link to={`/runs/${w.lastRun.id}`} className="plain-link"><Status status={w.lastRun.status} small /> <span className="muted">{dateTime(w.lastRun.startedAt)}</span></Link> : <span className="muted">{t('workflows.never')}</span>}
              {may('run') && w.publishedNumber !== null && !w.archived && (
                <button type="button" className="btn btn--small" aria-label={t('run.startTitle', { name: w.name })} onClick={() => void run(async () => {
                  // The inputs are those of the published version, which can differ from the draft.
                  const [workflow, version] = await Promise.all([api.get<Workflow>(`/workflows/${w.id}`), api.get<{ definition: Workflow['draft'] }>(`/workflows/${w.id}/versions/${w.publishedNumber}`)]);
                  setRunning({ ...workflow, draft: version.definition });
                })}>
                  <Play size={14} aria-hidden="true" /> {t('workflows.run')}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {running && <RunDialog workflow={{ id: running.id, name: running.name, definition: running.draft }} onClose={() => setRunning(null)} />}
      {deleting && <Confirm action={t('common.delete')} text={t('common.confirmDelete', { name: deleting.name })} onClose={() => setDeleting(null)} onConfirm={async () => {
        await api.delete(`/workflows/${deleting.id}`);
        await reload();
      }} />}
    </>
  );
}
