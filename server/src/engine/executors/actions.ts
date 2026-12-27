import { asText, evaluate } from '@awt/shared';
import { joinUrl } from '../../ai/http.ts';
import { canonical } from '../../canonical.ts';
import { StepError } from '../../errors.ts';
import { findingsFile, findingsForm } from '../../integrations/security-findings.ts';
import { signedHeaders } from '../../integrations/webhook.ts';
import { secretContext, useConnection } from '../../services/connections.ts';
import { schemaErrors } from '../../services/schema.ts';
import { allowedTool } from '../../services/tools.ts';
import { performOnce, type Outcome } from '../external.ts';
import { recordToolCall, useMcpTool } from '../tool-calls.ts';
import type { Executor, StepContext, StepResult } from '../types.ts';

/** Asks a person first when the administrator wants it for this connection or tool. Null: go on. */
export function permission(c: StepContext, needed: boolean, title: string, data: Record<string, unknown>): StepResult | null {
  if (!needed || c.run.dry_run) return null;
  // The permission is for exactly what the person saw. If a value has changed since then, they are asked again.
  const same = canonical(c.state.own?.seen) === canonical(JSON.parse(JSON.stringify(data)));
  if (!c.state.decision || !same) return { wait: 'approval', approval: { kind: 'action', title, data, role: 'operator' }, own: { seen: data } };
  if (c.state.decision.decision !== 'approved') throw new StepError('rejected', 'A person did not allow the action');
  return null;
}

/** What the status code says about the effect. Only clear refusals are certain; a broken gateway may have passed the request on. */
function outcomeOf(status: number, result: unknown, safe: boolean): Outcome {
  if (status >= 200 && status < 300) return { effect: 'done', result };
  const retryable = status === 408 || status === 425 || status === 429 || status >= 500;
  const error = new StepError('http_status', `The receiver answered with status ${status}`, { retryable, details: { status } });
  const refused = (status >= 300 && status < 500 && status !== 408) || status === 503;
  return { effect: safe || refused ? 'certain_failure' : 'unknown', error };
}

const http: Executor = async (c) => {
  const connection = await useConnection(c.db, c.run.org_id, c.node.config.connectionId, ['http']);
  const settings = connection.config as { baseUrl: string; allowedMethods: string[]; authHeader: string; authPrefix: string; headers: Record<string, string> };
  const method = asText(c.node.config.method ?? 'GET');
  if (!settings.allowedMethods.includes(method)) throw new StepError('method_not_allowed', `The connection ${connection.name} does not allow ${method}`);
  const base = new URL(settings.baseUrl);
  const root = base.pathname.replace(/\/+$/, '');
  const url = new URL(base);
  // Data in the path cannot leave the address of the connection: the result is compared with it.
  url.pathname = `${root}/${c.text('path').replace(/^\/+/, '')}`;
  if (url.origin !== base.origin || !(url.pathname === root || url.pathname.startsWith(`${root}/`)) || /%2e%2e|%2f|%5c|\\/i.test(url.pathname)) {
    throw new StepError('path_not_allowed', 'The path leads outside the address of the connection');
  }
  for (const [k, v] of Object.entries((c.value('query') as Record<string, unknown> | undefined) ?? {})) if (v !== null && v !== '') url.searchParams.set(k, asText(v));
  const source = asText(c.node.config.body).trim();
  const body = source && !['GET', 'DELETE'].includes(method) ? JSON.stringify(evaluate(source, c.scope, c.now())) : undefined;
  const shown = { connection: connection.name, method, url: url.href, ...(body === undefined ? {} : { body: JSON.parse(body) as unknown }) };
  c.showInput(shown);
  if (c.run.dry_run) return { done: true, output: { simulated: true, status: 200, body: null, request: shown } };
  const safe = method === 'GET';
  const wait = permission(c, connection.require_approval && !safe, `${method} ${connection.name}`, shown);
  if (wait) return wait;
  const repeatable = ['GET', 'PUT', 'DELETE'].includes(method) || c.node.config.repeatable === true;
  const result = await performOnce(c, { target: `${method} ${url.origin}${url.pathname}`, repeatable }, async (key) => {
    const secret = connection.secret ? c.box.open(connection.secret, secretContext('connections', connection.id)) : null;
    const res = await c.outbound.request({
      url: url.href,
      method,
      headers: {
        ...settings.headers,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(safe ? {} : { 'Idempotency-Key': key }),
        ...(secret ? { [settings.authHeader]: `${settings.authPrefix}${secret}` } : {}),
      },
      ...(body === undefined ? {} : { body }),
      timeoutMs: c.timeoutMs,
      signal: c.signal,
    });
    let answer: unknown = res.text;
    if (/\bjson\b/i.test(res.contentType)) {
      try {
        answer = JSON.parse(res.text);
      } catch {
        // Not JSON after all: the text is kept.
      }
    }
    return outcomeOf(res.status, { status: res.status, body: answer }, safe);
  });
  return { done: true, output: result };
};

const webhook: Executor = async (c) => {
  const connection = await useConnection(c.db, c.run.org_id, c.node.config.connectionId, ['webhook']);
  const event = asText(c.node.config.event);
  if (!/^[A-Za-z0-9._:-]{1,100}$/.test(event)) throw new StepError('event', 'The type of the event can have letters, digits, dots, colons, dashes and underscores');
  const body = JSON.stringify(evaluate(asText(c.node.config.body), c.scope, c.now()) ?? null);
  const shown = { connection: connection.name, event, body: JSON.parse(body) as unknown };
  c.showInput(shown);
  if (c.run.dry_run) return { done: true, output: { simulated: true, status: 200, request: shown } };
  const wait = permission(c, connection.require_approval, `${event} → ${connection.name}`, shown);
  if (wait) return wait;
  if (!connection.secret) throw new StepError('secret_missing', `The connection ${connection.name} has no signing key`);
  const secret = c.box.open(connection.secret, secretContext('connections', connection.id));
  // Receivers of this contract must remove duplicates by the key, so an uncertain delivery is repeated.
  const result = await performOnce(c, { target: `webhook ${connection.name}`, repeatable: true }, async (key) => {
    const res = await c.outbound.request({
      url: asText(connection.config.url),
      method: 'POST',
      headers: signedHeaders(secret, key, event, body, c.now(), c.step.attempt),
      body,
      timeoutMs: c.timeoutMs,
      maxBytes: 64 * 1024,
      signal: c.signal,
    });
    return outcomeOf(res.status, { status: res.status }, false);
  });
  return { done: true, output: result };
};

const sendFindings: Executor = async (c) => {
  const connection = await useConnection(c.db, c.run.org_id, c.node.config.connectionId, ['security-audit']);
  // The day of the run and not of the attempt, so that every attempt sends the same file.
  const file = findingsFile({ title: c.text('title'), source: c.text('source'), date: new Date(c.run.started_at), findings: evaluate(asText(c.node.config.findings), c.scope, c.now()) });
  const form = findingsForm(file, `findings-${c.run.id}.json`);
  const { title, source, date, findings } = file;
  const shown = { connection: connection.name, title, source: source ?? '', date, findings };
  c.showInput(shown);
  const count = findings.length;
  if (c.run.dry_run) return { done: true, output: { simulated: true, importId: null, count, alreadyThere: false } };
  if (!connection.secret) throw new StepError('secret_missing', `The connection ${connection.name} has no import token`);
  const wait = permission(c, connection.require_approval, `${title} → ${connection.name}`, shown);
  if (wait) return wait;
  const secret = c.box.open(connection.secret, secretContext('connections', connection.id));
  const url = joinUrl(asText(connection.config.baseUrl), '/api/v1/ingest');
  // The receiver does not know the key, but it refuses a file that it already has.
  const result = await performOnce(c, { target: `sha256:${form.sha256} POST ${url}`, repeatable: 'same' }, async () => {
    const res = await c.outbound.request({
      url,
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': form.contentType },
      body: form.body,
      timeoutMs: c.timeoutMs,
      maxBytes: 64 * 1024,
      signal: c.signal,
    });
    let answer: Record<string, unknown> = {};
    try {
      answer = (JSON.parse(res.text) as Record<string, unknown> | null) ?? {};
    } catch {
      // Something else answered, such as a proxy. The status tells enough.
    }
    if (res.status === 409 && answer.code === 'imported_before') return { effect: 'done', result: { importId: null, count, alreadyThere: true } };
    if (res.status >= 200 && res.status < 300 && typeof answer.id !== 'string') {
      // For example the page of a proxy that asks to sign in.
      return { effect: 'unknown', error: new StepError('receiver_answer', 'The answer is not that of Security Audit Toolkit') };
    }
    const outcome = outcomeOf(res.status, { importId: answer.id, count, alreadyThere: false }, false);
    if (outcome.error && typeof answer.title === 'string') {
      outcome.error = new StepError('http_status', `${outcome.error.message}: ${answer.title.slice(0, 300)}`, { retryable: outcome.error.retryable, details: { status: res.status, code: asText(answer.code).slice(0, 100) } });
    }
    return outcome;
  });
  return { done: true, output: result };
};

const mcp: Executor = async (c) => {
  const tool = await allowedTool(c.db, c.run.org_id, asText(c.node.config.toolId), 'workflow');
  const args = (c.value('arguments') as Record<string, unknown> | undefined) ?? {};
  const name = `${tool.server_name}: ${tool.name}`;
  c.showInput({ tool: name, arguments: args });
  const errors = schemaErrors(tool.input_schema, args);
  if (errors.length > 0) throw new StepError('arguments', 'The arguments do not fit the tool', { details: errors });
  const rejected = c.state.decision && c.state.decision.decision !== 'approved';
  if (rejected) await recordToolCall(c, { tool: name, arguments: args, status: 'rejected' });
  const wait = permission(c, tool.require_approval, name, { arguments: args });
  if (wait) return wait;
  const answer = await useMcpTool(c, tool, args, {});
  if (answer.isError) throw new StepError('tool_error', `The tool ${tool.name} reported an error`, { details: { answer: answer.text.slice(0, 1000) } });
  return { done: true, output: { text: answer.text, data: answer.data, ...(c.run.dry_run ? { simulated: true } : {}) } };
};

export const actionExecutors: Record<string, Executor> = { 'http.request': http, 'webhook.send': webhook, 'findings.send': sendFindings, 'mcp.tool': mcp };
