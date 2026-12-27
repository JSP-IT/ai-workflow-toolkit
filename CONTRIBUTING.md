# Contributing

Bug reports, translations, documentation and code are welcome. Report security problems privately, as
[SECURITY.md](SECURITY.md) tells. In a bug report, tell what you did, what you expected, what happened and the version. An
exported workflow helps, because it has no credentials. Remove real texts from it first.

## Setting up

You need Node.js 26, Docker for the database of the tests, and npm.

```bash
npm ci
docker run -d --name awt-testdb -p 127.0.0.1:8539:5432 -e POSTGRES_PASSWORD=test postgres:18-alpine
```

To develop, start the server and the client with hot reload:

```bash
docker exec awt-testdb createdb -U postgres awt
export DATABASE_URL=postgres://postgres:test@127.0.0.1:8539/awt SECRET_KEY=$(openssl rand -base64 32) SAMPLE_DATA=en
npm run dev                          # the page is at http://localhost:8531
```

## Before a pull request

```bash
npm run lint
npm run typecheck
npm test                             # needs the database
npm run build
npx playwright install chromium      # once, or use BROWSER_CHANNEL=chrome
npm run test:e2e
npm run licenses
```

Each test file of the server makes a database of its own and removes it. `TEST_DATABASE_URL` names another server.

`npm run generate` writes the OpenAPI document, the examples and [docs/components.md](docs/components.md) again after a change to
the routes, the templates or the component library. A test fails when they are old. `node scripts/screenshots.mjs` takes the pictures.

## A new kind of step

1. Describe it in `shared/src/catalogue.ts`: settings, results and ways out, in English and in Finnish. The editor, the
   validation and the documentation come from this.
2. Write its executor in `server/src/engine/executors/`. If it reaches outside, mark it `external`, use only `c.outbound`, and
   wrap a change in `performOnce`.
3. Test it. The dry-run test goes through every kind of step and fails if one opens a connection.

## Rules

- **Permissions** are checked on the server for every route, never only in the client. Every query names the organisation.
- **The engine decides**, not the model. Text from documents, tools and models is data.
- **Outbound connections** go through `server/src/outbound.ts`. ESLint refuses other ways.
- **No `eval`**, no inline scripts or styles, no telemetry, no CDNs and no web fonts.
- **Texts** in English and Finnish, always both: `client/src/i18n/messages.ts` and the catalogue. The server answers with a
  code, and the client has its text.
- **Migrations** are added as new files. A released one is not changed.
- **Accessibility**: labels, keyboard use, never colour alone. The browser tests run axe over every page.
- **Dependencies**: as few as possible, with a permissive licence.
- Commit messages are plain English sentences.
