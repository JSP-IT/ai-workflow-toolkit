import { inputsOf, isShown, labelsOf, nodeType, outputsOf, type Definition, type Issue, type NodeSettings, type OnError, type WorkflowNode } from '@awt/shared';
import { Copy, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api/client.ts';
import type { WorkflowSummary } from '../api/types.ts';
import { NodeIcon } from '../components/NodeIcon.tsx';
import { CopyButton, Field, useLoader } from '../components/ui.tsx';
import { useI18n, type I18nText } from '../i18n/index.tsx';
import { ConfigInput, ExpressionInput, NumberField, resultsOf, suggestions, type Choices } from './fields.tsx';
import { changeNode, connect, duplicateNode, mayConnect, removeParts, renameId } from './model.ts';

/** What is wrong, in words. The same for the list of problems and for the field itself. */
export function useIssueText() {
  const { t, maybe, text } = useI18n();
  return (issue: Issue, definition: Definition): string => {
    const node = definition.nodes.find((n) => n.id === issue.nodeId);
    const type = node && nodeType(node.type);
    const field = issue.field === 'forEach' ? t('editor.forEach') : type?.fields.find((f) => f.key === issue.field)?.label;
    const output = issue.code === 'output_open' && node ? outputsOf(node).find((o) => o.id === issue.detail)?.label : undefined;
    return maybe(`issue.${issue.code}`, { field: typeof field === 'string' ? field : field ? text(field as I18nText) : '', detail: issue.detail ?? '', output: output ? text(output) : '' }) ?? t('error.generic');
  };
}

interface Props {
  node: WorkflowNode;
  definition: Definition;
  issues: Issue[];
  choices: Choices | null;
  readOnly: boolean;
  change: (d: Definition, key?: string) => void;
  select: (id: string | null) => void;
}

function Connections({ node, definition, change }: Props) {
  const { t, text } = useI18n();
  const outputs = outputsOf(node);
  if (outputs.length === 0) return null;
  return (
    <section>
      <h3>{t('editor.connections')}</h3>
      {outputs.map((o) => {
        const links = definition.edges.filter((e) => e.source === node.id && e.output === o.id);
        const free = definition.nodes.filter((n) => mayConnect(definition, node.id, n.id) && !links.some((e) => e.target === n.id));
        return (
          <div key={o.id} className="links">
            {outputs.length > 1 && <span className="links__output">{text(o.label)}</span>}
            {links.map((e) => {
              const name = definition.nodes.find((n) => n.id === e.target)?.name ?? e.target;
              return (
                <span key={e.id} className="chip">
                  {name}
                  <button type="button" className="chip__x" aria-label={t('editor.removeConnection', { name })} onClick={() => change(removeParts(definition, [], [e.id]))}><X size={12} aria-hidden="true" /></button>
                </span>
              );
            })}
            {free.length > 0 && (
              <select aria-label={t('editor.addConnection', { output: text(o.label) })} value="" onChange={(e) => change(connect(definition, node.id, o.id, e.target.value))}>
                <option value="">+ {t('editor.chooseStep')}</option>
                {free.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
              </select>
            )}
          </div>
        );
      })}
    </section>
  );
}

function Advanced({ node, definition, change, issues }: Props) {
  const { t, text } = useI18n();
  const issueText = useIssueText();
  const type = nodeType(node.type)!;
  const s = node.settings ?? {};
  const set = (part: { [K in keyof NodeSettings]?: NodeSettings[K] | undefined }, key: string) => {
    const next = Object.fromEntries(Object.entries({ ...s, ...part }).filter(([, v]) => v !== undefined && v !== '')) as NodeSettings;
    change(changeNode(definition, node.id, { settings: Object.keys(next).length > 0 ? next : undefined } as Partial<WorkflowNode>), `${node.id}.settings.${key}`);
  };
  const repeats = !type.waits && type.outputs.length === 1;
  const wrong = issues.find((i) => i.field === 'forEach');
  return (
    <details className="advanced" open={!!s.forEach || (s.onError !== undefined && s.onError !== 'fail') || undefined}>
      <summary>{t('editor.advanced')}</summary>
      <div className="grid-2 grid-2--tight">
        <NumberField label={t('editor.maxAttempts')} min={1} max={10} value={s.maxAttempts} onChange={(maxAttempts) => set({ maxAttempts }, 'attempts')} />
        <NumberField label={t('editor.timeout')} min={1} max={3600} value={s.timeoutSeconds} onChange={(timeoutSeconds) => set({ timeoutSeconds }, 'timeout')} />
      </div>
      <NumberField label={t('editor.backoff')} hint={t('editor.backoffHint')} min={0} max={3600} value={s.backoffSeconds} onChange={(backoffSeconds) => set({ backoffSeconds }, 'backoff')} />
      <Field label={t('editor.onError')}>{(p) => <select {...p} value={s.onError ?? 'fail'} onChange={(e) => set({ onError: e.target.value as OnError }, 'onError')}>{(['fail', 'branch', 'continue'] as const).map((x) => <option key={x} value={x}>{t(`editor.onError.${x}`)}</option>)}</select>}</Field>
      {(repeats || s.forEach) && <Field label={t('editor.forEach')} hint={t('editor.forEachHint')} optional error={wrong && issueText(wrong, definition)}>{(p) => <ExpressionInput {...p} kind="expression" value={s.forEach ?? ''} source={suggestions(definition, node, text)} onChange={(forEach) => set({ forEach: forEach || undefined }, 'forEach')} />}</Field>}
    </details>
  );
}

export function ConfigPanel(props: Props) {
  const { node, definition, issues, choices, readOnly, change, select } = props;
  const { t, text } = useI18n();
  const issueText = useIssueText();
  const type = nodeType(node.type);
  const [id, setId] = useState(node.id);
  const childId = node.type === 'flow.subworkflow' ? String(node.config.workflowId ?? '') : '';
  const number = choices?.workflows.find((w: WorkflowSummary) => w.id === childId)?.publishedNumber;
  const { data: child } = useLoader(() => (childId && number ? api.get<{ definition: Definition }>(`/workflows/${childId}/versions/${number}`) : Promise.resolve(null)), [childId, number]);
  if (!type) return <p>{node.type}</p>;
  const own = issues.filter((i) => i.nodeId === node.id);
  const config = { ...Object.fromEntries(type.fields.map((f) => [f.key, f.default])), ...node.config };
  const idTaken = id !== node.id && (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(id) || definition.nodes.some((n) => n.id === id));
  const results = resultsOf(node, text, labelsOf(definition).steps[node.id]?.output ?? {});
  const general = own.filter((i) => !i.field && i.code !== 'output_open');
  return (
    <div className="config">
      <div className="config__title">
        <NodeIcon type={node.type} size={18} />
        <div>
          <h2>{text(type.label)}</h2>
          <p className="field__hint">{text(type.description)}</p>
        </div>
      </div>
      {general.map((i, k) => <p key={k} className="field__error">{issueText(i, definition)}</p>)}
      <fieldset className="bare" disabled={readOnly}>
        <Field label={t('common.name')}>{(p) => <input {...p} maxLength={120} value={node.name} onChange={(e) => change(changeNode(definition, node.id, { name: e.target.value }), `${node.id}.name`)} />}</Field>
        {type.fields.filter((f) => isShown(f, config)).map((f) => {
          const wrong = own.find((i) => i.field === f.key);
          return <ConfigInput key={f.key} field={f} node={node} definition={definition} value={config[f.key]} choices={choices} childInputs={child ? inputsOf(child.definition).map((x) => x.name) : []} error={wrong && issueText(wrong, definition)}
            onChange={(v, labels) => {
              const { [f.key]: _old, ...rest } = node.config;
              const next: Record<string, unknown> = v === undefined ? rest : { ...node.config, [f.key]: v };
              // The labels of the values are a setting of their own, which is there only when some have been given.
              if (labels && type.fields.some((x) => x.kind === 'labels')) {
                delete next.labels;
                if (Object.keys(labels).length > 0) next.labels = labels;
              }
              change(changeNode(definition, node.id, { config: next }), `${node.id}.${f.key}`);
            }} />;
        })}
        <Connections {...props} />
        {node.type !== 'start' && (
          <>
            <Advanced {...props} issues={own} />
            {results.length > 0 && (
              <details>
                <summary>{t('editor.results')}</summary>
                <ul className="plain-list results">{results.map((r) => <li key={r.path}><span className="mono">{r.path}</span> <span className="muted">{r.label}</span> <CopyButton text={r.path} /></li>)}</ul>
              </details>
            )}
            <Field label={t('editor.id')} error={idTaken ? t('editor.idBad') : undefined}>
              {(p) => <input {...p} className="mono" value={id} onChange={(e) => setId(e.target.value)} onBlur={() => {
                if (idTaken || id === node.id) return setId(node.id);
                change(renameId(definition, node.id, id));
                select(id);
              }} />}
            </Field>
            <div className="row">
              <button type="button" className="btn btn--small" onClick={() => {
                const copy = duplicateNode(definition, node.id);
                if (!copy) return;
                change(copy.definition);
                select(copy.id);
              }}><Copy size={14} aria-hidden="true" /> {t('editor.duplicateStep')}</button>
              <button type="button" className="btn btn--small btn--quiet" onClick={() => {
                change(removeParts(definition, [node.id], []));
                select(null);
              }}><Trash2 size={14} aria-hidden="true" /> {t('editor.deleteStep')}</button>
            </div>
          </>
        )}
      </fieldset>
    </div>
  );
}
