import { createHash } from 'node:crypto';
import { asText } from '@awt/shared';
import { StepError } from '../errors.ts';

/**
 * Writes the file of findings that Security Audit Toolkit imports (security-audit-findings, version 1;
 * docs/integrations.md). Nothing is guessed: a finding without a title or with an unknown severity stops the step, so that
 * a list is either sent whole or not at all.
 */
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
export const CATEGORIES = [
  'iam', 'mfa', 'backup-recovery', 'update-management', 'endpoint-security', 'data-retention', 'encryption', 'admin-privileges', 'logging-monitoring', 'incident-response', 'supply-chain',
  'business-continuity', 'awareness',
];
const MAX_FINDINGS = 5000;
const MAX_BYTES = 10 * 1024 * 1024;

export interface Finding {
  severity: string;
  code?: string;
  title: string;
  detail?: string;
  category?: string;
}

export interface FindingsFile {
  format: 'security-audit-findings';
  version: 1;
  title: string;
  source?: string;
  date: string;
  findings: Finding[];
}

export function findingsFile(from: { title: string; source: string; date: Date; findings: unknown }): FindingsFile {
  if (!Array.isArray(from.findings)) throw new StepError('findings', 'The findings are not a list');
  if (from.findings.length > MAX_FINDINGS) throw new StepError('too_many', `At most ${MAX_FINDINGS} findings can be sent at a time`);
  const title = from.title.trim();
  if (!title) throw new StepError('findings', 'The findings have no title');
  const wrong: string[] = [];
  const findings = from.findings.map((value: unknown, i): Finding => {
    const x = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const text = (key: string) => asText(x[key]).trim();
    const [severity, category] = [text('severity').toLowerCase(), text('category').toLowerCase()];
    if (!text('title')) wrong.push(`Finding ${i + 1} has no title`);
    if (!SEVERITIES.includes(severity)) wrong.push(`The severity of finding ${i + 1} is not ${SEVERITIES.join(', ')}`);
    if (category && !CATEGORIES.includes(category)) wrong.push(`The category of finding ${i + 1} is not known`);
    return { severity, ...(text('code') ? { code: text('code') } : {}), title: text('title'), ...(text('detail') ? { detail: text('detail') } : {}), ...(category ? { category } : {}) };
  });
  if (wrong.length > 0) throw new StepError('findings', `${wrong[0]}${wrong.length > 1 ? `, and ${wrong.length - 1} other faults` : ''}`, { details: wrong.slice(0, 50) });
  const source = from.source.trim();
  return { format: 'security-audit-findings', version: 1, title, ...(source ? { source } : {}), date: from.date.toISOString().slice(0, 10), findings };
}

/** The file as a form, and its checksum, by which the receiver recognises a file that it already has. */
export function findingsForm(file: FindingsFile, name: string): { body: string; contentType: string; sha256: string } {
  const content = JSON.stringify(file);
  if (Buffer.byteLength(content) > MAX_BYTES) throw new StepError('too_large', 'The findings are over 10 MB');
  const sha256 = createHash('sha256').update(content).digest('hex');
  // The checksum of the content cannot be a part of the content, so it is a safe boundary.
  const boundary = `awt-${sha256}`;
  return {
    body: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}\r\nContent-Disposition: form-data; name="adapter"\r\n\r\nfindings-json\r\n--${boundary}--\r\n`,
    contentType: `multipart/form-data; boundary=${boundary}`,
    sha256,
  };
}
