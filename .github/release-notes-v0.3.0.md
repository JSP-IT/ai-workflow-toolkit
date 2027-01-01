A person can now decide on each proposal of the AI by itself, and a critical risk can start a workflow of its own.

## What is new

- **One decision for each item.** *Human approval* can take a list: every item is corrected, approved or rejected by itself, and the next steps get only the approved ones. What belongs to an item, such as its severity, cannot be changed by the person who decides or by the AI.
- **Actions for a critical risk:** a new template that a signed message from Security Audit Toolkit starts. The AI proposes actions from your guidelines, a person decides on each, and the approved ones go back as one finding of medium severity. The risk itself does not change.
- **Measure search quality** can compare with a run that a person has approved as the baseline, and use the acceptance criteria of RAG Quality Studio 0.3.0.
- **Figures for a common start page**, such as that of [AI Security Workbench](https://github.com/JSP-IT/ai-security-workbench): approvals waiting, workflows running and failed. Each person gets only their own view, and the address that may read them is set with `SUMMARY_ORIGIN`. Off by default.

All changes and fixes are in the [changelog](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.3.0/CHANGELOG.md).

## Updating

Make a backup of the database first: the update changes it, and going back means restoring the backup. Your workflows, connections, people and passwords stay, and workflows work as before until you change them.

## Getting started

- Docker: follow [Installation](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.3.0/docs/installation.md), or use the image `ghcr.io/jsp-it/ai-workflow-toolkit:0.3.0`.
- `SAMPLE_DATA=en` or `fi` gives an invented company for trying it out.
- Read the known limits in [SECURITY.md](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.3.0/SECURITY.md) before real use.

## Limits of this version

- No second factor of its own (single sign-on can have one), no OCR, and emails are prepared but not sent.
- Single sign-on has been tried with Keycloak 26. Other services have not been tried.
- The connections to the other applications have been tried with their demonstration data and a mock model.

## Assets

- `ai-workflow-toolkit-v0.3.0.tar.gz` and `.zip`: the server with the built client, documentation and examples.
- `SHA256SUMS`: checksums of the archives.
- Container image `ghcr.io/jsp-it/ai-workflow-toolkit:0.3.0` for `linux/amd64` and `linux/arm64`.
