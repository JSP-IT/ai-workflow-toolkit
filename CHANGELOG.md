# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.0] - 2027-01-01

### Added

- Two templates whose result is a file for an application of Business Suite: the work and the quantities of a customer's request for
  Quotation Calculator, and the minutes of a meeting for Meeting Minutes. The AI proposes, a person corrects and approves, and only
  then is the file made. A quotation draft has no prices. Both applications are optional, and nothing is sent to them. See
  [Drafts for Quotation Calculator and Meeting Minutes](docs/business-suite-files.md).
- The step *Save a draft for another application* checks a draft against every limit of its file. When something does not fit, it
  tells what is wrong and asks a person to correct it, as many times as needed. What a model writes in place of something it did not
  find, such as `null` or a full stop, counts as empty.

### Changed

- In an approval a text that has a line break gets a field of several lines also when it is short, and keeps it while it is edited.

## [0.3.0] - 2027-01-01

### Added

- *Human approval* can ask for a decision about each item of a list. Every item is approved or rejected by itself, with a comment
  and with corrections in the fields that the step allows. Codes, severities and sources stay as the workflow gave them.
  Workflows without `items` work as before. See [Deciding on items one by one](docs/workflow-format.md#deciding-on-items-one-by-one).
- `GET /api/v1/summary` gives a few numbers for a common start page: approvals that wait for this person, runs that go on and
  runs that failed, and for administrators the API keys that end. The setting `SUMMARY_ORIGIN` names the one address whose page
  may read it. It is empty by default.
- A template for critical risks: a signed message from Security Audit Toolkit starts it, the AI proposes actions from the
  guidelines, a person decides on each one, and the approved ones go back as one finding. The risk itself is not changed.
- *Measure search quality* can compare with the run that a person has approved as the baseline in RAG Quality Studio, and tells
  the verdict by the acceptance criteria of the studio and the criteria that were not met. The template *Weekly check of search
  quality* uses them, and a person decides on each thing that got worse.
- The tab of the settings is in the address, for example `/settings?tab=keys`.

### Changed

- In an approval a text that does not fit on one line has a field of several lines, so that all of it is seen.
- In a run and in an approval, lists with long texts are shown one below the other and not in the narrow columns of a table.

## [0.2.0] - 2026-12-27

### Added

- An AI step that repeats for a list sends the whole list to Distributed AI Framework as one job, so that several computers
  work on it at the same time. Results stay in order, errors are told for each item, and only the failed items are done again.
- A connection to Security Audit Toolkit and a step that sends a list of findings there as one report, at most once and, if
  the administrator wants, only after a person has allowed it.
- The role *Auditor*: reads what a viewer reads, and also the audit log, the people and the settings without secrets. It
  changes nothing and cannot decide on approvals.
- The setting `SETUP_CODE` for the code of the first administrator. It is then not written to the log.
- The language and the appearance follow those of a common start page, when there is one on the same domain.
- Single sign-on with Keycloak or another OpenID Connect service, off by default. Roles come from the service, and signing
  out works in both directions. See [Single sign-on](docs/single-sign-on.md).
- A connection to RAG Quality Studio and the step *Measure search quality*: it starts a run, waits for it and tells which
  questions got worse since the previous one. A new template measures every Monday and, when a person approves, sends what got
  worse to Security Audit Toolkit.
- `DATABASE_URL_FILE`, `SECRET_KEY_FILE` and `SETUP_CODE_FILE` read the value from a file.

### Fixed

- Stopping the server no longer cancels the job that a step waits for in Distributed AI Framework.
- A new attempt after a time limit or an answer in the wrong form starts a new job in Distributed AI Framework. It used to get
  the cancelled job or the same answer back.
- The editor no longer says "Not saved yet" when a change was undone before it was saved.
- The ready workflows tell the operators when a person rejects. The run used to end there without a word, and the editor
  counted it as a problem.
- A web address in the results of a run and in an approval is a link.
- Long names fit in the component library, and the hint of the search field of the runs is readable in full.

## [0.1.0] - 2026-12-27

The first version.

### Added

- Visual editor: a searchable component library, drag and drop, branches, parallel steps, repeating for a list, variables,
  sub-workflows, validation, undo and redo, drafts and published versions, duplication, and JSON import and export.
- Triggers: a person, the API, schedules, signed webhooks, uploaded documents and approved events.
- AI steps with Ollama, OpenAI-compatible services, ConfidentialPath, Distributed AI Framework and a mock provider.
- An optional compose file, `compose.ollama.yaml`, that runs Ollama beside the application.
- Business steps: documents, CSV, JSON, checks, HTTP requests, webhooks, notifications, email drafts, PDF and file exports.
- Human approvals with corrections, roles and time limits.
- Agents with allowed models, tools, knowledge and other agents, and with budgets and approvals that the engine enforces.
- MCP servers: registration, review and permissions of single tools, approvals and call history.
- A durable engine on PostgreSQL: retries, time limits, error branches, pause, cancel, retry from the failure, and recovery
  after a restart. Actions outside are sent at most once when the receiver cannot recognise a repeat.
- Dry run without effects outside.
- Labels for fields: approvals, the start form and runs show them, while data, expressions and the API use the names.
- Overview of runs, approvals, durations, AI use, estimated costs, failures and agents.
- Organisations, four roles, API keys, encrypted credentials, restricted outbound connections, an audit log and retention.
- Five templates with invented data, in English and Finnish.
- User interface in English and Finnish, light and dark, for phones and the keyboard, with a guide for the first steps.
