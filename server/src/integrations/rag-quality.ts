import { outboundStepError, joinUrl } from '../ai/http.ts';
import { StepError } from '../errors.ts';
import type { Outbound } from '../outbound.ts';

/**
 * RAG Quality Studio through its documented REST API (docs/integrations.md). It asks the questions of a dataset from a
 * search system and calculates the figures. This application starts a run, waits for it and reads the result.
 */
export interface StudioRun {
  id: string;
  datasetId: string;
  endpointId: string | null;
  label: string;
  status: string;
  summary: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
}
interface Side {
  firstRelevantRank?: number | null;
  recall?: Record<string, number | null>;
  citationIssues?: number | null;
}
export interface StudioQuestion {
  ref: string;
  kind?: string;
  status: string;
  reasons: string[];
  baseline: Side | null;
  candidate: Side | null;
}
export interface StudioComparison {
  counts: Record<string, number>;
  questions: StudioQuestion[];
}
export interface StudioInfo {
  /** The name of the token in the studio, and when it stops working. Null for the administrator's token of the studio's settings. */
  program: { name: string; expiresAt: string | null } | null;
}

const APP = 'rag-quality-studio';
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const strange = () => new StepError('receiver_answer', 'The answer is not that of RAG Quality Studio');

function refusal(status: number, body: unknown): StepError {
  const b = isObject(body) ? body : {};
  const issues = Array.isArray(b.issues) ? b.issues.filter(isObject).map((i) => `${text(i.path)}: ${text(i.message)}`).slice(0, 5) : [];
  const why = [text(b.message), text(b.detail), ...issues].filter(Boolean).join(' ');
  const details = { status, ...(b.error ? { code: text(b.error, 100) } : {}) };
  if (status === 401) return new StepError('token_refused', 'RAG Quality Studio does not accept the token. It is wrong, expired or revoked', { details });
  if (status === 403) return new StepError('token_level', 'The token does not allow this. It needs the level operator', { details });
  return new StepError('http_status', `The receiver answered with status ${status}${why ? `: ${why}` : ''}`, { retryable: status === 408 || status === 429 || status >= 500, details });
}

export type Studio = ReturnType<typeof ragQualityStudio>;

export function ragQualityStudio(outbound: Outbound, o: { baseUrl: string; token?: string }) {
  async function call(method: 'GET' | 'POST', path: string, r: { signal?: AbortSignal; json?: unknown; key?: string; timeoutMs?: number } = {}): Promise<Record<string, unknown>> {
    let res;
    try {
      res = await outbound.request({
        url: joinUrl(o.baseUrl, `/api/v1${path}`),
        method,
        headers: {
          'Accept-Language': 'en',
          ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}),
          ...(r.key ? { 'Idempotency-Key': r.key } : {}),
          ...(r.json === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(r.json === undefined ? {} : { body: JSON.stringify(r.json) }),
        timeoutMs: r.timeoutMs ?? 15_000,
        maxBytes: 50 * 1024 * 1024,
        ...(r.signal ? { signal: r.signal } : {}),
      });
    } catch (err) {
      throw outboundStepError(err);
    }
    let body: unknown;
    try {
      body = JSON.parse(res.text);
    } catch {
      // Something else answered, such as the sign-in page of a proxy.
    }
    if (res.status < 200 || res.status > 299) throw refusal(res.status, body);
    if (!isObject(body)) throw strange();
    return body;
  }
  const asRun = (v: unknown): StudioRun => {
    if (!isObject(v) || typeof v.id !== 'string' || !v.id || typeof v.status !== 'string') throw strange();
    return v as unknown as StudioRun;
  };
  const id = encodeURIComponent;

  return {
    /** Tries the token. This address answers 200 also to a wrong token, so the answer has to be read. */
    async info(signal: AbortSignal): Promise<StudioInfo> {
      const b = await call('GET', '/info', { signal });
      if (b.app !== APP) throw strange();
      if (b.authenticated !== true) throw o.token ? refusal(401, null) : new StepError('secret_missing', 'RAG Quality Studio needs a token');
      if (!Array.isArray(b.permissions) || !b.permissions.includes('work')) throw refusal(403, null);
      const p = isObject(b.program) ? b.program : null;
      return { program: p && { name: text(p.name), expiresAt: typeof p.expiresAt === 'string' ? p.expiresAt : null } };
    },
    /** The same key gives the same run, in the state in which it is now. The fields are always in the same order, so that a repeated request is the same to the byte. */
    start: async ({ datasetId, endpointId, label }: { datasetId: string; endpointId: string; label: string }, key: string, signal: AbortSignal) => asRun(await call('POST', '/runs', { json: { datasetId, endpointId, label }, key, signal })),
    run: async (runId: string, signal: AbortSignal) => asRun(await call('GET', `/runs/${id(runId)}`, { signal })),
    cancel: (runId: string) => call('POST', `/runs/${id(runId)}/cancel`, { timeoutMs: 5000 }),
    /** The newest run of the dataset and the endpoint that was done to the end. */
    async previous(datasetId: string, endpointId: string, signal: AbortSignal): Promise<StudioRun | null> {
      for (let cursor = ''; ; ) {
        const page = await call('GET', `/runs?datasetId=${id(datasetId)}&limit=200${cursor ? `&cursor=${id(cursor)}` : ''}`, { signal });
        if (!Array.isArray(page.items)) throw strange();
        // The address of an endpoint is not always shown whole, so only the ids are compared.
        const found = page.items.map(asRun).find((r) => r.datasetId === datasetId && r.endpointId === endpointId && r.status === 'completed' && r.summary);
        if (found) return found;
        if (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor === cursor) return null;
        cursor = page.nextCursor;
      }
    },
    async compare(baseline: string, candidate: string, signal: AbortSignal): Promise<StudioComparison> {
      const b = await call('GET', `/comparisons?baseline=${id(baseline)}&candidate=${id(candidate)}`, { signal, timeoutMs: 60_000 });
      if (!isObject(b.counts) || !Array.isArray(b.questions)) throw strange();
      return b as unknown as StudioComparison;
    },
    /** The pages for people. The studio keeps the place in the part after #. */
    runPage: (runId: string) => joinUrl(o.baseUrl, `/#/runs/${id(runId)}`),
    comparisonPage: (baseline: string, candidate: string) => joinUrl(o.baseUrl, `/#/compare?baseline=${id(baseline)}&candidate=${id(candidate)}`),
  };
}

const percent = (v: number | null | undefined, fi: boolean) => (typeof v === 'number' ? `${Math.round(v * 100)}${fi ? ' ' : ''}%` : '–');

/** What got worse in a question, in words. Has no text of the question or of the answer. */
export function explain(q: StudioQuestion, language: 'en' | 'fi'): string {
  const fi = language === 'fi';
  const [b, c] = [q.baseline ?? {}, q.candidate ?? {}];
  // The other figures of a question that failed are zero because of the failure.
  const reasons = q.reasons.includes('error_new') ? ['error_new'] : q.reasons;
  const said = reasons.map((reason) => {
    const [code, k] = reason.split('@') as [string, string?];
    if (code === 'error_new') return fi ? 'Hakujärjestelmä ei vastannut kysymykseen.' : 'The search system failed to answer.';
    if (code === 'rr_down') {
      const [from, to] = [b.firstRelevantRank ?? '–', c.firstRelevantRank];
      if (!to) return fi ? `Oikeaa lähdettä ei enää löytynyt (ennen sija ${from}).` : `No right source was found any more (place ${from} before).`;
      return fi ? `Ensimmäinen oikea lähde on sijalla ${to} (ennen ${from}).` : `The first right source is in place ${to} (${from} before).`;
    }
    if (code === 'recall_down' && k) {
      const [from, to] = [percent(b.recall?.[k], fi), percent(c.recall?.[k], fi)];
      if (k === '1') return fi ? `Ensimmäisellä sijalla oli ${to} oikeista lähteistä (ennen ${from}).` : `The first place had ${to} of the right sources (${from} before).`;
      return fi ? `Oikeista lähteistä ${to} oli ${k} ensimmäisen joukossa (ennen ${from}).` : `${to} of the right sources were among the first ${k} (${from} before).`;
    }
    if (code === 'citations_worse') return fi ? `Virheitä viittauksissa ${c.citationIssues ?? '–'} (ennen ${b.citationIssues ?? '–'}).` : `Problems in citations: ${c.citationIssues ?? '–'} (${b.citationIssues ?? '–'} before).`;
    if (code === 'abstention_worse') {
      if (q.kind === 'abstain') return fi ? 'Vastasi, vaikka olisi pitänyt jättää vastaamatta.' : 'Answered although it should have declined.';
      return fi ? 'Jätti vastaamatta, vaikka vastaus olisi löytynyt.' : 'Declined although there is an answer.';
    }
    return `${reason}.`;
  });
  return said.join(' ');
}
