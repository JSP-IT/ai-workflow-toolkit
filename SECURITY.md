# Security policy

Please do not open a public issue for a security problem. Report it through GitHub's
[private vulnerability reporting](https://github.com/JSP-IT/ai-workflow-toolkit/security/advisories/new) with the
version, a description and, if possible, steps to reproduce. Do not include real documents, credentials or personal data.

Security fixes go to the latest release.

## How the application protects workflows and data

- **Authentication:** passwords are hashed with scrypt and have at least 10 characters. Ten failed sign-ins for an
  account or from an address stop new attempts for 15 minutes. The first administrator needs a code from the server's
  log or from the setting `SETUP_CODE`. Sessions, API keys and trigger tokens are random.
- **Single sign-on:** authorization code with PKCE, `state` and `nonce`. The signature, issuer, audience and time of the ID
  token are checked by maintained libraries (openid-client and jose). An account is linked only by an address that the
  service has verified, and then its earlier password and sessions end. A sign-out from the service is accepted only with
  its signed logout token. ID tokens are stored encrypted and never logged.
- **Sessions:** an `HttpOnly`, `SameSite` cookie, `Secure` with `COOKIE_SECURE=true`. The database holds only the hash
  of the session. The account and the role are read again on every request, and a changed password ends the person's
  other sessions. A request that changes something also needs a header that other sites cannot send.
- **Authorization:** five roles, checked on the server for every route. Every row belongs to one organisation, and an
  object of another organisation gives the same answer as one that does not exist.
- **What AI may do:** the engine enforces the permissions, tool allow-lists, budgets and approvals. Nothing that a model
  answers can widen them. Text from documents and models is data, never code: expressions run in a small evaluator of
  their own, without `eval`.
- **MCP tools:** off until an administrator turns each one on. A tool whose description or schema has changed since then
  is off again until someone looks at it.
- **Credentials:** encrypted with AES-256-GCM under `SECRET_KEY`, bound to their own row, referred to by id, and never
  returned by the API or written to an export. A connection whose address changes needs its credential again.
- **Outbound connections:** one gate for everything. It refuses private, loopback, link-local and cloud metadata
  addresses after the name has been resolved, requires HTTPS, follows no redirects and limits time and size.
  `OUTBOUND_ALLOWED_HOSTS` limits the hosts, `OUTBOUND_PRIVATE_HOSTS` allows named hosts of your own network, and
  `OUTBOUND_DISABLED=true` closes it entirely. A dry run cannot connect anywhere.
- **Webhooks:** incoming requests need an HMAC-SHA256 signature with a time limit, or a secret token.
- **Integrity:** the database refuses changes to a published workflow version. An action outside is written down before
  it is sent, and one with an unknown outcome is not sent again by itself.
- **Browser:** a Content Security Policy without inline scripts or styles, no framing, no caching of API answers, and
  files are served as downloads in a sandbox.
- **Audit log:** sign-ins, changes, decisions and every look at hidden values.
- **Repository:** gitleaks scans the full history on every change and weekly, `npm audit` runs over all dependencies on
  every change, and Dependabot follows npm, the container images and the workflow actions.

## Known limits

- Hiding sensitive values in the views of a run is based on field names and recognisable forms. It lowers the risk but
  does not find everything.
- Instructions hidden in a document can still mislead a model. Keep an approval before every step that matters.
- Passwords of this application have no second factor. Use [single sign-on](docs/single-sign-on.md) with a service that asks for
  one, and `AUTH_LOCAL_LOGIN=false`.
- The counter of failed sign-ins is in memory and starts again with the server.

## Operating it

- Serve it over HTTPS with `COOKIE_SECURE=true`, and set `TRUST_PROXY=true` only behind your own reverse proxy.
- Keep `SECRET_KEY` apart from the backups of the database: without it the credentials cannot be read, with both they can.
- Keep the database and its backups private: inputs, documents and results of runs are not encrypted there.
- Never use the sample data for real work: its password is public.
