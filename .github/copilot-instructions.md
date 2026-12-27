# Instructions for developers and AI agents

AI Workflow Toolkit is a self-hosted visual automation platform for workflows with AI steps and human approvals: TypeScript
on Node.js 26 with Fastify and PostgreSQL 18, and React 19 with React Flow.

## Build and test

```bash
npm ci
docker run -d --name awt-testdb -p 127.0.0.1:8539:5432 -e POSTGRES_PASSWORD=test postgres:18-alpine
npm run lint
npm run typecheck
npm test                 # one file: cd server && npx vitest run test/engine.test.ts
npm run build
npm run test:e2e         # after the build; BROWSER_CHANNEL=chrome uses the installed Chrome
npm run generate         # after a change to routes, templates or the component library
```

The server runs the TypeScript directly, so its code has only syntax that Node can remove (no enums, no parameter properties),
and imports name the file with `.ts`.

## Lasting rules

- **The state is in PostgreSQL.** Every change of a run is one transaction that locks the run first. A step works outside
  transactions under a lease. Nothing that matters is only in memory.
- **A published version and a started run do not change.** Later edits touch only later runs.
- **Before a change outside**, the intention and its idempotency key are stored (`performOnce`). An unknown outcome is not
  repeated without a person.
- **The engine enforces** permissions, tool lists, budgets and approvals. Never let the answer of a model widen them.
- **One gate for outbound connections**: `server/src/outbound.ts`. A dry run has a gate that refuses everything.
- **Every row has an organisation**, and every query names it. A missing right to a thing looks like a missing thing.
- **Expressions** run in `shared/src/expression.ts`. Never use `eval` or `new Function`.
- **Credentials** are encrypted, never returned, logged or exported.
- **No** telemetry, external services, CDNs or web fonts. The Content Security Policy blocks inline styles and scripts.
- **Texts** in English and Finnish, always both. The server gives codes, and the client has their texts.
- **Accessibility**: labels, keyboard use, never colour alone. Check the light and dark themes and the width of a phone.
- **The mock provider** is always shown as a mock. Do not claim that an integration works with a real product before it has
  been tried.

## In the same change

- Tests, a new migration when the tables change, and a line under *Unreleased* in [CHANGELOG.md](../CHANGELOG.md).
- The documents in [docs/](../docs) that tell about the thing, and new pictures (`node scripts/screenshots.mjs`) when a page
  changes clearly.
- Commit messages are plain English sentences, with no `Co-authored-by` or AI attribution lines.
