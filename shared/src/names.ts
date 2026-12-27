import { nodeType } from './catalogue.ts';
import type { Text } from './definition.ts';

/**
 * Words for the names that the application itself gives to values, for the pages that show what a step got and gave.
 * The names that people give come from labelsOf, and names from other systems are shown as they are.
 */
const t = (en: string, fi: string): Text => ({ en, fi });

const WORDS: Readonly<Record<string, Text>> = {
  abstained: t('Did not answer', 'Jätti vastaamatta'),
  agent: t('Agent', 'Agentti'),
  arguments: t('Arguments', 'Argumentit'),
  body: t('Content', 'Sisältö'),
  category: t('Category', 'Luokka'),
  closed: t('Closed', 'Suljettuja'),
  code: t('Code', 'Koodi'),
  connection: t('Connection', 'Yhteys'),
  count: t('Number', 'Määrä'),
  critical: t('Critical', 'Kriittinen'),
  data: t('Data', 'Tiedot'),
  date: t('Date', 'Päivä'),
  decision: t('Decision', 'Päätös'),
  detail: t('Description', 'Kuvaus'),
  document: t('Document', 'Asiakirja'),
  due: t('By', 'Viimeistään'),
  error: t('Error', 'Virhe'),
  errors: t('What is wrong', 'Mikä on vialla'),
  event: t('Event', 'Tapahtuma'),
  expired: t('The time ran out', 'Aika loppui'),
  expression: t('Calculation', 'Laskutoimitus'),
  failed: t('Failed', 'Epäonnistuneet'),
  findings: t('Findings', 'Havainnot'),
  format: t('Form', 'Muoto'),
  high: t('High', 'Korkea'),
  id: t('Id', 'Tunniste'),
  index: t('Place in the list, from 0', 'Paikka luettelossa, alkaen nollasta'),
  info: t('For information', 'Tiedoksi'),
  items: t('For each item', 'Kohteittain'),
  low: t('Low', 'Matala'),
  medium: t('Medium', 'Keskitaso'),
  message: t('Message', 'Viesti'),
  method: t('Method', 'Metodi'),
  name: t('Name', 'Nimi'),
  owner: t('Responsible', 'Vastuuhenkilö'),
  pages: t('Pages', 'Sivuja'),
  question: t('Question', 'Kysymys'),
  recommendation: t('Recommendation', 'Suositus'),
  request: t('Request', 'Pyyntö'),
  result: t('Result', 'Tulos'),
  risks: t('Risks', 'Riskejä'),
  runId: t('Id of the run', 'Suorituksen tunniste'),
  score: t('Similarity', 'Samankaltaisuus'),
  sent: t('Sent', 'Lähetetty'),
  severity: t('Severity', 'Vakavuus'),
  simulated: t('Dry run, nothing was done', 'Koeajo, mitään ei tehty'),
  source: t('Source', 'Lähde'),
  status: t('Status', 'Tila'),
  task: t('Task', 'Tehtävä'),
  text: t('Text', 'Teksti'),
  title: t('Title', 'Otsikko'),
  to: t('To', 'Vastaanottaja'),
  tool: t('Tool', 'Työkalu'),
  turns: t('Turns', 'Kierroksia'),
  url: t('Address', 'Osoite'),
  waitedUntil: t('Waited until', 'Odotti saakka'),
};

type Side = 'input' | 'output';

/** Where the names of people or of other systems begin. An empty path is the whole value. */
const FOREIGN: Record<Side, Record<string, readonly string[]>> = {
  input: {
    start: [''], 'human.approval': [''], 'flow.subworkflow': [''], 'ai.agent': ['data'], 'ai.validate': ['value'], 'file.export': ['data'], 'http.request': ['body'], 'webhook.send': ['body'], 'mcp.tool': ['arguments'],
    action: ['body', 'arguments', 'data'], tool: [''],
  },
  output: {
    start: [''], 'data.transform': [''], 'data.variables': [''], 'flow.output': [''], 'human.approval': ['data'], 'flow.subworkflow': ['output'], 'ai.extract': ['data'], 'ai.agent': ['data'], 'ai.validate': ['value'],
    'data.csv': ['rows'], 'http.request': ['body', 'request.body'], 'webhook.send': ['request.body'], 'mcp.tool': ['data'], tool: ['data'],
  },
};

const isForeign = (type: string, side: Side, path: string) => (FOREIGN[side][type] ?? []).some((r) => r === '' || path.startsWith(`${r}.`));

/** The path inside one round of a step that repeats for a list. */
const inRound = (path: string, repeats: boolean) => (repeats && path.startsWith('items.') ? path.slice(6) : path);

/**
 * The words for a name that the application gives in what a step of this type gets or gives. The type "action" is a
 * request for permission, "builtin" a call of a tool of the application and "tool" of a tool of a server. Null when the name comes from people or from another system.
 */
export function nameOf(type: string, side: Side, path: string, repeats = false): Text | null {
  const at = inRound(path, repeats);
  const known = nodeType(type);
  if (repeats && at === path && (path === 'items' || path === 'count')) return WORDS[path]!;
  // The items of a list that failed.
  if (repeats && side === 'output' && /^failed(\.(index|code|message))?$/.test(path)) return WORDS[path.split('.').at(-1)!]!;
  if (path === 'error' || path === 'error.code' || path === 'error.message') return WORDS[path.split('.').at(-1)!]!;
  if (isForeign(type, side, at)) return null;
  // In the library these two tell which values an expression can expect.
  if (side === 'output' && (at === 'decision' || at === 'result')) return WORDS[at]!;
  const label = side === 'output' ? known?.results.find((r) => r.key === at)?.label : known?.fields.find((f) => f.key === at)?.label;
  if (label) return label;
  const last = at.split('.').at(-1)!;
  return Object.hasOwn(WORDS, last) ? WORDS[last]! : null;
}

/** The words for a value that is one of the application's own choices, such as the decision of an approval. */
export function choiceOf(type: string, side: Side, path: string, value: string, repeats = false): Text | null {
  const at = inRound(path, repeats);
  if (isForeign(type, side, at)) return null;
  const known = nodeType(type);
  if (side === 'output' && at === 'decision') return known?.outputs.find((o) => o.id === value)?.label ?? null;
  if ((type === 'data.security_report' || type === 'findings.send') && at.endsWith('.severity')) return Object.hasOwn(WORDS, value) ? WORDS[value]! : null;
  return side === 'input' ? (known?.fields.find((f) => f.key === at)?.options?.find((o) => o.value === value)?.label ?? null) : null;
}
