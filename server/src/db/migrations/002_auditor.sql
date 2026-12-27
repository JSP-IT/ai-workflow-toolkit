-- A role that sees the administration and the audit log but changes nothing. Existing people keep their roles.
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('viewer', 'auditor', 'operator', 'editor', 'admin'));
