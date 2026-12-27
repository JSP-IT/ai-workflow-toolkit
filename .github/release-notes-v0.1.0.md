The first release of AI Workflow Toolkit: a self-hosted platform where you draw workflows that combine AI, documents, other systems and human approvals.

## Highlights

- **Visual editor** with branches, parallel steps, repeating, sub-workflows, undo, drafts and published versions.
- **AI steps and agents** with Ollama, any OpenAI-compatible service or the built-in mock. The engine enforces the tools, models, budgets and approvals of an agent.
- **Human approvals** that wait as long as needed, also over a restart, and let the approver correct the values.
- **Durable engine** on PostgreSQL with retries, time limits, error branches, pause, cancel and retry from the failure.
- **Triggers**: people, the API, schedules, signed webhooks, uploaded documents and approved events.
- **MCP tools** that an administrator reviews and turns on one by one.
- **Dry run** without any effect outside, and **five templates** with invented data.
- **English and Finnish**, light and dark, on a computer and on a phone.

## Security

- Four roles and organisations that are kept apart, also by the database.
- Encrypted credentials, one restricted gate for outbound connections, an audit log and no telemetry.
- Read the known limits in [SECURITY.md](https://github.com/JSP-IT/ai-workflow-toolkit/blob/main/SECURITY.md) before real use.

## Getting started

- Docker: follow [Installation](https://github.com/JSP-IT/ai-workflow-toolkit/blob/main/docs/installation.md), or use the image `ghcr.io/jsp-it/ai-workflow-toolkit:0.1.0`.
- `SAMPLE_DATA=en` or `fi` gives an invented company for trying it out.

## Limits of this version

- No single sign-on or second factor, no OCR, and emails are prepared but not sent.
- Distributed AI Framework and reports of Security Audit Toolkit have been tried with version 0.1.0 of both, but only with their demonstration data and a mock model.

## Assets

- `ai-workflow-toolkit-v0.1.0.tar.gz` and `.zip`: the server with the built client, documentation and examples.
- `SHA256SUMS`: checksums of the archives.
- Container image `ghcr.io/jsp-it/ai-workflow-toolkit:0.1.0` for `linux/amd64` and `linux/arm64`.
