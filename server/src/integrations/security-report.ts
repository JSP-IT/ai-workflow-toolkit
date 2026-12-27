import { asText } from '@awt/shared';
import { StepError } from '../errors.ts';

/**
 * Reads the report of a security assessment. The documented form is the JSON report of Security Audit Toolkit
 * (security-audit-report, version 1; docs/integrations.md). Its list of findings is read too, and other JSON when it has a list of risks or findings with a title and a severity, so
 * that reports of other tools work too. Nothing is judged here: the severities are those of the report.
 */
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
const ORDER: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
const SEVERITIES: Record<string, Severity> = {
  critical: 'critical', kriittinen: 'critical', high: 'high', korkea: 'high', severe: 'high', medium: 'medium', moderate: 'medium', keskitaso: 'medium', kohtalainen: 'medium',
  low: 'low', matala: 'low', minor: 'low', info: 'info', informational: 'info', none: 'info',
};
const CLOSED = /^(closed|resolved|fixed|done|verified|accepted|suljettu|korjattu|hyväksytty)$/i;

export interface Risk {
  id: string;
  title: string;
  severity: Severity;
  status: string;
  category: string;
  recommendation: string;
  owner: string;
  due: string | null;
}

type Raw = Record<string, unknown>;
const first = (o: Raw, ...keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null && v !== '');

export function readSecurityReport(value: unknown): { format: string; title: string; open: Risk[]; closed: number; counts: Record<Severity, number>; all: number } {
  let report = value;
  if (typeof report === 'string') {
    try {
      report = JSON.parse(report);
    } catch {
      throw new StepError('report', 'The report is not valid JSON');
    }
  }
  const r = (Array.isArray(report) ? { risks: report } : report) as Raw | null;
  const list = r && typeof r === 'object' ? first(r, 'risks', 'findings', 'issues') : null;
  if (!r || !Array.isArray(list)) throw new StepError('report', 'The report has no list of risks or findings');
  const about = (r.assessment && typeof r.assessment === 'object' ? r.assessment : {}) as Raw;
  const risks = list.filter((x): x is Raw => !!x && typeof x === 'object').map((x, i): Risk => {
    const severity = SEVERITIES[asText(first(x, 'severity', 'level', 'riskLevel', 'classification')).trim().toLowerCase()];
    const due = asText(first(x, 'due', 'dueDate', 'dueOn'));
    return {
      id: asText(first(x, 'id', 'reference', 'key', 'code') ?? `#${asText(x.number ?? i + 1)}`),
      title: asText(first(x, 'title', 'name', 'summary')) || '–',
      severity: severity ?? 'info',
      status: asText(first(x, 'status', 'state') ?? 'open'),
      category: asText(first(x, 'category', 'control', 'area')),
      recommendation: asText(first(x, 'recommendation', 'remediation', 'remediationInstructions', 'description', 'detail')),
      owner: asText(first(x, 'owner', 'responsible', 'responsiblePerson', 'assignee')),
      due: /^\d{4}-\d{2}-\d{2}/.exec(due)?.[0] ?? null,
    };
  });
  const open = risks.filter((x) => !CLOSED.test(x.status.trim())).sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  return {
    format: asText(r.format ?? r.contract) || 'unknown',
    title: asText(first(r, 'title', 'name') ?? first(about, 'title', 'name') ?? r.assessment),
    open,
    closed: risks.length - open.length,
    counts: Object.fromEntries(ORDER.map((s) => [s, open.filter((x) => x.severity === s).length])) as Record<Severity, number>,
    all: risks.length,
  };
}
