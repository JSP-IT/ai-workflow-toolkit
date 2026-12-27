-- People who come from a sign-in service. They have no password here.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ADD COLUMN oidc_subject text UNIQUE;

-- What signing out needs from the sign-in service: its ID token (encrypted) and the id of its session. Null: a session that began with a password.
ALTER TABLE sessions ADD COLUMN oidc_id_token text;
ALTER TABLE sessions ADD COLUMN oidc_session text;
CREATE INDEX sessions_oidc ON sessions (oidc_session) WHERE oidc_session IS NOT NULL;

-- The value of OIDC_ORGANIZATION that this organisation was found or made with, so that it can be renamed later.
ALTER TABLE organizations ADD COLUMN oidc_name text UNIQUE;
