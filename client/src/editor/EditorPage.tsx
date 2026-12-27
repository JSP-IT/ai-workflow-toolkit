import { hasErrors, validateDefinition, type Definition, type Issue, type NodeType, type Resources } from '@awt/shared';
import { nodeType } from '@awt/shared';
import { ReactFlowProvider } from '@xyflow/react';
import { AlertCircle, AlertTriangle, LayoutGrid, Library as LibraryIcon, PanelRight, Play, Redo2, Rocket, FlaskConical, Undo2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError } from '../api/client.ts';
import type { Agent, Collection, Connection, McpServer, Run, Workflow, WorkflowSummary } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { RunDialog } from '../components/RunForm.tsx';
import { Status } from '../components/status.tsx';
import { ErrorNotice, Field, Flash, Loading, Modal, Notice, Tabs, useAction, useFlash, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';
import { Canvas } from './Canvas.tsx';
import { ConfigPanel, useIssueText } from './ConfigPanel.tsx';
import { toolIsOn, type Choices } from './fields.tsx';
import { Library } from './Library.tsx';
import { addNode, connect, historyReducer, newHistory, removeParts, tidy } from './model.ts';
import { DetailsPanel, TriggersPanel, VariablesPanel, VersionsPanel } from './panels.tsx';

type Saving = 'saved' | 'unsaved' | 'saving' | 'failed' | 'conflict';
type Panel = 'problems' | 'details' | 'variables' | 'triggers' | 'versions';

const resourcesOf = (c: Choices): Resources => ({
  connections: c.connections,
  agents: c.agents,
  workflows: c.workflows.filter((w) => w.publishedNumber !== null && !w.archived).map((w) => ({ id: w.id, enabled: true })),
  collections: c.collections.map((x) => ({ id: x.id, enabled: true })),
  tools: c.servers.flatMap((s) => s.tools.map((x) => ({ id: x.id, enabled: toolIsOn(s, x) }))),
});

/**
 * Saves the draft a moment after the last change, one save at a time. The revision tells the server which draft was
 * changed, so two people cannot overwrite each other without noticing.
 */
function useAutosave(id: string, first: Workflow, present: Definition, active: boolean) {
  const [state, setState] = useState<Saving>('saved');
  const [error, setError] = useState<unknown>(null);
  const saved = useRef(present);
  const revision = useRef(first.revision);
  const latest = useRef(present);
  const running = useRef<Promise<void> | null>(null);
  const stopped = useRef(false);
  useEffect(() => {
    latest.current = present;
  });

  /** Resolves when the newest draft is on the server. */
  const flush = useCallback(async (): Promise<void> => {
    while (running.current) await running.current.catch(() => undefined);
    if (saved.current === latest.current) return;
    if (stopped.current) throw new ApiError(409, 'revision', 'The draft has been changed elsewhere');
    const sending = latest.current;
    setState('saving');
    running.current = api
      .put<{ revision: number }>(`/workflows/${id}/draft`, { revision: revision.current, definition: sending })
      .then((r) => {
        revision.current = r.revision;
        saved.current = sending;
        setError(null);
        setState(latest.current === sending ? 'saved' : 'unsaved');
      })
      .catch((err: unknown) => {
        const conflict = err instanceof ApiError && err.code === 'revision';
        stopped.current = conflict;
        setError(err);
        setState(conflict ? 'conflict' : 'failed');
        throw err;
      })
      .finally(() => {
        running.current = null;
      });
    await running.current;
    if (saved.current !== latest.current) await flush();
  }, [id]);

  useEffect(() => {
    if (!active || stopped.current) return;
    if (present === saved.current) {
      // The change was undone before it was sent. A save that is on its way tells its own result.
      if (!running.current) setState('saved');
      return;
    }
    setState('unsaved');
    const timer = setTimeout(() => void flush().catch(() => undefined), 800);
    return () => clearTimeout(timer);
  }, [present, active, flush]);
  // A change is not lost when the person goes to another page of the application or closes the browser.
  useEffect(() => () => void flush().catch(() => undefined), [flush]);
  useEffect(() => {
    if (state === 'saved') return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [state]);

  return {
    state,
    error,
    flush,
    /** The server has this draft now, for example after an earlier version was restored. */
    accept: (w: Workflow, definition: Definition) => {
      stopped.current = false;
      revision.current = w.revision;
      saved.current = definition;
      latest.current = definition;
      setError(null);
      setState('saved');
    },
    /** Writes over the changes of someone else, when the person has chosen so. */
    overwrite: async () => {
      revision.current = (await api.get<Workflow>(`/workflows/${id}`)).revision;
      stopped.current = false;
      await flush();
    },
  };
}

function Problems({ issues, definition, select }: { issues: Issue[]; definition: Definition; select: (id: string | null) => void }) {
  const { t } = useI18n();
  const issueText = useIssueText();
  if (issues.length === 0) return <p className="muted">{t('editor.noProblems')}</p>;
  return (
    <ul className="plain-list list">
      {[...issues].sort((a, b) => a.severity.localeCompare(b.severity)).map((i, k) => {
        const node = definition.nodes.find((n) => n.id === i.nodeId);
        const body = <>{i.severity === 'error' ? <AlertCircle className="step__problem--error" size={15} aria-hidden="true" /> : <AlertTriangle className="step__problem--warning" size={15} aria-hidden="true" />} {node && <strong>{node.name}: </strong>}{issueText(i, definition)}</>;
        return <li key={k}>{node ? <button type="button" className="problem-item" onClick={() => select(node.id)}>{body}</button> : <span className="problem-item">{body}</span>}</li>;
      })}
    </ul>
  );
}

function Publish({ workflow, errors, flush, onPublished, onClose }: { workflow: Workflow; errors: boolean; flush: () => Promise<void>; onPublished: (n: number) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={t('editor.publish')} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await flush();
          const { number } = await api.post<{ number: number }>(`/workflows/${workflow.id}/publish`, { note });
          onPublished(number);
          onClose();
        });
      }}>
        <p>{t('editor.publishText')}</p>
        {errors && <Notice kind="warning">{t('editor.publishErrors')}</Notice>}
        <Field label={t('editor.publishNote')} optional>{(p) => <input {...p} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        <ErrorNotice error={error} />
        <div className="row row--end"><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn btn--primary" disabled={busy || errors}>{t('editor.publish')}</button></div>
      </form>
    </Modal>
  );
}

const live = (r: Run | null) => !!r && ['running', 'waiting', 'paused'].includes(r.status);

function Editor({ first, choices }: { first: Workflow; choices: Choices | null }) {
  const { t, text } = useI18n();
  const { may } = useAuth();
  const readOnly = !may('edit') || first.archived;
  const [workflow, setWorkflow] = useState(first);
  const [history, dispatch] = useReducer(historyReducer, first.draft, newHistory);
  const present = history.present;
  const [selected, select] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>('details');
  const [open, setOpen] = useState<'library' | 'panel' | null>(null);
  const [dialog, setDialog] = useState<'test' | 'run' | 'publish' | null>(null);
  const [published, setPublished] = useState<Definition | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [message, flash] = useFlash();
  const { error: failed, run: act } = useAction();
  const save = useAutosave(workflow.id, first, present, !readOnly);

  const change = useCallback((definition: Definition, key?: string) => {
    dispatch({ type: 'set', definition, at: Date.now(), ...(key ? { key } : {}) });
    setRunId(null);
  }, []);
  const { data: run } = useLoader(() => (runId ? api.get<Run>(`/runs/${runId}`) : Promise.resolve(null)), [runId], (r) => (live(r) ? 1000 : null));
  const statuses = useMemo(() => (run ? Object.fromEntries(run.definition.nodes.map((n) => [n.id, run.steps.find((s) => s.nodeId === n.id)?.status ?? 'pending'])) : undefined), [run]);

  const issues = useMemo(() => {
    const found = validateDefinition(present, choices ? resourcesOf(choices) : undefined);
    for (const n of present.nodes) if (n.type === 'flow.subworkflow' && n.config.workflowId === workflow.id) found.push({ severity: 'error', code: 'cycle', nodeId: n.id, field: 'workflowId' });
    return found;
  }, [present, choices, workflow.id]);
  const problems = useMemo(() => {
    const out: Record<string, 'error' | 'warning'> = {};
    for (const i of issues) if (i.nodeId && out[i.nodeId] !== 'error') out[i.nodeId] = i.severity;
    return out;
  }, [issues]);
  const errors = hasErrors(issues);
  const node = present.nodes.find((n) => n.id === selected) ?? null;

  const add = (type: NodeType, where: { at?: { x: number; y: number }; after?: string }) => {
    const r = addNode(present, type, text(type.label), where);
    change(r.definition);
    select(r.id);
    setOpen(null);
  };
  /** Without a chosen step, a new one goes after the last one. */
  const last = () => present.nodes.filter((n) => !present.edges.some((e) => e.source === n.id) && n.type !== 'flow.output').at(-1)?.id;

  useEffect(() => {
    if (readOnly) return;
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('dialog[open]')) return;
      const k = e.key.toLowerCase();
      const redo = k === 'y' || (k === 'z' && e.shiftKey);
      if (k !== 'z' && !redo) return;
      e.preventDefault();
      dispatch({ type: redo ? 'redo' : 'undo' });
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [readOnly]);

  const take = (w: Workflow) => {
    save.accept(w, w.draft);
    setWorkflow(w);
    dispatch({ type: 'reset', definition: w.draft });
    select(null);
  };

  return (
    <div className="editor">
      <div className="editor__bar">
        <div className="editor__title">
          <h1>{workflow.name}</h1>
          <span className={workflow.publishedNumber ? 'chip chip--on' : 'chip'}>{workflow.publishedNumber ? t('workflows.published', { n: workflow.publishedNumber }) : t('workflows.draft')}</span>
          {!readOnly && <span className={`save-state save-state--${save.state}`} role="status">{t(({ saved: 'editor.saved', unsaved: 'editor.unsaved', saving: 'editor.saving', failed: 'editor.saveFailed', conflict: 'editor.saveFailed' } as const)[save.state])}</span>}
          <Flash message={message} />
        </div>
        <div className="row">
          {!readOnly && (
            <>
              <button type="button" className="icon-btn" aria-label={t('editor.undo')} title={`${t('editor.undo')} (Ctrl+Z)`} disabled={history.past.length === 0} onClick={() => dispatch({ type: 'undo' })}><Undo2 size={17} aria-hidden="true" /></button>
              <button type="button" className="icon-btn" aria-label={t('editor.redo')} title={`${t('editor.redo')} (Ctrl+Y)`} disabled={history.future.length === 0} onClick={() => dispatch({ type: 'redo' })}><Redo2 size={17} aria-hidden="true" /></button>
              <button type="button" className="icon-btn" aria-label={t('editor.tidy')} title={t('editor.tidy')} onClick={() => change(tidy(present))}><LayoutGrid size={17} aria-hidden="true" /></button>
            </>
          )}
          <button type="button" className={`btn btn--small ${errors ? 'btn--problem' : ''}`} onClick={() => {
            select(null);
            setPanel('problems');
            setOpen('panel');
          }}>{errors ? <AlertCircle size={15} aria-hidden="true" /> : null}{t('editor.problems')}: {issues.length}</button>
          {!readOnly && <button type="button" className="btn btn--small" disabled={errors} onClick={() => setDialog('test')}><FlaskConical size={15} aria-hidden="true" /> {t('editor.test')}</button>}
          {may('run') && workflow.publishedNumber !== null && !workflow.archived && <button type="button" className="btn btn--small" onClick={() => void act(async () => {
            setPublished((await api.get<{ definition: Definition }>(`/workflows/${workflow.id}/versions/${workflow.publishedNumber}`)).definition);
            setDialog('run');
          })}><Play size={15} aria-hidden="true" /> {t('workflows.run')}</button>}
          {!readOnly && <button type="button" className="btn btn--small btn--primary" onClick={() => setDialog('publish')}><Rocket size={15} aria-hidden="true" /> {t('editor.publish')}</button>}
        </div>
      </div>
      {failed ? <ErrorNotice error={failed} /> : null}
      {save.state === 'conflict' && (
        <Notice kind="warning">
          <p>{t('editor.conflict')}</p>
          <div className="row">
            <button type="button" className="btn btn--small" onClick={() => void act(async () => take(await api.get<Workflow>(`/workflows/${workflow.id}`)))}>{t('editor.reload')}</button>
            <button type="button" className="btn btn--small" onClick={() => void act(save.overwrite)}>{t('editor.keepMine')}</button>
          </div>
        </Notice>
      )}
      {save.state === 'failed' && <ErrorNotice error={save.error} retry={() => void save.flush().catch(() => undefined)} />}
      {readOnly && !workflow.archived && <Notice>{t('editor.readOnly')}</Notice>}
      {run && (
        <div className="run-strip" role="status">
          <Status status={run.status} />
          <span>{t(run.test ? 'editor.testRun' : 'run.title')}{run.dryRun && ` · ${t('run.dryRun')}`}</span>
          <Link to={`/runs/${run.id}`}>{t('editor.openRun')}</Link>
          <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={() => setRunId(null)}><X size={15} aria-hidden="true" /></button>
        </div>
      )}
      <div className="editor__small-tabs">
        {!readOnly && <button type="button" className="btn btn--small" aria-expanded={open === 'library'} onClick={() => setOpen(open === 'library' ? null : 'library')}><LibraryIcon size={15} aria-hidden="true" /> {t('editor.showLibrary')}</button>}
        <button type="button" className="btn btn--small" aria-expanded={open === 'panel'} onClick={() => setOpen(open === 'panel' ? null : 'panel')}><PanelRight size={15} aria-hidden="true" /> {t('editor.showPanel')}</button>
      </div>
      <div className="editor__body">
        {!readOnly && <aside className={open === 'library' ? 'editor__library is-open' : 'editor__library'} aria-label={t('editor.library')}><Library onAdd={(type) => {
          const after = selected ?? last();
          add(type, after ? { after } : {});
        }} /></aside>}
        <Canvas
          definition={present}
          selected={selected}
          onSelect={(id) => {
            select(id);
            if (id) setOpen('panel');
          }}
          problems={problems}
          {...(statuses ? { statuses } : {})}
          readOnly={readOnly}
          onMove={(moved) => {
            if (Object.entries(moved).some(([id, p]) => present.nodes.some((n) => n.id === id && (n.position.x !== p.x || n.position.y !== p.y)))) change({ ...present, nodes: present.nodes.map((n) => (moved[n.id] ? { ...n, position: moved[n.id]! } : n)) }, `move.${Object.keys(moved).join()}`);
          }}
          onConnect={(a, o, b) => change(connect(present, a, o, b))}
          onDelete={(n, e) => {
            change(removeParts(present, n, e));
            if (selected && n.includes(selected)) select(null);
          }}
          onDropType={(type, at) => add(nodeType(type)!, { at })}
        />
        <aside className={open === 'panel' ? 'editor__panel is-open' : 'editor__panel'} aria-label={t(node ? 'editor.step' : 'editor.workflow')}>
          {node ? (
            <>
              <button type="button" className="btn btn--small btn--quiet" onClick={() => select(null)}><X size={14} aria-hidden="true" /> {t('editor.workflow')}</button>
              <ConfigPanel key={node.id} node={node} definition={present} issues={issues} choices={choices} readOnly={readOnly} change={change} select={select} />
            </>
          ) : (
            <>
              <Tabs label={t('editor.workflow')} value={panel} onChange={setPanel} tabs={[
                { id: 'details', label: t('editor.workflow') },
                { id: 'problems', label: t('editor.problems'), count: issues.length },
                { id: 'variables', label: t('editor.variables') },
                { id: 'triggers', label: t('editor.triggers') },
                { id: 'versions', label: t('editor.versions') },
              ]} />
              {panel === 'details' && <><p className="muted">{t('editor.selectStep')}</p><DetailsPanel workflow={workflow} readOnly={readOnly} onSaved={(w) => {
                setWorkflow({ ...workflow, name: w.name, description: w.description, tags: w.tags });
                flash(t('common.saved'));
              }} /></>}
              {panel === 'problems' && <Problems issues={issues} definition={present} select={select} />}
              {panel === 'variables' && <VariablesPanel definition={present} readOnly={readOnly} change={change} />}
              {panel === 'triggers' && <TriggersPanel workflow={{ ...workflow, draft: present }} readOnly={readOnly} />}
              {panel === 'versions' && <VersionsPanel workflow={workflow} readOnly={readOnly} beforeRestore={save.flush} onRestored={take} />}
            </>
          )}
        </aside>
      </div>
      {dialog === 'test' && <RunDialog draft before={save.flush} workflow={{ id: workflow.id, name: workflow.name, definition: present }} onClose={() => setDialog(null)} onStarted={(id) => {
        setDialog(null);
        select(null);
        setRunId(id);
      }} />}
      {dialog === 'run' && published && <RunDialog workflow={{ id: workflow.id, name: workflow.name, definition: published }} onClose={() => setDialog(null)} />}
      {dialog === 'publish' && <Publish workflow={workflow} errors={errors} flush={save.flush} onClose={() => setDialog(null)} onPublished={(n) => {
        setWorkflow({ ...workflow, publishedNumber: n });
        flash(t('editor.publishedNow', { n }));
      }} />}
    </div>
  );
}

export default function EditorPage() {
  const { id } = useParams();
  const { data, error, reload } = useLoader(() => api.get<Workflow>(`/workflows/${id}`), [id]);
  const { data: choices } = useLoader<Choices>(async () => {
    const [connections, agents, workflows, collections, servers] = await Promise.all([
      api.get<Connection[]>('/connections'), api.get<Agent[]>('/agents'), api.get<WorkflowSummary[]>('/workflows'), api.get<Collection[]>('/collections'), api.get<McpServer[]>('/mcp/servers'),
    ]);
    return { connections, agents, workflows: workflows.filter((w) => w.id !== id), collections, servers };
  }, [id]);
  if (error) return <ErrorNotice error={error} retry={() => void reload()} />;
  if (!data || data.id !== id) return <Loading />;
  return (
    <ReactFlowProvider>
      <Editor key={data.id} first={data} choices={choices} />
    </ReactFlowProvider>
  );
}
