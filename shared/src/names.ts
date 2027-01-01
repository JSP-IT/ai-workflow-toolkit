import { nodeType } from './catalogue.ts';
import type { Text } from './definition.ts';

/**
 * Words for the names that the application itself gives to values, for the pages that show what a step got and gave.
 * The names that people give come from labelsOf, and names from other systems are shown as they are.
 */
const t = (en: string, fi: string): Text => ({ en, fi });

const WORDS: Readonly<Record<string, Text>> = {
  abstained: t('Did not answer', 'Jätti vastaamatta'),
  actions: t('Actions', 'Tehtävät'),
  agent: t('Agent', 'Agentti'),
  arguments: t('Arguments', 'Argumentit'),
  assignee: t('Who', 'Kuka'),
  before: t('Before the correction', 'Ennen korjausta'),
  body: t('Content', 'Sisältö'),
  category: t('Category', 'Luokka'),
  closed: t('Closed', 'Suljettuja'),
  code: t('Code', 'Koodi'),
  comment: t('Comment', 'Kommentti'),
  connection: t('Connection', 'Yhteys'),
  count: t('Number', 'Määrä'),
  createdAt: t('Made', 'Tehty'),
  criterion: t('Criterion', 'Ehto'),
  critical: t('Critical', 'Kriittinen'),
  customer: t('Customer', 'Asiakas'),
  data: t('Data', 'Tiedot'),
  date: t('Date', 'Päivä'),
  deadline: t('Wanted by', 'Toivottu valmistuminen'),
  decision: t('Decision', 'Päätös'),
  decisions: t('Decisions', 'Päätökset'),
  description: t('Description', 'Kuvaus'),
  detail: t('Description', 'Kuvaus'),
  document: t('Document', 'Asiakirja'),
  due: t('By', 'Viimeistään'),
  dueOn: t('By which day', 'Mihin päivään mennessä'),
  error: t('Error', 'Virhe'),
  errors: t('What is wrong', 'Mikä on vialla'),
  event: t('Event', 'Tapahtuma'),
  expired: t('The time ran out', 'Aika loppui'),
  explanation: t('In words', 'Sanoina'),
  expression: t('Calculation', 'Laskutoimitus'),
  failed: t('Failed', 'Epäonnistuneet'),
  findings: t('Findings', 'Havainnot'),
  format: t('Form', 'Muoto'),
  high: t('High', 'Korkea'),
  id: t('Id', 'Tunniste'),
  index: t('Place in the list, from 0', 'Paikka luettelossa, alkaen nollasta'),
  info: t('For information', 'Tiedoksi'),
  items: t('For each item', 'Kohteittain'),
  kind: t('Kind', 'Laji'),
  label: t('Name', 'Nimi'),
  limit: t('Limit', 'Raja'),
  low: t('Low', 'Matala'),
  medium: t('Medium', 'Keskitaso'),
  message: t('Message', 'Viesti'),
  metric: t('Figure', 'Tunnusluku'),
  method: t('Method', 'Metodi'),
  name: t('Name', 'Nimi'),
  notes: t('Notes', 'Muistiinpanot'),
  owner: t('Responsible', 'Vastuuhenkilö'),
  pages: t('Pages', 'Sivuja'),
  participants: t('Participants', 'Osallistujat'),
  quantity: t('Quantity', 'Määrä'),
  question: t('Question', 'Kysymys'),
  reasons: t('Reasons', 'Syyt'),
  recommendation: t('Recommendation', 'Suositus'),
  ref: t('Reference', 'Viite'),
  request: t('Request', 'Pyyntö'),
  result: t('Result', 'Tulos'),
  risks: t('Risks', 'Riskejä'),
  rows: t('Rows', 'Rivit'),
  runId: t('Id of the run', 'Suorituksen tunniste'),
  score: t('Similarity', 'Samankaltaisuus'),
  sent: t('Sent', 'Lähetetty'),
  severity: t('Severity', 'Vakavuus'),
  simulated: t('Dry run, nothing was done', 'Koeajo, mitään ei tehty'),
  source: t('Source', 'Lähde'),
  status: t('Status', 'Tila'),
  summary: t('Summary', 'Yhteenveto'),
  task: t('Task', 'Tehtävä'),
  text: t('Text', 'Teksti'),
  title: t('Title', 'Otsikko'),
  to: t('To', 'Vastaanottaja'),
  tool: t('Tool', 'Työkalu'),
  topics: t('Topics', 'Asiakohdat'),
  turns: t('Turns', 'Kierroksia'),
  unit: t('Unit', 'Yksikkö'),
  url: t('Address', 'Osoite'),
  value: t('Value', 'Arvo'),
  waitedUntil: t('Waited until', 'Odotti saakka'),
};

/** The figures that RAG Quality Studio gives for a run, in the words of its own pages. */
const FIGURES: Readonly<Record<string, Text>> = {
  abstainCount: t('Questions to decline', 'Kysymykset, joista pitää kieltäytyä'),
  abstention: t('Declined answers', 'Kieltäytymiset'),
  accuracy: t('Accuracy', 'Tarkkuus'),
  answerableCount: t('Questions that have an answer', 'Kysymykset, joihin on vastaus'),
  answered: t('Answered', 'Vastatut'),
  answers: t('Evaluation of the answers', 'Vastausten arviointi'),
  answersWithoutCitations: t('Answers without citations', 'Vastaukset ilman viittauksia'),
  citationPrecision: t('Share of right citations', 'Oikeiden viittausten osuus'),
  citations: t('Citations', 'Viittaukset'),
  citedTotal: t('Citations in all', 'Viittauksia yhteensä'),
  completed: t('Finished questions', 'Valmiit kysymykset'),
  correctAbstentions: t('Rightly declined', 'Oikein kieltäydytyt'),
  errors: t('Questions that failed', 'Epäonnistuneet kysymykset'),
  evaluated: t('Evaluated questions', 'Arvioidut kysymykset'),
  expectedAbstentions: t('Should be declined', 'Pitäisi kieltäytyä'),
  falseAbstentions: t('Declined for no reason', 'Turhaan kieltäydytyt'),
  graded: t('Graded sources', 'Lähteillä painoarvot'),
  hitRate: t('Share of questions with a right source', 'Kysymykset, joille löytyi oikea lähde (osuus)'),
  kValues: t('Numbers of first sources (k)', 'Ensimmäisten lähteiden määrät (k)'),
  latency: t('Response time (ms)', 'Vastausaika (ms)'),
  malformed: t('Citations in the wrong form', 'Virheelliset viittaukset'),
  maxMs: t('Longest', 'Pisin'),
  meanMs: t('Average', 'Keskiarvo'),
  meanNdcg: t('Quality of the order (nDCG)', 'Järjestyksen laatu (nDCG)'),
  meanPrecision: t('Precision', 'Osuvuus (precision)'),
  meanRecall: t('Recall', 'Löytyneiden osuus (recall)'),
  missedAbstentions: t('Answered but should have declined', 'Vastatut, joista piti kieltäytyä'),
  missingExpected: t('Right sources without a citation', 'Oikeat lähteet ilman viittausta'),
  mrr: t('Rank of the first right source (MRR)', 'Ensimmäisen oikean lähteen sija (MRR)'),
  notExpected: t('Citations of wrong sources', 'Viittaukset vääriin lähteisiin'),
  notRetrieved: t('Citations of sources that were not found', 'Viittaukset lähteisiin, joita ei löydetty'),
  p50Ms: t('Median', 'Mediaani'),
  p95Ms: t('95 % at most', '95 % enintään'),
  precision: t('Precision', 'Osuvuus'),
  questionCount: t('Questions', 'Kysymykset'),
  questionsWithIssues: t('Questions with problems in citations', 'Kysymykset, joissa viittausongelmia'),
  recall: t('Share of the needed ones', 'Osuus tarvittavista'),
  retrieval: t('Search', 'Haku'),
  retrievedSupportRate: t('Share of citations of found sources', 'Löydettyihin lähteisiin viittaavien osuus'),
};

type Side = 'input' | 'output';

/** Where the names of people or of other systems begin. An empty path is the whole value. */
const FOREIGN: Record<Side, Record<string, readonly string[]>> = {
  input: {
    start: [''], 'human.approval': [''], 'flow.subworkflow': [''], 'ai.agent': ['data'], 'ai.validate': ['value'], 'file.export': ['data'], 'http.request': ['body'], 'webhook.send': ['body'], 'mcp.tool': ['arguments'],
    action: ['body', 'arguments', 'data'], tool: [''],
  },
  output: {
    start: [''], 'data.transform': [''], 'data.variables': [''], 'flow.output': [''], 'human.approval': ['data', 'approvedItems', 'rejectedItems', 'itemDecisions.before'], 'flow.subworkflow': ['output'], 'ai.extract': ['data'], 'ai.agent': ['data'], 'ai.validate': ['value'],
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
  if (type === 'human.approval' && side === 'input' && at === 'items') return t('Items', 'Kohteet');
  if (isForeign(type, side, at)) return null;
  // In the library these two tell which values an expression can expect.
  if (side === 'output' && (at === 'decision' || at === 'result')) return WORDS[at]!;
  // The numbers below a figure, such as meanRecall.5, tell how many first sources are counted.
  if (type === 'quality.measure' && side === 'output' && at.startsWith('metrics.')) return Object.hasOwn(FIGURES, at.split('.').at(-1)!) ? FIGURES[at.split('.').at(-1)!]! : null;
  const label = side === 'output' ? known?.results.find((r) => r.key === at)?.label : known?.fields.find((f) => f.key === at)?.label;
  if (label) return label;
  const last = at.split('.').at(-1)!;
  return Object.hasOwn(WORDS, last) ? WORDS[last]! : null;
}

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];

/** The words for a value that is one of the application's own choices, such as the decision of an approval. */
export function choiceOf(type: string, side: Side, path: string, value: string, repeats = false): Text | null {
  const at = inRound(path, repeats);
  // What a person decides on is often a finding. The names of the fields are the author's, but these five words are not.
  if (type === 'human.approval' && /^(items|approvedItems|rejectedItems)\.severity$/.test(at) && SEVERITIES.includes(value)) return WORDS[value]!;
  if (isForeign(type, side, at)) return null;
  const known = nodeType(type);
  if (side === 'output' && (at === 'decision' || at === 'itemDecisions.decision')) return known?.outputs.find((o) => o.id === value)?.label ?? null;
  if ((type === 'data.security_report' || type === 'findings.send') && at.endsWith('.severity')) return Object.hasOwn(WORDS, value) ? WORDS[value]! : null;
  return side === 'input' ? (known?.fields.find((f) => f.key === at)?.options?.find((o) => o.value === value)?.label ?? null) : null;
}
