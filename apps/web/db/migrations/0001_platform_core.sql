-- Aetherion BOSS first-party database foundation.
-- PostgreSQL 16+. Additive only; legacy PocketBase data is untouched.
-- Apply via checksummed migration runner under a dedicated schema-owner role.

CREATE SCHEMA IF NOT EXISTS platform;
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS crm;
CREATE SCHEMA IF NOT EXISTS agreements;
CREATE SCHEMA IF NOT EXISTS audit;

CREATE TABLE IF NOT EXISTS platform.schema_migrations (
  version varchar(120) PRIMARY KEY,
  checksum_sha256 char(64) NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT now(),
  execution_ms integer CHECK (execution_ms IS NULL OR execution_ms >= 0)
);

CREATE TABLE IF NOT EXISTS identity.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar(254) NOT NULL CHECK (email = lower(btrim(email))),
  display_name varchar(160) NOT NULL,
  account_status varchar(20) NOT NULL DEFAULT 'pending'
    CHECK (account_status IN ('pending','active','suspended','disabled')),
  email_verified_at timestamptz,
  last_authenticated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_normalized_uq ON identity.users (lower(email));

CREATE TABLE IF NOT EXISTS platform.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug varchar(80) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  display_name varchar(160) NOT NULL,
  tenant_kind varchar(24) NOT NULL CHECK (tenant_kind IN ('portfolio','external_customer')),
  tenant_status varchar(20) NOT NULL DEFAULT 'active'
    CHECK (tenant_status IN ('active','suspended','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, slug)
);

CREATE TABLE IF NOT EXISTS platform.legal_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  legal_name varchar(240) NOT NULL,
  jurisdiction_country char(2),
  jurisdiction_region varchar(120),
  legal_form varchar(120),
  registration_reference varchar(160),
  entity_status varchar(20) NOT NULL DEFAULT 'unverified'
    CHECK (entity_status IN ('unverified','active','inactive','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS legal_entities_tenant_idx ON platform.legal_entities (tenant_id, legal_name);

CREATE TABLE IF NOT EXISTS platform.business_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid,
  display_name varchar(180) NOT NULL,
  slug varchar(80) NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  identity_status varchar(20) NOT NULL DEFAULT 'draft'
    CHECK (identity_status IN ('draft','active','archived')),
  brand_settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(brand_settings) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, slug),
  FOREIGN KEY (legal_entity_id, tenant_id)
    REFERENCES platform.legal_entities (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS business_identities_tenant_idx ON platform.business_identities (tenant_id, display_name);

CREATE TABLE IF NOT EXISTS platform.business_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid,
  business_identity_id uuid,
  unit_code varchar(80) NOT NULL,
  display_name varchar(180) NOT NULL,
  unit_status varchar(20) NOT NULL DEFAULT 'active'
    CHECK (unit_status IN ('active','inactive','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, unit_code),
  FOREIGN KEY (legal_entity_id, tenant_id)
    REFERENCES platform.legal_entities (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (business_identity_id, tenant_id)
    REFERENCES platform.business_identities (id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS platform.tenant_memberships (
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  membership_status varchar(20) NOT NULL DEFAULT 'invited'
    CHECK (membership_status IN ('invited','active','suspended','revoked')),
  invited_at timestamptz,
  joined_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS tenant_memberships_user_idx
  ON platform.tenant_memberships (user_id, membership_status);

CREATE TABLE IF NOT EXISTS platform.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  role_key varchar(80) NOT NULL CHECK (role_key ~ '^[a-z][a-z0-9_]*$'),
  display_name varchar(120) NOT NULL,
  role_scope varchar(16) NOT NULL CHECK (role_scope IN ('platform','tenant')),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (role_scope <> 'platform' OR (tenant_id IS NULL AND role_key = 'super_admin')),
  CHECK (role_key <> 'super_admin' OR role_scope = 'platform'),
  UNIQUE (id, tenant_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS roles_global_key_uq
  ON platform.roles (role_key) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS roles_tenant_key_uq
  ON platform.roles (tenant_id, role_key) WHERE tenant_id IS NOT NULL;

-- Global tenant-scoped roles are templates, never platform administrators.
INSERT INTO platform.roles (tenant_id, role_key, display_name, role_scope, is_system)
VALUES
  (NULL,'super_admin','Super Admin','platform',true),
  (NULL,'company_admin','Company Admin','tenant',true),
  (NULL,'manager','Manager','tenant',true),
  (NULL,'member','Member','tenant',true),
  (NULL,'client','Client','tenant',true)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS platform.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permission_key varchar(120) NOT NULL UNIQUE CHECK (permission_key ~ '^[a-z][a-z0-9_.:-]*$'),
  description varchar(240) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.permissions (permission_key, description)
VALUES
  ('tenant.read','Read the active tenant workspace'),
  ('tenant.manage','Manage tenant settings and members'),
  ('crm.leads.read','Read tenant-scoped CRM leads'),
  ('crm.leads.write','Create and update tenant-scoped CRM leads'),
  ('crm.leads.export','Export authorized CRM lead records'),
  ('crm.accounts.read','Read CRM customer accounts and contacts'),
  ('crm.accounts.write','Create and update CRM customer accounts and contacts'),
  ('agreements.read','Read authorized Agreement Center packets'),
  ('agreements.prepare','Prepare and edit draft agreement packets'),
  ('agreements.send','Send approved agreement packets for signature'),
  ('agreements.void','Void an eligible agreement packet'),
  ('audit.read','Read authorized audit history'),
  ('system_designer.read','Read published System Designer configuration'),
  ('system_designer.manage','Manage and publish System Designer configuration'),
  ('finance.read','Read authorized legal-entity financial records'),
  ('finance.write','Create authorized legal-entity financial records')
ON CONFLICT (permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform.role_permissions (
  role_id uuid NOT NULL REFERENCES platform.roles(id) ON DELETE RESTRICT,
  permission_id uuid NOT NULL REFERENCES platform.permissions(id) ON DELETE RESTRICT,
  PRIMARY KEY (role_id, permission_id)
);
INSERT INTO platform.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM platform.roles r CROSS JOIN platform.permissions p
WHERE r.role_key = 'company_admin' AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;
INSERT INTO platform.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM platform.roles r
JOIN platform.permissions p ON p.permission_key IN (
  'tenant.read','crm.leads.read','crm.leads.write','crm.accounts.read',
  'crm.accounts.write','agreements.read','agreements.prepare','audit.read'
)
WHERE r.role_key = 'manager' AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;
INSERT INTO platform.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM platform.roles r
JOIN platform.permissions p ON p.permission_key IN (
  'tenant.read','crm.leads.read','crm.accounts.read','agreements.read'
)
WHERE r.role_key = 'member' AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;
INSERT INTO platform.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM platform.roles r
JOIN platform.permissions p ON p.permission_key IN ('tenant.read','agreements.read')
WHERE r.role_key = 'client' AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS platform.tenant_membership_roles (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role_id uuid NOT NULL REFERENCES platform.roles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, role_id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES platform.tenant_memberships (tenant_id, user_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS tenant_membership_roles_role_idx
  ON platform.tenant_membership_roles (role_id, tenant_id);

CREATE TABLE IF NOT EXISTS platform.platform_role_assignments (
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  role_id uuid NOT NULL REFERENCES platform.roles(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, role_id)
);

CREATE OR REPLACE FUNCTION platform.enforce_tenant_membership_role_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  assigned_tenant uuid;
  assigned_scope varchar(16);
BEGIN
  SELECT r.tenant_id, r.role_scope INTO assigned_tenant, assigned_scope
  FROM platform.roles r WHERE r.id = NEW.role_id;
  IF NOT FOUND OR assigned_scope <> 'tenant' THEN
    RAISE EXCEPTION 'Only tenant-scoped roles can be assigned to a tenant membership';
  END IF;
  IF assigned_tenant IS NOT NULL AND assigned_tenant <> NEW.tenant_id THEN
    RAISE EXCEPTION 'A tenant role cannot be assigned outside its tenant';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tenant_membership_role_scope_guard ON platform.tenant_membership_roles;
CREATE TRIGGER tenant_membership_role_scope_guard
BEFORE INSERT OR UPDATE OF tenant_id, role_id ON platform.tenant_membership_roles
FOR EACH ROW EXECUTE FUNCTION platform.enforce_tenant_membership_role_scope();

CREATE OR REPLACE FUNCTION platform.current_tenant_id()
RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
CREATE OR REPLACE FUNCTION platform.current_actor_id()
RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid
$$;
CREATE OR REPLACE FUNCTION platform.is_active_tenant_member(p_tenant_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, platform AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform.tenant_memberships m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = platform.current_actor_id()
      AND m.membership_status = 'active'
  )
$$;
CREATE OR REPLACE FUNCTION platform.is_platform_super_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, platform AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform.platform_role_assignments a
    JOIN platform.roles r ON r.id = a.role_id
    WHERE a.user_id = platform.current_actor_id()
      AND r.role_key = 'super_admin'
      AND r.role_scope = 'platform'
  )
$$;

CREATE TABLE IF NOT EXISTS identity.password_credentials (
  user_id uuid PRIMARY KEY REFERENCES identity.users(id) ON DELETE RESTRICT,
  password_hash text NOT NULL,
  hash_algorithm varchar(40) NOT NULL,
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(parameters) = 'object'),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS identity.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  active_tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  session_token_hash char(64) NOT NULL UNIQUE CHECK (session_token_hash ~ '^[a-f0-9]{64}$'),
  csrf_token_hash char(64) NOT NULL CHECK (csrf_token_hash ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip_hmac char(64) CHECK (ip_hmac IS NULL OR ip_hmac ~ '^[a-f0-9]{64}$'),
  user_agent_hmac char(64) CHECK (user_agent_hmac IS NULL OR user_agent_hmac ~ '^[a-f0-9]{64}$'),
  CHECK (expires_at > issued_at)
);
CREATE INDEX IF NOT EXISTS sessions_user_live_idx
  ON identity.sessions (user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS sessions_tenant_idx
  ON identity.sessions (active_tenant_id, user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS identity.auth_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  challenge_hash char(64) NOT NULL UNIQUE CHECK (challenge_hash ~ '^[a-f0-9]{64}$'),
  purpose varchar(32) NOT NULL
    CHECK (purpose IN ('login','phone_verification','email_verification','password_reset','account_recovery')),
  delivery_channel varchar(12) NOT NULL CHECK (delivery_channel IN ('email','sms','totp')),
  delivery_target varchar(254),
  pin_hash char(64) CHECK (pin_hash IS NULL OR pin_hash ~ '^[a-f0-9]{64}$'),
  failed_attempts smallint NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  verified_at timestamptz,
  consumed_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS auth_challenges_user_active_idx
  ON identity.auth_challenges (user_id, purpose, expires_at) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS identity.user_mfa_factors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  factor_type varchar(16) NOT NULL CHECK (factor_type IN ('totp','webauthn')),
  factor_label varchar(120),
  secret_ciphertext bytea,
  secret_nonce bytea,
  secret_auth_tag bytea,
  encryption_key_id varchar(80),
  webauthn_public_key bytea,
  webauthn_credential_id bytea,
  enabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (factor_type <> 'totp' OR (
    secret_ciphertext IS NOT NULL AND secret_nonce IS NOT NULL
    AND octet_length(secret_nonce) = 12 AND secret_auth_tag IS NOT NULL
    AND encryption_key_id IS NOT NULL
  )),
  CHECK (factor_type <> 'webauthn' OR (
    webauthn_public_key IS NOT NULL AND webauthn_credential_id IS NOT NULL
  ))
);
CREATE UNIQUE INDEX IF NOT EXISTS user_mfa_webauthn_credential_uq
  ON identity.user_mfa_factors (webauthn_credential_id)
  WHERE factor_type = 'webauthn' AND webauthn_credential_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_mfa_user_idx ON identity.user_mfa_factors (user_id, factor_type);

CREATE TABLE IF NOT EXISTS identity.recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  code_hash char(64) NOT NULL UNIQUE CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS recovery_codes_user_live_idx
  ON identity.recovery_codes (user_id) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS crm.customer_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid,
  account_type varchar(16) NOT NULL CHECK (account_type IN ('individual','organization')),
  display_name varchar(200) NOT NULL,
  email varchar(254),
  phone varchar(40),
  account_status varchar(20) NOT NULL DEFAULT 'active'
    CHECK (account_status IN ('active','inactive','archived')),
  source varchar(80),
  created_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (legal_entity_id, tenant_id)
    REFERENCES platform.legal_entities (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS customer_accounts_tenant_name_idx
  ON crm.customer_accounts (tenant_id, lower(display_name));

CREATE TABLE IF NOT EXISTS crm.contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  account_id uuid,
  full_name varchar(160) NOT NULL,
  email varchar(254),
  phone varchar(40),
  contact_role varchar(120),
  created_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (account_id, tenant_id)
    REFERENCES crm.customer_accounts (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS contacts_tenant_name_idx ON crm.contacts (tenant_id, lower(full_name));
CREATE INDEX IF NOT EXISTS contacts_account_idx ON crm.contacts (tenant_id, account_id);

CREATE TABLE IF NOT EXISTS crm.leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid,
  business_unit_id uuid,
  account_id uuid,
  contact_id uuid,
  full_name varchar(160) NOT NULL,
  email varchar(254),
  phone varchar(40),
  loan_type varchar(24) CHECK (loan_type IS NULL OR loan_type IN ('Federal','Private','Both','Not sure')),
  balance_range varchar(32) CHECK (balance_range IS NULL OR balance_range IN (
    'Under $10,000','$10,000–$25,000','$25,000–$50,000','$50,000–$100,000','Over $100,000','Not sure'
  )),
  employment varchar(120),
  inquiry_message text,
  consent boolean NOT NULL DEFAULT false,
  consent_at timestamptz,
  consent_notice_version varchar(40),
  status varchar(24) NOT NULL DEFAULT 'New'
    CHECK (status IN ('New','Contacted','In review','Qualified','Closed')),
  advisor_notes text,
  follow_up_at timestamptz,
  source varchar(80),
  created_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (id, tenant_id),
  FOREIGN KEY (legal_entity_id, tenant_id)
    REFERENCES platform.legal_entities (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (business_unit_id, tenant_id)
    REFERENCES platform.business_units (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (account_id, tenant_id)
    REFERENCES crm.customer_accounts (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (contact_id, tenant_id)
    REFERENCES crm.contacts (id, tenant_id) ON DELETE RESTRICT,
  CHECK (consent = false OR consent_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS leads_tenant_created_idx ON crm.leads (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_tenant_status_idx ON crm.leads (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_tenant_follow_up_idx
  ON crm.leads (tenant_id, follow_up_at) WHERE follow_up_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_tenant_email_idx ON crm.leads (tenant_id, lower(email));

CREATE TABLE IF NOT EXISTS agreements.templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  template_key varchar(100) NOT NULL,
  version varchar(80) NOT NULL,
  title varchar(200) NOT NULL,
  source_object_key text NOT NULL,
  source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  legal_approval_ref varchar(160),
  template_status varchar(20) NOT NULL DEFAULT 'draft'
    CHECK (template_status IN ('draft','approved','retired')),
  approved_at timestamptz,
  created_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, template_key, version)
);

CREATE TABLE IF NOT EXISTS agreements.packets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid,
  lead_id uuid,
  template_id uuid,
  title varchar(200) NOT NULL,
  packet_type varchar(40) NOT NULL,
  status varchar(28) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','ready_for_review','sent','viewed','awaiting_signature','partially_signed','signed','declined','expired','voided')),
  signer_email varchar(254) NOT NULL,
  signer_name varchar(160),
  signing_token_hash char(64) UNIQUE CHECK (signing_token_hash IS NULL OR signing_token_hash ~ '^[a-f0-9]{64}$'),
  token_expires_at timestamptz,
  revoked_at timestamptz,
  sent_at timestamptz,
  viewed_at timestamptz,
  signed_at timestamptz,
  consent_version varchar(40),
  consent_text text,
  consent_accepted_at timestamptz,
  prepared_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (legal_entity_id, tenant_id)
    REFERENCES platform.legal_entities (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (lead_id, tenant_id)
    REFERENCES crm.leads (id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (template_id, tenant_id)
    REFERENCES agreements.templates (id, tenant_id) ON DELETE RESTRICT,
  CHECK (status NOT IN ('sent','viewed','awaiting_signature','partially_signed','signed') OR signing_token_hash IS NOT NULL),
  CHECK (status <> 'signed' OR signed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS agreement_packets_tenant_status_idx
  ON agreements.packets (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS agreement_packets_lead_idx ON agreements.packets (tenant_id, lead_id);

CREATE TABLE IF NOT EXISTS agreements.packet_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  packet_id uuid NOT NULL,
  document_role varchar(24) NOT NULL
    CHECK (document_role IN ('source','draft','final_signed','attachment','evidence')),
  object_key text NOT NULL,
  mime_type varchar(100) NOT NULL,
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_length bigint NOT NULL CHECK (byte_length >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, object_key),
  FOREIGN KEY (packet_id, tenant_id)
    REFERENCES agreements.packets (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS agreement_documents_packet_idx
  ON agreements.packet_documents (tenant_id, packet_id, created_at);

CREATE TABLE IF NOT EXISTS agreements.signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  packet_id uuid NOT NULL,
  signer_email varchar(254) NOT NULL,
  signer_name varchar(160),
  signature_ciphertext bytea NOT NULL,
  signature_nonce bytea NOT NULL CHECK (octet_length(signature_nonce) = 12),
  signature_auth_tag bytea NOT NULL,
  encryption_key_id varchar(80) NOT NULL,
  consent_version varchar(40) NOT NULL,
  consent_accepted_at timestamptz NOT NULL,
  ip_hmac char(64) CHECK (ip_hmac IS NULL OR ip_hmac ~ '^[a-f0-9]{64}$'),
  user_agent_hmac char(64) CHECK (user_agent_hmac IS NULL OR user_agent_hmac ~ '^[a-f0-9]{64}$'),
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (packet_id, tenant_id)
    REFERENCES agreements.packets (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS agreement_signatures_packet_idx
  ON agreements.signatures (tenant_id, packet_id, signed_at);

CREATE TABLE IF NOT EXISTS agreements.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  packet_id uuid NOT NULL,
  actor_user_id uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  actor_type varchar(16) NOT NULL CHECK (actor_type IN ('employee','signer','system')),
  event_type varchar(80) NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  event_data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(event_data) = 'object'),
  previous_hash char(64) CHECK (previous_hash IS NULL OR previous_hash ~ '^[a-f0-9]{64}$'),
  event_hash char(64) NOT NULL UNIQUE CHECK (event_hash ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY (packet_id, tenant_id)
    REFERENCES agreements.packets (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS agreement_audit_packet_time_idx
  ON agreements.audit_events (tenant_id, packet_id, occurred_at);

CREATE TABLE IF NOT EXISTS audit.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  event_type varchar(100) NOT NULL,
  resource_type varchar(80) NOT NULL,
  resource_id varchar(120),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  event_data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(event_data) = 'object'),
  previous_hash char(64) CHECK (previous_hash IS NULL OR previous_hash ~ '^[a-f0-9]{64}$'),
  event_hash char(64) NOT NULL UNIQUE CHECK (event_hash ~ '^[a-f0-9]{64}$')
);
CREATE INDEX IF NOT EXISTS audit_events_tenant_time_idx ON audit.events (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_resource_idx
  ON audit.events (tenant_id, resource_type, resource_id, occurred_at DESC);

CREATE OR REPLACE FUNCTION audit.reject_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit evidence is append-only';
END;
$$;
DROP TRIGGER IF EXISTS agreement_audit_events_append_only ON agreements.audit_events;
CREATE TRIGGER agreement_audit_events_append_only
BEFORE UPDATE OR DELETE ON agreements.audit_events
FOR EACH ROW EXECUTE FUNCTION audit.reject_event_mutation();
DROP TRIGGER IF EXISTS audit_events_append_only ON audit.events;
CREATE TRIGGER audit_events_append_only
BEFORE UPDATE OR DELETE ON audit.events
FOR EACH ROW EXECUTE FUNCTION audit.reject_event_mutation();

-- This membership table has RLS but not FORCE RLS so the migration-owner
-- SECURITY DEFINER membership helper can validate membership safely.
ALTER TABLE platform.tenant_memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY membership_scope ON platform.tenant_memberships
  USING (
    user_id = platform.current_actor_id()
    OR (tenant_id = platform.current_tenant_id() AND platform.is_platform_super_admin())
  )
  WITH CHECK (
    user_id = platform.current_actor_id()
    OR (tenant_id = platform.current_tenant_id() AND platform.is_platform_super_admin())
  );

DO $$
DECLARE
  target_table text;
  tenant_tables text[] := ARRAY[
    'platform.tenants','platform.legal_entities','platform.business_identities',
    'platform.business_units','platform.tenant_membership_roles','crm.customer_accounts',
    'crm.contacts','crm.leads','agreements.templates','agreements.packets',
    'agreements.packet_documents','agreements.signatures','agreements.audit_events','audit.events'
  ];
BEGIN
  FOREACH target_table IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target_table);
  END LOOP;
END;
$$;

CREATE POLICY tenant_scope ON platform.tenants
  USING (id = platform.current_tenant_id() AND (platform.is_active_tenant_member(id) OR platform.is_platform_super_admin()))
  WITH CHECK (id = platform.current_tenant_id() AND (platform.is_active_tenant_member(id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON platform.legal_entities
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON platform.business_identities
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON platform.business_units
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON platform.tenant_membership_roles
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON crm.customer_accounts
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON crm.contacts
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON crm.leads
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON agreements.templates
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON agreements.packets
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON agreements.packet_documents
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON agreements.signatures
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON agreements.audit_events
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));
CREATE POLICY tenant_scope ON audit.events
  USING (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()))
  WITH CHECK (tenant_id = platform.current_tenant_id() AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin()));

-- Configure separate runtime and migration roles before deployment.
-- Runtime must not own tables, be superuser, or have BYPASSRLS.
