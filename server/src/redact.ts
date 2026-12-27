/**
 * Hides sensitive values from what people see of a run. It works on names of fields and on forms that are easy to
 * recognise, so it lowers the risk but does not find everything: the documentation says so.
 */
export const HIDDEN = '•••';

const SECRET_NAME = /passw|secret|token|api[-_ ]?key|authorization|cookie|credential|private[-_ ]?key|salasana/i;
const PERSONAL_NAME = /iban|account[-_ ]?(number|no)|tilinumero|tilinro|ssn|social[-_ ]?security|henkil[oö]tunnus|hetu|card[-_ ]?number|e-?mail|s[aä]hk[oö]posti|phone|puhelin/i;
/** Counts of tokens are not secrets. */
const HARMLESS = /^(tokensIn|tokensOut|tokens_in|tokens_out|maxTokens)$/;

const PATTERNS: RegExp[] = [
  /\b[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}\b/g,
  /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
  /\b\d{6}[-+A-FU-Y]\d{3}[0-9A-Y]\b/g,
  /\b(?:\d{4}[ -]?){3}\d{4}\b/g,
  /(?<![\w.])\+\d{1,3}[ -]?\d{1,4}(?:[ -]?\d{2,4}){2,4}\b/g,
  /\b(?:sk|pk|ghp|gho|xox[abp]|awt)[-_][A-Za-z0-9_-]{16,}\b/g,
  /\bBearer +[A-Za-z0-9._~+/=-]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g,
];

export const redactText = (s: string): string => PATTERNS.reduce((t, p) => t.replace(p, HIDDEN), s);

export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactText(value);
  if (depth > 40) return HIDDEN;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => {
        const hide = !HARMLESS.test(k) && (SECRET_NAME.test(k) || PERSONAL_NAME.test(k)) && (typeof v === 'string' || typeof v === 'number');
        return [k, hide && v !== '' ? HIDDEN : redact(v, depth + 1)];
      }),
    );
  }
  return value;
}
