import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import { ssoAddress, useAuth } from '../auth.tsx';
import { LanguageSwitch, Logo } from '../components/Layout.tsx';
import { ErrorNotice, Field, Notice, useAction } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

function Frame({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <main className="auth">
      <div className="auth__box card">
        <div className="brand">
          <Logo />
          <span>{t('app.name')}</span>
        </div>
        <p className="muted">{t('auth.lead')}</p>
        <h1>{title}</h1>
        {children}
      </div>
      <LanguageSwitch />
    </main>
  );
}

/** Keeps the values of a small form by the names of its fields. */
function useForm<T extends Record<string, string>>(start: T) {
  const [values, setValues] = useState(start);
  return { values, bind: (k: keyof T & string) => ({ name: k, value: values[k], onChange: (e: { target: { value: string } }) => setValues({ ...values, [k]: e.target.value }) }) };
}

function SsoButton() {
  const { t, locale } = useI18n();
  const { ways } = useAuth();
  if (!ways?.sso) return null;
  const name = ways.sso.providerName;
  return (
    <>
      <a className="btn btn--primary btn--wide" href={ssoAddress(locale)}>{name ? t('auth.ssoNamed', { name }) : t('auth.sso')}</a>
      {ways.localLogin && <p className="muted">{t('auth.orPassword')}</p>}
    </>
  );
}

export function SignIn() {
  const { t } = useI18n();
  const { expired, refresh, ways } = useAuth();
  const { values, bind } = useForm({ email: '', password: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post('/auth/login', values);
      await refresh();
    });
  };
  return (
    <Frame title={t('auth.signIn')}>
      {ways?.signedOut ? <Notice kind="info">{t('auth.signedOut')}</Notice> : expired && <Notice kind="warning">{t('auth.expired')}</Notice>}
      <SsoButton />
      {ways?.localLogin !== false && <form onSubmit={submit}>
        <Field label={t('auth.email')}>{(p) => <input {...p} {...bind('email')} type="email" autoComplete="username" required />}</Field>
        <Field label={t('auth.password')}>{(p) => <input {...p} {...bind('password')} type="password" autoComplete="current-password" required />}</Field>
        <ErrorNotice error={error} />
        <button className={`btn btn--wide ${ways?.sso ? '' : 'btn--primary'}`} disabled={busy}>
          {t('auth.signIn')}
        </button>
      </form>}
    </Frame>
  );
}

export function Setup() {
  const { t, locale } = useI18n();
  const { refresh } = useAuth();
  const { values, bind } = useForm({ code: '', organization: '', name: '', email: '', password: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post('/auth/setup', { ...values, locale });
      await refresh();
    });
  };
  return (
    <Frame title={t('auth.setup')}>
      <SsoButton />
      <p>{t('auth.setupText')}</p>
      <form onSubmit={submit}>
        <Field label={t('auth.code')}>{(p) => <input {...p} {...bind('code')} className="mono" autoComplete="off" required />}</Field>
        <Field label={t('auth.organization')}>{(p) => <input {...p} {...bind('organization')} autoComplete="organization" required />}</Field>
        <Field label={t('auth.yourName')}>{(p) => <input {...p} {...bind('name')} autoComplete="name" required />}</Field>
        <Field label={t('auth.email')}>{(p) => <input {...p} {...bind('email')} type="email" autoComplete="username" required />}</Field>
        <Field label={t('auth.password')} hint={t('auth.passwordHint')}>{(p) => <input {...p} {...bind('password')} type="password" autoComplete="new-password" minLength={10} required />}</Field>
        <ErrorNotice error={error} />
        <button className="btn btn--primary btn--wide" disabled={busy}>
          {t('auth.create')}
        </button>
      </form>
    </Frame>
  );
}

export function NoOrganization() {
  const { t } = useI18n();
  const { me, refresh, signOut } = useAuth();
  const { values, bind } = useForm({ name: '' });
  const { busy, error, run } = useAction();
  return (
    <Frame title={t('nav.organization')}>
      {me?.user.platformAdmin ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const { id } = await api.post<{ id: string }>('/organizations', values);
              await api.post('/me/organization', { organizationId: id });
              await refresh();
            });
          }}
        >
          <Field label={t('auth.organization')}>{(p) => <input {...p} {...bind('name')} required />}</Field>
          <ErrorNotice error={error} />
          <button className="btn btn--primary btn--wide" disabled={busy}>
            {t('auth.newOrganization')}
          </button>
        </form>
      ) : (
        <p>{t('auth.noOrganization')}</p>
      )}
      <button type="button" className="btn btn--quiet" onClick={() => void signOut()}>
        {t('nav.signOut')}
      </button>
    </Frame>
  );
}
