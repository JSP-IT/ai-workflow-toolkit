import { FileText, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, download, qs, upload } from '../api/client.ts';
import type { List, StoredDocument } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Check, Confirm, Empty, ErrorNotice, Flash, Loading, PageHeader, SearchBox, useAction, useFlash, useLoader, useSearch } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

export function useFileSize() {
  const { number } = useI18n();
  return (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${number(bytes / 1024)} kB` : `${number(bytes / 1024 / 1024, 1)} MB`);
}

export function Documents() {
  const { t, dateTime } = useI18n();
  const { may } = useAuth();
  const size = useFileSize();
  const file = useRef<HTMLInputElement>(null);
  const [text, search, setText] = useSearch();
  const [origin, setOrigin] = useState('');
  const [trigger, setTrigger] = useState(false);
  const [limit, setLimit] = useState(50);
  const [deleting, setDeleting] = useState<StoredDocument | null>(null);
  const [message, flash] = useFlash(8000);
  const { data, error, reload } = useLoader(() => api.get<List<StoredDocument>>(`/documents${qs({ search, origin, limit })}`), [search, origin, limit]);
  const { busy, error: failed, run } = useAction();
  return (
    <>
      <PageHeader title={t('documents.title')} actions={<Flash message={message} />} />
      {may('run') && (
        <div className="card row">
          <input ref={file} type="file" multiple hidden onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) void run(async () => {
              const r = await upload(files, trigger);
              flash(`${t('documents.uploaded', { count: r.documents.length })}${trigger ? `, ${t('documents.runs', { count: r.runs.length })}` : ''}`);
              await reload();
            });
          }} />
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => file.current?.click()}><Upload size={16} aria-hidden="true" /> {t('documents.upload')}</button>
          <Check label={t('documents.trigger')} checked={trigger} onChange={setTrigger} />
        </div>
      )}
      <div className="filters">
        <SearchBox value={text} onChange={setText} />
        <select aria-label={t('documents.origin')} value={origin} onChange={(e) => setOrigin(e.target.value)}>
          <option value="">{t('documents.origin')}: {t('common.all')}</option>
          <option value="upload">{t('documents.origin.upload')}</option>
          <option value="generated">{t('documents.origin.generated')}</option>
        </select>
      </div>
      <ErrorNotice error={failed ?? error} />
      {!data && !error && <Loading />}
      {data?.items.length === 0 && <Empty icon={<FileText size={32} />}>{t(search || origin ? 'workflows.noMatch' : 'documents.empty')}</Empty>}
      {data && data.items.length > 0 && (
        <div className="table-wrap" tabIndex={0} role="group" aria-label={t('documents.title')}>
          <table className="table">
            <thead><tr><th scope="col">{t('common.name')}</th><th scope="col">{t('documents.origin')}</th><th scope="col" className="num">{t('documents.size')}</th><th scope="col">{t('documents.created')}</th><th scope="col"><span className="sr-only">{t('common.actions')}</span></th></tr></thead>
            <tbody>
              {data.items.map((d) => (
                <tr key={d.id}>
                  <th scope="row">{may('run') ? <button type="button" className="link" onClick={() => void run(() => download(`/documents/${d.id}/content`, d.name))}>{d.name}</button> : d.name}</th>
                  <td>{d.runId ? <Link to={`/runs/${d.runId}`}>{t(`documents.origin.${d.origin}`)}</Link> : t(`documents.origin.${d.origin}`)}</td>
                  <td className="num">{size(d.size)}</td>
                  <td>{dateTime(d.createdAt)}</td>
                  <td className="num">{may('edit') && <button type="button" className="icon-btn" aria-label={`${t('common.delete')}: ${d.name}`} onClick={() => setDeleting(d)}><Trash2 size={16} aria-hidden="true" /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > data.items.length && limit < 200 && <button type="button" className="btn" onClick={() => setLimit(Math.min(200, limit + 50))}>{t('common.more')}</button>}
      {deleting && <Confirm action={t('common.delete')} text={t('common.confirmDelete', { name: deleting.name })} onClose={() => setDeleting(null)} onConfirm={async () => {
        await api.delete(`/documents/${deleting.id}`);
        await reload();
      }} />}
    </>
  );
}
