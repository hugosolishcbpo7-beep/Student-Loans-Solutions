-- Public intake: websites submit inquiries to Aetherion (replaces the website's PocketBase 'leads' collection writes).
-- Each key belongs to one business; only its SHA-256 hash is stored. The plaintext is shown once, at creation.
CREATE TABLE intake_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid NOT NULL REFERENCES businesses(id),
  label text NOT NULL CHECK (length(label) BETWEEN 2 AND 80),
  file_type text NOT NULL DEFAULT 'general',
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  key_prefix text NOT NULL CHECK (length(key_prefix) BETWEEN 6 AND 16),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz, revoked_by uuid REFERENCES users(id)
);
CREATE INDEX intake_keys_tenant ON intake_keys (tenant_id, created_at DESC);
ALTER TABLE intake_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE intake_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intake_keys USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant());
