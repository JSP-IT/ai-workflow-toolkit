import { CheckCircle2, Circle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client.ts';
import type { Dashboard as Data, List, RunSummary, WorkflowSummary, Approval } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Line, StackedBars } from '../components/charts.tsx';
import { Card, ErrorNotice, Loading, Notice, PageHeader, ProblemText, useLoader } from '../components/ui.tsx';
import { useI18n } from '../i18n/index.tsx';

function Tile({ label, value, to, note }: { label: string; value: ReactNode; to?: string; note?: ReactNode }) {
  const body = (
    <>
      <span className="tile__label">{label}</span>
      <span className="tile__value">{value}</span>
      {note && <span className="muted">{note}</span>}
    </>
  );
  return to ? <Link className="tile" to={to}>{body}</Link> : <div className="tile">{body}</div>;
}

/** The first steps for a new organisation. What has been done is read from the data, so the list cannot be wrong about it. */
function Guide({ hasRuns }: { hasRuns: boolean }) {
  const { t } = useI18n();
  const { me, may, setOnboarding } = useAuth();
  const { data } = useLoader(async () => {
    const [workflows, runs, decided] = await Promise.all([api.get<WorkflowSummary[]>('/workflows'), api.get<List<RunSummary>>('/runs?limit=1'), api.get<List<Approval>>('/approvals?status=decided&limit=1')]);
    return { created: workflows.length > 0, published: workflows.some((w) => w.publishedNumber !== null), run: runs.total > 0, decided: decided.total > 0 };
  }, [hasRuns]);
  if (me!.user.onboarding.hidden || !may('edit') || !data || Object.values(data).every(Boolean)) return null;
  const steps = [
    { done: data.created, to: '/templates', title: t('start.create'), text: t('start.createText') },
    { done: data.published, to: '/workflows', title: t('start.publish'), text: t('start.publishText') },
    { done: data.run, to: '/workflows', title: t('start.run'), text: t('start.runText') },
    { done: data.decided, to: '/approvals', title: t('start.approve'), text: t('start.approveText') },
  ];
  return (
    <Card title={t('start.title')} className="guide" actions={<button type="button" className="btn btn--quiet btn--small" onClick={() => void setOnboarding({ hidden: true })}>{t('start.hide')}</button>}>
      <p>{t('start.text')}</p>
      <ol>
        {steps.map((s) => (
          <li key={s.title} className={s.done ? 'guide__done' : ''}>
            {s.done ? <CheckCircle2 size={18} aria-hidden="true" /> : <Circle size={18} aria-hidden="true" />}
            <div>
              <Link to={s.to}>{s.title}</Link>
              {s.done && <span className="muted"> · {t('start.done')}</span>}
              <p className="muted">{s.text}</p>
            </div>
          </li>
        ))}
      </ol>
      <Notice>{t('start.mock')}</Notice>
    </Card>
  );
}

export function Dashboard() {
  const { t, number, duration, dateTime, locale } = useI18n();
  const [days, setDays] = useState(30);
  const { data: d, error, reload } = useLoader(() => api.get<Data>(`/dashboard?days=${days}`), [days], 15_000);
  const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale === 'fi' ? 'fi-FI' : 'en-GB', { day: 'numeric', month: locale === 'fi' ? 'numeric' : 'short', timeZone: 'UTC' });
  const header = (
    <PageHeader
      title={t('dashboard.title')}
      actions={
        <select aria-label={t('dashboard.period')} value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[7, 30, 90].map((n) => (
            <option key={n} value={n}>{t('dashboard.days', { count: n })}</option>
          ))}
        </select>
      }
    />
  );
  if (!d) return <>{header}{error ? <ErrorNotice error={error} retry={() => void reload()} /> : <Loading />}</>;
  const ended = d.succeeded + d.failed;
  const none = ended + d.cancelled === 0;
  return (
    <>
      {header}
      {error ? <ErrorNotice error={error} /> : null}
      <Guide hasRuns={ended > 0} />
      <div className="tiles">
        <Tile label={t('dashboard.active')} value={number(d.active)} to="/runs?status=running" />
        <Tile label={t('dashboard.waiting')} value={number(d.waiting)} to="/runs?status=waiting" />
        <Tile label={t('dashboard.approvals')} value={number(d.pendingApprovals)} to="/approvals" />
        <Tile label={t('dashboard.succeeded')} value={number(d.succeeded)} to="/runs?status=succeeded" note={ended > 0 ? `${number((d.succeeded / ended) * 100, 1)} %` : undefined} />
        <Tile label={t('dashboard.failed')} value={number(d.failed)} to="/runs?status=failed" />
        <Tile label={t('dashboard.average')} value={d.averageSeconds === null ? '–' : duration(d.averageSeconds)} />
        <Tile label={t('dashboard.tokens')} value={number(d.tokensIn + d.tokensOut)} />
        <Tile label={t('dashboard.cost')} value={d.cost === null ? '–' : number(d.cost, 2)} note={d.cost === null ? t('dashboard.noCost') : undefined} />
      </div>
      {none ? (
        <Card><p className="muted">{t('dashboard.empty')}</p></Card>
      ) : (
        <div className="grid-2">
          <Card className="span-2">
            <StackedBars
              title={t('dashboard.runsPerDay')}
              dayLabel={t('dashboard.day')}
              format={(n) => number(n)}
              series={[{ key: 'succeeded', label: t('dashboard.succeeded'), tone: 'series-1' }, { key: 'failed', label: t('dashboard.failed'), tone: 'series-2' }, { key: 'cancelled', label: t('dashboard.cancelled'), tone: 'series-3' }]}
              rows={d.daily.map((x) => ({ label: shortDay(x.day), values: { succeeded: x.succeeded, failed: x.failed, cancelled: x.cancelled } }))}
            />
          </Card>
          <Card>
            <Line unit="seconds" title={t('dashboard.durationPerDay')} dayLabel={t('dashboard.day')} format={duration} series={[{ key: 'v', label: t('dashboard.duration'), tone: 'series-1' }]} rows={d.daily.map((x) => ({ label: shortDay(x.day), values: { v: x.averageSeconds } }))} />
          </Card>
          <Card>
            <StackedBars title={t('dashboard.tokensPerDay')} dayLabel={t('dashboard.day')} format={(n) => number(n)} series={[{ key: 'v', label: t('dashboard.tokens'), tone: 'series-1' }]} rows={d.daily.map((x) => ({ label: shortDay(x.day), values: { v: x.tokens } }))} />
          </Card>
        </div>
      )}
      <div className="grid-2">
        <Card title={t('dashboard.workflows')}>
          {d.workflows.length === 0 ? <p className="muted">{t('dashboard.empty')}</p> : (
            <div className="table-wrap" tabIndex={0} role="group" aria-label={t('dashboard.workflows')}>
              <table className="table">
                <thead><tr><th scope="col">{t('runs.workflow')}</th><th scope="col" className="num">{t('nav.runs')}</th><th scope="col" className="num">{t('dashboard.failed')}</th><th scope="col" className="num">{t('dashboard.average')}</th></tr></thead>
                <tbody>
                  {d.workflows.map((w) => (
                    <tr key={w.id}>
                      <th scope="row"><Link to={`/workflows/${w.id}`}>{w.name}</Link></th>
                      <td className="num">{number(w.runs)}</td>
                      <td className="num">{number(w.failed)}</td>
                      <td className="num">{w.averageSeconds === null ? '–' : duration(w.averageSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title={t('dashboard.failedSteps')}>
          {d.failedSteps.length === 0 ? <p className="muted">{t('dashboard.noFailed')}</p> : (
            <ul className="plain-list list">
              {d.failedSteps.map((f, i) => (
                <li key={i}>
                  <Link to={`/runs/${f.runId}`}>{f.workflow}: {f.step}</Link> <span className="muted">{dateTime(f.at)}</span>
                  <ProblemText problem={f} />
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title={t('dashboard.agents')}>
          {d.agents.length === 0 ? <p className="muted">{t('dashboard.noAgents')}</p> : (
            <div className="table-wrap" tabIndex={0} role="group" aria-label={t('dashboard.agents')}>
              <table className="table">
                <thead><tr><th scope="col">{t('tools.agent')}</th><th scope="col" className="num">{t('dashboard.calls')}</th><th scope="col" className="num">{t('dashboard.denied')}</th><th scope="col" className="num">{t('dashboard.errors')}</th><th scope="col">{t('dashboard.lastAt')}</th></tr></thead>
                <tbody>
                  {d.agents.map((a) => (
                    <tr key={a.agent}>
                      <th scope="row">{a.agent}</th>
                      <td className="num">{number(a.calls)}</td>
                      <td className="num">{number(a.denied + a.rejected)}</td>
                      <td className="num">{number(a.errors)}</td>
                      <td>{dateTime(a.lastAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title={t('dashboard.models')}>
          {d.providers.length === 0 ? <p className="muted">{t('dashboard.empty')}</p> : (
            <div className="table-wrap" tabIndex={0} role="group" aria-label={t('dashboard.models')}>
              <table className="table">
                <thead><tr><th scope="col">{t('dashboard.model')}</th><th scope="col">{t('dashboard.provider')}</th><th scope="col" className="num">{t('dashboard.steps')}</th><th scope="col" className="num">{t('run.tokensLabel')}</th><th scope="col" className="num">{t('dashboard.cost')}</th></tr></thead>
                <tbody>
                  {d.providers.map((p) => (
                    <tr key={p.provider + p.model}>
                      <th scope="row" className="nowrap">{p.model || '–'}</th>
                      <td>{t(`kind.${p.provider}`)}</td>
                      <td className="num">{number(p.steps)}</td>
                      <td className="num">{number(p.tokens)}</td>
                      <td className="num">{p.cost === null ? '–' : number(p.cost, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
