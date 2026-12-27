import { describe, expect, it } from 'vitest';
import { asNumber, evaluate, ExpressionError, expressionsIn, references, render, renderDeep } from '../src/index.ts';

const scope = {
  input: { name: 'Aino', total: '1 240,50 €', tags: ['a', 'b'] },
  steps: { extract: { items: [{ price: 10, qty: 2 }, { price: 2.5, qty: 4 }], data: { ok: true, none: null } } },
  vars: { limit: 1000 },
};
const now = new Date('2026-12-28T10:00:00Z');
const ev = (s: string) => evaluate(s, scope, now);

describe('expressions', () => {
  it.each([
    ['1 + 2 * 3', 7],
    ['(1 + 2) * 3', 9],
    ['-2 + 5', 3],
    ['10 % 4', 2],
    ['input.name + "!"', 'Aino!'],
    ['number(input.total) > vars.limit', true],
    ['steps.extract.items[1].price', 2.5],
    ['sum(map(steps.extract.items, it.price * it.qty))', 30],
    ['length(filter(steps.extract.items, it.qty > 3))', 1],
    ['find(steps.extract.items, it.qty == 9) ?? "none"', 'none'],
    ['steps.extract.data.none ?? "x"', 'x'],
    ['steps.missing.deep.path', null],
    ['input.tags.length', 2],
    ['contains(input.tags, "b") && !contains(input.tags, "z")', true],
    ['true ? "yes" : "no"', 'yes'],
    ['{total: 1, "with space": [1, 2]}', { total: 1, 'with space': [1, 2] }],
    ['addDays("2026-12-28", 14)', '2027-01-11'],
    ['daysBetween("1.12.2026", today())', 27],
    ['round(2.345, 2)', 2.35],
    ['round(-1.5)', -2],
    ['join(map(sortBy(steps.extract.items, it.price), it.price), "; ")', '2.5; 10'],
    ['coalesce("", null, "c")', 'c'],
    ['parseJson("{bad") == null', true],
    ['"a" == "b" || 1 == "1"', true],
    ['max([1, 5, 3]) - min([4, 2])', 3],
  ])('%s', (source, expected) => expect(ev(source)).toEqual(expected));

  it('reads numbers as people write them', () => {
    expect(['1 240,50', '1,240.50', '1.240,50 €', '99', '-3,5', 'abc', ''].map(asNumber)).toEqual([1240.5, 1240.5, 1240.5, 99, -3.5, null, null]);
  });

  it('keeps the type of a lone expression and makes text of a mixture', () => {
    expect(render('{{ input.tags }}', scope)).toEqual(['a', 'b']);
    expect(render('Hi {{ input.name }}, {{ "}}" }}', scope)).toBe('Hi Aino, }}');
    expect(renderDeep({ a: ['{{ 1 + 1 }}'], n: 5 }, scope)).toEqual({ a: [2], n: 5 });
  });

  it('does not run code found in the data', () => {
    expect(render('{{ input.name }}', { input: { name: '{{ 1 + 1 }}' } })).toBe('{{ 1 + 1 }}');
  });

  it.each([
    'input.constructor',
    'input["__proto__"]',
    '"".constructor.constructor',
    'steps.extract.items.map',
    'input.name.toString',
  ])('gives nothing for %s', (source) => expect(ev(source)).toBeNull());

  it.each(['constructor("return 1")()', 'process.env', 'globalThis', 'input.name = 1', 'a => a', '`x`', '1 +', '"open', 'eval("1")', 'text()', '1 / 0', '{__proto__: 1}', 'toString()'])(
    'refuses %s',
    (source) => expect(() => ev(source)).toThrow(ExpressionError),
  );

  it('has limits', () => {
    expect(() => ev('('.repeat(500) + '1' + ')'.repeat(500))).toThrow(/deeply/);
    expect(() => ev('-'.repeat(3000) + '1')).toThrow(/deeply/);
    expect(() => ev('1'.repeat(4001))).toThrow(/at most/);
    const many = { list: Array.from({ length: 1000 }, (_, i) => i) };
    expect(() => evaluate('map(list, map(list, it))', many)).toThrow(/too long/);
  });

  it('finds what an expression refers to', () => {
    expect(references('steps.a.b[0].c + input.x + sum(map(vars.l, it.p))')).toEqual([['steps', 'a', 'b'], ['input', 'x'], ['vars', 'l'], ['it', 'p']]);
    expect(expressionsIn({ a: 'x {{ input.b }}', c: [1, '{{ 2 }}'] })).toEqual(['input.b', '2']);
  });
});
