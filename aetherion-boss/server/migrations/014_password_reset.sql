-- Self-service password reset (first-party). Only the SHA-256 of the emailed token is stored; tokens are single use,
-- expire after 30 minutes, and completing a reset revokes every session of the account.
CREATE TABLE password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid REFERENCES tenants(id),
  token_hash text NOT NULL UNIQUE,
  requested_ip text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id) WHERE consumed_at IS NULL;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY; ALTER TABLE password_resets FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON password_resets USING (app_platform()) WITH CHECK (app_platform());

-- Retire the one-time import bookkeeping tables. Never drop evidence silently: refuse if either table holds rows.
-- (Dynamic SQL: on a fresh database these tables never existed, and static references would fail to plan.)
DO $$
DECLARE t text; has_rows boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['legacy_import_map', 'legacy_import_runs'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I)', t) INTO has_rows;
      IF has_rows THEN
        RAISE EXCEPTION '% contains rows; archive them before applying 014_password_reset.sql', t;
      END IF;
    END IF;
  END LOOP;
END $$;
DROP TABLE IF EXISTS legacy_import_map;
DROP TABLE IF EXISTS legacy_import_runs;

-- Only Argon2id is accepted from now on. Accounts that still carry an imported bcrypt hash must use password reset.
UPDATE users SET password_hash = 'reset-required' WHERE password_hash LIKE 'legacy-bcrypt$%';
