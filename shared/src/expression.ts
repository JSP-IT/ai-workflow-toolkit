/**
 * The expression language of the workflows: `{{ steps.extract.total * 1.255 }}`. It is parsed and evaluated here, in
 * plain code with fixed limits. There is no eval, no access to JavaScript objects or prototypes, no assignment, no loops
 * and no input or output, so a workflow author or a model's answer cannot run code with it.
 */

export type Scope = Readonly<Record<string, unknown>>;

export class ExpressionError extends Error {
  readonly position: number;
  constructor(message: string, position = 0) {
    super(message);
    this.name = 'ExpressionError';
    this.position = position;
  }
}

type Node =
  | { k: 'lit'; v: unknown }
  | { k: 'name'; name: string; at: number }
  | { k: 'get'; of: Node; key: Node; at: number }
  | { k: 'call'; fn: string; args: Node[]; at: number }
  | { k: 'un'; op: string; a: Node; at: number }
  | { k: 'bin'; op: string; a: Node; b: Node; at: number }
  | { k: 'if'; c: Node; a: Node; b: Node }
  | { k: 'list'; items: Node[] }
  | { k: 'obj'; entries: [string, Node][] };

const MAX_SOURCE = 4000;
const MAX_DEPTH = 60;
const MAX_STEPS = 200_000;
const MAX_TEXT = 2_000_000;
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

interface Token {
  t: 'num' | 'str' | 'name' | 'op' | 'end';
  v: string;
  at: number;
}

const OPERATORS = ['===', '!==', '==', '!=', '<=', '>=', '&&', '||', '??', '+', '-', '*', '/', '%', '<', '>', '!', '(', ')', '[', ']', '{', '}', ',', ':', '?', '.'];
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r' };

function tokenize(source: string): Token[] {
  if (source.length > MAX_SOURCE) throw new ExpressionError(`An expression can have at most ${MAX_SOURCE} characters`);
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const at = i;
    if (/[0-9]/.test(c)) {
      while (i < source.length && /[0-9]/.test(source[i]!)) i++;
      if (source[i] === '.' && /[0-9]/.test(source[i + 1] ?? '')) {
        i++;
        while (i < source.length && /[0-9]/.test(source[i]!)) i++;
      }
      tokens.push({ t: 'num', v: source.slice(at, i), at });
    } else if (/[\p{L}_$]/u.test(c)) {
      while (i < source.length && /[\p{L}\p{N}_$]/u.test(source[i]!)) i++;
      tokens.push({ t: 'name', v: source.slice(at, i), at });
    } else if (c === '"' || c === "'") {
      let text = '';
      i++;
      while (i < source.length && source[i] !== c) {
        if (source[i] === '\\') {
          i++;
          const e = source[i];
          if (e === undefined) break;
          text += ESCAPES[e] ?? e;
        } else text += source[i];
        i++;
      }
      if (i >= source.length) throw new ExpressionError('The text has no closing quote', at);
      i++;
      tokens.push({ t: 'str', v: text, at });
    } else {
      const op = OPERATORS.find((o) => source.startsWith(o, i));
      if (!op) throw new ExpressionError(`Unexpected character ${c}`, at);
      i += op.length;
      tokens.push({ t: 'op', v: op, at });
    }
  }
  tokens.push({ t: 'end', v: '', at: source.length });
  return tokens;
}

const LEVELS = [['??'], ['||'], ['&&'], ['==', '!=', '===', '!=='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];

class Parser {
  private i = 0;
  private depth = 0;
  private readonly tokens: Token[];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parse(): Node {
    const node = this.expression();
    const rest = this.peek();
    if (rest.t !== 'end') throw new ExpressionError(`Unexpected ${rest.v}`, rest.at);
    return node;
  }

  private peek(): Token {
    return this.tokens[this.i]!;
  }

  private take(op: string): boolean {
    const t = this.peek();
    if (t.t !== 'op' || t.v !== op) return false;
    this.i++;
    return true;
  }

  private expect(op: string): void {
    if (!this.take(op)) throw new ExpressionError(`Expected ${op}`, this.peek().at);
  }

  private expression(): Node {
    if (++this.depth > MAX_DEPTH) throw new ExpressionError('The expression is nested too deeply', this.peek().at);
    let node = this.binary(0);
    if (this.take('?')) {
      const a = this.expression();
      this.expect(':');
      node = { k: 'if', c: node, a, b: this.expression() };
    }
    this.depth--;
    return node;
  }

  private binary(level: number): Node {
    const ops = LEVELS[level];
    if (!ops) return this.unary();
    let a = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.t !== 'op' || !ops.includes(t.v)) return a;
      this.i++;
      a = { k: 'bin', op: t.v, a, b: this.binary(level + 1), at: t.at };
    }
  }

  private unary(): Node {
    const t = this.peek();
    if (t.t === 'op' && (t.v === '!' || t.v === '-')) {
      this.i++;
      if (++this.depth > MAX_DEPTH) throw new ExpressionError('The expression is nested too deeply', t.at);
      const a = this.unary();
      this.depth--;
      return { k: 'un', op: t.v, a, at: t.at };
    }
    return this.postfix(this.primary());
  }

  private postfix(start: Node): Node {
    let node = start;
    for (;;) {
      const at = this.peek().at;
      if (this.take('.')) {
        const t = this.peek();
        if (t.t !== 'name') throw new ExpressionError('Expected a name after the dot', t.at);
        this.i++;
        node = { k: 'get', of: node, key: { k: 'lit', v: t.v }, at };
      } else if (this.take('[')) {
        const key = this.expression();
        this.expect(']');
        node = { k: 'get', of: node, key, at };
      } else return node;
    }
  }

  private primary(): Node {
    const t = this.peek();
    this.i++;
    if (t.t === 'num') return { k: 'lit', v: Number(t.v) };
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'name') {
      if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (this.take('(')) return { k: 'call', fn: t.v, args: this.list(')'), at: t.at };
      return { k: 'name', name: t.v, at: t.at };
    }
    if (t.t === 'op' && t.v === '(') {
      const node = this.expression();
      this.expect(')');
      return node;
    }
    if (t.t === 'op' && t.v === '[') return { k: 'list', items: this.list(']') };
    if (t.t === 'op' && t.v === '{') return this.object();
    throw new ExpressionError(t.t === 'end' ? 'The expression ends too early' : `Unexpected ${t.v}`, t.at);
  }

  private list(close: string): Node[] {
    const items: Node[] = [];
    if (this.take(close)) return items;
    do items.push(this.expression());
    while (this.take(','));
    this.expect(close);
    return items;
  }

  private object(): Node {
    const entries: [string, Node][] = [];
    if (this.take('}')) return { k: 'obj', entries };
    do {
      const t = this.peek();
      if (t.t !== 'name' && t.t !== 'str') throw new ExpressionError('Expected a field name', t.at);
      if (FORBIDDEN.has(t.v)) throw new ExpressionError(`The name ${t.v} is not allowed`, t.at);
      this.i++;
      this.expect(':');
      entries.push([t.v, this.expression()]);
    } while (this.take(','));
    this.expect('}');
    return { k: 'obj', entries };
  }
}

export function asText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v, null, 2);
}

export function truthy(v: unknown): boolean {
  return Array.isArray(v) ? v.length > 0 : Boolean(v);
}

/** Reads numbers also from text such as "1 240,50 €". Not a number gives null. */
export function asNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v !== 'string') return null;
  let s = v.replace(/[\s\u00a0\u202f]/g, '').replace(/[€$£%]|EUR|USD/gi, '').replace('\u2212', '-');
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replaceAll('.', '').replace(',', '.') : s.replaceAll(',', '');
  else if (comma >= 0) s = s.replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === 'number' && typeof b === 'string') return asNumber(b) === a;
  if (typeof a === 'string' && typeof b === 'number') return asNumber(a) === b;
  return false;
}

export function getProperty(of: unknown, key: unknown): unknown {
  if (of === null || of === undefined) return null;
  if (typeof key === 'number' || (typeof key === 'string' && /^\d+$/.test(key))) {
    if (Array.isArray(of) || typeof of === 'string') return of[Number(key)] ?? null;
  }
  if (key === 'length' && (typeof of === 'string' || Array.isArray(of))) return of.length;
  if (typeof of !== 'object' || typeof key !== 'string' || FORBIDDEN.has(key)) return null;
  return Object.hasOwn(of, key) ? ((of as Record<string, unknown>)[key] ?? null) : null;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const round = (n: number, digits: number) => {
  const f = 10 ** Math.min(Math.max(Math.trunc(digits), 0), 10);
  return (Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * f)) / f;
};
const day = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === '') return null;
  const finnish = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(asText(v).trim());
  const d = new Date(finnish ? `${finnish[3]}-${finnish[2]!.padStart(2, '0')}-${finnish[1]!.padStart(2, '0')}T00:00:00Z` : asText(v));
  return Number.isNaN(d.getTime()) ? null : d;
};

type Fn = { min: number; max: number; help: string; run: (a: unknown[], now: Date) => unknown };
const fn = (min: number, max: number, help: string, run: Fn['run']): Fn => ({ min, max, help, run });

/** The functions of the language. `map`, `filter`, `find`, `any`, `all` and `sortBy` are separate: they bind `it`. */
export const FUNCTIONS: Readonly<Record<string, Fn>> = {
  text: fn(1, 1, 'text(value)', ([v]) => asText(v)),
  number: fn(1, 1, 'number(value)', ([v]) => asNumber(v)),
  lower: fn(1, 1, 'lower(text)', ([v]) => asText(v).toLowerCase()),
  upper: fn(1, 1, 'upper(text)', ([v]) => asText(v).toUpperCase()),
  trim: fn(1, 1, 'trim(text)', ([v]) => asText(v).trim()),
  length: fn(1, 1, 'length(textOrList)', ([v]) => (Array.isArray(v) ? v.length : asText(v).length)),
  slice: fn(2, 3, 'slice(textOrList, start, end)', ([v, a, b]) => {
    const from = asNumber(a) ?? 0;
    const to = b === undefined || b === null ? undefined : (asNumber(b) ?? undefined);
    return Array.isArray(v) ? v.slice(from, to) : asText(v).slice(from, to);
  }),
  replace: fn(3, 3, 'replace(text, find, with)', ([v, a, b]) => (asText(a) === '' ? asText(v) : asText(v).split(asText(a)).join(asText(b)))),
  split: fn(2, 2, 'split(text, separator)', ([v, s]) => asText(v).split(asText(s))),
  join: fn(1, 2, 'join(list, separator)', ([v, s]) => list(v).map(asText).join(s === undefined ? ', ' : asText(s))),
  contains: fn(2, 2, 'contains(textOrList, value)', ([v, x]) =>
    Array.isArray(v) ? v.some((i) => equal(i, x)) : asText(v).toLowerCase().includes(asText(x).toLowerCase()),
  ),
  startsWith: fn(2, 2, 'startsWith(text, start)', ([v, s]) => asText(v).startsWith(asText(s))),
  coalesce: fn(1, 10, 'coalesce(a, b, …)', (a) => a.find((v) => v !== null && v !== undefined && v !== '') ?? null),
  sum: fn(1, 1, 'sum(list)', ([v]) => round(list(v).reduce<number>((s, x) => s + (asNumber(x) ?? 0), 0), 10)),
  min: fn(1, 1, 'min(list)', ([v]) => extreme(v, Math.min)),
  max: fn(1, 1, 'max(list)', ([v]) => extreme(v, Math.max)),
  average: fn(1, 1, 'average(list)', ([v]) => {
    const n = numbers(v);
    return n.length === 0 ? null : n.reduce((s, x) => s + x, 0) / n.length;
  }),
  round: fn(1, 2, 'round(number, decimals)', ([v, d]) => {
    const n = asNumber(v);
    return n === null ? null : round(n, asNumber(d) ?? 0);
  }),
  abs: fn(1, 1, 'abs(number)', ([v]) => {
    const n = asNumber(v);
    return n === null ? null : Math.abs(n);
  }),
  first: fn(1, 1, 'first(list)', ([v]) => list(v)[0] ?? null),
  last: fn(1, 1, 'last(list)', ([v]) => list(v).at(-1) ?? null),
  concat: fn(1, 10, 'concat(list, list, …)', (a) => a.flatMap(list)),
  unique: fn(1, 1, 'unique(list)', ([v]) => [...new Map(list(v).map((x) => [JSON.stringify(x), x])).values()]),
  keys: fn(1, 1, 'keys(object)', ([v]) => (v && typeof v === 'object' ? Object.keys(v) : [])),
  merge: fn(1, 10, 'merge(object, object, …)', (a) => {
    const out: Record<string, unknown> = {};
    for (const o of a) if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) if (!FORBIDDEN.has(k)) out[k] = v;
    return out;
  }),
  json: fn(1, 1, 'json(value)', ([v]) => JSON.stringify(v ?? null)),
  parseJson: fn(1, 1, 'parseJson(text)', ([v]) => {
    try {
      return JSON.parse(asText(v)) as unknown;
    } catch {
      return null;
    }
  }),
  now: fn(0, 0, 'now()', (_a, now) => now.toISOString()),
  today: fn(0, 0, 'today()', (_a, now) => now.toISOString().slice(0, 10)),
  addDays: fn(2, 2, 'addDays(date, days)', ([v, n]) => {
    const d = day(v);
    return d ? new Date(d.getTime() + (asNumber(n) ?? 0) * 86_400_000).toISOString().slice(0, 10) : null;
  }),
  daysBetween: fn(2, 2, 'daysBetween(from, to)', ([a, b]) => {
    const [x, y] = [day(a), day(b)];
    return x && y ? Math.round((y.getTime() - x.getTime()) / 86_400_000) : null;
  }),
  isEmpty: fn(1, 1, 'isEmpty(value)', ([v]) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)),
};

/** Functions whose second argument is evaluated for each item, with `it` and `index`. */
export const LIST_FUNCTIONS = ['map', 'filter', 'find', 'any', 'all', 'sortBy'] as const;

const numbers = (v: unknown) => list(v).map(asNumber).filter((n) => n !== null);
const extreme = (v: unknown, pick: (...n: number[]) => number) => {
  const n = numbers(v);
  return n.length === 0 ? null : n.reduce((a, b) => pick(a, b));
};

class Evaluator {
  private steps = 0;
  private readonly now: Date;

  constructor(now: Date) {
    this.now = now;
  }

  run(n: Node, scope: Scope): unknown {
    if (++this.steps > MAX_STEPS) throw new ExpressionError('The expression takes too long');
    switch (n.k) {
      case 'lit':
        return n.v;
      case 'name':
        if (FORBIDDEN.has(n.name) || !Object.hasOwn(scope, n.name)) throw new ExpressionError(`Unknown name ${n.name}`, n.at);
        return scope[n.name] ?? null;
      case 'get':
        return getProperty(this.run(n.of, scope), this.run(n.key, scope));
      case 'list':
        return n.items.map((i) => this.run(i, scope));
      case 'obj':
        return Object.fromEntries(n.entries.map(([k, v]) => [k, this.run(v, scope)]));
      case 'if':
        return truthy(this.run(n.c, scope)) ? this.run(n.a, scope) : this.run(n.b, scope);
      case 'un': {
        const v = this.run(n.a, scope);
        if (n.op === '!') return !truthy(v);
        const num = asNumber(v);
        return num === null ? null : -num;
      }
      case 'bin':
        return this.binary(n, scope);
      case 'call':
        return this.call(n, scope);
    }
  }

  private binary(n: Extract<Node, { k: 'bin' }>, scope: Scope): unknown {
    const a = this.run(n.a, scope);
    if (n.op === '&&') return truthy(a) ? this.run(n.b, scope) : a;
    if (n.op === '||') return truthy(a) ? a : this.run(n.b, scope);
    if (n.op === '??') return a ?? this.run(n.b, scope);
    const b = this.run(n.b, scope);
    if (n.op === '==' || n.op === '===') return equal(a, b);
    if (n.op === '!=' || n.op === '!==') return !equal(a, b);
    if (n.op === '+' && (typeof a === 'string' || typeof b === 'string')) return this.sized(asText(a) + asText(b));
    if (['<', '>', '<=', '>='].includes(n.op)) {
      const [x, y] = [asNumber(a), asNumber(b)];
      const [l, r] = x !== null && y !== null ? [x, y] : [a === null ? null : asText(a), b === null ? null : asText(b)];
      if (l === null || r === null) return false;
      return n.op === '<' ? l < r : n.op === '>' ? l > r : n.op === '<=' ? l <= r : l >= r;
    }
    const [x, y] = [asNumber(a), asNumber(b)];
    if (x === null || y === null) return null;
    if ((n.op === '/' || n.op === '%') && y === 0) throw new ExpressionError('Division by zero', n.at);
    return n.op === '+' ? x + y : n.op === '-' ? x - y : n.op === '*' ? x * y : n.op === '/' ? x / y : x % y;
  }

  private call(n: Extract<Node, { k: 'call' }>, scope: Scope): unknown {
    if ((LIST_FUNCTIONS as readonly string[]).includes(n.fn)) {
      const [source, each] = n.args;
      if (!source || !each || n.args.length !== 2) throw new ExpressionError(`${n.fn} takes a list and an expression with it`, n.at);
      const items = list(this.run(source, scope));
      const on = (it: unknown, index: number) => this.run(each, { ...scope, it, index });
      if (n.fn === 'map') return items.map(on);
      if (n.fn === 'filter') return items.filter((x, i) => truthy(on(x, i)));
      if (n.fn === 'find') return items.find((x, i) => truthy(on(x, i))) ?? null;
      if (n.fn === 'any') return items.some((x, i) => truthy(on(x, i)));
      if (n.fn === 'all') return items.every((x, i) => truthy(on(x, i)));
      const keyed = items.map((x, i) => ({ x, key: on(x, i) }));
      return keyed
        .sort((p, q) => {
          const [a, b] = [asNumber(p.key), asNumber(q.key)];
          return a !== null && b !== null ? a - b : asText(p.key).localeCompare(asText(q.key));
        })
        .map((p) => p.x);
    }
    const f = Object.hasOwn(FUNCTIONS, n.fn) ? FUNCTIONS[n.fn] : undefined;
    if (!f) throw new ExpressionError(`Unknown function ${n.fn}`, n.at);
    if (n.args.length < f.min || n.args.length > f.max) throw new ExpressionError(`Use ${f.help}`, n.at);
    return this.sized(f.run(n.args.map((a) => this.run(a, scope)), this.now));
  }

  private sized<T>(v: T): T {
    if (typeof v === 'string' && v.length > MAX_TEXT) throw new ExpressionError('The result is too long');
    return v;
  }
}

export function parseExpression(source: string): Node {
  return new Parser(tokenize(source)).parse();
}

export function evaluate(source: string, scope: Scope, now = new Date()): unknown {
  return new Evaluator(now).run(parseExpression(source), scope);
}

export interface TemplatePart {
  text?: string;
  expression?: string;
}

/** Splits "Total: {{ input.total }}" into text and expressions. Quotes inside an expression may contain braces. */
export function parseTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let at = 0;
  for (;;) {
    const open = template.indexOf('{{', at);
    if (open < 0) {
      if (at < template.length) parts.push({ text: template.slice(at) });
      return parts;
    }
    if (open > at) parts.push({ text: template.slice(at, open) });
    let i = open + 2;
    let quote = '';
    let braces = 0;
    for (; i < template.length; i++) {
      const c = template[i]!;
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '{') braces++;
      else if (c === '}') {
        if (braces > 0) braces--;
        else if (template[i + 1] === '}') break;
      }
    }
    if (i >= template.length) throw new ExpressionError('{{ has no closing }}', open);
    parts.push({ expression: template.slice(open + 2, i).trim() });
    at = i + 2;
  }
}

/** Fills in a template. A template that is only one expression keeps the type of the value: a list stays a list. */
export function render(template: string, scope: Scope, now = new Date()): unknown {
  const parts = parseTemplate(template);
  if (parts.length === 1 && parts[0]!.expression !== undefined) return evaluate(parts[0]!.expression, scope, now);
  let out = '';
  for (const p of parts) {
    out += p.text ?? asText(evaluate(p.expression!, scope, now));
    if (out.length > MAX_TEXT) throw new ExpressionError('The result is too long');
  }
  return out;
}

/** Fills in every text inside a JSON value. */
export function renderDeep(value: unknown, scope: Scope, now = new Date()): unknown {
  if (typeof value === 'string') return render(value, scope, now);
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, scope, now));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !FORBIDDEN.has(k)).map(([k, v]) => [k, renderDeep(v, scope, now)]));
  }
  return value;
}

/** The first two names of every path in an expression, for example ["steps", "extract"]. Used to validate references. */
export function references(source: string): string[][] {
  const found: string[][] = [];
  const visit = (n: Node): void => {
    if (n.k === 'get') {
      const path: string[] = [];
      let x: Node = n;
      while (x.k === 'get') {
        if (x.key.k === 'lit' && typeof x.key.v === 'string') path.unshift(x.key.v);
        else {
          path.length = 0;
          visit(x.key);
        }
        x = x.of;
      }
      if (x.k === 'name') found.push([x.name, ...path]);
      else visit(x);
    } else if (n.k === 'name') found.push([n.name]);
    else if (n.k === 'call') n.args.forEach(visit);
    else if (n.k === 'list') n.items.forEach(visit);
    else if (n.k === 'obj') n.entries.forEach(([, v]) => visit(v));
    else if (n.k === 'if') [n.c, n.a, n.b].forEach(visit);
    else if (n.k === 'bin') [n.a, n.b].forEach(visit);
    else if (n.k === 'un') visit(n.a);
  };
  visit(parseExpression(source));
  return found;
}

/**
 * The paths whose value the expression gives as it is, the preferred one first: steps.a.total, input.x ?? input.y and
 * coalesce(input.x, 0). None when the value is calculated.
 */
export function valuePaths(source: string): string[][] {
  const paths = (n: Node): string[][] => {
    if (n.k === 'name') return [[n.name]];
    if (n.k === 'get') {
      if (n.key.k !== 'lit' || typeof n.key.v !== 'string') return [];
      const key = n.key.v;
      return paths(n.of).slice(0, 1).map((p) => [...p, key]);
    }
    if (n.k === 'bin' && n.op === '??') return [...paths(n.a), ...paths(n.b)];
    if (n.k === 'if') return [...paths(n.a), ...paths(n.b)];
    if (n.k === 'call' && n.fn === 'coalesce') return n.args.flatMap(paths);
    return [];
  };
  return paths(parseExpression(source));
}

/** Every expression inside the texts of a JSON value. */
export function expressionsIn(value: unknown): string[] {
  if (typeof value === 'string') return parseTemplate(value).flatMap((p) => (p.expression === undefined ? [] : [p.expression]));
  if (Array.isArray(value)) return value.flatMap(expressionsIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(expressionsIn);
  return [];
}
