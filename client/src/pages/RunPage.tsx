import { choiceOf, labelAt, nameOf, type Definition, type Labels } from '@awt/shared';
import { ReactFlowProvider } from '@xyflow/react';
import { Ban, Eye, EyeOff, Pause, Play, RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, download } from '../api/client.ts';
import type { Approval, List, Run, RunEvent, Step } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { NodeIcon } from '../components/NodeIcon.tsx';
import { ToolCallValues, useToolName } from '../components/ToolCall.tsx';
import { Status } from '../components/status.tsx';
import { Card, Confirm, ErrorNotice, Loading, Notice, PageHeader, ProblemText, useAction, useErrorText, useLoader, ValueView, type Names } from '../components/ui.tsx';
import { Canvas } from '../editor/Canvas.tsx';
import { useI18n, type MessageKey } from '../i18n/index.tsx';
import { useFileSize } from './Documents.tsx';
import { runSeconds } from './Runs.tsx';

/** The labels that the workflow gives. */
const given = (labels: Labels): Names => ({ field: (path) => labelAt(labels, path, '') || null });

const isLive = (r: Run) => ['running', 'waiting', 'paused'].includes(r.status);

function StepDetail({ step, run }: { step: Step; run: Run }) {
  const { t, duration, number, dateTime, text } = useI18n();
  const toolName = useToolName();
  const calls = run.toolCalls.filter((c) => c.stepId === step.id);
  const names = (side: 'input' | 'output'): Names => {
    const labels = run.labels.steps[step.nodeId]?.[side];
    const repeats = !!run.definition.nodes.find((n) => n.id === step.nodeId)?.settings?.forEach;
    return {
      field: (path) => {
        const word = nameOf(step.type, side, path, repeats);
        return word ? text(word) : labelAt(labels, path, '') || null;
      },
      // A list can have names of fields in it, for example those that were not found.
      value: (path, value) => {
        const word = choiceOf(step.type, side, path, value, repeats);
        return word ? text(word) : labelAt(labels, `${path}.${value}`, '') || null;
      },
    };
  };
  const seconds = step.startedAt && step.finishedAt ? (new Date(step.finishedAt).getTime() - new Date(step.startedAt).getTime()) / 1000 : null;
  return (
    <>
      <div className="config__title"><NodeIcon type={step.type} size={18} /><div><h2>{step.name}</h2><Status status={step.status} small /></div></div>
      <p className="muted">
        {[step.startedAt && dateTime(step.startedAt), seconds !== null && duration(seconds), step.attempt > 1 && t('run.attempt', { n: step.attempt })].filter(Boolean).join(' · ')}
      </p>
      {step.childRunId && <p><Link to={`/runs/${step.childRunId}`}>{t('run.child')}</Link></p>}
      {step.error && <><h3>{t('run.error')}</h3><ProblemText problem={step.error} /></>}
      {step.model !== null && <p>{t('run.model')}: {step.model ? <span className="mono">{step.model}</span> : step.provider && t(`kind.${step.provider}`)}</p>}
      {step.tokensIn + step.tokensOut > 0 && <p>{t('run.tokensLabel')}: {t('run.tokens', { in: step.tokensIn, out: step.tokensOut })}{step.cost !== null && ` · ${t('run.cost')}: ${number(step.cost, 4)}`}</p>}
      <h3>{t('run.input')}</h3><ValueView value={step.input} names={names('input')} />
      <h3>{t('run.output')}</h3><ValueView value={step.output} names={names('output')} />
      {calls.length > 0 && (
        <>
          <h3>{t('run.toolCalls')}</h3>
          <ul className="plain-list list">
            {calls.map((c) => <li key={c.id}><details><summary><Status status={c.status} small /> <strong>{toolName(c.tool)}</strong> {c.agent && <span className="muted">{c.agent}</span>}</summary><ToolCallValues call={c} /></details></li>)}
          </ul>
        </>
      )}
    </>
  );
}

function Timeline({ run, select }: { run: Run; select: (nodeId: string) => void }) {
  const { t, maybe, time } = useI18n();
  const errorText = useErrorText();
  const steps = new Map(run.steps.map((s) => [s.id, s]));
  const words = (e: RunEvent) => {
    const vars = Object.fromEntries(Object.entries(e.data).filter((x): x is [string, string | number] => typeof x[1] === 'string' || typeof x[1] === 'number'));
    if (vars.tool) vars.tool = maybe(`tool.${vars.tool}`) ?? vars.tool;
    return (e.type === 'step_waiting' && maybe(`event.step_waiting.${String(e.data.for)}`)) || maybe(`event.${e.type}`, vars) || e.type;
  };
  return (
    <ol className="timeline">
      {run.events.map((e) => {
        const step = e.stepId ? steps.get(e.stepId) : undefined;
        const code = typeof e.data.code === 'string' ? e.data.code : null;
        const tone = /failed|denied|rejected|expired|budget/.test(e.type) ? 'bad' : /succeeded|approved/.test(e.type) ? 'good' : 'quiet';
        return (
          <li key={e.id} className={`timeline__${tone}`}>
            <time dateTime={e.at}>{time(e.at)}</time>
            <span>
              {step && <button type="button" className="link" onClick={() => select(step.nodeId)}>{step.name}</button>}{step && ': '}{words(e)}
              {typeof e.data.items === 'number' && e.type.startsWith('approval_') && <span className="muted"> ({t('event.approval_items', { approvedItems: Number(e.data.approvedItems), items: e.data.items })})</span>}
              {code && <span className="muted"> ({errorText(code)})</span>}
              {typeof e.data.comment === 'string' && e.data.comment && <span className="muted"> “{e.data.comment}”</span>}
            </span>
          </li>
        );
      })}
      {run.events.length === 0 && <li>{t('common.none')}</li>}
    </ol>
  );
}

const EMPTY: Definition = { nodes: [], edges: [], variables: [] };

export default function RunPage() {
  const { t, dateTime, duration, number } = useI18n();
  const { may } = useAuth();
  const { id } = useParams();
  const navigate = useNavigate();
  const size = useFileSize();
  const [reveal, setReveal] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // Every look at the hidden values is written to the audit log, so that view does not refresh by itself.
  const { data: run, error, reload } = useLoader(() => api.get<Run>(`/runs/${id}${reveal ? '?reveal=true' : ''}`), [id, reveal], (r) => (r && isLive(r) && !reveal ? (r.status === 'running' ? 1000 : 4000) : null));
  const waiting = run?.status === 'waiting' || run?.status === 'running';
  const { data: approvals } = useLoader(() => (waiting ? api.get<List<Approval>>('/approvals?limit=200') : Promise.resolve(null)), [waiting, id, run?.events.length]);
  const pending = approvals?.items.filter((a) => a.runId === id) ?? [];
  const { busy, error: failed, run: act } = useAction();
  const definition = run?.definition ?? EMPTY;
  const shape = JSON.stringify(definition);
  // The same drawing for every refresh, so that the canvas does not jump.
  const drawing = useMemo(() => JSON.parse(shape) as Definition, [shape]);
  const statuses = useMemo(() => Object.fromEntries((run?.definition.nodes ?? []).map((n) => [n.id, run?.steps.find((s) => s.nodeId === n.id)?.status ?? 'pending'])), [run]);
  if (error && !run) return <ErrorNotice error={error} retry={() => void reload()} />;
  if (!run) return <Loading />;
  const step = run.steps.find((s) => s.nodeId === selected);
  const control = (action: 'pause' | 'resume' | 'cancel') => () => act(async () => {
    await api.post(`/runs/${run.id}/${action}`);
    await reload();
  });
  return (
    <>
      <PageHeader
        title={<Link to={`/workflows/${run.workflowId}`} className="plain-link">{run.workflow}</Link>}
        subtitle={
          <>
            <Status status={run.status} /> {run.test ? t('run.testVersion') : t('run.version', { n: run.version })}{run.dryRun && ` · ${t('run.dryRun')}`} · {dateTime(run.startedAt)} · {duration(runSeconds(run))} · {t(`source.${run.source}` as MessageKey)}{run.startedBy && ` (${run.startedBy})`}
            {run.tokens > 0 && ` · ${t('run.tokensLabel')}: ${number(run.tokens)}`}{run.cost !== null && ` · ${t('run.cost')}: ${number(run.cost, 4)}`}
          </>
        }
        actions={
          <>
            {may('run') && !run.parentRunId && run.status !== 'paused' && isLive(run) && <button type="button" className="btn btn--small" disabled={busy} onClick={() => void control('pause')()}><Pause size={15} aria-hidden="true" /> {t('run.pause')}</button>}
            {may('run') && run.status === 'paused' && <button type="button" className="btn btn--small" disabled={busy} onClick={() => void control('resume')()}><Play size={15} aria-hidden="true" /> {t('run.resume')}</button>}
            {may('run') && !run.parentRunId && isLive(run) && <button type="button" className="btn btn--small" onClick={() => setCancelling(true)}><Ban size={15} aria-hidden="true" /> {t('run.cancel')}</button>}
            {may('run') && !run.parentRunId && (run.status === 'failed' || run.status === 'cancelled') && <button type="button" className="btn btn--small btn--primary" title={t('run.retryHelp')} disabled={busy} onClick={() => void act(async () => {
              const r = await api.post<{ id: string }>(`/runs/${run.id}/retry`);
              await navigate(`/runs/${r.id}`);
            })}><RotateCcw size={15} aria-hidden="true" /> {t('run.retry')}</button>}
            {may('reveal') && <button type="button" className="btn btn--small" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />} {t(reveal ? 'run.hide' : 'run.reveal')}</button>}
          </>
        }
      />
      <ErrorNotice error={failed} />
      {(run.parentRunId || run.retryOf) && <p>{run.parentRunId && <Link to={`/runs/${run.parentRunId}`}>{t('run.parent')}</Link>} {run.retryOf && <Link to={`/runs/${run.retryOf}`}>{t('run.retryOf')}</Link>}</p>}
      {pending.length > 0 && <Notice kind="warning"><p>{t('run.waitingFor')}</p>{pending.map((a) => <Link key={a.id} className="btn btn--small" to={`/approvals/${a.id}`}>{t('run.decide')}: {a.title}</Link>)}</Notice>}
      {run.error && <Notice kind="error"><ProblemText problem={run.error} /></Notice>}
      <div className="run-grid">
        <section className="run-canvas card" aria-label={t('run.progress')}>
          <ReactFlowProvider><Canvas key={run.id} focus={run.steps.find((s) => ['waiting', 'running', 'failed', 'retrying'].includes(s.status))?.nodeId} definition={drawing} selected={selected} onSelect={select} statuses={statuses} readOnly /></ReactFlowProvider>
        </section>
        <section className="card run-detail" aria-label={t('run.steps')}>
          <select aria-label={t('run.steps')} value={selected ?? ''} onChange={(e) => select(e.target.value || null)}>
            <option value="">{t('run.whole')}</option>
            {run.steps.map((s) => <option key={s.id} value={s.nodeId}>{s.name}</option>)}
          </select>
          {step ? <StepDetail step={step} run={run} /> : (
            <>
              <h3>{t('run.output')}</h3><ValueView value={run.output} names={given(run.labels.output)} />
              <h3>{t('run.input')}</h3><ValueView value={run.input} names={given(run.labels.input)} />
              {!!run.variables && Object.keys(run.variables).length > 0 && <><h3>{t('run.variables')}</h3><ValueView value={run.variables} names={given(run.labels.variables)} /></>}
              {run.documents.length > 0 && <><h3>{t('run.documents')}</h3><ul className="plain-list list">{run.documents.map((d) => <li key={d.id}>{may('run') ? <button type="button" className="link" onClick={() => void act(() => download(`/documents/${d.id}/content`, d.name))}>{d.name}</button> : d.name} <span className="muted">{size(d.size)}</span></li>)}</ul></>}
              <p className="muted">{t('run.selectStep')}</p>
            </>
          )}
          <p className="muted small">{t(run.revealed ? 'run.revealed' : 'run.redacted')}</p>
        </section>
      </div>
      <Card title={t('run.timeline')}><Timeline run={run} select={select} /></Card>
      {cancelling && <Confirm action={t('run.cancel')} text={t('run.cancelConfirm')} onClose={() => setCancelling(false)} onConfirm={async () => {
        await api.post(`/runs/${run.id}/cancel`);
        await reload();
      }} />}
    </>
  );
}
