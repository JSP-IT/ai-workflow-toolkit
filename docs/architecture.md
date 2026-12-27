# Architecture

One Node.js program serves the user interface and the API and does the background work. PostgreSQL holds everything else:
definitions, runs, the queue, documents and the history. There is no message broker, cache or file storage to operate.

```text
 browser ──► client (React, React Flow)          shared: component library, expressions,
                │ REST /api/v1                   validation, roles (used by both sides)
                ▼
 programs ─► server (Fastify) ──► engine ──► PostgreSQL
 webhooks ─►    │                   ▲        runs, steps, jobs, approvals,
                │                   │        external_actions, run_events …
                └─ worker(s) ───────┘
                      │ one outbound gate
                      ▼
      AI providers, MCP servers, HTTP APIs, webhooks, RAG systems
```

| Folder | What is there |
| --- | --- |
| `shared/` | The component library, the format of a workflow, its validation, the expression evaluator and the roles |
| `server/src/engine/` | Planning, the queue, leases, approvals and the executors of the steps |
| `server/src/ai/` | The provider interface with its implementations |
| `server/src/routes/` | The API. The checks of each route also make the OpenAPI document |
| `server/src/outbound.ts` | The only file that opens connections to the outside |
| `client/src/editor/` | The canvas, the settings of a step, and undo and redo |

## A run

1. **Start.** A run belongs to one published version of a workflow. A version cannot be changed: a trigger of the
   database refuses it. The agents and sub-workflows that the run will use are fixed at the same moment. Later edits
   touch only runs that start after them.
2. **Plan.** After each finished step a pure function decides from the definition and the states of the steps what is
   ready and what is skipped. Branches that do not depend on each other run at the same time. A step that several
   branches lead to waits until each of them has ended or been skipped.
3. **Work.** A ready step is a row in the table `jobs`. A worker takes it with `FOR UPDATE SKIP LOCKED` and a lease of
   30 seconds, which it renews while it works. The result counts only if the lease is still its own.
4. **Continue.** The result of a step, its event in the history and the next jobs are written in one transaction.

Any number of workers can share a database: `MODE=api` serves only the interface and `MODE=worker` only does work.

### What survives a restart

Everything. A step that was interrupted is taken again when its lease runs out, or at once after an orderly stop.
Waiting for a person, a time or another workflow is a row in the database and not a running program. The tests stop the
server with `SIGKILL` during an approval and during a step, start it again and follow the run to its end.

### Retries and errors

A step has a number of attempts, a wait that doubles after each one, and a time limit. Only errors that may pass by
themselves are tried again. When the attempts are used, the run fails, continues, or takes the error branch, as the step
says. A failed run can be tried again from the failure: finished steps are not repeated.

### Actions outside

Before a request that changes something is sent, the intention is written to `external_actions` with an idempotency key.
If the program stops between the request and its answer, the next attempt finds the intention without a result. It sends
again only when the step says that the receiver recognises the key. Otherwise the step stops with "the outcome is not
known", because only a person can check whether the receiver acted. An invoice is not sent twice by accident.

A receiver may recognise the content instead of the key, as Security Audit Toolkit does with a file. Then the checksum of the
content is stored with the intention, and only the same content is sent again.

### Dry run

A dry run replaces the outbound gate with one that refuses every connection. AI steps use the mock provider, approvals
are taken as given, and an action shows what it would have sent. A test runs every kind of step this way and fails if
any connection is opened or any notification, document or action row is left behind.

## What the model does not decide

The engine enforces every limit of an agent: the allowed models, tools, collections and other agents, the number of
turns and tool calls, tokens, time and approvals. The model sees only the tools that it may use, and a call to another
one is refused and recorded. The permissions of a tool are read again before every call. Text from documents and from
other models is put between markers that the text cannot close.

Expressions such as `{{ steps.read.text }}` go through a small evaluator with its own grammar. It has no access to
JavaScript objects, no loops without a limit, and no `eval`.

## Organisations

Every row has the id of its organisation, and every query uses that of the signed-in person or key. Foreign keys include
it too, so the database refuses a row that would point to another organisation. A test goes through all routes with the
ids of another organisation and expects "not found" from each.

## Known limits

- Search in a knowledge collection compares all passages exactly, so a collection is limited to 5,000 passages. A large
  collection belongs in a RAG system of its own, which a step can ask.
- Scanned documents without text are recognised but not read: there is no OCR.
- Documents are kept in the database, 20 MB each by default.
