import { AI_KINDS } from '@awt/shared';
import { BookOpen, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, qs, upload } from '../api/client.ts';
import type { Collection, Connection } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Card, Confirm, Empty, ErrorNotice, Field, Loading, Modal, PageHeader, useAction, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

interface Passage { id: string; source: string; text: string; score: number }

function NewCollection({ onSaved, onClose }: { onSaved: () => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const { data: connections } = useLoader(() => api.get<Connection[]>('/connections'), []);
  const [v, setV] = useState({ name: '', description: '', connectionId: '', model: '' });
  const { busy, error, run } = useAction();
  return (
    <Modal title={t('knowledge.new')} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await api.post('/collections', { name: v.name, description: v.description, model: v.model, ...(v.connectionId ? { connectionId: v.connectionId } : {}) });
          await onSaved();
          onClose();
        });
      }}>
        <Field label={t('common.name')}>{(p) => <input {...p} required maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <Field label={t('common.description')} optional>{(p) => <input {...p} maxLength={1000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        <Field label={t('knowledge.connection')}>
          {(p) => <select {...p} value={v.connectionId} onChange={(e) => setV({ ...v, connectionId: e.target.value })}>
            <option value="">{t('editor.defaultConnection')}</option>
            {connections?.filter((c) => c.enabled && AI_KINDS.includes(c.kind)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>}
        </Field>
        <Field label={t('knowledge.embeddingModel')} hint={t('agents.modelHint')} optional>{(p) => <input {...p} value={v.model} onChange={(e) => setV({ ...v, model: e.target.value })} />}</Field>
        <ErrorNotice error={error} />
        <div className="row row--end"><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn btn--primary" disabled={busy}>{t('common.save')}</button></div>
      </form>
    </Modal>
  );
}

function CollectionCard({ collection: c, reload, onDelete }: { collection: Collection; reload: () => Promise<unknown>; onDelete: () => void }) {
  const { t, number } = useI18n();
  const { may } = useAuth();
  const file = useRef<HTMLInputElement>(null);
  const [question, setQuestion] = useState('');
  const [found, setFound] = useState<Passage[] | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Card title={c.name} actions={may('edit') && <button type="button" className="btn btn--small btn--quiet" aria-label={`${t('common.delete')}: ${c.name}`} onClick={onDelete}>{t('common.delete')}</button>}>
      {c.description && <p className="muted">{c.description}</p>}
      <h3>{t('knowledge.sources')}</h3>
      {c.sources.length === 0 && <p className="muted">{t('knowledge.noSources')}</p>}
      <ul className="plain-list list">
        {c.sources.map((s) => (
          <li key={s.source} className="row row--between">
            <span>{s.source} <span className="muted">{t('knowledge.passages', { count: s.passages })}</span></span>
            {may('edit') && <button type="button" className="icon-btn" disabled={busy} aria-label={`${t('common.remove')}: ${s.source}`} onClick={() => void run(async () => {
              await api.delete(`/collections/${c.id}/sources${qs({ source: s.source })}`);
              await reload();
            })}><Trash2 size={16} aria-hidden="true" /></button>}
          </li>
        ))}
      </ul>
      {may('edit') && (
        <>
          <input ref={file} type="file" multiple hidden onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) void run(async () => {
              const { documents } = await upload(files);
              for (const d of documents) await api.post(`/collections/${c.id}/sources`, { documentId: d.id });
              await reload();
            });
          }} />
          <button type="button" className="btn btn--small" disabled={busy} onClick={() => file.current?.click()}><Plus size={14} aria-hidden="true" /> {t('knowledge.addFile')}</button>
        </>
      )}
      {may('run') && c.sources.length > 0 && (
        <form className="search-form" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => setFound((await api.post<{ passages: Passage[] }>(`/collections/${c.id}/search`, { question, topK: 4 })).passages));
        }}>
          <Field label={t('knowledge.question')}>{(p) => <input {...p} required value={question} onChange={(e) => setQuestion(e.target.value)} />}</Field>
          <button className="btn" disabled={busy}>{t('knowledge.try')}</button>
        </form>
      )}
      <ErrorNotice error={error} />
      {found?.length === 0 && <p className="muted">{t('knowledge.nothing')}</p>}
      {found && found.length > 0 && (
        <ol className="passages">
          {found.map((p) => <li key={p.id}><strong>{p.source}</strong> <span className="muted">{t('knowledge.score', { n: number(p.score, 2) })}</span><p className="clamp">{p.text}</p></li>)}
        </ol>
      )}
    </Card>
  );
}

export function Knowledge() {
  const { t } = useI18n();
  const { may } = useAuth();
  const { data, error, reload } = useLoader(() => api.get<Collection[]>('/collections'), []);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Collection | null>(null);
  return (
    <>
      <PageHeader title={t('knowledge.title')} subtitle={t('knowledge.subtitle')} actions={may('edit') && <button type="button" className="btn btn--primary" onClick={() => setAdding(true)}><Plus size={16} aria-hidden="true" /> {t('knowledge.new')}</button>} />
      {error ? <ErrorNotice error={error} retry={() => void reload()} /> : !data && <Loading />}
      {data?.length === 0 && <Empty icon={<BookOpen size={32} />}>{t('knowledge.empty')}</Empty>}
      <div className="grid-2">{data?.map((c) => <CollectionCard key={c.id} collection={c} reload={reload} onDelete={() => setDeleting(c)} />)}</div>
      {adding && <NewCollection onSaved={reload} onClose={() => setAdding(false)} />}
      {deleting && <Confirm action={t('common.delete')} text={t('common.confirmDelete', { name: deleting.name })} onClose={() => setDeleting(null)} onConfirm={async () => {
        await api.delete(`/collections/${deleting.id}`);
        await reload();
      }} />}
    </>
  );
}
