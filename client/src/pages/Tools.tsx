import { Plug, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, download, qs } from '../api/client.ts';
import type { List, McpServer, McpTool, ToolCall } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { ToolCallValues, useToolName } from '../components/ToolCall.tsx';
import { Status } from '../components/status.tsx';
import { Card, Check, Confirm, Empty, ErrorNotice, Field, Loading, Modal, PageHeader, Tabs, useAction, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

function ServerForm({ server, onSaved, onClose }: { server: McpServer | null; onSaved: () => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const [v, setV] = useState({ name: server?.name ?? '', url: server?.url ?? '', secret: '' });
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal title={server?.name ?? t('tools.newServer')} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          let inventory: unknown;
          if (file) {
            try {
              inventory = JSON.parse(await file.text());
            } catch {
              throw new ApiError(400, 'json', 'The inventory is not JSON');
            }
          }
          const body = { name: v.name, url: v.url, ...(v.secret ? { secret: v.secret } : {}), ...(inventory ? { inventory } : {}) };
          await (server ? api.patch(`/mcp/servers/${server.id}`, body) : api.post('/mcp/servers', body));
          await onSaved();
          onClose();
        });
      }}>
        <Field label={t('common.name')}>{(p) => <input {...p} required maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <Field label={t('tools.url')} optional={!!file}>{(p) => <input {...p} type="url" required={!file && !server} placeholder="https://mcp.example.com/mcp" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} />}</Field>
        <Field label={t('connections.secret')} optional hint={server?.hasSecret ? t('connections.secretKeep') : undefined}>{(p) => <input {...p} type="password" autoComplete="off" value={v.secret} onChange={(e) => setV({ ...v, secret: e.target.value })} />}</Field>
        <Field label={t('tools.inventory')} hint={t('tools.inventoryHint')}>{(p) => <input {...p} type="file" accept=".json,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}</Field>
        <ErrorNotice error={error} />
        <div className="row row--end"><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn btn--primary" disabled={busy}>{t('common.save')}</button></div>
      </form>
    </Modal>
  );
}

function ToolRow({ tool, change }: { tool: McpTool; change: (id: string, body: Partial<McpTool>) => void }) {
  const { t } = useI18n();
  const { may } = useAuth();
  const locked = !may('admin');
  const where = (k: 'workflow' | 'agent') => (on: boolean) => change(tool.id, { allowedIn: (['workflow', 'agent'] as const).filter((x) => (x === k ? on : tool.allowedIn.includes(x))) });
  const parameters = Object.keys((tool.inputSchema.properties as object | undefined) ?? {});
  return (
    <li className="tool">
      <div>
        <strong>{tool.title || tool.name}</strong> {tool.title && tool.title !== tool.name && <span className="mono muted">{tool.name}</span>}
        {tool.changed && <span className="chip chip--warn">{t('tools.changed')}</span>}
        {tool.missing && <span className="chip chip--warn">{t('tools.missing')}</span>}
        {/* The text comes from the server of someone else: it is shown as text and never followed. */}
        <p className="muted">{tool.description}</p>
        {parameters.length > 0 && <details><summary>{t('tools.parameters')}: {parameters.join(', ')}</summary><pre className="json">{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>}
      </div>
      <div className="tool__switches">
        <Check label={t('tools.enable', { name: tool.title || tool.name })} checked={tool.enabled} disabled={locked || (tool.missing && !tool.enabled)} onChange={(enabled) => change(tool.id, { enabled })} />
        <Check label={t('tools.inWorkflows')} checked={tool.allowedIn.includes('workflow')} disabled={locked} onChange={where('workflow')} />
        <Check label={t('tools.forAgents')} checked={tool.allowedIn.includes('agent')} disabled={locked} onChange={where('agent')} />
        <Check label={t('tools.requireApproval')} checked={tool.requireApproval} disabled={locked} onChange={(requireApproval) => change(tool.id, { requireApproval })} />
      </div>
    </li>
  );
}

function History() {
  const toolName = useToolName();
  const { t, dateTime } = useI18n();
  const [status, setStatus] = useState('');
  const [limit, setLimit] = useState(50);
  const { data, error } = useLoader(() => api.get<List<ToolCall>>(`/tool-calls${qs({ status, limit })}`), [status, limit]);
  return (
    <>
      <div className="filters">
        <select aria-label={t('common.status')} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t('common.status')}: {t('common.all')}</option>
          {(['ok', 'error', 'denied', 'rejected', 'simulated'] as const).map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
        </select>
      </div>
      {error ? <ErrorNotice error={error} /> : !data && <Loading />}
      {data?.items.length === 0 && <Empty>{t('tools.noCalls')}</Empty>}
      <ul className="plain-list list">
        {data?.items.map((c) => (
          <li key={c.id}>
            <details>
              <summary><Status status={c.status} small /> <strong>{toolName(c.tool)}</strong> <span className="muted">{c.agent ? `${c.agent} · ` : ''}{c.workflow} · {dateTime(c.at)}</span></summary>
              <ToolCallValues call={c} />
              <Link to={`/runs/${c.runId}`}>{t('approvals.openRun')}</Link>
            </details>
          </li>
        ))}
      </ul>
      {data && data.total > data.items.length && limit < 200 && <button type="button" className="btn" onClick={() => setLimit(Math.min(200, limit + 50))}>{t('common.more')}</button>}
    </>
  );
}

export function Tools() {
  const { t, dateTime } = useI18n();
  const { may } = useAuth();
  const [tab, setTab] = useState<'servers' | 'history'>('servers');
  const { data, error, reload } = useLoader(() => api.get<McpServer[]>('/mcp/servers'), []);
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null);
  const [deleting, setDeleting] = useState<McpServer | null>(null);
  const { busy, error: failed, run } = useAction();
  const act = (work: () => Promise<unknown>) => void run(async () => {
    await work();
    await reload();
  });
  return (
    <>
      <PageHeader title={t('tools.title')} subtitle={t('tools.subtitle')} actions={may('admin') && <button type="button" className="btn btn--primary" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> {t('tools.newServer')}</button>} />
      <Tabs label={t('tools.title')} value={tab} onChange={setTab} tabs={[{ id: 'servers', label: t('tools.servers') }, { id: 'history', label: t('tools.history') }]} />
      <ErrorNotice error={failed ?? error} />
      {tab === 'history' ? <History /> : (
        <>
          {!data && !error && <Loading />}
          {data?.length === 0 && <Empty icon={<Plug size={32} />}>{t('tools.noServers')}</Empty>}
          {data?.map((s) => (
            <Card key={s.id} title={s.name} actions={may('inspect') && (
              <div className="row">
                {may('admin') && s.url && <button type="button" className="btn btn--small" disabled={busy} onClick={() => act(async () => {
                  const r = await api.post<{ ok: boolean; code?: string; message?: string; details?: unknown }>(`/mcp/servers/${s.id}/refresh`);
                  if (!r.ok) throw new ApiError(502, r.code!, r.message!, r.details);
                })}>{t('tools.refresh')}</button>}
                <button type="button" className="btn btn--small" onClick={() => void run(() => download(`/mcp/servers/${s.id}/inventory`, `${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-inventory.json`))}>{t('tools.exportInventory')}</button>
                {may('admin') && <button type="button" className="btn btn--small" aria-label={`${t('common.edit')}: ${s.name}`} onClick={() => setEditing(s)}>{t('common.edit')}</button>}
                {may('admin') && <button type="button" className="btn btn--small btn--quiet" aria-label={`${t('common.delete')}: ${s.name}`} onClick={() => setDeleting(s)}>{t('common.delete')}</button>}
              </div>
            )}>
              <p className="muted">{s.url ? <span className="mono wrap">{s.url}</span> : t('tools.imported')}{s.refreshedAt && ` · ${t('tools.refreshed', { time: dateTime(s.refreshedAt) })}`}</p>
              <Check label={t('tools.serverOn')} checked={s.enabled} disabled={!may('admin') || busy} onChange={(enabled) => act(() => api.patch(`/mcp/servers/${s.id}`, { enabled }))} />
              {s.instructions && <details><summary>{t('tools.instructions')}</summary><p className="text-value">{s.instructions}</p></details>}
              <ul className="plain-list list">{s.tools.map((x) => <ToolRow key={x.id} tool={x} change={(id, body) => act(() => api.patch(`/mcp/tools/${id}`, body))} />)}</ul>
            </Card>
          ))}
        </>
      )}
      {editing && <ServerForm server={editing === 'new' ? null : editing} onSaved={reload} onClose={() => setEditing(null)} />}
      {deleting && <Confirm action={t('common.delete')} text={t('common.confirmDelete', { name: deleting.name })} onClose={() => setDeleting(null)} onConfirm={async () => {
        await api.delete(`/mcp/servers/${deleting.id}`);
        await reload();
      }} />}
    </>
  );
}
