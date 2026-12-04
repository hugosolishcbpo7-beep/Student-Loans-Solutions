-- Agreement Center & native e-signature (no third-party e-sign service).
-- Approved template → frozen packet snapshot → one-time signing link → view/consent → per-point signatures
-- → signed artifact with document hashes → append-only, hash-chained event log.

CREATE TABLE agreement_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid REFERENCES businesses(id),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  version int NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired')),
  source_document_id uuid NOT NULL REFERENCES documents(id),
  source_sha256 text NOT NULL,
  definition jsonb NOT NULL,              -- signature points, merge fields + placements, draft schedule, excluded fields
  disclosures jsonb NOT NULL DEFAULT '[]',
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key, version)
);

CREATE TABLE agreement_packets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid REFERENCES businesses(id),
  template_id uuid NOT NULL REFERENCES agreement_templates(id),
  lead_id uuid REFERENCES leads(id),
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','viewed','partially_signed','completed','voided','expired')),
  values_enc text NOT NULL,               -- AES-256-GCM: all merge values (contains SSN/DOB/income when provided)
  values_masked jsonb NOT NULL,           -- display-safe copy (sensitive values masked)
  snapshot_sha256 text NOT NULL,          -- hash of frozen packet: template source hash + definition + values
  signed_document_id uuid REFERENCES documents(id),
  signed_sha256 text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz, completed_at timestamptz, voided_at timestamptz, void_reason text
);
CREATE INDEX agreement_packets_tenant ON agreement_packets (tenant_id, created_at DESC);

CREATE TABLE agreement_signers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  packet_id uuid NOT NULL REFERENCES agreement_packets(id),
  role text NOT NULL CHECK (role IN ('client','company')),
  name text NOT NULL,
  email text, phone text,
  user_id uuid REFERENCES users(id),      -- company signer (internal user)
  token_hash text UNIQUE,                 -- client one-time link (SHA-256); never the token
  token_expires_at timestamptz,
  token_revoked_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','viewed','consented','signed','declined')),
  viewed_at timestamptz, consented_at timestamptz, signed_at timestamptz,
  signature_name text,
  signature_image text,                   -- drawn signature (PNG data URL), optional
  evidence jsonb NOT NULL DEFAULT '{}',   -- ip, user agent, identity checks
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agreement_signature_marks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  packet_id uuid NOT NULL REFERENCES agreement_packets(id),
  signer_id uuid NOT NULL REFERENCES agreement_signers(id),
  point_id text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (packet_id, point_id)
);

CREATE TABLE agreement_events (
  seq bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  packet_id uuid NOT NULL REFERENCES agreement_packets(id),
  signer_id uuid REFERENCES agreement_signers(id),
  event_type text NOT NULL,
  actor text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  document_sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  prev_hash text NOT NULL,
  hash text NOT NULL
);
CREATE INDEX agreement_events_packet ON agreement_events (packet_id, seq);
CREATE TRIGGER agreement_events_immutable BEFORE UPDATE OR DELETE ON agreement_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER agreement_marks_immutable BEFORE UPDATE OR DELETE ON agreement_signature_marks FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agreement_templates','agreement_packets','agreement_signers','agreement_signature_marks','agreement_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;

-- 'agreements.*' permissions are granted through roles; extend system roles here.
UPDATE roles SET permissions = permissions || ARRAY['agreements.read','agreements.send','agreements.template']
  WHERE key = 'tenant_admin' AND NOT ('agreements.read' = ANY (permissions));
UPDATE roles SET permissions = permissions || ARRAY['agreements.read','agreements.send']
  WHERE key = 'manager' AND NOT ('agreements.read' = ANY (permissions));
UPDATE roles SET permissions = permissions || ARRAY['agreements.read']
  WHERE key IN ('staff','auditor') AND NOT ('agreements.read' = ANY (permissions));
