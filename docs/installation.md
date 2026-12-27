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

**Only trying it out?** Set `SAMPLE_DATA=en` (or `fi`) before the first start. You get an invented company with
workflows, runs and approvals. Sign in as `aino@example.com` with `sample-password`. The other people are `eero@`
(editor), `oona@` (operator) and `veikko@` (viewer). The password is public, so never use this for real work.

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

## A model of your own

Ollama on the same computer:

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
| `HOST`, `PORT` | `127.0.0.1`, `8530` | With Compose, `PORT` is the port on this computer |
| `MODE` | `all` | `api` without background work, `worker` with nothing else but `/api/health` |
| `WORKER_CONCURRENCY` | `4` | Steps at the same time in one process |
| `COOKIE_SECURE` | `false` | `true` over HTTPS |
| `TRUST_PROXY` | `false` | `true` behind exactly one reverse proxy |
| `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS` | `480`, `168` | When a session ends |
| `MAX_UPLOAD_MB` | `20` | Largest file |
| `RETENTION_DAYS` | `90` | Unless the organisation has its own setting |
| `SAMPLE_DATA` | – | `en` or `fi`, only for an empty database |
| `OUTBOUND_DISABLED` | `false` | `true`: no outbound connections at all |
| `OUTBOUND_ALLOWED_HOSTS` | – | When set, only these hosts. `*.example.com` means the subdomains |
| `OUTBOUND_PRIVATE_HOSTS` | – | Hosts that may have a private address and use plain HTTP |
| `CLIENT_DIR` | – | The folder of the built client |
