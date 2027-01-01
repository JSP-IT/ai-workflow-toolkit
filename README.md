# AI Workflow Toolkit

[![CI](https://github.com/JSP-IT/ai-workflow-toolkit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/JSP-IT/ai-workflow-toolkit/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/JSP-IT/ai-workflow-toolkit)](https://github.com/JSP-IT/ai-workflow-toolkit/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6)
![Node.js 26](https://img.shields.io/badge/Node.js-26-5fa04e)
![React 19](https://img.shields.io/badge/React-19-149eca)
![Fastify 5](https://img.shields.io/badge/Fastify-5-000000)
![PostgreSQL 18](https://img.shields.io/badge/PostgreSQL-18-4169e1)

Draw a workflow, let AI do the reading and writing, and keep the last word for a person. AI Workflow Toolkit is a
self-hosted platform for small companies, developers and IT service providers. It joins language models, agents,
documents, other systems and human approvals into processes that survive errors and restarts. In English and in Finnish
(*Tekoälytyönkulut*).

![The editor with an invoice workflow: the steps on the canvas and the settings of the chosen step](docs/screenshots/editor.png)

- **A visual editor**: drag, connect, branch, run in parallel, repeat for a list, use other workflows, undo, and see a test
  run move on the canvas. Drafts are apart from published versions, which never change.
- **AI steps** for writing, summarising, classifying, translating, picking out fields, searching knowledge and checking
  answers. They work with Ollama, any OpenAI-compatible service or the built-in mock.
- **People decide**: a workflow stops at an approval, for a minute or for a month. The approver can correct the values first.
- **Agents with limits**: which models, tools, knowledge and other agents each may use, how much, and when it has to ask.
  The engine enforces this, whatever the model says.
- **Durable**: every step, retry, timer and approval is in PostgreSQL. After a stop, the work goes on from where it was.
- **Your data stays with you**: no telemetry, and nothing goes outside without a connection that an administrator made.

## Try it in five minutes

You need Docker with Compose.

```bash
git clone https://github.com/JSP-IT/ai-workflow-toolkit.git
cd ai-workflow-toolkit
cp .env.example .env
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^SECRET_KEY=.*|SECRET_KEY=$(openssl rand -base64 32)|; s|^SAMPLE_DATA=.*|SAMPLE_DATA=en|" .env
docker compose up -d --build
```

Open <http://localhost:8530> and sign in as `aino@example.com` with `sample-password`. The invented company has workflows, runs
and three open approvals. No AI account is needed: the mock provider answers by simple rules.

For real work, leave `SAMPLE_DATA` empty and read [Installation](docs/installation.md).

## Pictures

| | |
| --- | --- |
| ![Overview with runs per day, durations and AI use](docs/screenshots/dashboard.png) | ![A run that waits for an approval, with its history](docs/screenshots/run.png) |
| ![Approval inbox: the values of an invoice can be corrected](docs/screenshots/approval.png) | ![Gallery of templates](docs/screenshots/templates.png) |
| ![Each proposal is corrected and approved or rejected by itself](docs/screenshots/approval-items.png) | ![A connection to another system](docs/screenshots/connections.png) |
| ![An agent with its tools and limits](docs/screenshots/agents.png) | ![The editor in the dark theme](docs/screenshots/editor-dark.png) |
| ![Draft minutes that a person corrects before they become a file](docs/screenshots/approval-minutes.png) | ![Workflows with the result of their latest run](docs/screenshots/workflows.png) |

The same in Finnish: [docs/screenshots/fi](docs/screenshots/fi).

## Templates

All but the last two run with invented data and the mock provider. The files are in [examples/](examples).

| Template | What happens |
| --- | --- |
| Invoice processing | Reads an invoice, picks out the fields, checks them, waits for an approval and exports a CSV file |
| Customer inquiry | Finds the topic, drafts an answer, and a person corrects and approves it. The result is an email draft |
| Document summaries | Summarises several documents and combines them into a PDF report |
| Quotation draft | Picks out the needs, calculates a price, and a person reviews the quotation |
| Quotation draft for Quotation Calculator | Picks out the work and the quantities from a request, a person corrects them, and the result is a file without prices that Quotation Calculator can open |
| Minutes for Meeting Minutes | Sorts the notes of a meeting into topics, decisions and actions, a person corrects them, and the result is a file that Meeting Minutes can open |
| Security assessment review | Reads a report, summarises the open risks and prepares a task list for a person to check |
| Weekly check of search quality | Measures a RAG system every Monday and reports what got worse after an approval. Needs connections to RAG Quality Studio and Security Audit Toolkit |
| Actions for a critical risk | Starts from a message of Security Audit Toolkit, proposes actions from your guidelines, and sends back those that a person approves one by one. Needs a connection to Security Audit Toolkit and a knowledge collection |

## What starts a workflow

A person, an API call, a schedule, a signed webhook, an uploaded document, or an event of another system whose type an
administrator has approved. A **dry run** shows the way without any effect outside.

## Works with

Ollama, OpenAI-compatible services, MCP servers, HTTP APIs, and the documented contracts of
[rag-quality-studio](https://github.com/JSP-IT/rag-quality-studio),
[mcp-capability-registry](https://github.com/JSP-IT/mcp-capability-registry) and
[webhook-delivery-kit](https://github.com/JSP-IT/webhook-delivery-kit). There are also adapters for ConfidentialPath, Distributed AI
Framework, Security Audit Toolkit and RAG Quality Studio. The last three have been tried with their demonstration data. See
[Integrations](docs/integrations.md) for what each one does and how it has been tested.

Two templates save a draft as a file for [Quotation Calculator](https://github.com/JSP-IT/quotation-calculator) and
[Meeting Minutes](https://github.com/JSP-IT/meeting-minutes). These belong to Business Suite, outside this collection, and are
optional. A person moves the file, and there is no connection between the applications. See
[Drafts for Quotation Calculator and Meeting Minutes](docs/business-suite-files.md).

## Good to know

- An AI answer can be wrong, and a document can contain instructions meant for the model. Put an approval before every
  step that matters.
- Hiding sensitive values in the views works by field names and recognisable forms. It does not find everything.
- Emails are prepared as files (`.eml`) and not sent.
- Not yet there: a second factor of its own (single sign-on can have one), OCR of scanned documents, and MCP servers over stdio.

## Documentation

| | |
| --- | --- |
| [Installation](docs/installation.md) | Compose, HTTPS, a model of your own and all settings |
| [Single sign-on](docs/single-sign-on.md) | Keycloak or another OpenID Connect service, step by step |
| [Administration](docs/administration.md) | Roles, connections, tools, backups, updates and problems |
| [Components](docs/components.md) and [workflow format](docs/workflow-format.md) | Every step, the expressions and the JSON files |
| [API](docs/api.md) | Starting workflows from programs, and the [OpenAPI document](api/openapi.json) |
| [Integrations](docs/integrations.md) | Providers, webhooks, RAG, MCP and other products |
| [Drafts for Business Suite](docs/business-suite-files.md) | The files for Quotation Calculator and Meeting Minutes |
| [Architecture](docs/architecture.md) | How runs survive restarts, and what the engine enforces |
| [Security](SECURITY.md) | Protection, known limits and reporting a problem |
| [Contributing](CONTRIBUTING.md) and [changelog](CHANGELOG.md) | |

## Licence

[MIT](LICENSE). Made by JSP-IT Solutions.
