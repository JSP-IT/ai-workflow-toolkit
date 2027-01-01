# Installation

## With Docker Compose

You need Docker with Compose, about 1 GB of memory and some disk space for documents and history.

```bash
git clone https://github.com/JSP-IT/ai-workflow-toolkit.git
cd ai-workflow-toolkit
cp .env.example .env
```

Fill in two values in `.env`:

| Setting | How |
| --- | --- |
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` |
| `SECRET_KEY` | `openssl rand -base64 32`. Keep a copy apart from the backups |

```bash
docker compose up -d --build
docker compose logs app        # shows the setup code of the first administrator
```

Open <http://localhost:8530>, give the setup code and make the first administrator and organisation. The mock AI provider
is in use at first, so the templates run at once without any account.

To choose the setup code yourself, for example in an automatic installation, set `SETUP_CODE` in `.env` before the first
start (`openssl rand -hex 16`, at least 16 characters). It is then not written to the log. It works only until the first
administrator has been made.

**Only trying it out?** Set `SAMPLE_DATA=en` (or `fi`) before the first start. You get an invented company with
workflows, runs and approvals. Sign in as `aino@example.com` with `sample-password`. The other people are `eero@`
(editor), `oona@` (operator), `veikko@` (viewer) and `anna@` (auditor). The password is public, so never use this for real work.

## Without containers

You need Node.js 24.12 or later (26 is what the tests use) and PostgreSQL 18 or later.

```bash
npm ci
npm run build
export DATABASE_URL=postgres://user:password@localhost:5432/awt
export SECRET_KEY=$(openssl rand -base64 32)     # the same one at every start
export CLIENT_DIR=$PWD/client/dist
npm start
```

The tables are made at the first start.

## Behind HTTPS

The application listens on this computer only. For others, put a reverse proxy with a certificate in front and set
`COOKIE_SECURE=true` and `TRUST_PROXY=true`. With Caddy this is enough:

```text
workflows.example.com {
    reverse_proxy 127.0.0.1:8530
}
```

`TRUST_PROXY=true` believes the address in `X-Forwarded-For` of the nearest proxy. Do not set it without a proxy.

## Single sign-on

People can sign in with the accounts of Keycloak or another OpenID Connect service. See [Single sign-on](single-sign-on.md) for
the settings on both sides.

## A model of your own

### Ollama in a container

`compose.ollama.yaml` adds Ollama beside the application. It is optional, and its image is a download of about 3.5 GB.

```bash
docker compose -f compose.yaml -f compose.ollama.yaml up -d
docker compose -f compose.yaml -f compose.ollama.yaml exec ollama ollama pull llama3.2
```

To leave the two `-f` out of every command, put `COMPOSE_FILE=compose.yaml:compose.ollama.yaml` in `.env` (on Windows
with `;` between the files). Without either, `docker compose up -d` starts the application without the permission to use Ollama.

1. In the application, choose **Connections**, **New connection**, *Ollama*, and give `http://ollama:11434` and the default
   model `llama3.2`. The sample data has this connection already: edit it and set it **In use**.
2. Choose **Try**: it lists the models that have been pulled. Then choose **Make the default**.

The address is `http`, because Ollama has no HTTPS of its own. The file adds `ollama` to `OUTBOUND_PRIVATE_HOSTS`, keeps the
hosts that `.env` has there, and publishes no port, so only the application reaches Ollama.

| Model | Download | Good for |
| --- | --- | --- |
| `llama3.2:1b` | 1.3 GB | Trying out: short summaries and simple classification |
| `llama3.2` | 2.0 GB | Summaries, classification, simple fields and drafts of short texts |
| `nomic-embed-text` | 0.3 GB | Embeddings for knowledge search, not for writing |

- A small model makes mistakes with numbers, long documents, tools of agents, and languages that it was
  not made for, such as Finnish. Keep a check and a human approval after it, as the templates do.
- A model needs more memory than its download. Ollama gets at most 4 GB: set `OLLAMA_MEMORY=8g` in `.env` for a larger one.
- Without a graphics card an answer can take minutes. If a step ends at its time limit, make the limit longer in the settings
  of the step. The file does not give a graphics card to the container.
- What does not fit in the context of the model is left out without an error, so give it a few pages at a time.

### Ollama on the same computer, without a container

1. Set `OUTBOUND_PRIVATE_HOSTS=host.docker.internal` in `.env` and start again with `docker compose up -d`. On Linux
   Ollama has to listen on more than the loopback address: `OLLAMA_HOST=0.0.0.0`. Keep its port closed in the firewall.
2. In the application, choose **Connections**, **New connection**, *Ollama*, and give `http://host.docker.internal:11434`.
3. Choose **Try**, and then **Make the default**. Steps that use the default connection use it from then on.

Any service with the OpenAI chat API works in the same way with *OpenAI-compatible*: a local vLLM or llama.cpp server, or a
cloud provider if you choose so. See [integrations.md](integrations.md).

## All settings

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | – | Set by Compose |
| `SECRET_KEY` | – | 32 bytes in base64. Encrypts the credentials |
| `SETUP_CODE` | – | The code of the first administrator, 16–100 characters. Without it the server writes a code to its log |
| `DATABASE_URL_FILE`, `SECRET_KEY_FILE`, `SETUP_CODE_FILE` | – | The path of a file that has the value, instead of the variable without `_FILE` |
| `HOST`, `PORT` | `127.0.0.1`, `8530` | With Compose, `PORT` is the port on this computer |
| `MODE` | `all` | `api` without background work, `worker` with nothing else but `/api/health` |
| `WORKER_CONCURRENCY` | `4` | Steps at the same time in one process |
| `COOKIE_SECURE` | `false` | `true` over HTTPS |
| `TRUST_PROXY` | `false` | `true` behind exactly one reverse proxy |
| `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS` | `480`, `168` | When a session ends |
| `MAX_UPLOAD_MB` | `20` | Largest file |
| `RETENTION_DAYS` | `90` | Unless the organisation has its own setting |
| `SAMPLE_DATA` | – | `en` or `fi`, only for an empty database |
| `PUBLIC_URL`, `OIDC_…`, `AUTH_LOCAL_LOGIN` | – | [Single sign-on](single-sign-on.md) |
| `SUMMARY_ORIGIN` | – | The address of a common start page that may read [the summary](api.md#a-summary-for-a-common-start-page), such as `https://start.example.com` |
| `OUTBOUND_DISABLED` | `false` | `true`: no outbound connections at all, except to the sign-in service of single sign-on |
| `OUTBOUND_ALLOWED_HOSTS` | – | When set, only these hosts. `*.example.com` means the subdomains |
| `OUTBOUND_PRIVATE_HOSTS` | – | Hosts that may have a private address and use plain HTTP. Separate with commas |
| `OLLAMA_MEMORY` | `4g` | The most memory for Ollama, only with `compose.ollama.yaml` |
| `CLIENT_DIR` | – | The folder of the built client |
