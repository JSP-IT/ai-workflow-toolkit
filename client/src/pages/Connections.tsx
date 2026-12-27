import { AI_KINDS, type ConnectionKind } from '@awt/shared';
import { Cable, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api/client.ts';
import type { Connection } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Card, Check, Confirm, Empty, ErrorNotice, Field, Loading, Modal, Notice, PageHeader, ProblemText, useAction, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

const KINDS: ConnectionKind[] = ['ollama', 'openai', 'confidentialpath', 'distributed-ai', 'http', 'webhook', 'security-audit', 'rag-quality', 'rag', 'mock'];
const AI_FIELDS = ['baseUrl', 'defaultModel', 'embeddingModel', 'allowedModels', 'priceIn', 'priceOut'];
/** The settings of each kind. The server checks the same. */
const FIELDS: Record<ConnectionKind, string[]> = {
  mock: ['delayMs'], ollama: AI_FIELDS, openai: AI_FIELDS, confidentialpath: [...AI_FIELDS, 'dataClassification'], 'distributed-ai': [...AI_FIELDS, 'dataClassification'],
  http: ['baseUrl', 'allowedMethods', 'authHeader', 'authPrefix'], webhook: ['url'], rag: ['url'], 'security-audit': ['baseUrl'], 'rag-quality': ['baseUrl'],
};
const EXAMPLE: Partial<Record<ConnectionKind, string>> = { ollama: 'http://ollama:11434', openai: 'https://api.example.com/v1', http: 'https://api.example.com', webhook: 'https://example.com/hooks/in', rag: 'https://rag.example.com/evaluate', 'security-audit': 'https://audit.example.com', 'rag-quality': 'https://quality.example.com' };
const NUMBERS = new Set(['priceIn', 'priceOut', 'delayMs']);
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const isAi = (k: ConnectionKind) => AI_KINDS.includes(k);

function ConnectionForm({ connection, onSaved, onClose }: { connection: Connection | null; onSaved: () => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const readOnly = !useAuth().may('admin');
  const [kind, setKind] = useState<ConnectionKind>(connection?.kind ?? 'ollama');
  const [name, setName] = useState(connection?.name ?? '');
  const [config, setConfig] = useState<Record<string, unknown>>(connection?.config ?? {});
  const [secret, setSecret] = useState('');
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [requireApproval, setRequireApproval] = useState(connection?.requireApproval ?? false);
  const { busy, error, run } = useAction();
  const text = (k: string) => (Array.isArray(config[k]) ? (config[k] as string[]).join('\n') : config[k] === undefined ? '' : String(config[k]));
  const save = () =>
    run(async () => {
      const clean: Record<string, unknown> = connection?.config.headers ? { headers: connection.config.headers } : {};
      for (const k of FIELDS[kind]) {
        const v = config[k];
        if (k === 'allowedModels') clean[k] = text(k).split('\n').map((x) => x.trim()).filter(Boolean);
        else if (k === 'authPrefix') clean[k] = v ?? 'Bearer ';
        else if (v !== undefined && v !== '') clean[k] = NUMBERS.has(k) ? Number(String(v).replace(',', '.')) : v;
      }
      const body = { name, config: clean, enabled, requireApproval, ...(secret ? { secret } : {}) };
      if (connection) await api.patch(`/connections/${connection.id}`, body);
      else await api.post('/connections', { ...body, kind });
      await onSaved();
      onClose();
    });
  return (
    <Modal title={connection?.name ?? t('connections.new')} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!readOnly) void save();
      }}>
        <fieldset className="plain" disabled={readOnly}>
        {!connection && (
          <Field label={t('connections.kind')}>
            {(p) => <select {...p} value={kind} onChange={(e) => {
              setKind(e.target.value as ConnectionKind);
              setConfig({});
            }}>{KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}</select>}
          </Field>
        )}
        <Field label={t('common.name')}>{(p) => <input {...p} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {FIELDS[kind].map((k) => {
          const set = (v: unknown) => setConfig({ ...config, [k]: v });
          const label = t(`connections.${k}` as 'connections.url');
          if (k === 'allowedMethods') {
            const chosen = (config[k] as string[] | undefined) ?? ['GET'];
            return (
              <fieldset key={k} className="field">
                <legend>{label}</legend>
                <div className="row">{METHODS.map((m) => <Check key={m} label={m} checked={chosen.includes(m)} onChange={(on) => set(METHODS.filter((x) => (x === m ? on : chosen.includes(x))))} />)}</div>
              </fieldset>
            );
          }
          if (k === 'dataClassification') {
            return (
              <Field key={k} label={label} optional>
                {(p) => <select {...p} value={text(k)} onChange={(e) => set(e.target.value)}><option value="">–</option>{(['public', 'internal', 'confidential', 'restricted'] as const).map((c) => <option key={c} value={c}>{t(`connections.class.${c}`)}</option>)}</select>}
              </Field>
            );
          }
          const address = k === 'baseUrl' || k === 'url';
          return (
            <Field key={k} label={label} optional={!address && k !== 'authHeader' && k !== 'authPrefix'} hint={k === 'allowedModels' ? t('connections.allowedModelsHint') : undefined}>
              {(p) => k === 'allowedModels'
                ? <textarea {...p} rows={2} value={text(k)} onChange={(e) => set(e.target.value.split('\n'))} />
                : <input {...p} value={k === 'authHeader' && config[k] === undefined ? 'Authorization' : k === 'authPrefix' && config[k] === undefined ? 'Bearer ' : text(k)} {...(address ? { type: 'url', required: true, placeholder: EXAMPLE[kind] ?? 'https://' } : {})} {...(NUMBERS.has(k) ? { inputMode: 'decimal' as const } : {})} onChange={(e) => set(e.target.value)} />}
            </Field>
          );
        })}
        {kind !== 'mock' && !readOnly && (
          <Field label={t(kind === 'webhook' || kind === 'security-audit' || kind === 'rag-quality' ? `connections.secret.${kind}` : 'connections.secret')} optional={kind !== 'webhook' && kind !== 'security-audit' && kind !== 'rag-quality'} hint={connection?.hasSecret ? t('connections.secretKeep') : undefined}>
            {(p) => <input {...p} type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />}
          </Field>
        )}
        {!isAi(kind) && kind !== 'rag' && <Check label={t('connections.requireApproval')} checked={requireApproval} onChange={setRequireApproval} />}
        <Check label={t('connections.enabled')} checked={enabled} onChange={setEnabled} />
        </fieldset>
        <ErrorNotice error={error} />
        <div className="row row--end">
          <button type="button" className="btn" onClick={onClose}>{t(readOnly ? 'common.close' : 'common.cancel')}</button>
          {!readOnly && <button className="btn btn--primary" disabled={busy}>{t('common.save')}</button>}
        </div>
      </form>
    </Modal>
  );
}

function Test({ connection }: { connection: Connection }) {
  const { t, dateTime } = useI18n();
  const [result, setResult] = useState<{ ok: boolean; models?: string[]; expiresAt?: string | null; code?: string; message?: string; details?: unknown } | null>(null);
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="btn btn--small" disabled={busy} aria-label={`${t('connections.test')}: ${connection.name}`} onClick={() => void run(async () => setResult(await api.post(`/connections/${connection.id}/test`)))}>{t('connections.test')}</button>
      <ErrorNotice error={error} />
      {result && <Notice kind={result.ok ? 'success' : 'error'}>{result.ok ? <p>{result.expiresAt ? t('connections.testOkUntil', { date: dateTime(result.expiresAt) }) : result.expiresAt === null ? t('connections.testOkPlain') : t('connections.testOk', { models: result.models?.slice(0, 10).join(', ') || '–' })}</p> : <ProblemText problem={{ code: result.code!, message: result.message!, details: result.details }} />}</Notice>}
    </>
  );
}

export function Connections() {
  const { t } = useI18n();
  const { may, me, refresh } = useAuth();
  const { data, error, reload } = useLoader(() => api.get<Connection[]>('/connections'), []);
  const [editing, setEditing] = useState<Connection | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Connection | null>(null);
  const { busy, error: failed, run } = useAction();
  const byDefault = me!.organization!.settings.defaultConnectionId;
  return (
    <>
      <PageHeader title={t('connections.title')} subtitle={t('connections.subtitle')} actions={may('admin') && <button type="button" className="btn btn--primary" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> {t('connections.new')}</button>} />
      <ErrorNotice error={failed ?? error} />
      {!data && !error && <Loading />}
      {data?.length === 0 && <Empty icon={<Cable size={32} />}>{t('common.none')}</Empty>}
      <div className="cards">
        {data?.map((c) => (
          <Card key={c.id} title={c.name} className={c.enabled ? '' : 'card--off'}>
            <p className="muted">{t(`kind.${c.kind}`)}</p>
            {(c.config.baseUrl ?? c.config.url) ? <p className="mono wrap">{String(c.config.baseUrl ?? c.config.url)}</p> : null}
            {c.config.defaultModel ? <p>{t('connections.defaultModel')}: <span className="mono">{String(c.config.defaultModel)}</span></p> : null}
            <div className="chips">
              <span className={c.enabled ? 'chip chip--on' : 'chip'}>{t(c.enabled ? 'common.on' : 'common.off')}</span>
              {c.id === byDefault && <span className="chip chip--on">{t('connections.default')}</span>}
              {c.hasSecret && <span className="chip">{t('connections.hasSecret')}</span>}
              {c.requireApproval && <span className="chip">{t('tools.requireApproval')}</span>}
            </div>
            {may('inspect') && !may('admin') && <button type="button" className="btn btn--small" aria-label={`${t('connections.look')}: ${c.name}`} onClick={() => setEditing(c)}>{t('connections.look')}</button>}
            {may('admin') && (
              <div className="row">
                {(isAi(c.kind) || c.kind === 'rag-quality') && <Test connection={c} />}
                <button type="button" className="btn btn--small" aria-label={`${t('common.edit')}: ${c.name}`} onClick={() => setEditing(c)}>{t('common.edit')}</button>
                {isAi(c.kind) && c.enabled && c.id !== byDefault && <button type="button" className="btn btn--small" disabled={busy} aria-label={`${t('connections.makeDefault')}: ${c.name}`} onClick={() => void run(async () => {
                  await api.patch('/settings', { defaultConnectionId: c.id });
                  await refresh();
                })}>{t('connections.makeDefault')}</button>}
                <button type="button" className="btn btn--small btn--quiet" aria-label={`${t('common.delete')}: ${c.name}`} onClick={() => setDeleting(c)}>{t('common.delete')}</button>
              </div>
            )}
          </Card>
        ))}
      </div>
      {editing && <ConnectionForm connection={editing === 'new' ? null : editing} onSaved={reload} onClose={() => setEditing(null)} />}
      {deleting && <Confirm action={t('common.delete')} text={t('common.confirmDelete', { name: deleting.name })} onClose={() => setDeleting(null)} onConfirm={async () => {
        await api.delete(`/connections/${deleting.id}`);
        await reload();
      }} />}
    </>
  );
}
