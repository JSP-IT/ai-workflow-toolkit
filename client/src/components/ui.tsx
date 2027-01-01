import { CheckCircle2, FileText, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client.ts';
import type { Problem } from '../api/types.ts';
import { useI18n } from '../i18n/index.tsx';

/** Loads data. With `every`, it loads again at that interval while the page is visible, or at the time that a function of the data gives. */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[], every?: number | ((data: T | null) => number | null)) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);
  const interval = useRef(every);
  useEffect(() => {
    interval.current = every;
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The caller gives the dependencies, as with useEffect.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    if (timer.current) clearTimeout(timer.current);
    let latest: T | null = null;
    try {
      latest = await run();
      if (n !== seq.current) return;
      setData(latest);
      setError(null);
    } catch (e) {
      if (n !== seq.current) return;
      setError(e);
    }
    const wait = typeof interval.current === 'function' ? interval.current(latest) : interval.current;
    if (!wait) return;
    const again = () => {
      timer.current = setTimeout(() => (document.hidden ? again() : void reload()), wait);
    };
    again();
  }, [run]);
  useEffect(() => {
    const counter = seq;
    setData(null);
    void reload();
    return () => {
      // An answer that is still on its way is not for this page any more.
      counter.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [reload]);
  return { data, setData, error, reload };
}

/** What went wrong, in the language of the person. The technical message is in English, so it is behind a disclosure. */
export function useErrorText(): (code: string, details?: unknown) => string {
  const { t, maybe } = useI18n();
  return useCallback((code, details) => {
    const host = details && typeof details === 'object' && 'host' in details && typeof details.host === 'string' ? details.host : t('error.host');
    return maybe(`error.${code}`, { host }) ?? t('error.generic');
  }, [t, maybe]);
}

export function ProblemText({ problem }: { problem: Problem }) {
  const { t } = useI18n();
  const text = useErrorText();
  return (
    <div className="problem">
      <p>{text(problem.code, problem.details)}</p>
      <details>
        <summary>{t('common.technical')}</summary>
        <p className="mono" lang="en">
          {problem.code}: {problem.message}
        </p>
      </details>
    </div>
  );
}

const status = (err: ApiError) => (err.status === 403 && err.code === 'csrf' ? 'generic' : err.code);

export function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = useI18n();
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  return (
    <Notice kind="error">
      {e && e.code !== 'network' ? <ProblemText problem={{ code: status(e), message: detailed(e), details: e.details }} /> : <p>{t(e ? 'error.network' : 'error.generic')}</p>}
      {retry && (
        <button type="button" className="btn btn--small" onClick={retry}>
          {t('common.retry')}
        </button>
      )}
    </Notice>
  );
}

function detailed(e: ApiError): string {
  if (!Array.isArray(e.details)) return e.message;
  const parts = e.details.map((d: unknown) => (d && typeof d === 'object' && 'path' in d ? `${String(d.path)}: ${String((d as { message?: unknown }).message)}` : '')).filter(Boolean);
  return parts.length ? `${e.message} (${parts.join('; ')})` : e.message;
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

export function Card({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section className={`card ${className}`} aria-labelledby={title ? id : undefined}>
      {(title || actions) && (
        <div className="card__header">
          {title && <h2 id={id}>{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ icon, children, action }: { icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div aria-hidden="true">{icon}</div>}
      <p>{children}</p>
      {action}
    </div>
  );
}

export function Loading() {
  const { t } = useI18n();
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {t('common.loading')}
    </div>
  );
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'success' | 'warning'; children: ReactNode }) {
  return (
    <div className={`notice notice--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  optional?: boolean;
  className?: string;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
}

/** A labelled field whose hint and error are connected to it for assistive technology. */
export function Field({ label, hint, error, optional, className = '', children }: FieldProps) {
  const { t } = useI18n();
  const id = useId();
  const described = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return (
    <div className={`field ${className}`}>
      <label htmlFor={id}>
        {label}
        {optional && <span className="muted"> ({t('common.optional')})</span>}
      </label>
      {children({ id, ...(described ? { 'aria-describedby': described } : {}), ...(error ? { 'aria-invalid': true } : {}) })}
      {hint && (
        <p id={`${id}-hint`} className="field__hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="field__error">
          {error}
        </p>
      )}
    </div>
  );
}

export function Check({ label, checked, onChange, disabled, hint }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean | undefined; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="check">
      <input type="checkbox" id={id} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} {...(hint ? { 'aria-describedby': `${id}-hint` } : {})} />
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="field__hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** A dialog of the browser itself, which keeps the focus inside and closes with Escape. */
export function Modal({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'modal modal--wide' : 'modal'}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="card__header">
        <h2 id={id}>{title}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

/** A question before something that cannot be undone. */
export function Confirm({ text, action, onConfirm, onClose }: { text: ReactNode; action: ReactNode; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  return (
    <Modal title={action} onClose={onClose}>
      <p>{text}</p>
      <ErrorNotice error={error} />
      <div className="row row--end">
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void run(async () => {
          await onConfirm();
          onClose();
        })}>
          {action}
        </button>
      </div>
    </Modal>
  );
}

/** Runs one thing at a time and keeps its error. Gives whether it succeeded. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** A short message that also a screen reader tells. */
export function useFlash(ms = 4000): [string, (msg: string) => void] {
  const [msg, setMsg] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = useCallback(
    (m: string) => {
      setMsg(m);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setMsg(''), ms);
    },
    [ms],
  );
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return [msg, flash];
}

export function Flash({ message }: { message: string }) {
  return (
    <span className="flash" role="status">
      {message && (
        <>
          <CheckCircle2 size={16} aria-hidden="true" /> {message}
        </>
      )}
    </span>
  );
}

export function Tabs<K extends string>({ label, tabs, value, onChange }: { label: string; tabs: { id: K; label: ReactNode; count?: number }[]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" aria-pressed={tab.id === value} onClick={() => onChange(tab.id)}>
          {tab.label}
          {tab.count ? <span className="count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [done, flash] = useFlash(2000);
  return (
    <button type="button" className="btn btn--small" onClick={() => void navigator.clipboard.writeText(text).then(() => flash(t('common.copied')), () => undefined)}>
      <span role="status">{done || t('common.copy')}</span>
    </button>
  );
}

/** A secret that is shown once. */
export function SecretOnce({ label, secret, note }: { label: string; secret: string; note: string }) {
  return (
    <Notice kind="success">
      <p>{note}</p>
      <Field label={label}>{(p) => <input {...p} readOnly className="mono" value={secret} onFocus={(e) => e.target.select()} />}</Field>
      <CopyButton text={secret} />
    </Notice>
  );
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isDocument = (v: unknown): v is { name: string } => isObject(v) && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.mime === 'string' && typeof v.size === 'number';
const isPlain = (v: unknown) => !v || typeof v !== 'object';

/** What people see instead of the names in a value. A path has no places of lists in it. Null: the name or the value as it is. */
export interface Names {
  field: (path: string) => string | null;
  value?: (path: string, value: string) => string | null;
}

/** A value that anyone can read: the fields of an object as a list, a list of alike objects as a table or one below the other, the rest as text. */
export function ValueView({ value, names, path = '', depth = 0 }: { value: unknown; names?: Names | undefined; path?: string; depth?: number }) {
  const { t, number } = useI18n();
  const at = (key: string) => (path ? `${path}.${key}` : key);
  if (value === null || value === undefined || value === '') return <span className="muted">–</span>;
  if (typeof value === 'boolean') return <>{t(value ? 'common.yes' : 'common.no')}</>;
  if (typeof value === 'number') return <>{number(value, 4)}</>;
  if (typeof value === 'string') {
    // Only a value that is nothing but an address is a link, and the whole address stays visible.
    if (/^https?:\/\/[^\s<>"]+$/.test(value) && URL.canParse(value)) return <a className="text-value" href={value} target="_blank" rel="noopener noreferrer">{value}</a>;
    return <span className="text-value">{names?.value?.(path, value) ?? value}</span>;
  }
  if (depth > 3) return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="muted">–</span>;
    if (value.every((v) => isPlain(v) || isDocument(v))) {
      if (value.length > 12 && value.every((v) => typeof v === 'number')) return <span className="mono">[{value.slice(0, 6).map((v) => number(v as number, 4)).join('; ')} … ({number(value.length)})]</span>;
      return (
        <ul className="plain-list">
          {value.map((v, i) => (
            <li key={i}>
              <ValueView value={v} names={names} path={path} depth={depth + 1} />
            </li>
          ))}
        </ul>
      );
    }
    const rows = value.slice(0, 50);
    if (rows.every(isObject)) {
      // Sentences do not fit the columns of a table: each of them is shown one below the other.
      if (rows.some((r) => Object.values(r).some((v) => typeof v === 'string' && v.length > 40))) {
        return (
          <ol className="records">
            {rows.map((r, i) => (
              <li key={i}>
                <ValueView value={r} names={names} path={path} depth={depth + 1} />
              </li>
            ))}
          </ol>
        );
      }
      const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))].slice(0, 8);
      return (
        <div className="table-wrap" tabIndex={0} role="group">
          <table className="table table--small">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c} scope="col">{names?.field(at(c)) ?? c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c}>
                      <ValueView value={r[c]} names={names} path={at(c)} depth={depth + 1} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
  }
  if (isDocument(value)) return <span className="document-value"><FileText size={15} aria-hidden="true" /> {value.name}</span>;
  const entries = Object.entries(value as object);
  if (entries.length === 0) return <span className="muted">–</span>;
  return (
    <dl className="values">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{names?.field(at(k)) ?? k}</dt>
          <dd>
            <ValueView value={v} names={names} path={at(k)} depth={depth + 1} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export const debounced = (ms: number) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return (work: () => void) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(work, ms);
  };
};

/** A search text that waits until the typing pauses. */
export function useSearch(): [string, string, (v: string) => void] {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  return [text, query, setText];
}

export function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  const { t } = useI18n();
  return <input type="search" className="search" placeholder={label ?? t('common.search')} aria-label={label ?? t('common.search')} value={value} onChange={(e) => onChange(e.target.value)} />;
}
