import { FilePlus2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, download } from '../api/client.ts';
import type { Template, Workflow } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Preview } from '../components/Preview.tsx';
import { NodeIcon } from '../components/NodeIcon.tsx';
import { ErrorNotice, Loading, Modal, PageHeader, SearchBox, useAction, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

/** What has to be connected before the workflow can run. The others run as they are. */
function Needs({ template }: { template: Template }) {
  const { t } = useI18n();
  return template.needs.length > 0 && <p>{t('templates.needs', { connections: template.needs.map((k) => t(`kind.${k}`)).join(', ') })}</p>;
}

export function Templates() {
  const { t, locale } = useI18n();
  const { may } = useAuth();
  const navigate = useNavigate();
  const { data, error, reload } = useLoader(() => api.get<Template[]>(`/templates?language=${locale}`), [locale]);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Template | null>(null);
  const { busy, error: failed, run } = useAction();
  const make = (path: string, body: unknown) => () => void run(async () => {
    const w = await api.post<Workflow>(path, body);
    await navigate(`/workflows/${w.id}`);
  });
  const use = (x: Template) => make(`/templates/${x.key}/use`, { language: locale, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const shown = data?.filter((x) => `${x.name} ${x.description} ${x.tags.join(' ')}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <>
      <PageHeader title={t('templates.title')} subtitle={t('templates.subtitle')} />
      <div className="filters"><SearchBox value={search} onChange={setSearch} /></div>
      <ErrorNotice error={failed} />
      {error ? <ErrorNotice error={error} retry={() => void reload()} /> : !data && <Loading />}
      <ul className="cards">
        {may('edit') && !search && (
          <li className="card workflow-card">
            <h2>{t('templates.blank')}</h2>
            <p className="muted">{t('templates.blankText')}</p>
            <div className="workflow-card__end">
              <button type="button" className="btn btn--primary" disabled={busy} onClick={make('/workflows', { name: t('workflows.new') })}><FilePlus2 size={16} aria-hidden="true" /> {t('templates.create')}</button>
            </div>
          </li>
        )}
        {shown?.map((x) => (
          <li key={x.key} className="card workflow-card">
            <h2>{x.name}</h2>
            <p className="muted">{x.description}</p>
            <Needs template={x} />
            <div className="node-strip">{[...new Set(x.definition.nodes.map((n) => n.type))].filter((n) => n !== 'start').map((n) => <NodeIcon key={n} type={n} />)}</div>
            <div className="chips">{x.tags.map((tag) => <span key={tag} className="chip chip--tag">{tag}</span>)}</div>
            <div className="workflow-card__end">
              <button type="button" className="btn" aria-label={`${t('templates.preview')}: ${x.name}`} onClick={() => setOpen(x)}>{t('templates.preview')}</button>
              {may('edit') && <button type="button" className="btn btn--primary" aria-label={`${t('templates.use')}: ${x.name}`} disabled={busy} onClick={use(x)}>{t('templates.use')}</button>}
            </div>
          </li>
        ))}
      </ul>
      {open && (
        <Modal title={open.name} onClose={() => setOpen(null)} wide>
          <p>{open.description}</p>
          <Needs template={open} />
          <Preview definition={open.definition} />
          {open.sampleFiles.length > 0 && (
            <>
              <h3>{t('templates.files')}</h3>
              <ul>{open.sampleFiles.map((f) => <li key={f.name}><button type="button" className="link" onClick={() => void run(() => download(`/templates/${open.key}/files/${encodeURIComponent(f.name)}?language=${locale}`, f.name))}>{f.name}</button></li>)}</ul>
            </>
          )}
          {may('edit') && <div className="row row--end"><button type="button" className="btn btn--primary" disabled={busy} onClick={use(open)}>{t('templates.use')}</button></div>}
        </Modal>
      )}
    </>
  );
}
