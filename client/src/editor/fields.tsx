import {
  AI_KINDS, DEFAULT_CONNECTION, FUNCTIONS, INPUT_TYPES, LIST_FUNCTIONS, MAX_LABEL, ancestorsOf, casesOf, inputsOf, itemFieldsOf, labelAt, labelsOf, nameOf, nodeType,
  type Case, type ConfigField, type Definition, type InputField, type InputType, type ItemField, type Labels, type WorkflowNode,
} from '@awt/shared';
import { Braces, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Agent, Collection, Connection, McpServer, WorkflowSummary } from '../api/types.ts';
import { Check, Field } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

export interface Choices {
  connections: Connection[];
  agents: Agent[];
  workflows: WorkflowSummary[];
  collections: Collection[];
  servers: McpServer[];
}

/**
 * Text of a value that has another form, such as a number or JSON. What was typed stays as it was typed while it means
 * the same value, and gives way when the value changes from outside, for example with undo.
 */
export function useText<T>(value: T, format: (v: T) => string, parse: (s: string) => { value: T } | null, onChange: (v: T) => void) {
  const now = JSON.stringify(value) ?? '';
  const [typed, setTyped] = useState<{ text: string; for: string; bad: boolean } | null>(null);
  const live = typed && typed.for === now ? typed : null;
  return {
    text: live ? live.text : format(value),
    bad: live?.bad ?? false,
    set: (text: string) => {
      const parsed = parse(text);
      setTyped({ text, for: parsed ? (JSON.stringify(parsed.value) ?? '') : now, bad: !parsed });
      if (parsed) onChange(parsed.value);
    },
  };
}

export function JsonField({ label, value, onChange, hint }: { label: string; value: unknown; onChange: (v: unknown) => void; hint?: string | undefined }) {
  const { t } = useI18n();
  const f = useText<unknown>(
    value,
    (v) => (v === undefined || v === null ? '' : JSON.stringify(v, null, 2)),
    (s) => {
      try {
        return { value: s.trim() === '' ? null : (JSON.parse(s) as unknown) };
      } catch {
        return null;
      }
    },
    onChange,
  );
  return <Field label={label} hint={hint} error={f.bad ? t('editor.badJson') : undefined}>{(p) => <textarea {...p} className="mono" rows={8} spellCheck={false} value={f.text} onChange={(e) => f.set(e.target.value)} />}</Field>;
}

export function NumberField({ label, value, onChange, hint, optional, min, max }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; hint?: string | undefined; optional?: boolean; min?: number | undefined; max?: number | undefined }) {
  const { t } = useI18n();
  const f = useText<number | null>(
    value ?? null,
    (v) => (v === null ? '' : String(v)),
    (s) => (s.trim() === '' ? { value: null } : Number.isFinite(Number(s.replace(',', '.'))) ? { value: Number(s.replace(',', '.')) } : null),
    (v) => onChange(v ?? undefined),
  );
  const out = value !== undefined && ((min !== undefined && value < min) || (max !== undefined && value > max));
  return <Field label={label} hint={hint} optional={optional ?? false} error={f.bad || out ? `${t('run.wrongInput')}${min !== undefined && max !== undefined ? ` (${min}–${max})` : ''}` : undefined}>{(p) => <input {...p} inputMode="decimal" value={f.text} onChange={(e) => f.set(e.target.value)} />}</Field>;
}

export function StringsField({ label, value, onChange, hint, optional }: { label: string; value: string[]; onChange: (v: string[]) => void; hint?: string | undefined; optional?: boolean }) {
  const f = useText<string[]>(value, (v) => v.join('\n'), (s) => ({ value: s.split('\n').map((x) => x.trim()).filter(Boolean) }), onChange);
  return <Field label={label} hint={hint} optional={optional ?? false}>{(p) => <textarea {...p} rows={Math.min(8, Math.max(3, f.text.split('\n').length))} value={f.text} onChange={(e) => f.set(e.target.value)} />}</Field>;
}

// Values of earlier steps

interface Suggestion { path: string; label: string }

/** What an expression of this step can use: the inputs, the variables and the results of the steps before it. */
export function suggestions(definition: Definition, node: WorkflowNode, text: (x: { en: string; fi: string }) => string): { inputs: Suggestion[]; variables: Suggestion[]; steps: { name: string; items: Suggestion[] }[]; item: boolean } {
  const before = ancestorsOf(definition).get(node.id) ?? new Set<string>();
  const labels = labelsOf(definition);
  return {
    inputs: inputsOf(definition).filter((i) => i.name).map((i) => ({ path: `input.${i.name}`, label: i.label || i.name })),
    variables: definition.variables.filter((v) => v.name).map((v) => ({ path: `vars.${v.name}`, label: v.label || v.name })),
    steps: definition.nodes
      .filter((n) => before.has(n.id) && n.type !== 'start')
      .map((n) => ({ name: n.name, items: resultsOf(n, text, labels.steps[n.id]?.output ?? {}) }))
      .filter((s) => s.items.length > 0),
    item: !!node.settings?.forEach,
  };
}

/** The results of one step, with the fields that its settings name. */
export function resultsOf(n: WorkflowNode, text: (x: { en: string; fi: string }) => string, labels: Labels): Suggestion[] {
  const root = `steps.${n.id}`;
  if (n.settings?.forEach) return (['items', 'count'] as const).map((k) => ({ path: `${root}.${k}`, label: text(nameOf(n.type, 'output', k, true)!) }));
  const byItem = new Set(n.type === 'human.approval' && !n.config.items ? ['approvedItems', 'rejectedItems', 'itemDecisions'] : []);
  const known = (nodeType(n.type)?.results ?? []).filter((r) => !byItem.has(r.key)).map((r) => ({ path: `${root}.${r.key}`, label: text(r.label) }));
  const more: Suggestion[] = [];
  const named = (v: unknown, at: string) => {
    const names = Array.isArray(v) ? v.map((x) => String((x as { name?: unknown }).name ?? '')) : v && typeof v === 'object' ? Object.keys(v) : [];
    for (const k of names) if (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(k)) more.push({ path: `${at}.${k}`, label: labelAt(labels, `${at}.${k}`.slice(root.length + 1), k) });
  };
  if (n.type === 'data.transform') named(n.config.values, root);
  if (n.type === 'ai.extract') named(n.config.fields, `${root}.data`);
  if (n.type === 'human.approval') named(n.config.data, `${root}.data`);
  return [...known, ...more];
}

function Picker({ source, onPick }: { source: ReturnType<typeof suggestions>; onPick: (path: string) => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      if (!ref.current?.open) return;
      if (e.type === 'keydown') {
        if ((e as KeyboardEvent).key !== 'Escape') return;
        ref.current.querySelector('summary')?.focus();
      } else if (ref.current.contains(e.target as Node)) return;
      ref.current.open = false;
    };
    for (const type of ['pointerdown', 'focusin', 'keydown']) document.addEventListener(type, close);
    return () => {
      for (const type of ['pointerdown', 'focusin', 'keydown']) document.removeEventListener(type, close);
    };
  }, []);
  const group = (title: string, items: Suggestion[]) =>
    items.length > 0 && (
      <section key={title}>
        <h4>{title}</h4>
        {items.map((s) => (
          <button key={s.path} type="button" onClick={() => {
            ref.current!.open = false;
            onPick(s.path);
          }}>
            <span className="mono">{s.path}</span> <span className="muted">{s.label}</span>
          </button>
        ))}
      </section>
    );
  const functions = [...Object.values(FUNCTIONS).map((f) => f.help), ...LIST_FUNCTIONS.map((f) => `${f}(list, it…)`)].sort();
  return (
    <details className="menu picker" ref={ref}>
      <summary className="icon-btn" aria-label={t('editor.insert')} title={t('editor.insert')}><Braces size={15} aria-hidden="true" /></summary>
      <div className="popup popup--menu">
        {source.item && group(t('editor.insertItem'), [{ path: 'item', label: '' }, { path: 'index', label: '' }])}
        {group(t('editor.insertInputs'), source.inputs)}
        {group(t('editor.insertVariables'), source.variables)}
        {source.steps.map((s) => group(s.name, s.items))}
        {group(t('editor.insertFunctions'), functions.map((f) => ({ path: f, label: '' })))}
      </div>
    </details>
  );
}

/** A text with values in it, or one expression. A value is put where the cursor is. */
export function ExpressionInput({ kind, value, onChange, source, long, label, id, ...aria }: {
  kind: 'template' | 'expression'; value: string; onChange: (v: string) => void; source: ReturnType<typeof suggestions>; long?: boolean; label?: string; id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const pick = (path: string) => {
    const el = ref.current!;
    const [from, to] = [el.selectionStart ?? value.length, el.selectionEnd ?? value.length];
    // Inside {{ }} only the name is needed.
    const open = value.lastIndexOf('{{', from - 1);
    const inside = kind === 'expression' || (open >= 0 && value.indexOf('}}', open) >= from) || (open >= 0 && !value.slice(open, from).includes('}}'));
    const text = inside ? path : `{{ ${path} }}`;
    onChange(value.slice(0, from) + text + value.slice(to));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(from + text.length, from + text.length);
    });
  };
  const props = { ...aria, ...(id ? { id } : {}), ref, value, onChange: (e: { target: { value: string } }) => onChange(e.target.value), className: kind === 'expression' ? 'mono' : '', spellCheck: kind === 'template', ...(label ? { 'aria-label': label } : {}) };
  return (
    <div className="with-picker">
      {long ? <textarea {...props} rows={Math.min(14, Math.max(4, value.split('\n').length + 1))} /> : <input {...props} />}
      <Picker source={source} onPick={pick} />
    </div>
  );
}

// Rows

function Rows<T>({ label, hint, items, onChange, make, row }: { label: string; hint?: string | undefined; items: T[]; onChange: (v: T[]) => void; make: () => T; row: (item: T, set: (v: T) => void, i: number) => ReactNode }) {
  const { t } = useI18n();
  return (
    <fieldset className="field rows">
      <legend>{label}</legend>
      {hint && <p className="field__hint">{hint}</p>}
      {items.map((item, i) => (
        <div key={i} className="rows__row">
          <div className="rows__fields">{row(item, (v) => onChange(items.map((x, k) => (k === i ? v : x))), i)}</div>
          <button type="button" className="icon-btn" aria-label={`${label}: ${t('editor.removeRow', { n: i + 1 })}`} onClick={() => onChange(items.filter((_, k) => k !== i))}><Trash2 size={15} aria-hidden="true" /></button>
        </div>
      ))}
      <button type="button" className="btn btn--small" aria-label={`${label}: ${t('editor.addRow')}`} onClick={() => onChange([...items, make()])}><Plus size={14} aria-hidden="true" /> {t('editor.addRow')}</button>
    </fieldset>
  );
}

const stringsOf = (v: unknown): Record<string, string> => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter((x): x is [string, string] => typeof x[1] === 'string')) : {});
const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
type Pair = { key: string; value: unknown; label?: string };
const toObject = (pairs: Pair[]) => Object.fromEntries(pairs.filter((p) => p.key !== '').map((p) => [p.key, p.value]));

/**
 * Names with a value each. The rows are kept here while two of them have the same name or one has none yet. With "labels",
 * each row also has what people see instead of the name; "inherited" has the labels that come with the values.
 */
export function ValuesField({ label, hint, value, labels, inherited, onChange, source, suggested = [] }: {
  label: string; hint?: string | undefined; value: Record<string, unknown>; labels?: Record<string, string> | undefined; inherited?: Labels | undefined; onChange: (v: Record<string, unknown>, labels: Record<string, string>) => void; source: ReturnType<typeof suggestions>; suggested?: string[];
}) {
  const { t } = useI18n();
  const now = JSON.stringify([value, labels ?? {}]);
  const [kept, setKept] = useState<{ pairs: Pair[]; for: string } | null>(null);
  const pairs = kept && kept.for === now ? kept.pairs : Object.entries(value).map(([key, v]): Pair => ({ key, value: v, label: labelAt(labels, key, '') }));
  const set = (next: Pair[]) => {
    const object = toObject(next);
    const named = Object.fromEntries(next.filter((p) => p.key !== '' && p.label).map((p) => [p.key, p.label!]));
    const after = JSON.stringify([object, named]);
    setKept({ pairs: next, for: after });
    if (after !== now) onChange(object, named);
  };
  const missing = suggested.filter((s) => !pairs.some((p) => p.key === s));
  return (
    <>
      <Rows label={label} hint={hint} items={pairs} onChange={set} make={() => ({ key: '', value: '' })} row={(p, change, i) => (
        <>
          <input aria-label={`${t('common.name')} ${i + 1}`} placeholder={t('common.name')} className="mono" value={p.key} onChange={(e) => change({ ...p, key: e.target.value })} />
          {labels && <input aria-label={`${t('editor.label')}: ${p.key || i + 1}`} placeholder={p.key && inherited && Object.hasOwn(inherited, p.key) ? t('editor.labelFrom', { label: inherited[p.key]! }) : t('editor.label')} maxLength={MAX_LABEL} value={p.label ?? ''} onChange={(e) => change({ ...p, label: e.target.value })} />}
          <ExpressionInput kind="template" label={`${t('editor.value')}: ${p.key || i + 1}`} value={asText(p.value)} source={source} onChange={(v) => change({ ...p, value: v })} />
        </>
      )} />
      {missing.length > 0 && <div className="chips suggested">{missing.map((s) => <button key={s} type="button" className="chip" onClick={() => set([...pairs, { key: s, value: '' }])}>+ {s}</button>)}</div>}
    </>
  );
}

/** An input without a label is shown by its name. Here the label is empty then, so that it does not stay behind when the name changes. */
const withOwnLabels = (inputs: InputField[], given: unknown): InputField[] => {
  const raw = (Array.isArray(given) ? given : []).filter((x): x is { label?: unknown } => !!x && typeof x === 'object' && !Array.isArray(x));
  return inputs.map((f, i) => ({ ...f, label: typeof raw[i]?.label === 'string' ? raw[i].label : '' }));
};

export function InputsField({ label, value, onChange }: { label: string; value: InputField[]; onChange: (v: InputField[]) => void }) {
  const { t } = useI18n();
  return (
    <Rows label={label} items={value} onChange={onChange} make={(): InputField => ({ name: `input${value.length + 1}`, label: '', type: 'text', required: true })} row={(f, set, i) => (
      <>
        <input aria-label={`${t('common.name')} ${i + 1}`} placeholder={t('common.name')} className="mono" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} />
        <input aria-label={`${t('editor.label')} ${i + 1}`} placeholder={t('editor.label')} maxLength={MAX_LABEL} value={f.label ?? ''} onChange={(e) => set({ ...f, label: e.target.value })} />
        <select aria-label={`${t('editor.type')} ${i + 1}`} value={f.type} onChange={(e) => {
          const { default: _old, ...rest } = f;
          set({ ...rest, type: e.target.value as InputType });
        }}>{INPUT_TYPES.map((x) => <option key={x} value={x}>{t(`input.${x}`)}</option>)}</select>
        <Check label={t('editor.required')} checked={f.required} onChange={(required) => set({ ...f, required })} />
        {!['file', 'files', 'json'].includes(f.type) && (f.type === 'boolean'
          ? <Check label={t('editor.defaultValue')} checked={f.default === true} onChange={(v) => set({ ...f, default: v })} />
          : <input aria-label={`${t('editor.defaultValue')} ${i + 1}`} placeholder={t('editor.defaultValue')} type={f.type === 'date' ? 'date' : 'text'} value={f.default === undefined || f.default === null ? '' : String(f.default)} onChange={(e) => {
            const { default: _old, ...rest } = f;
            set(e.target.value === '' ? rest : { ...rest, default: e.target.value });
          }} />)}
      </>
    )} />
  );
}

interface Extracted { name: string; label?: string; type: string; required?: boolean; description?: string }

/** The editor of one setting, by its kind. */
export function ConfigInput({ field, node, definition, value, onChange, choices, error, childInputs = [] }: {
  field: ConfigField; node: WorkflowNode; definition: Definition; value: unknown; onChange: (v: unknown, labels?: Record<string, string>) => void; choices: Choices | null; error?: string | undefined;
  /** The names of the inputs of the workflow that this step runs. */
  childInputs?: string[];
}) {
  const { t, text } = useI18n();
  const label = text(field.label);
  const hint = field.help && text(field.help);
  const optional = !field.required;
  const source = suggestions(definition, node, text);
  const base = { label, hint, error, optional };
  const string = typeof value === 'string' ? value : '';
  const select = (options: { id: string; name: string; off?: boolean }[], first?: ReactNode) => (
    <Field {...base}>
      {(p) => (
        <select {...p} value={string} onChange={(e) => onChange(e.target.value)}>
          {first ?? <option value="">{t('editor.choose')}</option>}
          {string && string !== DEFAULT_CONNECTION && choices && !options.some((o) => o.id === string) && <option value={string}>?</option>}
          {options.map((o) => <option key={o.id} value={o.id}>{o.off ? t('editor.disabledChoice', { name: o.name }) : o.name}</option>)}
        </select>
      )}
    </Field>
  );
  switch (field.kind) {
    case 'text':
      return <Field {...base}>{(p) => <input {...p} value={string} onChange={(e) => onChange(e.target.value)} />}</Field>;
    case 'template':
    case 'longtemplate':
      return <Field {...base} hint={hint ?? (field.kind === 'longtemplate' ? t('editor.templateHint') : undefined)}>{(p) => <ExpressionInput {...p} kind="template" long={field.kind === 'longtemplate'} value={string} onChange={onChange} source={source} />}</Field>;
    case 'expression':
      return <Field {...base}>{(p) => <ExpressionInput {...p} kind="expression" value={string} onChange={onChange} source={source} />}</Field>;
    case 'number':
      return <NumberField label={label} hint={hint} optional={optional} min={field.min} max={field.max} value={typeof value === 'number' ? value : undefined} onChange={onChange} />;
    case 'boolean':
      return <Check label={label} hint={hint} checked={value === true} onChange={onChange} />;
    case 'select':
      return <Field {...base} optional={false}>{(p) => <select {...p} value={string} onChange={(e) => onChange(e.target.value)}>{field.options!.map((o) => <option key={o.value} value={o.value}>{text(o.label)}</option>)}</select>}</Field>;
    case 'strings':
      return <StringsField label={label} hint={hint ?? t('common.oneLine')} optional={optional} value={Array.isArray(value) ? (value as string[]) : []} onChange={onChange} />;
    case 'json':
      return <JsonField label={label} hint={hint} value={value} onChange={onChange} />;
    case 'inputs':
      return <InputsField label={label} value={withOwnLabels(inputsOf(definition), value)} onChange={onChange} />;
    case 'values': {
      const tool = node.type === 'mcp.tool' ? choices?.servers.flatMap((s) => s.tools).find((x) => x.id === node.config.toolId) : undefined;
      const agent = node.type === 'ai.agent' ? choices?.agents.find((a) => a.id === node.config.agentId) : undefined;
      const properties = (tool?.inputSchema.properties ?? agent?.definition.inputSchema?.properties) as object | undefined;
      const suggested = node.type === 'data.variables' ? definition.variables.map((v) => v.name).filter(Boolean) : properties ? Object.keys(properties) : childInputs;
      const labels = nodeType(node.type)?.fields.some((f) => f.kind === 'labels') ? stringsOf(node.config.labels) : undefined;
      const without = labels && labelsOf({ ...definition, nodes: definition.nodes.map((n) => (n.id === node.id ? { ...n, config: { ...n.config, labels: {} } } : n)) }).steps[node.id];
      return <ValuesField label={label} hint={hint} source={source} suggested={suggested} labels={labels} inherited={without && (node.type === 'human.approval' ? without.input : without.output)} value={value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}} onChange={onChange} />;
    }
    case 'labels':
      // Edited in the rows of the values.
      return null;
    case 'cases':
      return (
        <Rows<Case> label={label} hint={hint} items={casesOf(value)} onChange={onChange} make={() => {
          const taken = new Set(casesOf(value).map((c) => c.id));
          let n = taken.size + 1;
          while (taken.has(`case${n}`)) n++;
          return { id: `case${n}`, name: '', condition: '' };
        }} row={(c, set, i) => (
          <>
            <input aria-label={`${t('common.name')} ${i + 1}`} placeholder={t('common.name')} value={c.name} onChange={(e) => set({ ...c, name: e.target.value })} />
            <ExpressionInput kind="expression" label={`${t('editor.condition')}: ${c.name || i + 1}`} value={c.condition} source={source} onChange={(condition) => set({ ...c, condition })} />
          </>
        )} />
      );
    case 'fields':
      return (
        <Rows<Extracted> label={label} hint={hint} items={Array.isArray(value) ? (value as Extracted[]) : []} onChange={onChange} make={() => ({ name: '', type: 'text', required: true, description: '' })} row={(f, set, i) => (
          <>
            <input aria-label={`${t('common.name')} ${i + 1}`} placeholder={t('common.name')} className="mono" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} />
            <input aria-label={`${t('editor.label')} ${i + 1}`} placeholder={t('editor.label')} maxLength={MAX_LABEL} value={f.label ?? ''} onChange={(e) => {
              const { label: _old, ...rest } = f;
              set(e.target.value ? { ...rest, label: e.target.value } : rest);
            }} />
            <select aria-label={`${t('editor.type')} ${i + 1}`} value={f.type} onChange={(e) => set({ ...f, type: e.target.value })}>{(['text', 'number', 'date', 'boolean', 'list'] as const).map((x) => <option key={x} value={x}>{t(`input.${x}`)}</option>)}</select>
            <input aria-label={`${t('common.description')} ${i + 1}`} placeholder={t('editor.fieldHint')} value={f.description ?? ''} onChange={(e) => set({ ...f, description: e.target.value })} />
            <Check label={t('editor.required')} checked={f.required !== false} onChange={(required) => set({ ...f, required })} />
          </>
        )} />
      );
    case 'itemFields':
      return (
        <Rows<ItemField> label={label} hint={hint} items={itemFieldsOf(value)} onChange={onChange} make={() => ({ name: '' })} row={(f, set, i) => (
          <>
            <input aria-label={`${t('common.name')} ${i + 1}`} placeholder={t('common.name')} className="mono" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} />
            <input aria-label={`${t('editor.label')} ${i + 1}`} placeholder={t('editor.label')} maxLength={MAX_LABEL} value={f.label ?? ''} onChange={(e) => {
              const { label: _old, ...rest } = f;
              set(e.target.value ? { ...rest, label: e.target.value } : rest);
            }} />
            <Check label={t('editor.mayCorrect')} checked={f.editable === true} onChange={(editable) => set({ ...f, editable })} />
          </>
        )} />
      );
    case 'connection': {
      const kinds = field.connectionKinds ?? AI_KINDS;
      const options = (choices?.connections ?? []).filter((c) => kinds.includes(c.kind)).map((c) => ({ id: c.id, name: c.name, off: !c.enabled }));
      return select(options, kinds === AI_KINDS ? <option value={DEFAULT_CONNECTION}>{t('editor.defaultConnection')}</option> : undefined);
    }
    case 'agent':
      return select((choices?.agents ?? []).map((a) => ({ id: a.id, name: a.name, off: !a.enabled })));
    case 'workflow':
      return select((choices?.workflows ?? []).filter((w) => w.publishedNumber !== null).map((w) => ({ id: w.id, name: w.name })));
    case 'collection':
      return select((choices?.collections ?? []).map((c) => ({ id: c.id, name: c.name })));
    case 'tool':
      return select((choices?.servers ?? []).flatMap((s) => s.tools.map((x) => ({ id: x.id, name: `${s.name}: ${x.title || x.name}`, off: !toolIsOn(s, x) }))));
  }
}

/** Whether a workflow may use the tool. The server checks the same again when the step runs. */
export const toolIsOn = (server: McpServer, tool: McpServer['tools'][number]): boolean => server.enabled && tool.enabled && !tool.missing && tool.allowedIn.includes('workflow');
