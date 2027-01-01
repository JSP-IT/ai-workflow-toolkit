# API

The user interface uses the same API as other programs. The full description is in [api/openapi.json](../api/openapi.json),
and a running installation gives its own at `/api/v1/openapi.json`.

An administrator makes a key in **Settings**. It belongs to one organisation, has a role and ends on a date.

```bash
export AWT=http://localhost:8530/api/v1
export KEY=awt_…

curl -H "Authorization: Bearer $KEY" $AWT/workflows
```

## Start a workflow and read the result

```bash
curl -X POST $AWT/workflows/$WORKFLOW/runs \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -H 'Idempotency-Key: order-1042' \
  -d '{"input": {"request": "Two desks by Friday", "hourlyRate": 75}}'
# {"id":"0198…","created":true}

curl -H "Authorization: Bearer $KEY" $AWT/runs/0198…
```

- The answer comes at once and the work goes on in the background. `status` is `running`, `waiting`, `paused`, `succeeded`,
  `failed` or `cancelled`, and `output` has the result.
- The same `Idempotency-Key` gives the same run, so a request can be repeated safely.
- `"dryRun": true` contacts nothing outside and answers approvals by itself.
- Sensitive values are hidden from the answer. `?reveal=true` shows them to a key with the role editor, and is written to the
  audit log.

A document is uploaded first, and its id is then the value of the input:

```bash
curl -X POST $AWT/documents -H "Authorization: Bearer $KEY" -F file=@examples/en/invoice/invoice-2041.txt
curl -X POST $AWT/workflows/$WORKFLOW/runs -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"input": {"invoice": "0198…"}}'
```

`POST /documents?trigger=true` also starts the workflows that wait for uploaded documents.

## Errors

```json
{ "error": "input", "message": "The inputs are not valid", "details": [{ "field": "request", "problem": "required" }] }
```

`error` is a stable code for programs, and `message` is for people. 400 means that the request is not valid, 401 that the key is
not, 403 that the role does not allow it, 404 that the thing does not exist in this organisation, 409 that the state does
not allow it now, and 429 that there were too many requests.

## Sessions

A browser signs in with a cookie. Every request of a session that changes something needs the header
`X-Requested-With: ai-workflow-toolkit`. Some things take a person and refuse keys: deciding on approvals, people and keys.

## A summary for a common start page

`GET /summary` gives a few numbers for a page that shows the state of several applications, such as the start page of
[AI Security Workbench](https://github.com/JSP-IT/ai-security-workbench):

```json
{ "version": 1,
  "items": [{ "key": "approvals.pending", "value": 2, "unit": "count", "attention": true, "path": "/approvals" }],
  "keys": [{ "key": "apiKey", "name": "Reporting", "expiresOn": "2027-12-27", "path": "/settings?tab=keys" }] }
```

| `key` | |
| --- | --- |
| `approvals.pending` | Approvals that this person may decide. Only for those who decide |
| `runs.active` | Runs that go on or wait |
| `runs.failed` | Runs that failed within 7 days and have not been tried again. Dry runs are not counted |

`path` is the page of this application that shows the same things, and `attention` tells that somebody should look at it. `keys` has
the API keys that have an end, only for administrators: the name that they gave and the day. A key that ended less than a month ago is
still there, because something may still use it.

- It takes the session of a person, and API keys are refused. There are no titles, names of people or secrets in the answer.
- It does not keep the session alive, so a page that asks again every minute does not prevent the session from ending.
- A page of another address cannot read it. `SUMMARY_ORIGIN` names one address, such as `https://start.example.com`, that can. It
  can read this answer alone, with `GET`, and nothing else of the application. The browser sends the cookie along only when
  the page is on the same site, such as another subdomain of `example.com`.
