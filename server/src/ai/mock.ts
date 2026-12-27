import { asNumber } from '@awt/shared';
import { createHash } from 'node:crypto';
import { estimateTokens, type AiProvider, type ChatRequest, type ExtractField, type ToolSpec } from './types.ts';

/**
 * A provider without a language model, for trying the application out, for the examples and for tests. The same input
 * always gives the same answer. It uses simple rules: the first sentences are the summary, keywords choose the label and
 * lines such as "Total: 124,00" give the fields. It is not meant for real work, and the user interface says so.
 */

export const MOCK_MODEL = 'mock-1';
const DIMENSIONS = 256;

const isFinnish = (s: string) => /[äö]|\b(ja|on|ei|että|kanssa|hei|kiitos|lasku)\b/i.test(s);
const sentences = (s: string) =>
  s
    .replace(/[#*>`_]+/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter((x) => x.length > 12);

function summarize(text: string, count: number): string {
  const all = sentences(text);
  if (all.length <= count) return all.join(' ') || text.trim().slice(0, 300);
  const words = new Map<string, number>();
  for (const w of text.toLowerCase().match(/\p{L}{5,}/gu) ?? []) words.set(w, (words.get(w) ?? 0) + 1);
  const score = (s: string, i: number) => {
    const own = s.toLowerCase().match(/\p{L}{5,}/gu) ?? [];
    return own.reduce((n, w) => n + (words.get(w) ?? 0), 0) / Math.sqrt(own.length + 4) + (i === 0 ? 3 : 0) + (/\d/.test(s) ? 0.5 : 0);
  };
  return all
    .map((s, i) => ({ s, i, score: score(s, i) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, count)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s)
    .join(' ');
}

function classify(text: string, labels: { label: string; keywords: string[] }[]) {
  const low = text.toLowerCase();
  const scored = labels.map((l) => ({
    label: l.label,
    hits: [...new Set([l.label, ...l.keywords].map((k) => k.toLowerCase().trim()).filter(Boolean))].filter((k) => low.includes(k)).length,
  }));
  const total = scored.reduce((n, s) => n + s.hits, 0);
  const best = scored.reduce((a, b) => (b.hits > a.hits ? b : a));
  // Without any keyword the last label wins, which people usually make the "other" one.
  return total === 0 ? { label: labels.at(-1)!.label, confidence: 0.2 } : { label: best.label, confidence: Math.round((best.hits / total) * 90 + 5) / 100 };
}

function dateOf(s: string): string | null {
  const iso = /\d{4}-\d{2}-\d{2}/.exec(s);
  if (iso) return iso[0];
  const fi = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s);
  return fi ? `${fi[3]}-${fi[2]!.padStart(2, '0')}-${fi[1]!.padStart(2, '0')}` : null;
}

function extractField(lines: string[], f: ExtractField): unknown {
  const names = [f.name.replace(/([a-zäö])([A-ZÄÖ])/g, '$1 $2').replaceAll('_', ' '), ...f.description.split(/[,/;]/)].map((n) => n.trim().toLowerCase()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const m = /^[\s*#-]*([^:]{2,60}):\s*(.*)$/.exec(line);
    if (!m || !names.includes(m[1]!.trim().toLowerCase())) continue;
    let value = m[2]!.trim();
    if (f.type === 'list') {
      const items = value ? value.split(/\s*[;,]\s*/) : [];
      for (const next of lines.slice(i + 1)) {
        const item = /^\s*[-*•]\s+(.+)$/.exec(next);
        if (!item) break;
        items.push(item[1]!.trim());
      }
      return items.length > 0 ? items : null;
    }
    if (!value) value = lines[i + 1]?.trim() ?? '';
    if (!value) return null;
    if (f.type === 'number') return asNumber(/-?[\d\s.,\u00a0]*\d/.exec(value)?.[0] ?? '');
    if (f.type === 'date') return dateOf(value);
    if (f.type === 'boolean') return /^(yes|true|kyllä|on)\b/i.test(value) ? true : /^(no|false|ei)\b/i.test(value) ? false : null;
    return value;
  }
  return null;
}

/** A vector from the words of the text, so that texts with the same words are near each other. */
export function mockVector(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    // The first letters stand for the word, which helps with endings such as those of Finnish.
    const h = createHash('md5').update(w.slice(0, 6)).digest();
    v[h.readUInt16BE(0) % DIMENSIONS]! += 1;
  }
  const length = Math.hypot(...v) || 1;
  return v.map((x) => Math.round((x / length) * 1e6) / 1e6);
}

function sampleArguments(tool: ToolSpec, task: string): Record<string, unknown> {
  const p = tool.parameters as { properties?: Record<string, { type?: string; enum?: unknown[]; default?: unknown }>; required?: string[] };
  return Object.fromEntries(
    Object.entries(p.properties ?? {})
      .filter(([name]) => !p.required || p.required.includes(name))
      .map(([name, s]) => [name, s.default ?? s.enum?.[0] ?? (s.type === 'number' || s.type === 'integer' ? 1 : s.type === 'boolean' ? true : task.slice(0, 200))]),
  );
}

/** An agent that uses each of its tools once, in order, and then answers with what they gave. */
function agentTurn(r: ChatRequest, task: string) {
  const called = new Set(r.messages.flatMap((m) => m.toolCalls ?? []).map((c) => c.name));
  const next = r.tools?.find((x) => !called.has(x.name));
  if (next) return { text: '', toolCalls: [{ id: `call_${called.size + 1}`, name: next.name, arguments: sampleArguments(next, task) }] };
  const results = r.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const heading = isFinnish(task) ? 'Jäljitelmävastaus ilman kielimallia. Tehtävä:' : 'Mock answer without a language model. Task:';
  const text = `${heading} ${summarize(task, 2)}${results.length ? `\n\n${results.map((x) => `- ${x.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}` : ''}`;
  return { text, toolCalls: [] };
}

function answer(r: ChatRequest): { text: string; toolCalls: { id: string; name: string; arguments: unknown }[] } {
  const t = r.task;
  const plain = (text: string) => ({ text, toolCalls: [] });
  switch (t.kind) {
    case 'summarize':
      return plain(summarize(t.text, t.sentences));
    case 'classify':
      return plain(JSON.stringify(classify(t.text, t.labels)));
    case 'translate':
      return plain(`[${t.language}] ${t.text}`);
    case 'extract': {
      const lines = t.text.split(/\r?\n/);
      return plain(JSON.stringify(Object.fromEntries(t.fields.map((f) => [f.name, extractField(lines, f)]))));
    }
    case 'agent': {
      const turn = agentTurn(r, t.task);
      return r.schema && turn.toolCalls.length === 0 ? plain(JSON.stringify(fill(r.schema, turn.text))) : turn;
    }
    case 'generate': {
      // The instructions come first and the material after them, so the last part says what the text is about.
      const material = t.prompt.split(/\n\s*\n/).at(-1) ?? t.prompt;
      return plain(
        isFinnish(t.prompt)
          ? `Hei,\n\nkiitos viestistäsi. Olemme käyneet sen läpi ja palaamme asiaan mahdollisimman pian.\n\nNäin ymmärsimme asian: ${summarize(material, 2)}\n\nYstävällisin terveisin\nAsiakaspalvelu\n\n(Jäljitelmävastaus: kielimallia ei käytetty.)`
          : `Hello,\n\nthank you for your message. We have read it and will get back to you as soon as possible.\n\nThis is how we understood it: ${summarize(material, 2)}\n\nKind regards\nCustomer service\n\n(Mock answer: no language model was used.)`,
      );
    }
  }
}

/** The simplest value that fits a schema, with the text in the first text field. */
function fill(schema: Record<string, unknown>, text: string): unknown {
  const s = schema as { type?: string; properties?: Record<string, Record<string, unknown>>; enum?: unknown[] };
  if (s.enum) return s.enum[0];
  if (s.type === 'object') return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, text)]));
  if (s.type === 'array') return [];
  if (s.type === 'number' || s.type === 'integer') return 0;
  if (s.type === 'boolean') return false;
  return text;
}

const wait = (ms: number, signal: AbortSignal) =>
  ms <= 0
    ? Promise.resolve()
    : new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason as Error)), { once: true });
      });

export function mockProvider(delayMs = 0): AiProvider {
  return {
    async chat(r) {
      await wait(delayMs, r.signal);
      const { text, toolCalls } = answer(r);
      return {
        text,
        toolCalls,
        model: r.model || MOCK_MODEL,
        usage: { tokensIn: estimateTokens(r.messages.map((m) => m.content).join('')), tokensOut: estimateTokens(text + JSON.stringify(toolCalls)), estimated: true },
      };
    },
    async embed(r) {
      await wait(delayMs, r.signal);
      return { vectors: r.texts.map(mockVector), model: r.model || MOCK_MODEL, usage: { tokensIn: estimateTokens(r.texts.join('')), tokensOut: 0, estimated: true } };
    },
    models: async () => [MOCK_MODEL],
  };
}
