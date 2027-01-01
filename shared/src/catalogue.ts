import type { NodeSettings, Text, WorkflowNode } from './definition.ts';

/** The component library: every kind of step, its settings, ways out and results. The editor, the validation, the engine and the documentation all read this. */

export type FieldKind =
  | 'inputs'
  | 'text'
  | 'template'
  | 'longtemplate'
  | 'expression'
  | 'number'
  | 'boolean'
  | 'select'
  | 'strings'
  | 'fields'
  | 'values'
  | 'labels'
  | 'itemFields'
  | 'cases'
  | 'json'
  | 'connection'
  | 'agent'
  | 'workflow'
  | 'collection'
  | 'tool';

export type ConnectionKind =
  | 'mock'
  | 'ollama'
  | 'openai'
  | 'confidentialpath'
  | 'distributed-ai'
  | 'http'
  | 'webhook'
  | 'rag'
  | 'security-audit'
  | 'rag-quality';

export const AI_KINDS: readonly ConnectionKind[] = ['mock', 'ollama', 'openai', 'confidentialpath', 'distributed-ai'];
/** The value of a connection field that means the organisation's default AI connection. */
export const DEFAULT_CONNECTION = 'default';

export interface ConfigField {
  key: string;
  kind: FieldKind;
  label: Text;
  help?: Text;
  required?: boolean;
  default?: unknown;
  options?: { value: string; label: Text }[];
  connectionKinds?: readonly ConnectionKind[];
  min?: number;
  max?: number;
  /** Shown and checked only when another field has one of these values. */
  when?: { key: string; is: unknown[] };
}

export type NodeGroup = 'flow' | 'ai' | 'documents' | 'data' | 'people' | 'actions';

export interface NodeType {
  type: string;
  group: NodeGroup;
  icon: string;
  label: Text;
  description: Text;
  fields: ConfigField[];
  outputs: { id: string; label: Text }[];
  /** What the step gives to later steps, as steps.<id>.<key>. */
  results: { key: string; label: Text }[];
  /** Reaches something outside the application: refused in a dry run, and needs a connection or an approved tool. */
  external?: boolean;
  /** The step may wait for a person, for time or for another run. Such a step cannot repeat for a list. */
  waits?: boolean;
  settings?: NodeSettings;
  keywords?: string;
}

const t = (en: string, fi: string): Text => ({ en, fi });
const NEXT = [{ id: 'out', label: t('Next', 'Seuraava') }];

const connection: ConfigField = {
  key: 'connectionId',
  kind: 'connection',
  label: t('AI connection', 'Tekoäly-yhteys'),
  connectionKinds: AI_KINDS,
  required: true,
  default: DEFAULT_CONNECTION,
};
const model: ConfigField = {
  key: 'model',
  kind: 'text',
  label: t('Model', 'Malli'),
  help: t("Empty: the connection's default model.", 'Tyhjä: yhteyden oletusmalli.'),
};
const temperature: ConfigField = { key: 'temperature', kind: 'number', label: t('Temperature', 'Lämpötila'), default: 0.2, min: 0, max: 2 };
const maxTokens: ConfigField = { key: 'maxTokens', kind: 'number', label: t('Longest answer (tokens)', 'Vastauksen enimmäispituus (tokenia)'), default: 1024, min: 16, max: 32_000 };
const textField = (label = t('Text', 'Teksti')): ConfigField => ({ key: 'text', kind: 'longtemplate', label, required: true });
const AI = { group: 'ai' as const, outputs: NEXT, settings: { maxAttempts: 3, backoffSeconds: 5, timeoutSeconds: 120 } };
const language: ConfigField = {
  key: 'language',
  kind: 'select',
  label: t('Language of the result', 'Tuloksen kieli'),
  default: 'same',
  options: [
    { value: 'same', label: t('Same as the text', 'Sama kuin tekstin') },
    { value: 'en', label: t('English', 'Englanti') },
    { value: 'fi', label: t('Finnish', 'Suomi') },
    { value: 'sv', label: t('Swedish', 'Ruotsi') },
    { value: 'de', label: t('German', 'Saksa') },
  ],
};
const approvalFields: ConfigField[] = [
  { key: 'title', kind: 'template', label: t('Title', 'Otsikko'), required: true },
  { key: 'instructions', kind: 'longtemplate', label: t('Instructions for the approver', 'Ohjeet hyväksyjälle') },
  {
    key: 'role',
    kind: 'select',
    label: t('Who may decide', 'Kuka saa päättää'),
    default: 'operator',
    options: [
      { value: 'operator', label: t('Operators, editors and administrators', 'Käyttäjät, muokkaajat ja ylläpitäjät') },
      { value: 'editor', label: t('Editors and administrators', 'Muokkaajat ja ylläpitäjät') },
      { value: 'admin', label: t('Administrators only', 'Vain ylläpitäjät') },
    ],
  },
  { key: 'dueHours', kind: 'number', label: t('Time to decide (hours, empty: no limit)', 'Aikaa päättää (tuntia, tyhjä: ei rajaa)'), min: 0, max: 8760 },
  {
    key: 'onTimeout',
    kind: 'select',
    label: t('When the time runs out', 'Kun aika loppuu'),
    default: 'reject',
    options: [
      { value: 'reject', label: t('Reject', 'Hylkää') },
      { value: 'fail', label: t('Fail the step', 'Merkitse vaihe epäonnistuneeksi') },
    ],
  },
];
const APPROVAL_OUTPUTS = [
  { id: 'approved', label: t('Approved', 'Hyväksytty') },
  { id: 'rejected', label: t('Rejected', 'Hylätty') },
];
const DECISION = [
  { key: 'decision', label: t('approved or rejected', 'approved tai rejected') },
  { key: 'comment', label: t('Comment', 'Kommentti') },
  { key: 'decidedBy', label: t('Who decided', 'Kuka päätti') },
];
/** What people see instead of the names in a field of the kind "values". The editor shows it in the rows of that field. */
const labels: ConfigField = { key: 'labels', kind: 'labels', label: t('Labels of the fields', 'Kenttien nimet näytöllä') };
const fileName: ConfigField = { key: 'fileName', kind: 'template', label: t('File name', 'Tiedoston nimi'), required: true };
const DOCUMENT = [
  { key: 'document', label: t('The document', 'Asiakirja') },
  { key: 'document.id', label: t('Id of the document', 'Asiakirjan tunniste') },
];

export const NODE_TYPES: readonly NodeType[] = [
  {
    type: 'start',
    group: 'flow',
    icon: 'play',
    label: t('Start', 'Aloitus'),
    description: t('Where every run begins. Defines the inputs of the workflow.', 'Tästä jokainen suoritus alkaa. Määrittää työnkulun syötteet.'),
    fields: [{ key: 'inputs', kind: 'inputs', label: t('Inputs', 'Syötteet'), default: [] }],
    outputs: NEXT,
    results: [],
  },
  // AI
  {
    ...AI,
    type: 'ai.generate',
    icon: 'sparkles',
    label: t('Generate text', 'Tuota teksti'),
    description: t('Writes a text from your instructions.', 'Kirjoittaa tekstin ohjeidesi mukaan.'),
    fields: [
      connection,
      model,
      { key: 'system', kind: 'longtemplate', label: t('Role and rules', 'Rooli ja säännöt') },
      { key: 'prompt', kind: 'longtemplate', label: t('Instructions', 'Ohjeet'), required: true },
      temperature,
      maxTokens,
    ],
    results: [{ key: 'text', label: t('Text', 'Teksti') }],
    keywords: 'llm prompt chat kirjoita',
  },
  {
    ...AI,
    type: 'ai.summarize',
    icon: 'align-left',
    label: t('Summarise', 'Tiivistä'),
    description: t('Shortens a text to its main points.', 'Lyhentää tekstin pääkohtiin.'),
    fields: [
      connection,
      model,
      textField(),
      { key: 'sentences', kind: 'number', label: t('Longest summary (sentences)', 'Tiivistelmän enimmäispituus (virkettä)'), default: 4, min: 1, max: 40 },
      { key: 'focus', kind: 'template', label: t('What to focus on', 'Mihin keskitytään') },
      language,
      maxTokens,
    ],
    results: [{ key: 'text', label: t('Summary', 'Tiivistelmä') }],
    keywords: 'summary yhteenveto',
  },
  {
    ...AI,
    type: 'ai.classify',
    icon: 'tags',
    label: t('Classify', 'Luokittele'),
    description: t('Chooses the best label for a text from your list.', 'Valitsee tekstille sopivimman luokan luettelostasi.'),
    fields: [
      connection,
      model,
      textField(),
      { key: 'labels', kind: 'strings', label: t('Labels', 'Luokat'), help: t('One per line. Add keywords after a colon: Invoicing: invoice, payment', 'Yksi rivillä. Avainsanat kaksoispisteen jälkeen: Laskutus: lasku, maksu'), required: true },
    ],
    results: [
      { key: 'label', label: t('Label', 'Luokka') },
      { key: 'confidence', label: t('Confidence, 0 to 1', 'Varmuus, 0–1') },
    ],
    keywords: 'category topic aihe',
  },
  {
    ...AI,
    type: 'ai.translate',
    icon: 'languages',
    label: t('Translate', 'Käännä'),
    description: t('Translates a text.', 'Kääntää tekstin.'),
    fields: [connection, model, textField(), { ...language, default: 'en', options: language.options!.slice(1), required: true }, maxTokens],
    results: [{ key: 'text', label: t('Translation', 'Käännös') }],
  },
  {
    ...AI,
    type: 'ai.extract',
    icon: 'scan-text',
    label: t('Extract information', 'Poimi tiedot'),
    description: t('Reads named fields from a text. The answer is checked against the fields.', 'Lukee tekstistä nimetyt kentät. Vastaus tarkistetaan kenttiä vasten.'),
    fields: [
      connection,
      model,
      textField(),
      { key: 'fields', kind: 'fields', label: t('Fields', 'Kentät'), required: true, default: [] },
      { key: 'hints', kind: 'longtemplate', label: t('Hints', 'Vihjeet') },
      maxTokens,
    ],
    results: [
      { key: 'data', label: t('The fields', 'Kentät') },
      { key: 'missing', label: t('Names of the fields that were not found', 'Puuttuvien kenttien nimet') },
    ],
    keywords: 'structured json invoice lasku',
  },
  {
    ...AI,
    type: 'ai.embed',
    icon: 'binary',
    label: t('Make embeddings', 'Laske upotukset'),
    description: t('Turns texts into number vectors for search and comparison.', 'Muuttaa tekstit lukuvektoreiksi hakua ja vertailua varten.'),
    fields: [connection, model, { key: 'texts', kind: 'expression', label: t('Text or list of texts', 'Teksti tai tekstien luettelo'), required: true }],
    results: [
      { key: 'vectors', label: t('Vectors', 'Vektorit') },
      { key: 'dimensions', label: t('Length of a vector', 'Vektorin pituus') },
    ],
    keywords: 'vector embedding',
  },
  {
    ...AI,
    type: 'ai.rag',
    icon: 'library',
    label: t('Search knowledge', 'Hae tietämyksestä'),
    description: t('Finds the passages that answer a question, in a knowledge collection or an external RAG system.', 'Hakee kysymykseen vastaavat kohdat tietämyskokoelmasta tai ulkoisesta RAG-järjestelmästä.'),
    fields: [
      {
        key: 'source',
        kind: 'select',
        label: t('Where to search', 'Mistä haetaan'),
        default: 'collection',
        options: [
          { value: 'collection', label: t('Knowledge collection', 'Tietämyskokoelma') },
          { value: 'external', label: t('External system (rag-evaluation/1)', 'Ulkoinen järjestelmä (rag-evaluation/1)') },
        ],
      },
      { key: 'collectionId', kind: 'collection', label: t('Collection', 'Kokoelma'), required: true, when: { key: 'source', is: ['collection'] } },
      { key: 'connectionId', kind: 'connection', label: t('Connection', 'Yhteys'), connectionKinds: ['rag'], required: true, when: { key: 'source', is: ['external'] } },
      { key: 'question', kind: 'longtemplate', label: t('Question', 'Kysymys'), required: true },
      { key: 'topK', kind: 'number', label: t('Number of passages', 'Kohtien määrä'), default: 4, min: 1, max: 50 },
    ],
    results: [
      { key: 'context', label: t('The passages as one text', 'Kohdat yhtenä tekstinä') },
      { key: 'passages', label: t('List of passages', 'Kohtien luettelo') },
      { key: 'answer', label: t('Answer of an external system', 'Ulkoisen järjestelmän vastaus') },
    ],
    keywords: 'retrieval knowledge tietopankki',
  },
  {
    type: 'ai.validate',
    group: 'ai',
    icon: 'shield-check',
    label: t('Validate AI output', 'Tarkista tekoälyn tulos'),
    description: t('Checks a structured answer against a JSON Schema.', 'Tarkistaa rakenteisen vastauksen JSON-skeemaa vasten.'),
    fields: [
      { key: 'value', kind: 'expression', label: t('What to check', 'Mitä tarkistetaan'), required: true },
      { key: 'schema', kind: 'json', label: t('JSON Schema', 'JSON-skeema'), required: true, default: { type: 'object', required: [], properties: {} } },
    ],
    outputs: [
      { id: 'valid', label: t('Valid', 'Kelpaa') },
      { id: 'invalid', label: t('Not valid', 'Ei kelpaa') },
    ],
    results: [
      { key: 'valid', label: t('Whether it is valid', 'Kelpaako') },
      { key: 'value', label: t('The checked value', 'Tarkistettu arvo') },
      { key: 'errors', label: t('What is wrong', 'Mikä on vialla') },
    ],
  },
  {
    type: 'ai.review',
    group: 'people',
    icon: 'message-square-check',
    label: t('Review AI answer', 'Tarkista tekoälyn vastaus'),
    description: t("A person reads the AI's text, corrects it when needed and approves or rejects it.", 'Ihminen lukee tekoälyn tekstin, korjaa sitä tarvittaessa ja hyväksyy tai hylkää sen.'),
    fields: [{ ...textField(t('The text to review', 'Tarkistettava teksti')) }, ...approvalFields],
    outputs: APPROVAL_OUTPUTS,
    results: [{ key: 'text', label: t('The approved text', 'Hyväksytty teksti') }, ...DECISION],
    waits: true,
    keywords: 'human approval hyväksyntä',
  },
  {
    type: 'ai.agent',
    group: 'ai',
    icon: 'bot',
    label: t('Run an agent', 'Aja agentti'),
    description: t('Gives a task to an agent, which uses only its allowed tools and stays in its budget.', 'Antaa tehtävän agentille, joka käyttää vain sallittuja työkalujaan ja pysyy budjetissaan.'),
    fields: [
      { key: 'agentId', kind: 'agent', label: t('Agent', 'Agentti'), required: true },
      { key: 'task', kind: 'longtemplate', label: t('Task', 'Tehtävä'), required: true },
      { key: 'data', kind: 'values', label: t('Input data', 'Syötetiedot'), help: t("Checked against the agent's input schema.", 'Tarkistetaan agentin syöteskeemaa vasten.'), default: {} },
    ],
    outputs: NEXT,
    results: [
      { key: 'text', label: t('Answer', 'Vastaus') },
      { key: 'data', label: t('Structured answer', 'Rakenteinen vastaus') },
      { key: 'toolCalls', label: t('Number of tool calls', 'Työkalukutsujen määrä') },
    ],
    waits: true,
    settings: { maxAttempts: 1 },
    keywords: 'agent tools',
  },
  // Documents
  {
    type: 'doc.read',
    group: 'documents',
    icon: 'file-text',
    label: t('Read documents', 'Lue asiakirjat'),
    description: t('Gets the text of PDF, Word, text, CSV, JSON and HTML files.', 'Hakee tekstin PDF-, Word-, teksti-, CSV-, JSON- ja HTML-tiedostoista.'),
    fields: [
      { key: 'documents', kind: 'expression', label: t('Document or list of documents', 'Asiakirja tai asiakirjojen luettelo'), required: true },
      { key: 'maxCharacters', kind: 'number', label: t('Longest text per document (characters)', 'Tekstin enimmäispituus asiakirjaa kohden (merkkiä)'), default: 100_000, min: 100, max: 1_000_000 },
    ],
    outputs: NEXT,
    results: [
      { key: 'text', label: t('All texts together', 'Kaikki tekstit yhdessä') },
      { key: 'documents', label: t('List: name, text, pages', 'Luettelo: name, text, pages') },
    ],
    keywords: 'pdf docx process käsittele',
  },
  {
    type: 'doc.generate',
    group: 'documents',
    icon: 'file-plus',
    label: t('Create a document', 'Luo asiakirja'),
    description: t('Makes a PDF, Markdown, HTML or text file from a template.', 'Tekee mallipohjasta PDF-, Markdown-, HTML- tai tekstitiedoston.'),
    fields: [
      fileName,
      {
        key: 'format',
        kind: 'select',
        label: t('Format', 'Muoto'),
        default: 'pdf',
        options: ['pdf', 'md', 'html', 'txt'].map((v) => ({ value: v, label: t(v.toUpperCase(), v.toUpperCase()) })),
      },
      { key: 'content', kind: 'longtemplate', label: t('Content (Markdown)', 'Sisältö (Markdown)'), required: true },
    ],
    outputs: NEXT,
    results: DOCUMENT,
    keywords: 'report raportti pdf',
  },
  {
    type: 'file.export',
    group: 'documents',
    icon: 'file-down',
    label: t('Export data to a file', 'Vie tiedot tiedostoon'),
    description: t('Saves data as a CSV, JSON or text file that people can download.', 'Tallentaa tiedot CSV-, JSON- tai tekstitiedostoksi, jonka voi ladata.'),
    fields: [
      fileName,
      { key: 'format', kind: 'select', label: t('Format', 'Muoto'), default: 'csv', options: ['csv', 'json', 'txt'].map((v) => ({ value: v, label: t(v.toUpperCase(), v.toUpperCase()) })) },
      { key: 'data', kind: 'expression', label: t('Data', 'Tiedot'), required: true },
    ],
    outputs: NEXT,
    results: DOCUMENT,
    keywords: 'download lataa excel',
  },
  {
    type: 'draft.save',
    group: 'documents',
    icon: 'file-check',
    label: t('Save a draft for another application', 'Tallenna luonnos toiseen sovellukseen'),
    description: t(
      'Makes a file that Quotation Calculator or Meeting Minutes can open. Put a human approval before it. When a value does not fit the file, a person is asked to correct it first.',
      'Tekee tiedoston, jonka Tarjouslaskuri tai Kokousmuistio osaa avata. Laita sen edelle ihmisen hyväksyntä. Jos jokin arvo ei sovi tiedostoon, ihmistä pyydetään ensin korjaamaan se.',
    ),
    fields: [
      {
        key: 'format',
        kind: 'select',
        label: t('Kind of the draft', 'Luonnoksen laji'),
        required: true,
        default: 'quotation-draft',
        options: [
          { value: 'quotation-draft', label: t('Quotation, for Quotation Calculator', 'Tarjous Tarjouslaskuriin') },
          { value: 'meeting-minutes-draft', label: t('Minutes of a meeting, for Meeting Minutes', 'Kokouksen muistio Kokousmuistioon') },
        ],
      },
      fileName,
      {
        key: 'data',
        kind: 'values',
        label: t('Content', 'Sisältö'),
        required: true,
        default: {},
        help: t(
          'Quotation: title, customer, description, deadline, rows. Minutes: title, date, summary, participants, topics, decisions, actions. A list can be a text with one on each line.',
          'Tarjous: title, customer, description, deadline, rows. Muistio: title, date, summary, participants, topics, decisions, actions. Luettelo voi olla teksti, jossa on yksi rivillä.',
        ),
      },
      { key: 'language', kind: 'select', label: t('Language of the corrections', 'Korjauspyynnön kieli'), default: 'en', options: [{ value: 'en', label: t('English', 'Englanti') }, { value: 'fi', label: t('Finnish', 'Suomi') }] },
      { ...approvalFields[2]!, label: t('Who may correct', 'Kuka saa korjata') },
    ],
    outputs: [
      { id: 'saved', label: t('Saved', 'Tallennettu') },
      { id: 'rejected', label: t('Rejected', 'Hylätty') },
    ],
    results: [...DOCUMENT, { key: 'comment', label: t('Comment of the person who rejected', 'Hylkääjän kommentti') }],
    waits: true,
    keywords: 'business suite quotation minutes tarjous muistio json',
  },
  {
    type: 'email.prepare',
    group: 'documents',
    icon: 'mail',
    label: t('Prepare an email', 'Valmistele sähköposti'),
    description: t('Writes an email draft as an .eml file. The application never sends it.', 'Kirjoittaa sähköpostiluonnoksen .eml-tiedostoksi. Sovellus ei koskaan lähetä sitä.'),
    fields: [
      { key: 'to', kind: 'template', label: t('To', 'Vastaanottaja') },
      { key: 'subject', kind: 'template', label: t('Subject', 'Aihe'), required: true },
      { key: 'body', kind: 'longtemplate', label: t('Message', 'Viesti'), required: true },
    ],
    outputs: NEXT,
    results: [
      { key: 'subject', label: t('Subject', 'Aihe') },
      { key: 'body', label: t('Message', 'Viesti') },
      ...DOCUMENT,
    ],
    keywords: 'mail viesti',
  },
  // Data
  {
    type: 'data.transform',
    group: 'data',
    icon: 'shuffle',
    label: t('Transform data', 'Muunna tiedot'),
    description: t('Builds new fields from earlier results with expressions.', 'Muodostaa aiemmista tuloksista uusia kenttiä lausekkeilla.'),
    fields: [{ key: 'values', kind: 'values', label: t('Fields', 'Kentät'), required: true, default: {} }, labels],
    outputs: NEXT,
    results: [],
    keywords: 'json map',
  },
  {
    type: 'data.variables',
    group: 'data',
    icon: 'variable',
    label: t('Set variables', 'Aseta muuttujat'),
    description: t('Changes variables of this run. Later steps read them as vars.name.', 'Muuttaa tämän suorituksen muuttujia. Myöhemmät vaiheet lukevat ne muodossa vars.nimi.'),
    fields: [{ key: 'values', kind: 'values', label: t('Variables', 'Muuttujat'), required: true, default: {} }],
    outputs: NEXT,
    results: [],
  },
  {
    type: 'data.csv',
    group: 'data',
    icon: 'table',
    label: t('Process CSV', 'Käsittele CSV'),
    description: t('Reads CSV text into rows, and keeps only the rows and columns you need.', 'Lukee CSV-tekstin riveiksi ja jättää vain tarvitsemasi rivit ja sarakkeet.'),
    fields: [
      { key: 'text', kind: 'expression', label: t('CSV text', 'CSV-teksti'), required: true },
      {
        key: 'delimiter',
        kind: 'select',
        label: t('Separator', 'Erotin'),
        default: 'auto',
        options: [
          { value: 'auto', label: t('Find out', 'Tunnista') },
          { value: ',', label: t('Comma', 'Pilkku') },
          { value: ';', label: t('Semicolon', 'Puolipiste') },
          { value: 'tab', label: t('Tab', 'Sarkain') },
        ],
      },
      { key: 'filter', kind: 'expression', label: t('Keep the rows where', 'Säilytä rivit, joilla'), help: t('An expression with it, for example it.status == "open"', 'Lauseke, jossa on it, esimerkiksi it.tila == "avoin"') },
      { key: 'columns', kind: 'strings', label: t('Columns to keep (empty: all)', 'Säilytettävät sarakkeet (tyhjä: kaikki)') },
    ],
    outputs: NEXT,
    results: [
      { key: 'rows', label: t('Rows', 'Rivit') },
      { key: 'count', label: t('Number of rows', 'Rivien määrä') },
      { key: 'columns', label: t('Columns', 'Sarakkeet') },
    ],
    keywords: 'excel table taulukko',
  },
  {
    type: 'data.validate',
    group: 'data',
    icon: 'list-checks',
    label: t('Check data', 'Tarkista tiedot'),
    description: t('Checks rules such as "the total is over zero" and lists what is wrong.', 'Tarkistaa säännöt, kuten ”summa on yli nolla”, ja luettelee puutteet.'),
    fields: [{ key: 'rules', kind: 'cases', label: t('Rules (all must be true)', 'Säännöt (kaikkien oltava tosia)'), required: true, default: [] }],
    outputs: [
      { id: 'valid', label: t('In order', 'Kunnossa') },
      { id: 'invalid', label: t('Something is wrong', 'Puutteita') },
    ],
    results: [
      { key: 'valid', label: t('Whether all is in order', 'Onko kaikki kunnossa') },
      { key: 'errors', label: t('Names of the broken rules', 'Rikottujen sääntöjen nimet') },
    ],
    keywords: 'validation rules säännöt',
  },
  {
    type: 'data.security_report',
    group: 'data',
    icon: 'shield-alert',
    label: t('Read a security report', 'Lue tietoturvaraportti'),
    description: t('Reads the risks of a security assessment report (JSON) into one form and sorts out the open ones.', 'Lukee tietoturva-arvioinnin raportista (JSON) riskit yhteen muotoon ja erottaa avoimet.'),
    fields: [{ key: 'report', kind: 'expression', label: t('The report (JSON)', 'Raportti (JSON)'), required: true }],
    outputs: NEXT,
    results: [
      { key: 'open', label: t('Open risks, the most severe first', 'Avoimet riskit, vakavin ensin') },
      { key: 'counts', label: t('Open risks by severity', 'Avoimet riskit vakavuuden mukaan') },
      { key: 'title', label: t('Name of the assessment', 'Arvioinnin nimi') },
    ],
    keywords: 'audit risk katselmus',
  },
  // Flow
  {
    type: 'flow.condition',
    group: 'flow',
    icon: 'split',
    label: t('Condition', 'Ehto'),
    description: t('Continues one way when the condition is true and another way when it is not.', 'Jatkaa yhteen suuntaan, kun ehto on tosi, ja toiseen, kun se ei ole.'),
    fields: [{ key: 'condition', kind: 'expression', label: t('Condition', 'Ehto'), required: true, help: t('For example steps.extract.data.total > 1000', 'Esimerkiksi steps.poimi.data.summa > 1000') }],
    outputs: [
      { id: 'true', label: t('Yes', 'Kyllä') },
      { id: 'false', label: t('No', 'Ei') },
    ],
    results: [{ key: 'result', label: t('true or false', 'true tai false') }],
    keywords: 'if decision branch päätös',
  },
  {
    type: 'flow.switch',
    group: 'flow',
    icon: 'git-fork',
    label: t('Choose a branch', 'Valitse haara'),
    description: t('Goes to the first branch whose condition is true.', 'Jatkaa ensimmäiseen haaraan, jonka ehto on tosi.'),
    fields: [{ key: 'cases', kind: 'cases', label: t('Branches', 'Haarat'), required: true, default: [] }],
    outputs: [{ id: 'default', label: t('Otherwise', 'Muuten') }],
    results: [{ key: 'branch', label: t('Name of the branch', 'Haaran nimi') }],
    keywords: 'switch case decision',
  },
  {
    type: 'flow.delay',
    group: 'flow',
    icon: 'clock',
    label: t('Wait', 'Odota'),
    description: t('Waits for a time before the next step.', 'Odottaa ennen seuraavaa vaihetta.'),
    fields: [{ key: 'seconds', kind: 'number', label: t('Seconds', 'Sekuntia'), required: true, default: 60, min: 1, max: 31_536_000 }],
    outputs: NEXT,
    results: [],
    waits: true,
    keywords: 'delay sleep viive',
  },
  {
    type: 'flow.subworkflow',
    group: 'flow',
    icon: 'workflow',
    label: t('Run another workflow', 'Aja toinen työnkulku'),
    description: t('Runs the published version of another workflow and waits for its result.', 'Ajaa toisen työnkulun julkaistun version ja odottaa sen tulosta.'),
    fields: [
      { key: 'workflowId', kind: 'workflow', label: t('Workflow', 'Työnkulku'), required: true },
      { key: 'input', kind: 'values', label: t('Inputs', 'Syötteet'), default: {} },
    ],
    outputs: NEXT,
    results: [{ key: 'output', label: t('Result of the workflow', 'Työnkulun tulos') }],
    waits: true,
    keywords: 'subworkflow reuse',
  },
  {
    type: 'flow.output',
    group: 'flow',
    icon: 'flag',
    label: t('Result', 'Tulos'),
    description: t('Sets the result of the workflow. Other workflows and the API get it.', 'Asettaa työnkulun tuloksen, jonka muut työnkulut ja rajapinta saavat.'),
    fields: [{ key: 'values', kind: 'values', label: t('Fields of the result', 'Tuloksen kentät'), required: true, default: {} }, labels],
    outputs: [],
    results: [],
    keywords: 'end output loppu',
  },
  // People
  {
    type: 'human.approval',
    group: 'people',
    icon: 'user-check',
    label: t('Human approval', 'Ihmisen hyväksyntä'),
    description: t('Stops until a person approves or rejects. The wait survives restarts.', 'Pysähtyy, kunnes ihminen hyväksyy tai hylkää. Odotus kestää uudelleenkäynnistykset.'),
    fields: [
      approvalFields[0]!,
      approvalFields[1]!,
      { key: 'data', kind: 'values', label: t('What to show', 'Mitä näytetään'), default: {} },
      labels,
      { key: 'editable', kind: 'boolean', label: t('The approver may correct the values', 'Hyväksyjä saa korjata arvoja'), default: false },
      {
        key: 'items',
        kind: 'expression',
        label: t('Items to decide one by one', 'Yksitellen päätettävät kohteet'),
        help: t('A list of objects, such as findings. Each one is approved or rejected by itself. Empty: one decision about everything.', 'Luettelo olioita, kuten havaintoja. Jokainen hyväksytään tai hylätään erikseen. Tyhjä: yksi päätös kaikesta.'),
      },
      { key: 'itemTitle', kind: 'text', label: t('The field that is the heading of an item', 'Kenttä, joka on kohteen otsikko'), help: t('Empty: title', 'Tyhjä: title') },
      {
        key: 'itemFields',
        kind: 'itemFields',
        label: t('Fields of an item', 'Kohteen kentät'),
        help: t('The order, the labels, and what the approver may correct. Other fields are shown after these and stay as they are.', 'Järjestys, näkyvät nimet ja se, mitä hyväksyjä saa korjata. Muut kentät näytetään näiden jälkeen ja pysyvät ennallaan.'),
      },
      ...approvalFields.slice(2),
    ],
    outputs: APPROVAL_OUTPUTS,
    results: [
      { key: 'data', label: t('The values, with corrections', 'Arvot korjauksineen') },
      ...DECISION,
      { key: 'approvedItems', label: t('Approved items, with corrections', 'Hyväksytyt kohteet korjauksineen') },
      { key: 'rejectedItems', label: t('Rejected items', 'Hylätyt kohteet') },
      { key: 'itemDecisions', label: t('The decision about each item', 'Päätös jokaisesta kohteesta') },
    ],
    waits: true,
    keywords: 'approve review hyväksy',
  },
  {
    type: 'notify',
    group: 'people',
    icon: 'bell',
    label: t('Notify people', 'Ilmoita ihmisille'),
    description: t('Adds a notification inside the application.', 'Lisää ilmoituksen sovelluksen sisälle.'),
    fields: [
      { key: 'title', kind: 'template', label: t('Title', 'Otsikko'), required: true },
      { key: 'message', kind: 'longtemplate', label: t('Message', 'Viesti') },
      { ...approvalFields[2]!, label: t('Who sees it', 'Kuka näkee sen'), default: 'viewer', options: [{ value: 'viewer', label: t('Everyone', 'Kaikki') }, ...approvalFields[2]!.options!] },
    ],
    outputs: NEXT,
    results: [],
    keywords: 'message notification',
  },
  // Actions
  {
    type: 'http.request',
    group: 'actions',
    icon: 'globe',
    label: t('Call an HTTP API', 'Kutsu HTTP-rajapintaa'),
    description: t("Sends a request through a configured connection. Only the connection's own address can be called.", 'Lähettää pyynnön määritetyn yhteyden kautta. Vain yhteyden omaa osoitetta voi kutsua.'),
    fields: [
      { key: 'connectionId', kind: 'connection', label: t('Connection', 'Yhteys'), connectionKinds: ['http'], required: true },
      { key: 'method', kind: 'select', label: t('Method', 'Metodi'), default: 'GET', options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((v) => ({ value: v, label: t(v, v) })) },
      { key: 'path', kind: 'template', label: t('Path', 'Polku'), required: true, default: '/' },
      { key: 'query', kind: 'values', label: t('Query parameters', 'Kyselyparametrit'), default: {} },
      { key: 'body', kind: 'expression', label: t('Body (JSON)', 'Runko (JSON)'), when: { key: 'method', is: ['POST', 'PUT', 'PATCH'] } },
      { key: 'repeatable', kind: 'boolean', label: t('The receiver honours Idempotency-Key', 'Vastaanottaja noudattaa Idempotency-Key-otsaketta'), help: t('Only then is a request that may have arrived sent again.', 'Vain silloin mahdollisesti perille mennyt pyyntö lähetetään uudelleen.'), default: false, when: { key: 'method', is: ['POST', 'PATCH'] } },
    ],
    outputs: NEXT,
    results: [
      { key: 'status', label: t('Status code', 'Tilakoodi') },
      { key: 'body', label: t('Answer', 'Vastaus') },
    ],
    external: true,
    waits: true,
    settings: { maxAttempts: 3, backoffSeconds: 10, timeoutSeconds: 30 },
    keywords: 'rest api webhook',
  },
  {
    type: 'webhook.send',
    group: 'actions',
    icon: 'send',
    label: t('Send a signed webhook', 'Lähetä allekirjoitettu webhook'),
    description: t('Sends an event with an HMAC signature that the receiver can check.', 'Lähettää tapahtuman HMAC-allekirjoituksella, jonka vastaanottaja voi tarkistaa.'),
    fields: [
      { key: 'connectionId', kind: 'connection', label: t('Connection', 'Yhteys'), connectionKinds: ['webhook'], required: true },
      { key: 'event', kind: 'text', label: t('Type of the event', 'Tapahtuman tyyppi'), required: true, default: 'workflow.completed' },
      { key: 'body', kind: 'expression', label: t('Content (JSON)', 'Sisältö (JSON)'), required: true },
    ],
    outputs: NEXT,
    results: [{ key: 'status', label: t('Status code', 'Tilakoodi') }],
    external: true,
    waits: true,
    settings: { maxAttempts: 5, backoffSeconds: 10, timeoutSeconds: 15 },
    keywords: 'event integration tapahtuma',
  },
  {
    type: 'findings.send',
    group: 'actions',
    icon: 'shield-check',
    label: t('Send findings to Security Audit Toolkit', 'Lähetä havainnot Tietoturvakatselmukseen'),
    description: t('Sends a list of findings as one report. A person decides there what becomes a risk.', 'Lähettää havaintojen luettelon yhtenä raporttina. Ihminen päättää siellä, mistä tulee riski.'),
    fields: [
      { key: 'connectionId', kind: 'connection', label: t('Connection', 'Yhteys'), connectionKinds: ['security-audit'], required: true },
      { key: 'title', kind: 'template', label: t('Title of the report', 'Raportin otsikko'), required: true },
      {
        key: 'findings',
        kind: 'expression',
        label: t('Findings (a list)', 'Havainnot (luettelo)'),
        required: true,
        help: t('Each one needs title and severity: low, medium, high or critical. It can have code, detail and category.', 'Jokainen tarvitsee kentät title ja severity: low, medium, high tai critical. Lisäksi voi olla code, detail ja category.'),
      },
      { key: 'source', kind: 'template', label: t('Source', 'Lähde'), default: 'AI Workflow Toolkit' },
    ],
    outputs: NEXT,
    results: [
      { key: 'importId', label: t('Id of the import', 'Tuonnin tunniste') },
      { key: 'count', label: t('Number of findings', 'Havaintojen määrä') },
      { key: 'alreadyThere', label: t('The same report was there already', 'Sama raportti oli siellä jo') },
    ],
    external: true,
    waits: true,
    settings: { maxAttempts: 3, backoffSeconds: 30, timeoutSeconds: 60 },
    keywords: 'audit risk security report katselmus tietoturva riski',
  },
  {
    type: 'quality.measure',
    group: 'actions',
    icon: 'gauge',
    label: t('Measure search quality', 'Mittaa haun laatu'),
    description: t('Asks the questions of a dataset from a search system in RAG Quality Studio, waits for the result and compares it with an earlier one.', 'Kysyy aineiston kysymykset hakujärjestelmältä RAG-laadunvarmistuksessa, odottaa tuloksen ja vertaa sitä aiempaan.'),
    fields: [
      { key: 'connectionId', kind: 'connection', label: t('Connection', 'Yhteys'), connectionKinds: ['rag-quality'], required: true },
      { key: 'datasetId', kind: 'template', label: t('Id of the dataset', 'Aineiston tunniste'), help: t('The end of the address of its page in RAG Quality Studio.', 'Sen sivun osoitteen loppuosa RAG-laadunvarmistuksessa.'), required: true },
      { key: 'endpointId', kind: 'template', label: t('Id of the endpoint', 'Päätepisteen tunniste'), help: t('The search system to measure. The end of the address of its page.', 'Mitattava hakujärjestelmä. Sen sivun osoitteen loppuosa.'), required: true },
      {
        key: 'compare',
        kind: 'select',
        label: t('Compare with', 'Vertaa'),
        default: 'previous',
        options: [
          { value: 'previous', label: t('The previous finished run of the same dataset and endpoint', 'Saman aineiston ja päätepisteen edelliseen valmiiseen ajoon') },
          { value: 'approved', label: t('The run that a person has approved as the baseline', 'Ajoon, jonka ihminen on hyväksynyt perustasoksi') },
          { value: 'run', label: t('A given run', 'Annettuun ajoon') },
          { value: 'none', label: t('Nothing', 'Ei mihinkään') },
        ],
      },
      { key: 'baselineRunId', kind: 'template', label: t('Id of the run to compare with', 'Vertailuajon tunniste'), required: true, when: { key: 'compare', is: ['run'] } },
      { key: 'label', kind: 'template', label: t('Label of the run', 'Ajon nimi'), default: 'AI Workflow Toolkit' },
      { key: 'language', kind: 'select', label: t('Language of the explanations', 'Selitysten kieli'), default: 'en', options: [{ value: 'en', label: t('English', 'Englanti') }, { value: 'fi', label: t('Finnish', 'Suomi') }] },
    ],
    outputs: NEXT,
    results: [
      { key: 'runId', label: t('Id of the run', 'Ajon tunniste') },
      { key: 'url', label: t('Address of the run', 'Ajon osoite') },
      { key: 'questions', label: t('Number of questions', 'Kysymysten määrä') },
      { key: 'errors', label: t('Questions that failed', 'Epäonnistuneet kysymykset') },
      { key: 'metrics', label: t('Figures of the run', 'Ajon tunnusluvut') },
      { key: 'verdict', label: t('Verdict by the acceptance criteria: passed, failed or not_judged', 'Arvio hyväksymisehdoilla: passed, failed tai not_judged') },
      { key: 'verdictReason', label: t('Why there is no verdict', 'Miksi arviota ei ole') },
      { key: 'notMet', label: t('Criteria that were not met', 'Täyttymättä jääneet ehdot') },
      { key: 'compared', label: t('Compared with an earlier run', 'Verrattu aiempaan ajoon') },
      { key: 'regressed', label: t('Questions that got worse', 'Huonontuneet kysymykset') },
      { key: 'improved', label: t('Questions that got better', 'Parantuneet kysymykset') },
      { key: 'mixed', label: t('Better in one way and worse in another', 'Osin parantuneet, osin huonontuneet') },
      { key: 'unchanged', label: t('Questions as before', 'Ennallaan olevat kysymykset') },
      { key: 'notCompared', label: t('Questions that only one of the runs has', 'Vain toisessa ajossa olevat kysymykset') },
      { key: 'regressions', label: t('List of the questions that got worse', 'Luettelo huonontuneista kysymyksistä') },
      { key: 'baseline', label: t('The run compared with', 'Vertailuajo') },
      { key: 'comparisonUrl', label: t('Address of the comparison', 'Vertailun osoite') },
    ],
    external: true,
    waits: true,
    settings: { maxAttempts: 3, backoffSeconds: 30, timeoutSeconds: 1800 },
    keywords: 'rag quality evaluation regression retrieval laatu arviointi haku vertailu',
  },
  {
    type: 'mcp.tool',
    group: 'actions',
    icon: 'plug',
    label: t('Use an MCP tool', 'Käytä MCP-työkalua'),
    description: t('Calls one approved tool of an MCP server.', 'Kutsuu MCP-palvelimen hyväksyttyä työkalua.'),
    fields: [
      { key: 'toolId', kind: 'tool', label: t('Tool', 'Työkalu'), required: true },
      { key: 'arguments', kind: 'values', label: t('Arguments', 'Argumentit'), default: {} },
    ],
    outputs: NEXT,
    results: [
      { key: 'text', label: t('Answer as text', 'Vastaus tekstinä') },
      { key: 'data', label: t('Structured answer', 'Rakenteinen vastaus') },
    ],
    external: true,
    waits: true,
    settings: { maxAttempts: 1, timeoutSeconds: 60 },
    keywords: 'model context protocol',
  },
];

const BY_TYPE = new Map(NODE_TYPES.map((n) => [n.type, n]));
export const nodeType = (type: string): NodeType | undefined => BY_TYPE.get(type);

export const ERROR_OUTPUT = { id: 'error', label: t('Failed', 'Epäonnistui') };

export interface Case {
  id: string;
  name: string;
  condition: string;
}

export const casesOf = (v: unknown): Case[] =>
  Array.isArray(v) ? v.filter((c): c is Case => !!c && typeof c === 'object' && typeof (c as Case).id === 'string') : [];

/** The ways out of one node, with those that its settings add. */
export function outputsOf(node: Pick<WorkflowNode, 'type' | 'config' | 'settings'>): { id: string; label: Text }[] {
  const type = nodeType(node.type);
  if (!type) return [];
  const cases = node.type === 'flow.switch' ? casesOf(node.config.cases).map((c) => ({ id: c.id, label: t(c.name, c.name) })) : [];
  return [...cases, ...type.outputs, ...(node.settings?.onError === 'branch' ? [ERROR_OUTPUT] : [])];
}

export function defaultConfig(type: string): Record<string, unknown> {
  return Object.fromEntries((nodeType(type)?.fields ?? []).filter((f) => f.default !== undefined).map((f) => [f.key, JSON.parse(JSON.stringify(f.default)) as unknown]));
}
