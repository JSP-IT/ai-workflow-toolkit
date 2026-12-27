import type { Definition, InputField } from '@awt/shared';
import { inputsOf } from '@awt/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, fileOf, upload } from '../api/client.ts';
import type { Template } from '../api/types.ts';
import { useI18n } from '../i18n/index.tsx';
import { Check, ErrorNotice, Field, Modal, Notice, useAction, useLoader } from './ui.tsx';

type Values = Record<string, unknown>;

const initial = (fields: InputField[]): Values =>
  Object.fromEntries(fields.map((f) => [f.name, f.type === 'file' || f.type === 'files' ? [] : f.type === 'boolean' ? f.default === true : f.default === undefined || f.default === null ? '' : f.type === 'json' ? JSON.stringify(f.default, null, 2) : String(f.default)]));

function InputControl({ field, value, error, onChange }: { field: InputField; value: unknown; error?: string | undefined; onChange: (v: unknown) => void }) {
  if (field.type === 'boolean') return <Check label={field.label} checked={value === true} onChange={onChange} />;
  const files = field.type === 'file' || field.type === 'files';
  return (
    <Field label={field.label} optional={!field.required} error={error} hint={files && (value as File[]).length > 0 ? (value as File[]).map((f) => f.name).join(', ') : undefined}>
      {(p) => {
        const text = { ...p, value: String(value ?? ''), onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
        switch (field.type) {
          case 'longtext':
            return <textarea {...text} rows={6} />;
          case 'json':
            return <textarea {...text} rows={6} className="mono" spellCheck={false} />;
          case 'number':
            return <input {...text} inputMode="decimal" />;
          case 'date':
            return <input {...text} type="date" />;
          case 'file':
          case 'files':
            return <input {...p} type="file" multiple={field.type === 'files'} onChange={(e) => onChange([...(e.target.files ?? [])])} />;
          default:
            return <input {...text} />;
        }
      }}
    </Field>
  );
}

/** The inputs of a workflow and the choice of a dry run. Files are uploaded first and then referred to by id. */
export function RunDialog({ workflow, draft, before, onStarted, onClose }: {
  workflow: { id: string; name: string; definition: Definition };
  /** Tests the draft instead of running the published version. */
  draft?: boolean;
  before?: () => Promise<unknown>;
  onStarted?: (id: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const fields = inputsOf(workflow.definition);
  const [values, setValues] = useState<Values>(() => initial(fields));
  const [dryRun, setDryRun] = useState(false);
  const { busy, error, run } = useAction();
  const wrong = error instanceof ApiError && error.code === 'input' && Array.isArray(error.details) ? (error.details as { field: string; problem: string }[]) : [];

  // A template with the same inputs offers its example data.
  const { data: templates } = useLoader(() => (fields.length ? api.get<Template[]>(`/templates?language=${locale}`) : Promise.resolve([])), [locale]);
  const names = fields.map((f) => `${f.name}:${f.type}`).sort().join();
  const sample = templates?.find((x) => inputsOf(x.definition).map((f) => `${f.name}:${f.type}`).sort().join() === names);
  const useSample = async () => {
    const files: Record<string, File[]> = {};
    for (const f of sample!.sampleFiles) (files[f.input] ??= []).push(await fileOf(`/templates/${sample!.key}/files/${encodeURIComponent(f.name)}?language=${locale}`, f.name));
    setValues({ ...values, ...Object.fromEntries(Object.entries(sample!.sampleInput).map(([k, v]) => [k, v && typeof v === 'object' ? JSON.stringify(v, null, 2) : typeof v === 'boolean' ? v : String(v)])), ...files });
  };

  const start = () =>
    run(async () => {
      await before?.();
      const input: Values = {};
      for (const f of fields) {
        const v = values[f.name];
        if (f.type === 'file' || f.type === 'files') {
          if ((v as File[]).length === 0) continue;
          const { documents } = await upload(v as File[]);
          input[f.name] = f.type === 'file' ? documents[0]!.id : documents.map((d) => d.id);
        } else if (v !== '') input[f.name] = f.type === 'number' ? String(v).replace(',', '.') : v;
      }
      const { id } = await api.post<{ id: string }>(`/workflows/${workflow.id}/runs`, { input, draft: draft ?? false, dryRun });
      if (onStarted) onStarted(id);
      else void navigate(`/runs/${id}`);
    });

  return (
    <Modal title={t('run.startTitle', { name: workflow.name })} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        {fields.length === 0 && <p className="muted">{t('run.noInputs')}</p>}
        {sample && (
          <button type="button" className="btn btn--small" onClick={() => void run(useSample)}>
            {t('run.useSample')}
          </button>
        )}
        {fields.map((f) => {
          const problem = wrong.find((w) => w.field === f.name)?.problem;
          return <InputControl key={f.name} field={f} value={values[f.name]} error={problem && t(problem === 'required' ? 'run.missingInput' : 'run.wrongInput')} onChange={(v) => setValues({ ...values, [f.name]: v })} />;
        })}
        <Check label={t('run.dryRun')} hint={t('run.dryRunHelp')} checked={dryRun} onChange={setDryRun} />
        {draft && <Notice>{t('run.testVersion')}</Notice>}
        <ErrorNotice error={error} />
        <div className="row row--end">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn--primary" disabled={busy}>
            {t('run.start')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
