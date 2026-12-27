import { AI_KINDS, DEFAULT_CONNECTION } from '@awt/shared';
import { Bot, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api/client.ts';
import type { Agent, AgentDefinition, Collection, Connection, McpServer } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Card, Check, Confirm, Empty, ErrorNotice, Field, Loading, Modal, PageHeader, useAction, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

const EMPTY: AgentDefinition = {
  responsibilities: [], instructions: '', connectionId: DEFAULT_CONNECTION, model: '', allowedModels: [], tools: [], collections: [], delegates: [], inputSchema: null, outputSchema: null,
  maxSteps: 8, maxToolCalls: 10, maxTokens: 50_000, timeoutSeconds: 300, approval: 'none',
};
const BUILTIN = ['builtin:calculate', 'builtin:today', 'builtin:read_document'] as const;
const APPROVALS = ['none', 'tools', 'answer', 'all'] as const;
const LIMITS = [['maxSteps', 'agents.maxSteps', 1, 50], ['maxToolCalls', 'agents.maxToolCalls', 0, 100], ['maxTokens', 'agents.maxTokens', 100, 2_000_000], ['timeoutSeconds', 'agents.timeout', 5, 3600]] as const;
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function Choices({ legend, items, chosen, onChange, empty }: { legend: string; items: { id: string; label: string }[]; chosen: string[]; onChange: (v: string[]) => void; empty?: string }) {
  if (items.length === 0 && !empty) return null;
  return (
    <fieldset className="field">
      <legend>{legend}</legend>
      {items.length === 0 && <p className="muted">{empty}</p>}
      {items.map((i) => <Check key={i.id} label={i.label} checked={chosen.includes(i.id)} onChange={(on) => onChange(on ? [...chosen, i.id] : chosen.filter((x) => x !== i.id))} />)}
    </fieldset>
  );
}

function AgentForm({ agent, agents, onSaved, onClose }: { agent: Agent | null; agents: Agent[]; onSaved: () => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const { may } = useAuth();
  const [name, setName] = useState(agent?.name ?? '');
  const [description, setDescription] = useState(agent?.description ?? '');
  const [enabled, setEnabled] = useState(agent?.enabled ?? true);
  const [d, setD] = useState<AgentDefinition>(agent?.definition ?? EMPTY);
  const [texts, setTexts] = useState({
    responsibilities: d.responsibilities.join('\n'), allowedModels: d.allowedModels.join('\n'),
    inputSchema: d.inputSchema ? JSON.stringify(d.inputSchema, null, 2) : '', outputSchema: d.outputSchema ? JSON.stringify(d.outputSchema, null, 2) : '',
  });
  const { data: options } = useLoader(async () => {
    const [connections, servers, collections] = await Promise.all([api.get<Connection[]>('/connections'), api.get<McpServer[]>('/mcp/servers'), api.get<Collection[]>('/collections')]);
    return { connections: connections.filter((c) => AI_KINDS.includes(c.kind)), collections, tools: servers.flatMap((s) => s.tools.filter((x) => (x.enabled && x.allowedIn.includes('agent')) || d.tools.includes(x.id)).map((x) => ({ id: x.id, label: `${s.name}: ${x.title || x.name}${x.enabled && s.enabled ? '' : ` (${t('common.off')})`}` }))) };
  }, []);
  const { busy, error, run } = useAction();
  const schema = (s: string): Record<string, unknown> | null | undefined => {
    if (!s.trim()) return null;
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  const set = (part: Partial<AgentDefinition>) => setD({ ...d, ...part });
  const [input, output] = [schema(texts.inputSchema), schema(texts.outputSchema)];
  const readOnly = !may('edit');
  const save = () =>
    run(async () => {
      const definition = { ...d, responsibilities: lines(texts.responsibilities), allowedModels: lines(texts.allowedModels), inputSchema: input ?? null, outputSchema: output ?? null };
      const body = { name, description, enabled, definition };
      await (agent ? api.put(`/agents/${agent.id}`, body) : api.post('/agents', body));
      await onSaved();
      onClose();
    });
  return (
    <Modal title={agent?.name ?? t('agents.new')} onClose={onClose} wide>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (input !== undefined && output !== undefined) void save();
      }}>
        <fieldset disabled={readOnly} className="bare">
          <div className="grid-2">
            <Field label={t('common.name')}>{(p) => <input {...p} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
            <Field label={t('common.description')} optional>{(p) => <input {...p} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
          </div>
          <Field label={t('agents.responsibilities')} hint={t('common.oneLine')} optional>{(p) => <textarea {...p} rows={3} value={texts.responsibilities} onChange={(e) => setTexts({ ...texts, responsibilities: e.target.value })} />}</Field>
          <Field label={t('agents.instructions')} optional>{(p) => <textarea {...p} rows={5} maxLength={20_000} value={d.instructions} onChange={(e) => set({ instructions: e.target.value })} />}</Field>
          <div className="grid-2">
            <Field label={t('nav.connections')}>
              {(p) => <select {...p} value={d.connectionId} onChange={(e) => set({ connectionId: e.target.value })}>
                <option value={DEFAULT_CONNECTION}>{t('editor.defaultConnection')}</option>
                {options?.connections.map((c) => <option key={c.id} value={c.id}>{c.enabled ? c.name : t('editor.disabledChoice', { name: c.name })}</option>)}
              </select>}
            </Field>
            <Field label={t('agents.model')} hint={t('agents.modelHint')} optional>{(p) => <input {...p} value={d.model} onChange={(e) => set({ model: e.target.value })} />}</Field>
          </div>
          <Field label={t('agents.allowedModels')} hint={t('common.oneLine')} optional>{(p) => <textarea {...p} rows={2} value={texts.allowedModels} onChange={(e) => setTexts({ ...texts, allowedModels: e.target.value })} />}</Field>
          <div className="grid-2">
            <Choices legend={t('agents.tools')} items={[...BUILTIN.map((id) => ({ id: id as string, label: t(`tool.${id}`) })), ...(options?.tools ?? [])]} chosen={d.tools} onChange={(tools) => set({ tools })} />
            <div>
              <Choices legend={t('agents.collections')} items={(options?.collections ?? []).map((c) => ({ id: c.id, label: c.name }))} chosen={d.collections} onChange={(collections) => set({ collections })} />
              <Choices legend={t('agents.delegates')} items={agents.filter((a) => a.id !== agent?.id).map((a) => ({ id: a.id, label: a.name }))} chosen={d.delegates} onChange={(delegates) => set({ delegates })} />
            </div>
          </div>
          <fieldset className="field">
            <legend>{t('agents.budget')}</legend>
            <div className="grid-4">
              {LIMITS.map(([k, label, min, max]) => <Field key={k} label={t(label)}>{(p) => <input {...p} type="number" required min={min} max={max} value={Number.isNaN(d[k]) ? '' : d[k]} onChange={(e) => set({ [k]: e.target.valueAsNumber })} />}</Field>)}
            </div>
          </fieldset>
          <Field label={t('agents.approval')}>
            {(p) => <select {...p} value={d.approval} onChange={(e) => set({ approval: e.target.value as AgentDefinition['approval'] })}>{APPROVALS.map((a) => <option key={a} value={a}>{t(`agents.approval.${a}`)}</option>)}</select>}
          </Field>
          <div className="grid-2">
            <Field label={t('agents.inputSchema')} optional error={input === undefined ? t('editor.badJson') : undefined}>{(p) => <textarea {...p} rows={5} className="mono" spellCheck={false} value={texts.inputSchema} onChange={(e) => setTexts({ ...texts, inputSchema: e.target.value })} />}</Field>
            <Field label={t('agents.outputSchema')} optional error={output === undefined ? t('editor.badJson') : undefined}>{(p) => <textarea {...p} rows={5} className="mono" spellCheck={false} value={texts.outputSchema} onChange={(e) => setTexts({ ...texts, outputSchema: e.target.value })} />}</Field>
          </div>
          <Check label={t('agents.enabled')} checked={enabled} onChange={setEnabled} hint={agent ? t('agents.runsNote') : undefined} />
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

export function Agents() {
  const { t, number } = useI18n();
  const { may } = useAuth();
  const { data, error, reload } = useLoader(() => api.get<Agent[]>('/agents'), []);
  const [editing, setEditing] = useState<Agent | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Agent | null>(null);
  return (
    <>
      <PageHeader title={t('agents.title')} subtitle={t('agents.subtitle')} actions={may('edit') && <button type="button" className="btn btn--primary" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> {t('agents.new')}</button>} />
      {error ? <ErrorNotice error={error} retry={() => void reload()} /> : !data && <Loading />}
      {data?.length === 0 && <Empty icon={<Bot size={32} />}>{t('agents.empty')}</Empty>}
      <div className="cards">
        {data?.map((a) => (
          <Card key={a.id} title={a.name} className={a.enabled ? '' : 'card--off'}>
            <p className="muted">{a.description}</p>
            {a.definition.responsibilities.length > 0 && <ul className="bullets">{a.definition.responsibilities.slice(0, 4).map((r) => <li key={r}>{r}</li>)}</ul>}
            <div className="chips">
              <span className={a.enabled ? 'chip chip--on' : 'chip'}>{t(a.enabled ? 'common.on' : 'common.off')}</span>
              <span className="chip">{t('agents.toolCount', { count: a.definition.tools.length + a.definition.collections.length })}</span>
              <span className="chip">{t('agents.maxTokens')}: {number(a.definition.maxTokens)}</span>
              {a.definition.approval !== 'none' && <span className="chip chip--warn">{t('agents.approval')}: {t(`agents.approval.${a.definition.approval}`)}</span>}
              <span className="chip">{t('agents.revision', { n: a.revision })}</span>
            </div>
            <div className="row">
              <button type="button" className="btn btn--small" aria-label={`${t(may('edit') ? 'common.edit' : 'templates.preview')}: ${a.name}`} onClick={() => setEditing(a)}>{t(may('edit') ? 'common.edit' : 'templates.preview')}</button>
              {may('edit') && <button type="button" className="btn btn--small btn--quiet" aria-label={`${t('common.delete')}: ${a.name}`} onClick={() => setDeleting(a)}>{t('common.delete')}</button>}
            </div>
          </Card>
        ))}
      </div>
      {editing && <AgentForm agent={editing === 'new' ? null : editing} agents={data ?? []} onSaved={reload} onClose={() => setEditing(null)} />}
      {deleting && <Confirm action={t('common.delete')} text={t('common.confirmDelete', { name: deleting.name })} onClose={() => setDeleting(null)} onConfirm={async () => {
        await api.delete(`/agents/${deleting.id}`);
        await reload();
      }} />}
    </>
  );
}
