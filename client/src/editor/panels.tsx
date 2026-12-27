import { MAX_LABEL, type Definition, type Variable } from '@awt/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api/client.ts';
import type { Trigger, Version, Workflow } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Check, Confirm, ErrorNotice, Field, Modal, Notice, SecretOnce, useAction, useErrorText, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';
import { suggestions, useText, ValuesField } from './fields.tsx';

export function DetailsPanel({ workflow, readOnly, onSaved }: { workflow: Workflow; readOnly: boolean; onSaved: (w: Workflow) => void }) {
  const { t } = useI18n();
  const [v, setV] = useState({ name: workflow.name, description: workflow.description, tags: workflow.tags.join(', ') });
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      void run(async () => onSaved(await api.patch<Workflow>(`/workflows/${workflow.id}`, { ...v, tags: v.tags.split(',').map((x) => x.trim()).filter(Boolean) })));
    }}>
      <fieldset className="bare" disabled={readOnly}>
        <Field label={t('common.name')}>{(p) => <input {...p} required maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <Field label={t('common.description')} optional>{(p) => <textarea {...p} rows={3} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        <Field label={t('workflows.tags')} hint={t('workflows.tagsHint')} optional>{(p) => <input {...p} value={v.tags} onChange={(e) => setV({ ...v, tags: e.target.value })} />}</Field>
        <ErrorNotice error={error} />
        {!readOnly && <button className="btn" disabled={busy}>{t('common.save')}</button>}
      </fieldset>
    </form>
  );
}

function VariableValue({ variable, n, onChange }: { variable: Variable; n: number; onChange: (v: unknown) => void }) {
  const { t } = useI18n();
  // 12, true and ["a"] are what they look like. Everything else is text.
  const f = useText<unknown>(variable.value, (v) => (typeof v === 'string' ? v : v === null ? '' : JSON.stringify(v)), (s) => {
    try {
      return { value: s.trim() === '' ? '' : (JSON.parse(s) as unknown) };
    } catch {
      return { value: s };
    }
  }, onChange);
  return <input aria-label={`${t('editor.value')}: ${variable.name || n}`} placeholder={t('editor.value')} value={f.text} onChange={(e) => f.set(e.target.value)} />;
}

export function VariablesPanel({ definition, readOnly, change }: { definition: Definition; readOnly: boolean; change: (d: Definition, key?: string) => void }) {
  const { t } = useI18n();
  const list = definition.variables;
  const set = (variables: Variable[], key?: string) => change({ ...definition, variables }, key);
  return (
    <fieldset className="bare rows" disabled={readOnly}>
      <p className="muted">{t('editor.variablesText')}</p>
      {list.map((v, i) => (
        <div key={i} className="rows__row">
          <div className="rows__fields">
            <input aria-label={`${t('common.name')} ${i + 1}`} placeholder={t('common.name')} className="mono" value={v.name} onChange={(e) => set(list.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)), `var${i}.name`)} />
            <input aria-label={`${t('editor.label')} ${i + 1}`} placeholder={t('editor.label')} maxLength={MAX_LABEL} value={v.label ?? ''} onChange={(e) => {
              const { label: _old, ...rest } = v;
              set(list.map((x, k) => (k === i ? (e.target.value ? { ...rest, label: e.target.value } : rest) : x)), `var${i}.label`);
            }} />
            <VariableValue variable={v} n={i + 1} onChange={(value) => set(list.map((x, k) => (k === i ? { ...x, value } : x)), `var${i}.value`)} />
          </div>
          <button type="button" className="icon-btn" aria-label={t('editor.removeRow', { n: i + 1 })} onClick={() => set(list.filter((_, k) => k !== i))}><Trash2 size={15} aria-hidden="true" /></button>
        </div>
      ))}
      <button type="button" className="btn btn--small" onClick={() => set([...list, { name: `var${list.length + 1}`, value: '' }])}><Plus size={14} aria-hidden="true" /> {t('editor.addRow')}</button>
    </fieldset>
  );
}

export function VersionsPanel({ workflow, readOnly, beforeRestore, onRestored }: { workflow: Workflow; readOnly: boolean; beforeRestore: () => Promise<unknown>; onRestored: (w: Workflow) => void }) {
  const { t, dateTime } = useI18n();
  const { data, error } = useLoader(() => api.get<Version[]>(`/workflows/${workflow.id}/versions`), [workflow.id, workflow.publishedNumber]);
  const { busy, error: failed, run } = useAction();
  return (
    <>
      <ErrorNotice error={failed ?? error} />
      {data?.length === 0 && <p className="muted">{t('editor.noVersions')}</p>}
      <ol className="plain-list list">
        {data?.map((v) => (
          <li key={v.id}>
            <strong>{t('editor.version', { n: v.number })}</strong> {v.published && <span className="chip chip--on">{t('editor.versionNow')}</span>}
            <p className="muted">{dateTime(v.createdAt)}{v.createdBy && ` · ${v.createdBy}`} · {t('editor.versionRuns', { count: v.runs })}</p>
            {v.note && <p>{v.note}</p>}
            {!readOnly && <button type="button" className="btn btn--small" disabled={busy} aria-label={`${t('editor.versionRestore')}: ${t('editor.version', { n: v.number })}`} onClick={() => void run(async () => {
              await beforeRestore();
              onRestored(await api.post<Workflow>(`/workflows/${workflow.id}/versions/${v.number}/restore`));
            })}>{t('editor.versionRestore')}</button>}
          </li>
        ))}
      </ol>
    </>
  );
}

const KINDS = ['schedule', 'webhook', 'upload', 'event'] as const;
type Kind = (typeof KINDS)[number];

function TriggerForm({ workflow, trigger, onSaved, onClose }: { workflow: Workflow; trigger: Trigger | null; onSaved: (t: Trigger) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { me } = useAuth();
  const [kind, setKind] = useState<Kind>(trigger?.kind ?? 'schedule');
  const start = trigger?.config ?? {};
  const [name, setName] = useState(trigger?.name ?? '');
  const [cron, setCron] = useState(String(start.cron ?? '0 8 * * 1-5'));
  const [timeZone, setTimeZone] = useState(String(start.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone));
  const [auth, setAuth] = useState(String(start.auth ?? 'signature'));
  const [extensions, setExtensions] = useState(((start.extensions as string[] | undefined) ?? []).join(', '));
  const [type, setType] = useState(String(start.type ?? ''));
  const [source, setSource] = useState(String(start.source ?? ''));
  const [input, setInput] = useState((start.input as Record<string, unknown> | undefined) ?? {});
  const { busy, error, run } = useAction();
  const types = me!.organization!.settings.eventTypes ?? [];
  const startNode = workflow.draft.nodes.find((n) => n.type === 'start')!;
  const fields = ((startNode.config.inputs as { name: string }[] | undefined) ?? []).map((i) => i.name).filter(Boolean);
  const config = { schedule: { cron, timeZone, input }, webhook: { auth, input }, upload: { extensions: extensions.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).map((x) => (x.startsWith('.') ? x : `.${x}`)), input }, event: { type, source, input } }[kind];
  return (
    <Modal title={trigger?.name ?? t('trigger.title')} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          onSaved(trigger ? await api.patch<Trigger>(`/triggers/${trigger.id}`, { name, config }) : await api.post<Trigger>(`/workflows/${workflow.id}/triggers`, { kind, name, config }));
          onClose();
        });
      }}>
        {!trigger && <Field label={t('connections.kind')}>{(p) => <select {...p} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{KINDS.map((k) => <option key={k} value={k}>{t(`trigger.${k}`)}</option>)}</select>}</Field>}
        <Field label={t('common.name')}>{(p) => <input {...p} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {kind === 'schedule' && (
          <>
            <Field label={t('trigger.cron')} hint={t('trigger.cronHint')}>{(p) => <input {...p} required className="mono" value={cron} onChange={(e) => setCron(e.target.value)} />}</Field>
            <Field label={t('trigger.timeZone')}>{(p) => <input {...p} required value={timeZone} onChange={(e) => setTimeZone(e.target.value)} />}</Field>
          </>
        )}
        {kind === 'webhook' && <Field label={t('trigger.auth')}>{(p) => <select {...p} value={auth} onChange={(e) => setAuth(e.target.value)}><option value="signature">{t('trigger.auth.signature')}</option><option value="token">{t('trigger.auth.token')}</option></select>}</Field>}
        {kind === 'upload' && <Field label={t('trigger.extensions')} hint={t('trigger.extensionsHint')} optional>{(p) => <input {...p} value={extensions} onChange={(e) => setExtensions(e.target.value)} />}</Field>}
        {kind === 'event' && (types.length === 0 ? <Notice kind="warning">{t('trigger.noEventTypes')}</Notice> : (
          <>
            <Field label={t('trigger.eventType')}>{(p) => <select {...p} required value={type} onChange={(e) => setType(e.target.value)}><option value="">{t('editor.choose')}</option>{types.map((x) => <option key={x}>{x}</option>)}</select>}</Field>
            <Field label={t('trigger.eventSource')} optional>{(p) => <input {...p} value={source} onChange={(e) => setSource(e.target.value)} />}</Field>
          </>
        ))}
        <ValuesField label={t('trigger.input')} hint={t(`trigger.inputHint.${kind}`)} value={input} onChange={setInput} suggested={fields} source={{ ...suggestions({ nodes: [], edges: [], variables: [] }, startNode, (x) => x.en), item: false }} />
        <ErrorNotice error={error} />
        <div className="row row--end"><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn btn--primary" disabled={busy}>{t('common.save')}</button></div>
      </form>
    </Modal>
  );
}

export function TriggersPanel({ workflow, readOnly }: { workflow: Workflow; readOnly: boolean }) {
  const { t, dateTime } = useI18n();
  const errorText = useErrorText();
  const { data, error, reload } = useLoader(() => api.get<Trigger[]>(`/workflows/${workflow.id}/triggers`), [workflow.id], 30_000);
  const [editing, setEditing] = useState<Trigger | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Trigger | null>(null);
  const [secret, setSecret] = useState<Trigger | null>(null);
  const { busy, error: failed, run } = useAction();
  const saved = (x: Trigger) => {
    if (x.secret) setSecret(x);
    void reload();
  };
  return (
    <>
      <p className="muted">{t('trigger.text')}</p>
      {workflow.publishedNumber === null && <Notice kind="warning">{t('error.not_published')}</Notice>}
      <ErrorNotice error={failed ?? error} />
      {secret?.secret && <SecretOnce label={t('trigger.secret')} secret={secret.secret} note={t('trigger.secretOnce')} />}
      {data?.length === 0 && <p className="muted">{t('trigger.none')}</p>}
      <ul className="plain-list list">
        {data?.map((x) => (
          <li key={x.id}>
            <strong>{x.name}</strong> <span className="chip">{t(`trigger.${x.kind}`)}</span>
            {x.kind === 'schedule' && <p className="mono">{String(x.config.cron)} <span className="muted">{String(x.config.timeZone)}</span></p>}
            {x.path && <p className="mono wrap">{`${location.origin}${x.path}`}</p>}
            {(x.nextRunAt || x.lastRunAt) && <p className="muted">{[x.nextRunAt && t('trigger.next', { time: dateTime(x.nextRunAt) }), x.lastRunAt && t('trigger.last', { time: dateTime(x.lastRunAt) })].filter(Boolean).join(' · ')}</p>}
            {x.lastError && <p className="field__error">{t('trigger.failed', { reason: errorText(x.lastError) })}</p>}
            <Check label={t('common.on')} checked={x.enabled} disabled={readOnly || busy} onChange={(enabled) => void run(async () => {
              await api.patch(`/triggers/${x.id}`, { enabled });
              await reload();
            })} />
            {!readOnly && (
              <div className="row">
                <button type="button" className="btn btn--small" aria-label={`${t('common.edit')}: ${x.name}`} onClick={() => setEditing(x)}>{t('common.edit')}</button>
                {x.kind === 'webhook' && <button type="button" className="btn btn--small" disabled={busy} onClick={() => void run(async () => saved(await api.patch<Trigger>(`/triggers/${x.id}`, { newSecret: true })))}>{t('trigger.newSecret')}</button>}
                <button type="button" className="btn btn--small btn--quiet" aria-label={`${t('common.delete')}: ${x.name}`} onClick={() => setDeleting(x)}>{t('common.delete')}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {!readOnly && <button type="button" className="btn btn--small" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" /> {t('common.add')}</button>}
      {editing && <TriggerForm workflow={workflow} trigger={editing === 'new' ? null : editing} onSaved={saved} onClose={() => setEditing(null)} />}
      {deleting && <Confirm action={t('common.delete')} text={t('common.confirmDelete', { name: deleting.name })} onClose={() => setDeleting(null)} onConfirm={async () => {
        await api.delete(`/triggers/${deleting.id}`);
        await reload();
      }} />}
    </>
  );
}
