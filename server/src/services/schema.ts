import { Validator, type Schema } from '@cfworker/json-schema';
import { StepError } from '../errors.ts';

const MAX_SCHEMA = 100_000;

/** Patterns from people and from tool servers could be slow on purpose, so they are left out of the check. */
function withoutPatterns(v: unknown, depth = 0): unknown {
  if (depth > 40) throw new StepError('schema', 'The schema is nested too deeply');
  if (Array.isArray(v)) return v.map((x) => withoutPatterns(x, depth + 1));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([k, x]) => !((k === 'pattern' && typeof x === 'string') || k === 'patternProperties')).map(([k, x]) => [k, withoutPatterns(x, depth + 1)]));
  }
  return v;
}

/** What is wrong with a value, as "place: reason". Empty when it fits the JSON Schema. The validator interprets the schema and makes no code of it. */
export function schemaErrors(schema: Record<string, unknown>, value: unknown): string[] {
  if (JSON.stringify(schema).length > MAX_SCHEMA) throw new StepError('schema', 'The schema is too large');
  let result;
  try {
    result = new Validator(withoutPatterns(schema) as Schema, '2020-12', false).validate(value ?? null);
  } catch {
    throw new StepError('schema', 'The JSON Schema is not valid');
  }
  // The innermost errors say what is wrong; those around them only repeat it.
  return result.errors
    .filter((e) => !['properties', 'items', 'allOf', '$ref'].includes(e.keyword))
    .slice(0, 20)
    .map((e) => `${e.instanceLocation.replace(/^#\/?/, '') || 'value'}: ${e.error}`);
}

/** Reads JSON from a model's answer, which may have a code fence around it. */
export function jsonAnswer(text: string): unknown {
  const inner = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  try {
    return JSON.parse(inner.trim());
  } catch {
    throw new StepError('provider_answer', 'The answer of the AI is not valid JSON', { retryable: true });
  }
}
