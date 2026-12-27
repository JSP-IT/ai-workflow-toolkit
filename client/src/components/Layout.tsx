import { BookOpen, Bot, Cable, ClipboardCheck, FileText, Files, Gauge, LogOut, Menu, Play, Plug, Settings, Workflow, X, Bell } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { api } from '../api/client.ts';
import type { Approval, List, Notification } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { useI18n } from '../i18n/index.tsx';
import { useTheme, type ThemeChoice } from '../theme.tsx';
import { useErrorText, useLoader } from './ui.tsx';

export function LanguageSwitch() {
  const { locale, t } = useI18n();
  const { setLocale } = useAuth();
  return (
    <div className="segmented" role="group" aria-label={t('common.language')}>
      {(['fi', 'en'] as const).map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={locale === l} onClick={() => setLocale(l)}>
          {l === 'fi' ? 'Suomi' : 'English'}
        </button>
      ))}
    </div>
  );
}

export function ThemeSelect() {
  const { t } = useI18n();
  const { theme, setTheme } = useTheme();
  return (
    <select aria-label={t('theme.label')} value={theme} onChange={(e) => setTheme(e.target.value as ThemeChoice)}>
      {(['system', 'light', 'dark'] as const).map((c) => (
        <option key={c} value={c}>
          {t(`theme.${c}`)}
        </option>
      ))}
    </select>
  );
}

export function Logo() {
  return <img src="/favicon.svg" alt="" width={28} height={28} />;
}

function Notifications() {
  const { t, dateTime } = useI18n();
  const errorText = useErrorText();
  const { data, reload } = useLoader(() => api.get<{ unread: number; items: Notification[] }>('/notifications?limit=20'), [], 30_000);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const toggle = () => {
    setOpen(!open);
    if (!open) void reload();
    else if (data?.unread) void api.post('/notifications/read').then(reload, () => undefined);
  };
  return (
    <div className="popup-anchor" ref={box}>
      <button ref={button} type="button" className="icon-btn" aria-expanded={open} aria-label={t('notifications.open', { count: data?.unread ?? 0 })} onClick={toggle}>
        <Bell size={18} aria-hidden="true" />
        {data?.unread ? <span className="dot" aria-hidden="true">{data.unread > 99 ? '99+' : data.unread}</span> : null}
      </button>
      {open && (
        <div className="popup" role="group" aria-label={t('notifications.title')}>
          <h2>{t('notifications.title')}</h2>
          {data?.items.length === 0 && <p className="muted">{t('notifications.empty')}</p>}
          <ul className="plain-list">
            {data?.items.map((n) => {
              const text = n.kind === 'run_failed' ? errorText(n.message) : n.message;
              const body = (
                <>
                  <strong>{n.title}</strong>
                  <span className="muted">
                    {t(`notifications.${n.kind}`)} · {dateTime(n.createdAt)}
                  </span>
                  {text && <span>{text}</span>}
                </>
              );
              const to = n.kind === 'approval' ? '/approvals' : n.runId ? `/runs/${n.runId}` : null;
              return (
                <li key={n.id} className={n.read ? 'notification' : 'notification notification--new'}>
                  {to ? <Link to={to}>{body}</Link> : <div>{body}</div>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function OrganizationSwitch() {
  const { t } = useI18n();
  const { me, refresh } = useAuth();
  if (!me?.organization) return null;
  if (me.organizations.length < 2) return <p className="sidebar__org">{me.organization.name}</p>;
  return (
    <select
      aria-label={t('nav.organization')}
      value={me.organization.id}
      onChange={(e) => void api.post('/me/organization', { organizationId: e.target.value }).then(() => {
        window.history.pushState(null, '', '/');
        return refresh();
      })}
    >
      {me.organizations.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { me, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  const { data: pending } = useLoader(() => api.get<List<Approval>>('/approvals?limit=1'), [location.pathname], 20_000);
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      menu.current?.focus();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);

  const groups = [
    {
      label: t('nav.work'),
      links: [
        { to: '/', label: t('nav.dashboard'), Icon: Gauge },
        { to: '/workflows', label: t('nav.workflows'), Icon: Workflow },
        { to: '/templates', label: t('nav.templates'), Icon: Files },
        { to: '/runs', label: t('nav.runs'), Icon: Play },
        { to: '/approvals', label: t('nav.approvals'), Icon: ClipboardCheck, count: pending?.total },
      ],
    },
    {
      label: t('nav.build'),
      links: [
        { to: '/agents', label: t('nav.agents'), Icon: Bot },
        { to: '/knowledge', label: t('nav.knowledge'), Icon: BookOpen },
        { to: '/documents', label: t('nav.documents'), Icon: FileText },
        { to: '/tools', label: t('nav.tools'), Icon: Plug },
        { to: '/connections', label: t('nav.connections'), Icon: Cable },
        { to: '/settings', label: t('nav.settings'), Icon: Settings },
      ],
    },
  ];
  const full = /^\/workflows\/./.test(location.pathname);
  return (
    <div className={full ? 'app app--narrow' : 'app'}>
      <a className="skip" href="#content">
        {t('app.skip')}
      </a>
      <header className="topbar">
        <button ref={menu} type="button" className="icon-btn topbar__menu" aria-expanded={open} aria-controls="sidebar" aria-label={t(open ? 'nav.close' : 'nav.open')} onClick={() => setOpen(!open)}>
          {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        </button>
        <Link to="/" className="brand">
          <Logo />
          <span>{t('app.name')}</span>
        </Link>
        <div className="topbar__end">
          <Notifications />
          <span className="topbar__user">
            {me!.user.name} <span className="muted">{t(`role.${me!.organization!.role}`)}</span>
          </span>
        </div>
      </header>
      <aside id="sidebar" className={open ? 'sidebar sidebar--open' : 'sidebar'}>
        <OrganizationSwitch />
        <nav aria-label={t('nav.main')}>
          {groups.map((g) => (
            <div key={g.label}>
              <p className="sidebar__label">{g.label}</p>
              <ul>
                {g.links.map(({ to, label, Icon, count }: { to: string; label: string; Icon: typeof Gauge; count?: number | undefined }) => (
                  <li key={to}>
                    <NavLink to={to} end={to === '/'} title={full ? label : undefined}>
                      <Icon size={17} aria-hidden="true" />
                      <span className="sidebar__text">{label}</span>
                      {count ? <span className="count">{count}</span> : null}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="sidebar__end">
          <LanguageSwitch />
          <ThemeSelect />
          <button type="button" className="btn btn--quiet" onClick={() => void signOut()}>
            <LogOut size={16} aria-hidden="true" /> {t('nav.signOut')}
          </button>
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <main id="content" tabIndex={-1} className={full ? 'main main--full' : 'main'}>
        {children}
      </main>
    </div>
  );
}
