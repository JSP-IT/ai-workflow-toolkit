-- Every table that belongs to an organisation has org_id, and every query of the application gives it. Where one row
-- points at another of the same organisation, the foreign key includes org_id, so that the database refuses a link
-- across organisations even if a query were wrong.
--
-- Values whose fields people have put in an order, such as the fields of an approval, are json: jsonb would sort them.

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL,
  -- retentionDays, defaultConnectionId, eventTypes, timeZone, locale
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email text NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'fi')),
  -- May create organisations. Gives no access to what is inside them.
  platform_admin boolean NOT NULL DEFAULT false,
  disabled boolean NOT NULL DEFAULT false,
  onboarding jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX users_email ON users (lower(email));

CREATE TABLE memberships (
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('viewer', 'operator', 'editor', 'admin')),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  org_id uuid REFERENCES organizations ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('viewer', 'operator', 'editor')),
  created_by uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX api_keys_org ON api_keys (org_id);

CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  kind text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}',
  -- AES-256-GCM with the key of the server. Never returned by the API.
  secret text,
  enabled boolean NOT NULL DEFAULT true,
  require_approval boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);

CREATE TABLE mcp_servers (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  -- Empty for a server that is known only from an imported inventory.
  url text NOT NULL DEFAULT '',
  secret text,
  enabled boolean NOT NULL DEFAULT false,
  -- The capabilities in the input format of mcp-capability-registry.
  inventory jsonb NOT NULL DEFAULT '{}',
  refreshed_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);

CREATE TABLE mcp_tools (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL,
  server_id uuid NOT NULL,
  name text NOT NULL,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  input_schema json NOT NULL DEFAULT '{}',
  -- A tool is off until an administrator has looked at it, and again after its definition changes.
  enabled boolean NOT NULL DEFAULT false,
  require_approval boolean NOT NULL DEFAULT true,
  -- workflow, agent or both
  allowed_in text[] NOT NULL DEFAULT '{workflow,agent}',
  changed boolean NOT NULL DEFAULT false,
  missing boolean NOT NULL DEFAULT false,
  UNIQUE (server_id, name),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, server_id) REFERENCES mcp_servers (org_id, id) ON DELETE CASCADE
);

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  definition json NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);

CREATE TABLE workflows (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  draft json NOT NULL,
  -- Grows with every saved change. A save names the revision it changes, so two people cannot overwrite each other.
  revision integer NOT NULL DEFAULT 1,
  published_version_id uuid,
  archived_at timestamptz,
  created_by uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (org_id, id)
);

CREATE TABLE workflow_versions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  number integer NOT NULL,
  -- published: has a number that people see. test: the draft as it was when someone tried it.
  kind text NOT NULL CHECK (kind IN ('published', 'test')),
  definition json NOT NULL,
  note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (workflow_id, kind, number),
  FOREIGN KEY (org_id, workflow_id) REFERENCES workflows (org_id, id) ON DELETE CASCADE
);
ALTER TABLE workflows ADD FOREIGN KEY (org_id, published_version_id) REFERENCES workflow_versions (org_id, id) DEFERRABLE INITIALLY DEFERRED;

-- A version is what a run is pinned to, so it can never change.
CREATE FUNCTION refuse_version_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.definition::text <> OLD.definition::text OR NEW.number <> OLD.number OR NEW.workflow_id <> OLD.workflow_id THEN
    RAISE EXCEPTION 'A workflow version cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workflow_versions_immutable BEFORE UPDATE ON workflow_versions FOR EACH ROW EXECUTE FUNCTION refuse_version_change();

CREATE TABLE triggers (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('schedule', 'webhook', 'upload', 'event')),
  name text NOT NULL,
  config json NOT NULL DEFAULT '{}',
  secret text,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (org_id, workflow_id) REFERENCES workflows (org_id, id) ON DELETE CASCADE
);
CREATE INDEX triggers_due ON triggers (next_run_at) WHERE enabled AND kind = 'schedule';
CREATE INDEX triggers_org ON triggers (org_id, kind);

CREATE TABLE runs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  version_id uuid NOT NULL,
  -- paused is separate, so that a resumed run goes back to what it was doing.
  status text NOT NULL CHECK (status IN ('running', 'waiting', 'succeeded', 'failed', 'cancelled')),
  paused boolean NOT NULL DEFAULT false,
  dry_run boolean NOT NULL DEFAULT false,
  source text NOT NULL,
  source_detail jsonb NOT NULL DEFAULT '{}',
  input json NOT NULL DEFAULT '{}',
  variables jsonb NOT NULL DEFAULT '{}',
  output json,
  error jsonb,
  -- The agents and the versions of sub-workflows as they were at the start.
  pins jsonb NOT NULL DEFAULT '{}',
  parent_run_id uuid,
  parent_step_id uuid,
  depth integer NOT NULL DEFAULT 0,
  retry_of uuid,
  idempotency_key text,
  started_by uuid REFERENCES users ON DELETE SET NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (org_id, id),
  UNIQUE (org_id, idempotency_key),
  FOREIGN KEY (org_id, workflow_id) REFERENCES workflows (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, version_id) REFERENCES workflow_versions (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, parent_run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX runs_org ON runs (org_id, started_at DESC);
CREATE INDEX runs_workflow ON runs (workflow_id, started_at DESC);
CREATE INDEX runs_parent ON runs (parent_run_id) WHERE parent_run_id IS NOT NULL;
CREATE INDEX runs_finished ON runs (org_id, finished_at) WHERE finished_at IS NOT NULL;

CREATE TABLE steps (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  node_id text NOT NULL,
  node_type text NOT NULL,
  node_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'ready', 'running', 'retrying', 'waiting', 'succeeded', 'failed', 'skipped', 'cancelled')),
  attempt integer NOT NULL DEFAULT 0,
  -- Which ways out the step chose.
  outputs text[],
  input json,
  output json,
  error jsonb,
  -- What an unfinished step has to remember over a restart: items already done, an agent's conversation, a decision.
  state jsonb NOT NULL DEFAULT '{}',
  tokens_in integer NOT NULL DEFAULT 0,
  tokens_out integer NOT NULL DEFAULT 0,
  cost numeric(14, 6),
  provider text,
  model text,
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE (run_id, node_id),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX steps_failed ON steps (org_id, finished_at DESC) WHERE status = 'failed';

-- The history of a run: every start, attempt, wait, decision and end, in order. Rows are only added.
CREATE TABLE run_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_id uuid,
  type text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL,
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX run_events_run ON run_events (run_id, id);

-- The queue. A worker leases a job; when the worker dies, the lease runs out and another worker takes the job.
CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('step', 'approval_timeout')),
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_id uuid NOT NULL,
  run_at timestamptz NOT NULL,
  leased_by text,
  leased_until timestamptz,
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE,
  UNIQUE (step_id, kind)
);
CREATE INDEX jobs_due ON jobs (run_at);

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_id uuid NOT NULL,
  -- approval, review (an AI text) or action (an external call or a tool that needs a permission each time)
  kind text NOT NULL CHECK (kind IN ('approval', 'review', 'action')),
  title text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  data json NOT NULL DEFAULT '{}',
  editable boolean NOT NULL DEFAULT false,
  role text NOT NULL CHECK (role IN ('operator', 'editor', 'admin')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
  comment text NOT NULL DEFAULT '',
  decided_by uuid REFERENCES users ON DELETE SET NULL,
  decided_by_name text,
  decided_at timestamptz,
  due_at timestamptz,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX approvals_org ON approvals (org_id, status, created_at DESC);
CREATE UNIQUE INDEX approvals_one_open ON approvals (step_id) WHERE status = 'pending';

-- Written before an external action is sent. After a crash it tells that the action may already have happened.
CREATE TABLE external_actions (
  key text PRIMARY KEY,
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_id uuid NOT NULL,
  target text NOT NULL,
  status text NOT NULL CHECK (status IN ('started', 'completed', 'failed', 'unknown')),
  result jsonb,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX external_actions_run ON external_actions (run_id);

CREATE TABLE tool_calls (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_id uuid NOT NULL,
  agent text,
  tool text NOT NULL,
  arguments json NOT NULL DEFAULT '{}',
  -- ok, error, denied (not allowed), rejected (by a person) or simulated (a dry run)
  status text NOT NULL,
  result json,
  duration_ms integer,
  at timestamptz NOT NULL,
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX tool_calls_org ON tool_calls (org_id, at DESC);
CREATE INDEX tool_calls_run ON tool_calls (run_id);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  content bytea NOT NULL,
  -- upload or generated
  origin text NOT NULL,
  run_id uuid,
  -- So that a repeated step replaces its own file and does not add another.
  step_key text,
  created_by uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, step_key),
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX documents_org ON documents (org_id, created_at DESC);

CREATE TABLE collections (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  -- The connection and the model that made the vectors. A question must use the same ones.
  connection_id uuid NOT NULL,
  model text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  UNIQUE (org_id, name),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, connection_id) REFERENCES connections (org_id, id)
);

CREATE TABLE passages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL,
  collection_id uuid NOT NULL,
  source text NOT NULL,
  position integer NOT NULL,
  text text NOT NULL,
  vector real[] NOT NULL,
  FOREIGN KEY (org_id, collection_id) REFERENCES collections (org_id, id) ON DELETE CASCADE,
  UNIQUE (collection_id, source, position)
);

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  type text NOT NULL,
  source text NOT NULL,
  idempotency_key text NOT NULL,
  runs uuid[] NOT NULL DEFAULT '{}',
  received_at timestamptz NOT NULL,
  UNIQUE (org_id, idempotency_key)
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  role text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  message text NOT NULL DEFAULT '',
  run_id uuid,
  step_key text,
  read_by uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL,
  UNIQUE (org_id, step_key),
  FOREIGN KEY (org_id, run_id) REFERENCES runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX notifications_org ON notifications (org_id, created_at DESC);

-- No foreign key to what the row is about: the record stays when that is deleted.
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid REFERENCES organizations ON DELETE CASCADE,
  actor text NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  target text NOT NULL DEFAULT '',
  target_id text,
  -- Names of the changed fields and other facts. Never values that a person entered, and never secrets.
  details jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL
);
CREATE INDEX audit_log_org ON audit_log (org_id, id DESC);
