# Integrations

Everything here is optional. The application works on its own with the mock provider.

| System | Used for | Contract | Tested against |
| --- | --- | --- | --- |
| Ollama | Language models and embeddings of your own | Ollama's `/api/chat`, `/api/embed` | A test server that follows the documentation |
| OpenAI-compatible service | The same, local or in a cloud | `/chat/completions`, `/embeddings`, `/models` | A test server that follows the documentation |
| [ConfidentialPath](#confidentialpath) | Rules on where data may go | OpenAI-compatible with `data_classification` | A test server that follows the documentation |
| [Distributed AI Framework](#distributed-ai-framework) | AI work on several machines | Its REST API, `/api/v1/jobs` | Its demo of version 0.1.0, with the mock model of the demo |
| [Security Audit Toolkit](#security-audit-toolkit) | Reports of security assessments | Its JSON report, `security-audit-report` 1 | Reports exported from version 0.1.0 with its demonstration data |
| [webhook-delivery-kit](https://github.com/JSP-IT/webhook-delivery-kit) | Signed webhooks, both ways | `TimestampedHmacSha256V1` | Its documented signature |
| [rag-quality-studio](https://github.com/JSP-IT/rag-quality-studio) | Measuring and using a RAG system | `rag-evaluation/1` | Its documented contract |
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
token with the role operator. One AI step becomes one job with one item:

| Here | There |
| --- | --- |
| Text from a model | Workload `inference.batch` |
| An answer in a given form: classify, extract, review | Workload `structured.generate` |
| Embeddings | Workload `embedding.generate` |
| The idempotency key of the step | Header `Idempotency-Key`: a step that is repeated after a restart finds its job |
| Sensitivity of the data | `classification` |
| Time limit, cancelling | `timeoutSeconds`, `POST /jobs/{id}/cancel` |

The inputs are removed from the framework when the job ends (`discardInputs`). The framework has no workload in which a
model can use tools, so an agent that has tools needs another connection.

A model that no computer of the framework has does not fail at once: the job waits for one until the time limit of the step.

> The adapter has been run against the real controller and the three workers of the framework's demo: text, an answer in a
> given form, embeddings, a repeated request, a time limit and cancelling. The demo has a mock model, so real models have not
> been tried through it. The automatic tests use a mock of the API.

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
