import { ROLES, type Level, type Role } from '@awt/shared';
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, qs } from '../api/client.ts';
import type { List } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Card, Confirm, ErrorNotice, Field, Flash, Loading, PageHeader, SearchBox, SecretOnce, Tabs, useAction, useFlash, useLoader, useSearch } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

interface Person { id: string; name: string; email: string; role: Role; disabled: boolean; managed: boolean }
interface Key { id: string; name: string; role: Role; createdAt: string; expiresAt: string | null; lastUsedAt: string | null }
interface Entry { id: number; actor: string; action: string; target: string; at: string }

const submit = (work: () => void) => (e: FormEvent) => {
  e.preventDefault();
  work();
};

function You() {
  const { t } = useI18n();
  const { me, refresh } = useAuth();
  const [name, setName] = useState(me!.user.name);
  const [p, setP] = useState({ current: '', password: '' });
  const [message, flash] = useFlash();
  const profile = useAction();
  const password = useAction();
  return (
    <div className="grid-2">
      <Card title={t('settings.you')} actions={<Flash message={message} />}>
        <form onSubmit={submit(() => void profile.run(async () => {
          await api.patch('/me', { name });
          await refresh();
          flash(t('settings.saved'));
        }))}>
          <Field label={t('auth.yourName')} hint={me!.user.sso ? t('settings.nameFromSso') : undefined}>{(f) => <input {...f} required disabled={me!.user.sso} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <p className="muted">{me!.user.email} · {t(`role.${me!.organization!.role}`)}: {t(`role.${me!.organization!.role}.help`)}</p>
          <ErrorNotice error={profile.error} />
          {!me!.user.sso && <button className="btn btn--primary" disabled={profile.busy}>{t('common.save')}</button>}
        </form>
      </Card>
      {me!.user.password && <Card title={t('settings.password')}>
        <form onSubmit={submit(() => void password.run(async () => {
          await api.post('/me/password', p);
          setP({ current: '', password: '' });
          flash(t('settings.passwordChanged'));
        }))}>
          <Field label={t('settings.currentPassword')}>{(f) => <input {...f} type="password" autoComplete="current-password" required value={p.current} onChange={(e) => setP({ ...p, current: e.target.value })} />}</Field>
          <Field label={t('settings.newPassword')} hint={t('auth.passwordHint')}>{(f) => <input {...f} type="password" autoComplete="new-password" minLength={10} required value={p.password} onChange={(e) => setP({ ...p, password: e.target.value })} />}</Field>
          <ErrorNotice error={password.error} />
          <button className="btn" disabled={password.busy}>{t('settings.password')}</button>
        </form>
      </Card>}
    </div>
  );
}

function Organization() {
  const { t } = useI18n();
  const { me, refresh, may } = useAuth();
  const readOnly = !may('admin');
  const org = me!.organization!;
  const [v, setV] = useState({ name: org.name, days: org.settings.retentionDays ? String(org.settings.retentionDays) : '', types: (org.settings.eventTypes ?? []).join('\n') });
  const [message, flash] = useFlash();
  const { busy, error, run } = useAction();
  return (
    <Card title={t('settings.organization')} actions={<Flash message={message} />} className="narrow">
      <form onSubmit={submit(() => void run(async () => {
        await api.patch('/settings', { name: v.name, eventTypes: v.types.split('\n').map((x) => x.trim()).filter(Boolean), ...(v.days ? { retentionDays: Number(v.days) } : {}) });
        await refresh();
        flash(t('settings.saved'));
      }))}>
        <Field label={t('common.name')}>{(f) => <input {...f} required maxLength={120} disabled={readOnly} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <Field label={t('settings.retention')} hint={t('settings.retentionHint')} optional={!org.settings.retentionDays}>{(f) => <input {...f} type="number" min={1} max={3650} disabled={readOnly} required={!!org.settings.retentionDays} value={v.days} onChange={(e) => setV({ ...v, days: e.target.value })} />}</Field>
        <Field label={t('settings.eventTypes')} hint={t('settings.eventTypesHint')} optional>{(f) => <textarea {...f} rows={4} className="mono" disabled={readOnly} value={v.types} onChange={(e) => setV({ ...v, types: e.target.value })} />}</Field>
        <ErrorNotice error={error} />
        {!readOnly && <button className="btn btn--primary" disabled={busy}>{t('common.save')}</button>}
      </form>
    </Card>
  );
}

function People() {
  const { t } = useI18n();
  const { me, may } = useAuth();
  const manages = may('admin');
  const { data, error, reload } = useLoader(() => api.get<Person[]>('/members'), []);
  const empty = { name: '', email: '', role: 'operator' as Role, password: '' };
  const [v, setV] = useState(empty);
  const [removing, setRemoving] = useState<Person | null>(null);
  const add = useAction();
  const change = useAction();
  return (
    <>
      <Card title={t('settings.people')}>
        <ErrorNotice error={change.error ?? error} />
        {data?.some((p) => p.managed) && <p>{t('settings.managedHint')}</p>}
        {!data && !error && <Loading />}
        {data && (
          <div className="table-wrap" tabIndex={0} role="group" aria-label={t('settings.people')}>
            <table className="table">
              <thead><tr><th scope="col">{t('common.name')}</th><th scope="col">{t('auth.email')}</th><th scope="col">{t('settings.role')}</th>{manages && <th scope="col"><span className="sr-only">{t('common.actions')}</span></th>}</tr></thead>
              <tbody>
                {data.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">{p.name}</th>
                    <td>{p.email}</td>
                    <td>{!manages ? t(`role.${p.role}`) : <select aria-label={`${t('settings.role')}: ${p.name}`} value={p.role} disabled={change.busy} onChange={(e) => void change.run(async () => {
                      await api.patch(`/members/${p.id}`, { role: e.target.value });
                      await reload();
                    })}>{ROLES.map((r) => <option key={r} value={r}>{t(`role.${r}`)}</option>)}</select>} {p.managed && <span className="chip">{t('settings.managed')}</span>}</td>
                    {manages && <td className="num">{p.id !== me!.user.id && <button type="button" className="btn btn--small btn--quiet" aria-label={`${t('common.remove')}: ${p.name}`} onClick={() => setRemoving(p)}>{t('common.remove')}</button>}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {manages && me!.localLogin && <Card title={t('settings.addPerson')} className="narrow">
        <form onSubmit={submit(() => void add.run(async () => {
          await api.post('/members', v);
          setV(empty);
          await reload();
        }))}>
          <Field label={t('common.name')}>{(f) => <input {...f} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
          <Field label={t('auth.email')}>{(f) => <input {...f} type="email" autoComplete="off" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />}</Field>
          <Field label={t('settings.role')} hint={t(`role.${v.role}.help`)}>{(f) => <select {...f} value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role })}>{ROLES.map((r) => <option key={r} value={r}>{t(`role.${r}`)}</option>)}</select>}</Field>
          <Field label={t('settings.initialPassword')} hint={`${t('auth.passwordHint')}. ${t('settings.initialPasswordHint')}.`}>{(f) => <input {...f} type="password" autoComplete="new-password" minLength={10} required value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} />}</Field>
          <ErrorNotice error={add.error} />
          <button className="btn btn--primary" disabled={add.busy}>{t('common.add')}</button>
        </form>
      </Card>}
      {removing && <Confirm action={t('common.remove')} text={t('settings.removePerson', { name: removing.name })} onClose={() => setRemoving(null)} onConfirm={async () => {
        await api.delete(`/members/${removing.id}`);
        await reload();
      }} />}
    </>
  );
}

const KEY_ROLES: readonly Level[] = ['viewer', 'operator', 'editor'];

function Keys() {
  const { t, dateTime } = useI18n();
  const manages = useAuth().may('admin');
  const { data, error, reload } = useLoader(() => api.get<Key[]>('/api-keys'), []);
  const [v, setV] = useState({ name: '', role: 'operator' as Role, days: '365' });
  const [made, setMade] = useState('');
  const [revoking, setRevoking] = useState<Key | null>(null);
  const { busy, error: failed, run } = useAction();
  return (
    <div className="grid-2">
      <Card title={t('settings.keys')}>
        <ErrorNotice error={error} />
        {data?.length === 0 && <p className="muted">{t('settings.noKeys')}</p>}
        <ul className="plain-list list">
          {data?.map((k) => (
            <li key={k.id} className="row row--between">
              <div><strong>{k.name}</strong> <span className="chip">{t(`role.${k.role}`)}</span><p className="muted">{k.expiresAt && `${t('settings.keyExpires', { time: dateTime(k.expiresAt) })} · `}{k.lastUsedAt ? t('settings.keyUsed', { time: dateTime(k.lastUsedAt) }) : t('settings.keyNever')}</p></div>
              {manages && <button type="button" className="btn btn--small btn--quiet" aria-label={`${t('settings.revoke')}: ${k.name}`} onClick={() => setRevoking(k)}>{t('settings.revoke')}</button>}
            </li>
          ))}
        </ul>
      </Card>
      {manages && <Card title={t('settings.newKey')}>
        {made && <SecretOnce label={t('settings.keys')} secret={made} note={t('settings.keyOnce')} />}
        <form onSubmit={submit(() => void run(async () => {
          setMade((await api.post<{ key: string }>('/api-keys', { name: v.name, role: v.role, days: Number(v.days) })).key);
          setV({ ...v, name: '' });
          await reload();
        }))}>
          <Field label={t('common.name')}>{(f) => <input {...f} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
          <Field label={t('settings.role')} hint={t(`role.${v.role}.help`)}>{(f) => <select {...f} value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role })}>{KEY_ROLES.map((r) => <option key={r} value={r}>{t(`role.${r}`)}</option>)}</select>}</Field>
          <Field label={t('settings.keyDays')}>{(f) => <input {...f} type="number" min={1} max={3650} required value={v.days} onChange={(e) => setV({ ...v, days: e.target.value })} />}</Field>
          <ErrorNotice error={failed} />
          <button className="btn btn--primary" disabled={busy}>{t('settings.newKey')}</button>
        </form>
      </Card>}
      {revoking && <Confirm action={t('settings.revoke')} text={t('settings.revokeConfirm', { name: revoking.name })} onClose={() => setRevoking(null)} onConfirm={async () => {
        await api.delete(`/api-keys/${revoking.id}`);
        await reload();
      }} />}
    </div>
  );
}

function Audit() {
  const { t, maybe, dateTime } = useI18n();
  const [text, search, setText] = useSearch();
  const [limit, setLimit] = useState(50);
  const { data, error } = useLoader(() => api.get<List<Entry>>(`/audit${qs({ search, limit })}`), [search, limit]);
  return (
    <Card title={t('settings.audit')} actions={<SearchBox value={text} onChange={setText} />}>
      <ErrorNotice error={error} />
      {!data && !error && <Loading />}
      {data && (
        <div className="table-wrap" tabIndex={0} role="group" aria-label={t('settings.audit')}>
          <table className="table">
            <thead><tr><th scope="col">{t('settings.when')}</th><th scope="col">{t('settings.who')}</th><th scope="col">{t('settings.what')}</th><th scope="col">{t('settings.target')}</th></tr></thead>
            <tbody>{data.items.map((e) => <tr key={e.id}><td>{dateTime(e.at)}</td><td>{e.actor}</td><td>{maybe(`audit.${e.action}`) ?? e.action}</td><td>{e.target}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      {data && data.total > data.items.length && limit < 200 && <button type="button" className="btn" onClick={() => setLimit(Math.min(200, limit + 50))}>{t('common.more')}</button>}
    </Card>
  );
}

function Server() {
  const { t, dateTime } = useI18n();
  const { refresh } = useAuth();
  const { data, error, reload } = useLoader(() => api.get<{ id: string; name: string; createdAt: string; members: number }[]>('/organizations'), []);
  const [name, setName] = useState('');
  const { busy, error: failed, run } = useAction();
  return (
    <Card title={t('settings.organizations')} className="narrow">
      <ErrorNotice error={failed ?? error} />
      <ul className="plain-list list">{data?.map((o) => <li key={o.id}><strong>{o.name}</strong> <span className="muted">{t('settings.members', { count: o.members })} · {dateTime(o.createdAt)}</span></li>)}</ul>
      <form onSubmit={submit(() => void run(async () => {
        await api.post('/organizations', { name });
        setName('');
        await Promise.all([reload(), refresh()]);
      }))}>
        <Field label={t('settings.addOrganization')}>{(f) => <input {...f} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <button className="btn" disabled={busy}>{t('common.add')}</button>
      </form>
    </Card>
  );
}

type Tab = 'you' | 'organization' | 'people' | 'keys' | 'audit' | 'server';

export function Settings() {
  const { t } = useI18n();
  const { me, may } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs: { id: Tab; label: string }[] = [{ id: 'you', label: t('settings.you') }];
  if (may('inspect')) for (const id of ['organization', 'people', 'keys', 'audit'] as const) tabs.push({ id, label: t(`settings.${id}`) });
  if (me!.user.platformAdmin) tabs.push({ id: 'server', label: t('settings.server') });
  // The tab is in the address, so that another page can point to it. One that this person does not have opens the first.
  const tab = tabs.find((x) => x.id === params.get('tab'))?.id ?? 'you';
  const setTab = (id: Tab) => setParams(id === 'you' ? {} : { tab: id }, { replace: true });
  return (
    <>
      <PageHeader title={t('settings.title')} />
      <Tabs label={t('settings.title')} value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'you' && <You />}
      {tab === 'organization' && <Organization />}
      {tab === 'people' && <People />}
      {tab === 'keys' && <Keys />}
      {tab === 'audit' && <Audit />}
      {tab === 'server' && <Server />}
    </>
  );
}
