# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `compose.ollama.yaml` runs Ollama beside the application, so that the address `http://ollama:11434` works as it is.

### Changed

- The messages about an address without HTTPS or in a private network name the host and the setting that allows it.

### Fixed

- The text of steps that were skipped or have not started is easier to read in the drawing of a run: at least 4.5:1.
- Broken or nested markup in a web page or a Word document no longer leaves tags in its text or slows the reading down.
- Codes of fields, deleted text and tab stops of a Word document are no longer read as its text.

## [0.1.0]

The first version.

### Added

- Visual editor: a searchable component library, drag and drop, branches, parallel steps, repeating for a list, variables,
  sub-workflows, validation, undo and redo, drafts and published versions, duplication, and JSON import and export.
- Triggers: a person, the API, schedules, signed webhooks, uploaded documents and approved events.
- AI steps with Ollama, OpenAI-compatible services, ConfidentialPath, Distributed AI Framework and a mock provider.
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
