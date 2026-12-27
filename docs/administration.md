# Administration

## People and roles

People are added in **Settings**. A person has one role in each organisation:

| | Viewer | Auditor | Operator | Editor | Administrator |
| --- | :-: | :-: | :-: | :-: | :-: |
| See workflows, runs and numbers, with sensitive values hidden | ✓ | ✓ | ✓ | ✓ | ✓ |
| See the audit log, the people and their roles, the names of API keys, and the settings of connections without secrets | | ✓ | | | ✓ |
| Start, pause and cancel runs, upload and open documents, decide on approvals | | | ✓ | ✓ | ✓ |
| Build and publish workflows, triggers, agents and knowledge; see hidden values | | | | ✓ | ✓ |
| Change connections, MCP tools, people, API keys and settings | | | | | ✓ |

The **auditor** is for someone who checks how the application is used, such as an internal or external auditor. The role
changes nothing: everyone can change only their own name, password and language. It does not see the hidden values of a run,
cannot open documents and cannot be chosen to decide on an approval. An auditor sees to which host each connection goes, but the
rest of the address and the values of extra headers are shown as `•••`, because they may be secret.

An approval can ask for a higher role than operator. The person who made the installation is also a **platform
administrator** and can make new organisations. That gives no way into an organisation of others.

With [single sign-on](single-sign-on.md) the sign-in service decides the roles. A role that is changed here lasts until the
person signs in the next time.

**API keys** belong to an organisation and have a role below administrator and an end date. A key is shown once. A key
cannot decide on an approval: that takes a person.

## Connections and credentials

Nothing goes outside without a connection that an administrator has made. A workflow refers to it by its id, so an
exported workflow has no addresses or credentials. A credential is encrypted, and it can be replaced but not read. With
**A person must allow every change**, each action through a connection waits for an approval.

An HTTP connection has a base address and the allowed methods. A step chooses only the path below it.

## MCP tools

1. **Register** a server by its address (Streamable HTTP), or import an inventory file to look at the tools first.
2. **Review** each tool: its description, its parameters and whether it changes something. New tools are off.
3. **Turn on** those that you need, choose whether workflows, agents or both may use them, and whether a person has to
   allow each call.

**Ask what it offers** reads the list of tools again. A tool whose description or parameters have changed is turned off until you have
looked at it. **Call history** shows every call with its arguments and result, also those that were refused.

## Running it

| Task | How |
| --- | --- |
| State | `GET /api/health` answers 200 when the application and its database work |
| Log | `docker compose logs app`. It has no inputs, results or credentials |
| Stop | `docker compose stop`. Steps get a moment to finish, and the rest continue at the next start |
| More throughput | Raise `WORKER_CONCURRENCY`, or run more containers of the same image with `MODE=worker` and the same `DATABASE_URL` and `SECRET_KEY` |
| History | Finished runs with their documents are removed after the retention time, once an hour. Runs that wait are not touched |

### Backup and restore

The database has everything except `SECRET_KEY`. Keep the key somewhere else than the backups.

```bash
docker compose exec -T db pg_dump -U awt -Fc awt > awt-$(date +%F).dump
```

```bash
docker compose stop app
docker compose exec -T db pg_restore -U awt -d awt --clean --if-exists --no-owner --exit-on-error < awt-2026-12-27.dump
docker compose start app
```

Runs continue from the moment of the backup. An action that was sent after it could then be sent again, so look at the
runs that were in progress. Try a restore before you need one.

### Update

Make a backup, then:

```bash
git pull
docker compose up -d --build
```

Changes to the tables are made at the start. Running workflows stay in the version in which they began. There is no way
back to an older release except the backup.

### A changed SECRET_KEY

Stored credentials cannot be read with another key, and the steps that use them tell so. Give each credential again:
connections, MCP servers and the secrets of webhooks. Everything else stays as it was.

## When something goes wrong

| What you see | What to do |
| --- | --- |
| The outcome is not known | The connection broke after the request was sent. Check in the receiving system whether it arrived, and then try the run again if needed |
| The address must begin with https://, or is in a private network | If the host is your own, add the name that the message gives to `OUTBOUND_PRIVATE_HOSTS` in `.env`, and run `docker compose up -d` |
| A trigger shows an error | The workflow has no published version, or its inputs do not match what arrives |
| A run waits | Open it: the page tells whether it waits for a person, a time or another workflow |
| Forgotten password | `docker compose exec app node server/src/reset-password.ts name@example.com` prints a new one and ends the person's sessions |
