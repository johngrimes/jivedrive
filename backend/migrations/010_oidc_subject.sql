-- Sign-in moves to OpenID Connect (Signet). Each user is linked to one
-- Signet subject (the ID token's `sub`), set on their first sign-in; the
-- partial unique index keeps a subject linked to at most one user.
--
-- The passkey, invite and OAuth tables are left in place, unused, so a
-- rollback to the passkey release keeps working. A later migration can
-- drop them.

ALTER TABLE users ADD COLUMN oidcSubject TEXT;

CREATE UNIQUE INDEX idx_users_oidc_subject ON users(oidcSubject)
  WHERE oidcSubject IS NOT NULL;
