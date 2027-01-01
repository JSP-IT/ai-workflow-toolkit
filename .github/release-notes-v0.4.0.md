The result of a workflow can now be a file that Quotation Calculator or Meeting Minutes opens: a draft of a quotation, or the draft minutes of a meeting. The AI proposes, a person corrects and approves, and only then is there a file.

## What is new

- **Quotation draft for Quotation Calculator:** a new template that picks out the work and the quantities of a customer's request. There are no prices in it: a person gives them in [Quotation Calculator](https://github.com/JSP-IT/quotation-calculator) 0.15.0.
- **Minutes for Meeting Minutes:** a new template that sorts the notes of a meeting into topics, decisions and actions for [Meeting Minutes](https://github.com/JSP-IT/meeting-minutes) 0.13.0.
- **Save a draft for another application** is a new step for your own workflows. It checks every limit of the file. When something does not fit, it tells what is wrong and asks a person to correct it. A file that breaks the format is never made.
- In an approval, a text with a line break gets a field of several lines also when it is short.

Both applications belong to [Business Suite](https://github.com/JSP-IT/jsp-business-suite) and are optional. There is no connection and no setting: a person moves the file, and nothing comes back. See [Drafts for Quotation Calculator and Meeting Minutes](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.4.0/docs/business-suite-files.md).

All changes are in the [changelog](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.4.0/CHANGELOG.md).

## Updating

Make a backup of the database first, as before every update. This version does not change the database. Your workflows, connections, people and passwords stay as they are. The new templates are under *Templates*.

## Getting started

- Docker: follow [Installation](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.4.0/docs/installation.md), or use the image `ghcr.io/jsp-it/ai-workflow-toolkit:0.4.0`.
- `SAMPLE_DATA=en` or `fi` gives an invented company for trying it out.
- Read the known limits in [SECURITY.md](https://github.com/JSP-IT/ai-workflow-toolkit/blob/v0.4.0/SECURITY.md) before real use.

## Limits of this version

- No second factor of its own (single sign-on can have one), no OCR, and emails are prepared but not sent.
- Single sign-on has been tried with Keycloak 26. Other services have not been tried.
- The two new templates have been tried in English and in Finnish with a small language model, Gemma 3 4B in Ollama, and with a mock model. A language model makes mistakes: read the proposal and correct it before you approve it.
- The other connections have been tried with demonstration data and a mock model.

## Assets

- `ai-workflow-toolkit-v0.4.0.tar.gz` and `.zip`: the server with the built client, documentation and examples.
- `SHA256SUMS`: checksums of the archives.
- Container image `ghcr.io/jsp-it/ai-workflow-toolkit:0.4.0` for `linux/amd64` and `linux/arm64`.
