AI Workflow Toolkit now works together with three other applications, and people can sign in with the accounts that they already have. It still works alone: every connection is optional.

## What is new

- **Distributed AI Framework:** an AI step that repeats for a list sends the whole list as one job, so that several computers work on it at the same time. Only the failed items are done again.
- **Security Audit Toolkit:** a workflow can start when an assessment is completed, and send a list of findings back, only after a person has allowed it if you want so.
- **RAG Quality Studio:** the step *Measure search quality* starts a measurement and tells which questions got worse since the previous one. A new template does it every Monday.
- **Single sign-on** with Keycloak or another OpenID Connect service, off by default.
- **The role Auditor** reads also the audit log, the people and the settings, and changes nothing.
- The language and the appearance can follow a common start page, such as that of [AI Security Workbench](https://github.com/JSP-IT/ai-security-workbench).
- Secrets can come from files, and `SETUP_CODE` gives the code of the first administrator.

All changes and fixes are in the [changelog](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.2.0/CHANGELOG.md).

## Updating from 0.1.0

Make a backup of the database first: the update changes it, and going back means restoring the backup. Workflows, connections with their credentials, people and passwords stay.

## Getting started

- Docker: follow [Installation](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.2.0/docs/installation.md), or use the image `ghcr.io/jsp-it/ai-workflow-toolkit:0.2.0`.
- `SAMPLE_DATA=en` or `fi` gives an invented company for trying it out.
- Read the known limits in [SECURITY.md](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.2.0/SECURITY.md) before real use.

## Limits of this version

- No second factor of its own (single sign-on can have one), no OCR, and emails are prepared but not sent.
- Single sign-on has been tried with Keycloak 26. Other services have not been tried.
- The connections to the other applications have been tried with their demonstration data and a mock model.

## Assets

- `ai-workflow-toolkit-v0.2.0.tar.gz` and `.zip`: the server with the built client, documentation and examples.
- `SHA256SUMS`: checksums of the archives.
- Container image `ghcr.io/jsp-it/ai-workflow-toolkit:0.2.0` for `linux/amd64` and `linux/arm64`.
