# Integrations

Everything here is optional. The application works on its own with the mock provider.

| System | Used for | Contract | Tested against |
| --- | --- | --- | --- |
| Ollama | Language models and embeddings of your own | Ollama's `/api/chat`, `/api/embed` | A test server that follows the documentation |
| OpenAI-compatible service | The same, local or in a cloud | `/chat/completions`, `/embeddings`, `/models` | A test server that follows the documentation |
| [ConfidentialPath](#confidentialpath) | Rules on where data may go | OpenAI-compatible with `data_classification` | A test server that follows the documentation |
| [Distributed AI Framework](#distributed-ai-framework) | AI work on several machines | Its REST API, `/api/v1/jobs` | Its demo of version 0.1.0, with the mock model of the demo |
| [Security Audit Toolkit](#security-audit-toolkit) | Reports of security assessments | Its JSON report, `security-audit-report` 1 | Reports exported from version 0.1.0 with its demonstration data |
| [Security Audit Toolkit](#sending-findings) | Sending findings for review | `security-audit-findings` 1 to `POST /api/v1/ingest` | Its released image 0.1.0: imports, a lost answer, an approval and a wrong token |
| [webhook-delivery-kit](https://github.com/JSP-IT/webhook-delivery-kit) | Signed webhooks, both ways | `TimestampedHmacSha256V1` | Its documented signature |
| [rag-quality-studio](https://github.com/JSP-IT/rag-quality-studio) | Asking a RAG system and measuring a collection of this application | `rag-evaluation/1` | Its documented contract |
| [RAG Quality Studio](#measuring-search-quality) | Measuring a RAG system by a schedule and noticing what got worse | Its REST API, `/api/v1/runs` and `/api/v1/comparisons` | Version 0.2.0 before its release, with its demonstration data |
| [Quotation Calculator](business-suite-files.md) and [Meeting Minutes](business-suite-files.md) | Opening drafts that a person has checked | The files `business-suite/quotation-draft` 1 and `business-suite/meeting-minutes-draft` 1 | Files of both templates, in English and in Finnish, were opened in Quotation Calculator 0.15.0 and Meeting Minutes 0.13.0 |
| [mcp-capability-registry](https://github.com/JSP-IT/mcp-capability-registry) | Following changes of MCP servers | Its inventory file | Its documented format |

## AI providers

The steps and agents know only one interface: a discussion, a schema for the answer, tools and embeddings. The address of a
provider in your own network has to be in `OUTBOUND_PRIVATE_HOSTS`. Everything else needs HTTPS.

The **mock provider** is not a language model. It picks sentences, matches words and fills fields by simple rules, so that
workflows can be built and tested without a model, costs or a network. A run shows its model as `mock-1`.

Costs are an estimate from the prices that you enter for a connection. Without prices there is no estimate.

### ConfidentialPath

ConfidentialPath is a gateway that decides by policy which models may see which data. Choose *ConfidentialPath* as the kind
of the connection, give its address with `/v1` and a key, and choose the **sensitivity of the data**. It is sent with every
request as `data_classification`: `public`, `internal`, `confidential` or `restricted`.

### Distributed AI Framework

The two have different jobs. This application owns the **business process**: what is done, in which order, who approves, and
what happens after an error. The framework owns the **placement of the work**: on which machine and model it runs. Neither
needs the other.

Make a connection of the kind *Distributed AI Framework* with the address of its controller, without `/api/v1`, and an API
token with the role operator. One AI step becomes one job, with one item or with a whole [list](#a-list-is-one-job):

| Here | There |
| --- | --- |
| Text from a model | Workload `inference.batch` |
| An answer in a given form: classify, extract, review | Workload `structured.generate` |
| Embeddings | Workload `embedding.generate` |
| The idempotency key of the step | Header `Idempotency-Key`: a step that is repeated after a restart finds its job |
| Sensitivity of the data | `classification` |
| Time limit, cancelling | `timeoutSeconds`, `POST /jobs/{id}/cancel` |
| The items of a list | The items of the job. `itemIndex` puts the results in order |

The inputs are removed from the framework when the job ends (`discardInputs`). The framework has no workload in which a
model can use tools, so an agent that has tools needs another connection.

A model that no computer of the framework has does not fail at once: the job waits for one until the time limit of the step.

#### A list is one job

When an AI step repeats for a list, the whole list is sent as one job, and the framework divides its items between its
computers. This is so for *Generate text*, *Summarise*, *Classify*, *Translate*, *Extract information* and *Make embeddings*.
Agents, the other AI steps and all other providers do one item at a time.

- The results are in the order of the list.
- A list can have 1,000 items here, and a job 10,000 there. The items of a job have the same instructions and settings. If
  the instructions have a value of the item, such as `{{ item.name }}`, each different text is a job of its own, and the jobs
  are done one after another. Put what changes in the text and not in the instructions. A list of more than 20 million
  characters is divided into several jobs too.
- The time limit of the step is for one item: the job is cancelled when no item has become ready within that time.
- After a restart the step finds its job by the same `Idempotency-Key` and continues to wait for it.
- Cancelling the run cancels the job. Answers that are ready by then are not kept.
- The use of tokens and the estimated cost are counted from the whole job, also from items that failed.

**When some items fail**, the step fails with the code `items_failed`, and the error tells the number and the reason of each
one. The answers of the others are kept:

- A new attempt, automatic or by *Try again from the failure*, does only the items that failed. A retry by a person does the
  whole list again if another step had failed too.
- An answer that does not follow the schema and a time limit are tried again automatically. An item that the framework
  itself gave up does not alone cause a new attempt, because the framework has already tried it several times.
- With `onError` as `branch` or `continue` the next steps get `items`, which has null in the place of each failed item, and
  [`failed`](workflow-format.md#settings-of-every-step).
- When every item fails for the same reason, such as a wrong token, that reason is the error of the step.

> The adapter has been run against the real controller and the three workers of the framework's demo: text, an answer in a
> given form, embeddings, a repeated request, a time limit, a list, a restart in the middle of a list, and cancelling. A list
> of 24 texts was divided between the three workers and took 11 seconds, and 41 seconds one at a time. The demo has a mock
> model, so real models have not been tried through it. The automatic tests use a mock of the API.

## Knowledge from a RAG system

The step *Search knowledge* uses a collection of this application or asks another system in `rag-evaluation/1`:

```http
POST /your-endpoint
{ "contract": "rag-evaluation/1", "question": "How long is the return period?", "topK": 4, "language": "en" }
```

```json
{ "retrieved": [{ "id": "returns.md#1", "rank": 1, "score": 0.91 }], "answer": "Thirty days.", "citations": [{ "id": "returns.md#1" }] }
```

The other way round, `POST /api/v1/collections/{id}/evaluate` answers in the same contract, so rag-quality-studio can measure
a collection of this application.

### Measuring search quality

The step *Measure search quality* starts a run in RAG Quality Studio, waits for it and compares it with an earlier run. The
studio asks the questions and calculates the figures. This application decides when to measure and what to do with the result.

1. In RAG Quality Studio make a token for a program with the level **operator**, on the page *People*. It has a last day.
2. Here an administrator makes a connection of the kind *RAG Quality Studio* with its address, without `/api/v1`, and the
   token. *Try* tells whether the token is valid, whether it may start runs, and when it expires.
3. Give the step the ids of the dataset and of the endpoint. They are at the end of the addresses of their pages.
4. Choose what to compare with: the previous finished run of the same dataset and endpoint, the run that a person has approved
   there as the baseline, a given run of the same dataset, or nothing. With the previous run a slow decline can stay unseen, as
   every run is only a little worse than the one before it. With the approved baseline it cannot.

| Result | |
| --- | --- |
| `runId`, `url` | The run and its page. The page begins with the address of the connection |
| `questions`, `errors` | How many questions there were, and how many got no answer because of an error |
| `metrics` | The figures as the studio gives them, for example `metrics.retrieval.mrr` |
| `verdict` | `passed`, `failed` or `not_judged`: what the studio decided by the acceptance criteria that people have set there |
| `verdictReason` | Why there is no verdict, for example `no_criteria` or `no_baseline` |
| `notMet` | The criteria that were not met: `criterion`, `metric`, `limit`, `value` and `explanation` |
| `compared` | false when there was nothing to compare with, as on the first time |
| `regressed`, `improved`, `mixed`, `unchanged` | Numbers of questions. null when nothing was compared |
| `notCompared` | Questions that only one of the runs has |
| `regressions` | The questions that got worse: `ref`, `critical`, `reasons` and `explanation` |
| `baseline`, `comparisonUrl` | The run compared with, and the page of the comparison |

`reasons` has the codes of the studio, such as `rr_down` or `recall_down@5`, and `explanation` the same in words, in English or
Finnish. The texts of the questions and answers stay in the studio.

**Look at `errors` too.** A run is finished also when some questions failed, and then its figures tell less. On the first
time nothing else shows it.

The list can go to Security Audit Toolkit with *Send findings*. The step does not guess how severe a finding is: you choose it in
the expression.

```text
map(steps.measure.regressions, { severity: "medium", code: it.ref, title: "Search got worse in question " + it.ref, detail: it.explanation })
```

The verdict is always about the approved baseline of the studio, also when the step compares with something else. It tells
whether the figures met the criteria. It does not prove that the answers are right. Only people can approve a baseline: a
program with a token cannot, and neither can this application.

The template *Weekly check of search quality* does all this: it measures every Monday and compares with the approved baseline.
When a criterion is not met, or when there are no criteria and some question got worse, a person decides on each of them, and
the approved ones go to Security Audit Toolkit. A critical question gives a finding of the severity high and the others medium;
change that in the step that asks. Choose the two connections and give the two ids before you publish it. Workflows that you
made from the earlier template go on as they are.

- The run to compare with is chosen before the new one is started, and the choice is kept if the step has to be tried again.
- The key of the step is sent as `Idempotency-Key`. After a restart of this server the step finds the run that it started. The
  studio knows a key only together with the token: if you change the token while a step is unfinished, a second run can start.
- If the studio itself is restarted during a run, the run ends as failed there. The step then starts a new one, as many times
  as its settings allow.
- When the time limit of the step ends or the workflow is cancelled, the run is cancelled in the studio. The limit is 30
  minutes unless you change it, and at most an hour.
- With *A person must allow every change* the step asks before it starts a run.
- Criteria and approved baselines need RAG Quality Studio 0.3.0 or newer. With an older one the other choices work, and
  `verdict` is `not_judged`.
- A dry run starts nothing. Evaluation of answers with a language model is not available through this step.

> Tried with the real studio and its demonstration data: the comparison, tokens of two levels, a wrong and a revoked token,
> restarts of both applications in the middle of a run, cancelling and the time limit. The automatic tests use a mock of the API.

## Webhooks

**Sending.** The step *Send a signed webhook* signs like webhook-delivery-kit: HMAC-SHA256 over `v1`, the timestamp, the
idempotency key, the event and the body, separated by line breaks. The headers are `Webhook-Signature: v1=…`,
`Webhook-Timestamp`, `Webhook-Event` and `Idempotency-Key`. The key is at least 16 bytes in base64.

**Receiving.** A webhook trigger has an address, `/hooks/<id>`, and a secret that is shown once. The request is either signed
in the same way, at most five minutes old, or it has `Authorization: Bearer <secret>`. The same `Idempotency-Key` starts
nothing twice.

```bash
curl -X POST https://workflows.example.com/hooks/$ID \
  -H "Authorization: Bearer $SECRET" -H 'Content-Type: application/json' -H 'Idempotency-Key: order-1042' \
  -d '{"order": 1042}'
```

**Events.** Another system can tell about an event with an API key: `POST /api/v1/events` with a `type`, a `source`, a `key` and
`data`. An administrator first approves the type in the settings. Every workflow with a trigger for it starts.

## MCP

Servers are reached by address (Streamable HTTP). Programs on the same computer (stdio) are not started. An exported
inventory can be given to mcp-capability-registry to compare what a server offered at different times, and an inventory made
there can be imported here. An imported inventory is only for looking until the server has an address.

## Security Audit Toolkit

The step *Read a security report* reads its JSON report and picks out the risks that are neither closed nor accepted. Its file
of findings (`security-audit-findings`) and other JSON work too, when they have a list called `risks`, `findings` or `issues`
whose items have a title and a severity. The severities are those of the report: nothing is judged again.

Both the technical report and the executive summary work, in either language. The step reads a file or a value that you give:
it does not fetch the report by itself.

### Sending findings

The step *Send findings to Security Audit Toolkit* sends a list of findings as one report. There the report becomes evidence,
and a person decides which findings become risks.

1. In Security Audit Toolkit make a token in *Settings → Import tokens*. It belongs to one organisation and allows nothing
   else than imports.
2. Here an administrator makes a connection of the kind *Security Audit Toolkit* with its address, without `/api/v1`, and the
   token. With *A person must allow every change* the step waits for an approval that shows all the findings.
3. Give the step a title and an expression that gives the list. This takes the open risks of another report:

```text
map(filter(steps.read.open, it.severity != "info"), { severity: it.severity, code: it.id, title: it.title, detail: it.recommendation })
```

| Field of a finding | |
| --- | --- |
| `title` | Required |
| `severity` | Required: `low`, `medium`, `high` or `critical` |
| `code`, `detail` | Optional texts |
| `category` | Optional: `iam`, `mfa`, `backup-recovery`, `update-management`, `endpoint-security`, `data-retention`, `encryption`, `admin-privileges`, `logging-monitoring`, `incident-response`, `supply-chain`, `business-continuity` or `awareness`. Without it the receiver uses `endpoint-security` |

- One wrong finding stops the step before anything is sent. The error tells which one and why. Other fields are left out.
- At most 5,000 findings and 10 MB. The receiver shortens long texts: a title has 300 characters and a detail 2,000.
- An empty list is sent too, because a review without findings is also a result. Put a condition before the step if you do
  not want that.
- The date of the report is the day when the run started, in UTC.
- The receiver refuses a file that it already has. So when an answer is lost, the step sends the same file again, and it is
  imported once. The result `alreadyThere` is then true, and `importId` is null. If the content has changed between the
  attempts, for example because the title has `now()`, nothing more is sent and a person has to check.
- A dry run sends nothing. It checks the list and shows what would have been sent.

### When a risk becomes critical

The template *Actions for a critical risk* starts from the event `risk.critical` of Security Audit Toolkit:

1. Make the workflow from the template, and choose the connection and a knowledge collection that has your guidelines.
2. Publish it and add a webhook trigger to it with the input `{ "event": "{{ body }}" }`. Give its address and secret to
   Security Audit Toolkit in *Settings → Webhook*, and turn on the event about critical risks.

It looks for the guideline, asks the AI for actions, and lets a person correct and decide on each one. The approved ones go back as
**one finding**, which waits there for a person.

- **The risk does not change.** Nothing here closes it, classifies it again or carries out an action.
- **It cannot start itself.** An import starts nothing, and the finding is a recommendation with the severity medium. The
  workflow, not the model, gives that severity. Only an open risk whose severity is critical starts the work.
- The same message never starts two runs: the trigger recognises it by the `Idempotency-Key` of the sender.

## Together with other applications

A common start page can carry the language and the appearance that a person chooses to all applications beside it, when they
are names below the same domain, such as `workflows.example.com` and `audit.example.com`. No setting is needed here, and
without a start page nothing changes.

The start page makes the cookie `workbench_preferences` for the common domain, for example with the value
`language=fi&theme=dark&domain=example.com`. It has nothing secret.

| Part | Values |
| --- | --- |
| `language` | `en` or `fi` |
| `theme` | `system`, `light` or `dark` |
| `domain` | The domain that the cookie was made for |

- When the page loads and when the person comes back to it, the values of the cookie are used instead of the application's
  own choice. An unknown value is ignored. Text that is being written stays.
- A choice that is made here is written into the cookie for the others, if the address of this page is in the `domain`.
- This application never makes the cookie. It also saves the language for the person who is signed in, as always.
