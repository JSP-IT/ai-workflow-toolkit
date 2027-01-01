# Components

This list is made from the code (`npm run generate`). The kinds of values are explained in [workflow-format.md](workflow-format.md).

## Flow

### Start

`start` · Finnish: Aloitus

Where every run begins. Defines the inputs of the workflow.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `inputs` | Inputs | inputs | – |

### Condition

`flow.condition` · Finnish: Ehto

Continues one way when the condition is true and another way when it is not.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `condition` | Condition | expression | required |

Gives: `result` (true or false).

Ways out: `true` (Yes), `false` (No).

### Choose a branch

`flow.switch` · Finnish: Valitse haara

Goes to the first branch whose condition is true.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `cases` | Branches | cases | required |

Gives: `branch` (Name of the branch).

### Wait

`flow.delay` · Finnish: Odota

Waits for a time before the next step.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `seconds` | Seconds | number | required; 1–31536000; default `60` |

### Run another workflow

`flow.subworkflow` · Finnish: Aja toinen työnkulku

Runs the published version of another workflow and waits for its result.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `workflowId` | Workflow | workflow | required |
| `input` | Inputs | values | – |

Gives: `output` (Result of the workflow).

### Result

`flow.output` · Finnish: Tulos

Sets the result of the workflow. Other workflows and the API get it.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `values` | Fields of the result | values | required |
| `labels` | Labels of the fields | labels | – |

## AI

### Generate text

`ai.generate` · Finnish: Tuota teksti

Writes a text from your instructions.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | AI connection | connection | required; default `default` |
| `model` | Model | text | – |
| `system` | Role and rules | longtemplate | – |
| `prompt` | Instructions | longtemplate | required |
| `temperature` | Temperature | number | 0–2; default `0.2` |
| `maxTokens` | Longest answer (tokens) | number | 16–32000; default `1024` |

Gives: `text` (Text).

### Summarise

`ai.summarize` · Finnish: Tiivistä

Shortens a text to its main points.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | AI connection | connection | required; default `default` |
| `model` | Model | text | – |
| `text` | Text | longtemplate | required |
| `sentences` | Longest summary (sentences) | number | 1–40; default `4` |
| `focus` | What to focus on | template | – |
| `language` | Language of the result | select | one of `same`, `en`, `fi`, `sv`, `de`; default `same` |
| `maxTokens` | Longest answer (tokens) | number | 16–32000; default `1024` |

Gives: `text` (Summary).

### Classify

`ai.classify` · Finnish: Luokittele

Chooses the best label for a text from your list.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | AI connection | connection | required; default `default` |
| `model` | Model | text | – |
| `text` | Text | longtemplate | required |
| `labels` | Labels | strings | required |

Gives: `label` (Label), `confidence` (Confidence, 0 to 1).

### Translate

`ai.translate` · Finnish: Käännä

Translates a text.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | AI connection | connection | required; default `default` |
| `model` | Model | text | – |
| `text` | Text | longtemplate | required |
| `language` | Language of the result | select | required; one of `en`, `fi`, `sv`, `de`; default `en` |
| `maxTokens` | Longest answer (tokens) | number | 16–32000; default `1024` |

Gives: `text` (Translation).

### Extract information

`ai.extract` · Finnish: Poimi tiedot

Reads named fields from a text. The answer is checked against the fields.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | AI connection | connection | required; default `default` |
| `model` | Model | text | – |
| `text` | Text | longtemplate | required |
| `fields` | Fields | fields | required |
| `hints` | Hints | longtemplate | – |
| `maxTokens` | Longest answer (tokens) | number | 16–32000; default `1024` |

Gives: `data` (The fields), `missing` (Names of the fields that were not found).

### Make embeddings

`ai.embed` · Finnish: Laske upotukset

Turns texts into number vectors for search and comparison.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | AI connection | connection | required; default `default` |
| `model` | Model | text | – |
| `texts` | Text or list of texts | expression | required |

Gives: `vectors` (Vectors), `dimensions` (Length of a vector).

### Search knowledge

`ai.rag` · Finnish: Hae tietämyksestä

Finds the passages that answer a question, in a knowledge collection or an external RAG system.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `source` | Where to search | select | one of `collection`, `external`; default `collection` |
| `collectionId` | Collection | collection | required; only when `source` is `collection` |
| `connectionId` | Connection | connection | required; only when `source` is `external` |
| `question` | Question | longtemplate | required |
| `topK` | Number of passages | number | 1–50; default `4` |

Gives: `context` (The passages as one text), `passages` (List of passages), `answer` (Answer of an external system).

### Validate AI output

`ai.validate` · Finnish: Tarkista tekoälyn tulos

Checks a structured answer against a JSON Schema.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `value` | What to check | expression | required |
| `schema` | JSON Schema | json | required; default `{"type":"object","required":[],"properties":{}}` |

Gives: `valid` (Whether it is valid), `value` (The checked value), `errors` (What is wrong).

Ways out: `valid` (Valid), `invalid` (Not valid).

### Run an agent

`ai.agent` · Finnish: Aja agentti

Gives a task to an agent, which uses only its allowed tools and stays in its budget.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `agentId` | Agent | agent | required |
| `task` | Task | longtemplate | required |
| `data` | Input data | values | – |

Gives: `text` (Answer), `data` (Structured answer), `toolCalls` (Number of tool calls).

## Documents

### Read documents

`doc.read` · Finnish: Lue asiakirjat

Gets the text of PDF, Word, text, CSV, JSON and HTML files.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `documents` | Document or list of documents | expression | required |
| `maxCharacters` | Longest text per document (characters) | number | 100–1000000; default `100000` |

Gives: `text` (All texts together), `documents` (List: name, text, pages).

### Create a document

`doc.generate` · Finnish: Luo asiakirja

Makes a PDF, Markdown, HTML or text file from a template.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `fileName` | File name | template | required |
| `format` | Format | select | one of `pdf`, `md`, `html`, `txt`; default `pdf` |
| `content` | Content (Markdown) | longtemplate | required |

Gives: `document` (The document), `document.id` (Id of the document).

### Export data to a file

`file.export` · Finnish: Vie tiedot tiedostoon

Saves data as a CSV, JSON or text file that people can download.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `fileName` | File name | template | required |
| `format` | Format | select | one of `csv`, `json`, `txt`; default `csv` |
| `data` | Data | expression | required |

Gives: `document` (The document), `document.id` (Id of the document).

### Save a draft for another application

`draft.save` · Finnish: Tallenna luonnos toiseen sovellukseen

Makes a file that Quotation Calculator or Meeting Minutes can open. Put a human approval before it. When a value does not fit the file, a person is asked to correct it first.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `format` | Kind of the draft | select | required; one of `quotation-draft`, `meeting-minutes-draft`; default `quotation-draft` |
| `fileName` | File name | template | required |
| `data` | Content | values | required |
| `language` | Language of the corrections | select | one of `en`, `fi`; default `en` |
| `role` | Who may correct | select | one of `operator`, `editor`, `admin`; default `operator` |

Gives: `document` (The document), `document.id` (Id of the document), `comment` (Comment of the person who rejected).

Ways out: `saved` (Saved), `rejected` (Rejected).

### Prepare an email

`email.prepare` · Finnish: Valmistele sähköposti

Writes an email draft as an .eml file. The application never sends it.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `to` | To | template | – |
| `subject` | Subject | template | required |
| `body` | Message | longtemplate | required |

Gives: `subject` (Subject), `body` (Message), `document` (The document), `document.id` (Id of the document).

## Data

### Transform data

`data.transform` · Finnish: Muunna tiedot

Builds new fields from earlier results with expressions.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `values` | Fields | values | required |
| `labels` | Labels of the fields | labels | – |

### Set variables

`data.variables` · Finnish: Aseta muuttujat

Changes variables of this run. Later steps read them as vars.name.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `values` | Variables | values | required |

### Process CSV

`data.csv` · Finnish: Käsittele CSV

Reads CSV text into rows, and keeps only the rows and columns you need.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `text` | CSV text | expression | required |
| `delimiter` | Separator | select | one of `auto`, `,`, `;`, `tab`; default `auto` |
| `filter` | Keep the rows where | expression | – |
| `columns` | Columns to keep (empty: all) | strings | – |

Gives: `rows` (Rows), `count` (Number of rows), `columns` (Columns).

### Check data

`data.validate` · Finnish: Tarkista tiedot

Checks rules such as "the total is over zero" and lists what is wrong.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `rules` | Rules (all must be true) | cases | required |

Gives: `valid` (Whether all is in order), `errors` (Names of the broken rules).

Ways out: `valid` (In order), `invalid` (Something is wrong).

### Read a security report

`data.security_report` · Finnish: Lue tietoturvaraportti

Reads the risks of a security assessment report (JSON) into one form and sorts out the open ones.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `report` | The report (JSON) | expression | required |

Gives: `open` (Open risks, the most severe first), `counts` (Open risks by severity), `title` (Name of the assessment).

## People

### Review AI answer

`ai.review` · Finnish: Tarkista tekoälyn vastaus

A person reads the AI's text, corrects it when needed and approves or rejects it.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `text` | The text to review | longtemplate | required |
| `title` | Title | template | required |
| `instructions` | Instructions for the approver | longtemplate | – |
| `role` | Who may decide | select | one of `operator`, `editor`, `admin`; default `operator` |
| `dueHours` | Time to decide (hours, empty: no limit) | number | 0–8760 |
| `onTimeout` | When the time runs out | select | one of `reject`, `fail`; default `reject` |

Gives: `text` (The approved text), `decision` (approved or rejected), `comment` (Comment), `decidedBy` (Who decided).

Ways out: `approved` (Approved), `rejected` (Rejected).

### Human approval

`human.approval` · Finnish: Ihmisen hyväksyntä

Stops until a person approves or rejects. The wait survives restarts.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `title` | Title | template | required |
| `instructions` | Instructions for the approver | longtemplate | – |
| `data` | What to show | values | – |
| `labels` | Labels of the fields | labels | – |
| `editable` | The approver may correct the values | boolean | default `false` |
| `items` | Items to decide one by one | expression | – |
| `itemTitle` | The field that is the heading of an item | text | – |
| `itemFields` | Fields of an item | itemFields | – |
| `role` | Who may decide | select | one of `operator`, `editor`, `admin`; default `operator` |
| `dueHours` | Time to decide (hours, empty: no limit) | number | 0–8760 |
| `onTimeout` | When the time runs out | select | one of `reject`, `fail`; default `reject` |

Gives: `data` (The values, with corrections), `decision` (approved or rejected), `comment` (Comment), `decidedBy` (Who decided), `approvedItems` (Approved items, with corrections), `rejectedItems` (Rejected items), `itemDecisions` (The decision about each item).

Ways out: `approved` (Approved), `rejected` (Rejected).

### Notify people

`notify` · Finnish: Ilmoita ihmisille

Adds a notification inside the application.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `title` | Title | template | required |
| `message` | Message | longtemplate | – |
| `role` | Who sees it | select | one of `viewer`, `operator`, `editor`, `admin`; default `viewer` |

## Outside the application

### Call an HTTP API

`http.request` · Finnish: Kutsu HTTP-rajapintaa

Sends a request through a configured connection. Only the connection's own address can be called.

Reaches something outside the application, so a dry run only shows what it would have sent.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | Connection | connection | required |
| `method` | Method | select | one of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`; default `GET` |
| `path` | Path | template | required; default `/` |
| `query` | Query parameters | values | – |
| `body` | Body (JSON) | expression | only when `method` is `POST` or `PUT` or `PATCH` |
| `repeatable` | The receiver honours Idempotency-Key | boolean | default `false`; only when `method` is `POST` or `PATCH` |

Gives: `status` (Status code), `body` (Answer).

### Send a signed webhook

`webhook.send` · Finnish: Lähetä allekirjoitettu webhook

Sends an event with an HMAC signature that the receiver can check.

Reaches something outside the application, so a dry run only shows what it would have sent.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | Connection | connection | required |
| `event` | Type of the event | text | required; default `workflow.completed` |
| `body` | Content (JSON) | expression | required |

Gives: `status` (Status code).

### Send findings to Security Audit Toolkit

`findings.send` · Finnish: Lähetä havainnot Tietoturvakatselmukseen

Sends a list of findings as one report. A person decides there what becomes a risk.

Reaches something outside the application, so a dry run only shows what it would have sent.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | Connection | connection | required |
| `title` | Title of the report | template | required |
| `findings` | Findings (a list) | expression | required |
| `source` | Source | template | default `AI Workflow Toolkit` |

Gives: `importId` (Id of the import), `count` (Number of findings), `alreadyThere` (The same report was there already).

### Measure search quality

`quality.measure` · Finnish: Mittaa haun laatu

Asks the questions of a dataset from a search system in RAG Quality Studio, waits for the result and compares it with an earlier one.

Reaches something outside the application, so a dry run only shows what it would have sent.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `connectionId` | Connection | connection | required |
| `datasetId` | Id of the dataset | template | required |
| `endpointId` | Id of the endpoint | template | required |
| `compare` | Compare with | select | one of `previous`, `approved`, `run`, `none`; default `previous` |
| `baselineRunId` | Id of the run to compare with | template | required; only when `compare` is `run` |
| `label` | Label of the run | template | default `AI Workflow Toolkit` |
| `language` | Language of the explanations | select | one of `en`, `fi`; default `en` |

Gives: `runId` (Id of the run), `url` (Address of the run), `questions` (Number of questions), `errors` (Questions that failed), `metrics` (Figures of the run), `verdict` (Verdict by the acceptance criteria: passed, failed or not_judged), `verdictReason` (Why there is no verdict), `notMet` (Criteria that were not met), `compared` (Compared with an earlier run), `regressed` (Questions that got worse), `improved` (Questions that got better), `mixed` (Better in one way and worse in another), `unchanged` (Questions as before), `notCompared` (Questions that only one of the runs has), `regressions` (List of the questions that got worse), `baseline` (The run compared with), `comparisonUrl` (Address of the comparison).

### Use an MCP tool

`mcp.tool` · Finnish: Käytä MCP-työkalua

Calls one approved tool of an MCP server.

Reaches something outside the application, so a dry run only shows what it would have sent.

| Setting | Name | Kind | |
| --- | --- | --- | --- |
| `toolId` | Tool | tool | required |
| `arguments` | Arguments | values | – |

Gives: `text` (Answer as text), `data` (Structured answer).
