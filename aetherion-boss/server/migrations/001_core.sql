-- Aetherion BOSS — core schema
-- Tenant isolation is enforced by PostgreSQL Row-Level Security.
-- The runtime role (aetherion_app) is NOT the table owner and has NOBYPASSRLS,
-- so every query is filtered by the transaction-local settings:
--   app.tenant_id  -> the tenant the request is scoped to
--   app.platform   -> 'on' only for explicitly platform-scoped operations

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION app_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
CREATE OR REPLACE FUNCTION app_platform() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.platform', true), '') = 'on'
$$;

-- ───────────── Tenancy hierarchy ─────────────
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,60}$'),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','archived')),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9-]{2,60}$'),
  name text NOT NULL,
  vertical text NOT NULL,
  disclosures text,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  department_id uuid NOT NULL REFERENCES departments(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Identity ─────────────
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),          -- NULL = platform (Solis) user
  email text NOT NULL,
  phone text,
  display_name text NOT NULL,
  password_hash text NOT NULL,                     -- Argon2id
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  mfa_required boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),          -- NULL = platform role
  key text NOT NULL,
  name text NOT NULL,
  permissions text[] NOT NULL DEFAULT '{}',
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX roles_key_uq ON roles (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), key);

CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id),
  role_id uuid NOT NULL REFERENCES roles(id),
  tenant_id uuid REFERENCES tenants(id),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  tenant_id uuid REFERENCES tenants(id),
  token_hash text NOT NULL UNIQUE,                 -- SHA-256 of the bearer token, never the token
  mfa_verified boolean NOT NULL DEFAULT false,
  ip text, user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE pin_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  tenant_id uuid REFERENCES tenants(id),
  session_id uuid REFERENCES sessions(id),
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  pin_hash text NOT NULL,                          -- HMAC-SHA256 with Sentinel key, never plaintext
  attempts int NOT NULL DEFAULT 0 CHECK (attempts <= 5),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Local outbox: native communications. External carrier delivery is disabled
-- unless separately authorized; bodies are AES-256-GCM encrypted at rest.
CREATE TABLE outbox_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),
  channel text NOT NULL CHECK (channel IN ('email','sms','internal')),
  recipient text NOT NULL,
  subject text,
  body_enc text NOT NULL,
  delivery_status text NOT NULL DEFAULT 'held_local' CHECK (delivery_status IN ('held_local','queued_external','delivered','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Sentinel: tamper-evident audit + security events ─────────────
CREATE TABLE audit_log (
  seq bigserial PRIMARY KEY,
  tenant_id uuid REFERENCES tenants(id),
  actor_type text NOT NULL CHECK (actor_type IN ('user','agent','system','workflow')),
  actor_id text,
  action text NOT NULL,
  target_type text, target_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  prev_hash text NOT NULL,
  hash text NOT NULL
);
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),
  kind text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── System Designer: versioned configuration ─────────────
CREATE TABLE config_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),           -- NULL = platform level
  scope_level text NOT NULL CHECK (scope_level IN ('platform','tenant','business','department','team','role','user')),
  scope_id uuid,
  kind text NOT NULL CHECK (kind IN ('workspace','module','entity','form','workflow','branding','navigation','scene','report','dashboard','permission_profile')),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  version int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','published','superseded','archived')),
  document jsonb NOT NULL,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE UNIQUE INDEX config_version_uq ON config_documents
  (coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid), scope_level, coalesce(scope_id,'00000000-0000-0000-0000-000000000000'::uuid), kind, key, version);
CREATE UNIQUE INDEX config_one_published ON config_documents
  (coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid), scope_level, coalesce(scope_id,'00000000-0000-0000-0000-000000000000'::uuid), kind, key)
  WHERE status = 'published';

CREATE TABLE custom_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  entity_key text NOT NULL,
  entity_version int NOT NULL,
  data jsonb NOT NULL,
  status text,
  archived_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX custom_records_entity ON custom_records (tenant_id, entity_key);

CREATE TABLE workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  workflow_key text NOT NULL,
  workflow_version int NOT NULL,
  trigger text NOT NULL,
  subject_type text, subject_id uuid,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','waiting_approval')),
  steps jsonb NOT NULL DEFAULT '[]',
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  requested_by_type text NOT NULL CHECK (requested_by_type IN ('user','agent','workflow')),
  requested_by text NOT NULL,
  summary text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Native business services ─────────────
CREATE TABLE campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid REFERENCES businesses(id),
  name text NOT NULL,
  channel text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid REFERENCES businesses(id),
  campaign_id uuid REFERENCES campaigns(id),
  first_name text NOT NULL,
  last_name text NOT NULL DEFAULT '',
  email text, phone text, company text,
  source text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','qualified','converted','lost')),
  stage text NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead','prospect','customer')),
  owner_user_id uuid REFERENCES users(id),
  consent_marketing boolean NOT NULL DEFAULT false,
  custom jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leads_tenant ON leads (tenant_id, created_at DESC);
CREATE INDEX leads_email ON leads (tenant_id, lower(email));

CREATE TABLE activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  subject_type text NOT NULL, subject_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('note','call','email','meeting','status_change','system')),
  body text NOT NULL,
  actor_type text NOT NULL DEFAULT 'user', actor_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','cancelled')),
  assignee_user_id uuid REFERENCES users(id),
  due_at timestamptz,
  related_type text, related_id uuid,
  created_by_type text NOT NULL DEFAULT 'user', created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  category text NOT NULL DEFAULT 'general',
  mime text NOT NULL,
  size_bytes int NOT NULL,
  sha256 text NOT NULL,
  storage_ref text NOT NULL,
  key_version int NOT NULL,
  version int NOT NULL DEFAULT 1,
  related_type text, related_id uuid,
  uploaded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Sun Studio ─────────────
CREATE TABLE ai_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),           -- NULL = platform agent definition available to all tenants
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  name text NOT NULL,
  purpose text NOT NULL,
  tools text[] NOT NULL DEFAULT '{}',
  memory_policy text NOT NULL DEFAULT 'tenant_scoped' CHECK (memory_policy IN ('none','session','tenant_scoped')),
  max_runtime_ms int NOT NULL DEFAULT 30000,
  max_output_tokens int NOT NULL DEFAULT 512,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ai_agents_key_uq ON ai_agents (coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid), key);

CREATE TABLE ai_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  agent_key text NOT NULL,
  requested_by uuid REFERENCES users(id),
  tool text NOT NULL,
  input jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','denied','pending_approval','unavailable')),
  result_kind text CHECK (result_kind IN ('verified_data','ai_suggestion','executed_action')),
  result jsonb,
  error text,
  approval_id uuid REFERENCES approvals(id),
  model text,
  duration_ms int,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE chronos_memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  agent_key text NOT NULL,
  kind text NOT NULL,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Finance: double-entry ledger & payment records ─────────────
CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  currency char(3) NOT NULL DEFAULT 'USD',
  UNIQUE (tenant_id, code)
);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  memo text NOT NULL,
  period char(7) NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  reversal_of uuid REFERENCES journal_entries(id),
  idempotency_key text,
  approval_id uuid REFERENCES approvals(id),
  created_by uuid REFERENCES users(id),
  posted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE UNIQUE INDEX journal_one_reversal ON journal_entries (reversal_of) WHERE reversal_of IS NOT NULL;

CREATE TABLE journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  entry_id uuid NOT NULL REFERENCES journal_entries(id),
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  debit_minor bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  CHECK ((debit_minor > 0) <> (credit_minor > 0))
);
CREATE INDEX journal_lines_entry ON journal_lines (entry_id);

CREATE OR REPLACE FUNCTION check_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint; n int;
BEGIN
  SELECT coalesce(sum(debit_minor),0), coalesce(sum(credit_minor),0), count(*)
    INTO d, c, n FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'journal entry % is unbalanced (debits %, credits %, lines %)', NEW.entry_id, d, c, n;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_balanced();
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON journal_lines FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  reference text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL,
  counterparty text NOT NULL,
  state text NOT NULL CHECK (state IN ('initiated','authorized','captured','settled','paid_out','refunded','reversed','disputed','chargeback','reconciled','failed')),
  external_network text NOT NULL DEFAULT 'none',   -- 'none' = internal record only; no money has moved
  idempotency_key text NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  payment_id uuid NOT NULL REFERENCES payments(id),
  from_state text, to_state text NOT NULL,
  actor_type text NOT NULL, actor_id text,
  approval_id uuid REFERENCES approvals(id),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER payment_events_immutable BEFORE UPDATE OR DELETE ON payment_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── Row-Level Security ─────────────
DO $$
DECLARE t text;
BEGIN
  -- Tables where tenant_id may be NULL for platform-owned rows
  FOREACH t IN ARRAY ARRAY['users','roles','user_roles','sessions','pin_challenges','outbox_messages',
                           'audit_log','security_events','config_documents','ai_agents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()
                     OR (tenant_id IS NULL AND %L = ANY (ARRAY['roles','config_documents','ai_agents'])))
                     WITH CHECK (app_platform() OR tenant_id = app_tenant())$p$, t, t);
  END LOOP;
  -- Strictly tenant-owned tables
  FOREACH t IN ARRAY ARRAY['businesses','departments','teams','custom_records','workflow_runs','approvals',
                           'campaigns','leads','activities','tasks','documents','ai_tasks','chronos_memory',
                           'ledger_accounts','journal_entries','journal_lines','payments','payment_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants USING (app_platform() OR id = app_tenant()) WITH CHECK (app_platform());
