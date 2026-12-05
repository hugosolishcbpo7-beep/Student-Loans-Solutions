-- CRM accounts (companies), lead archiving, and Applications & Case Management.

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid REFERENCES businesses(id),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  industry text, website text, phone text, notes text,
  owner_user_id uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_name_uq ON accounts (tenant_id, lower(name));
ALTER TABLE leads ADD COLUMN account_id uuid REFERENCES accounts(id);
ALTER TABLE leads ADD COLUMN archived_at timestamptz;
CREATE INDEX leads_account ON leads (account_id);

-- Case types define the application form per business (validated fields, required set).
CREATE TABLE case_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid REFERENCES businesses(id),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  name text NOT NULL,
  prefix text NOT NULL CHECK (prefix ~ '^[A-Z]{2,6}$'),
  fields jsonb NOT NULL DEFAULT '[]',          -- [{key,label,type:text|number|money|date|select|boolean,required,options?}]
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key)
);

CREATE SEQUENCE case_number_seq;
CREATE TABLE cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  case_type_id uuid NOT NULL REFERENCES case_types(id),
  business_id uuid REFERENCES businesses(id),
  lead_id uuid REFERENCES leads(id),
  account_id uuid REFERENCES accounts(id),
  case_number text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','in_review','pending_documents','approved','declined','withdrawn','closed')),
  priority int NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  assignee_user_id uuid REFERENCES users(id),
  data jsonb NOT NULL DEFAULT '{}',
  decision text CHECK (decision IN ('approved','declined')),
  decision_reason text,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, case_number),
  CHECK ((decision IS NULL) = (decided_at IS NULL))
);
CREATE INDEX cases_tenant ON cases (tenant_id, status, updated_at DESC);
CREATE INDEX cases_lead ON cases (lead_id);

-- Append-only case history (status changes, assignment, field edits, notes, documents, decisions).
CREATE TABLE case_events (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  case_id uuid NOT NULL REFERENCES cases(id),
  kind text NOT NULL CHECK (kind IN ('created','status_change','assigned','fields_updated','note','document','decision_requested','decision','customer_upload')),
  from_status text, to_status text,
  body text,
  detail jsonb NOT NULL DEFAULT '{}',
  actor_type text NOT NULL DEFAULT 'user', actor_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX case_events_case ON case_events (case_id, id);
CREATE TRIGGER case_events_immutable BEFORE UPDATE OR DELETE ON case_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['accounts','case_types','cases','case_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;

-- Permissions for existing tenants' system roles
UPDATE roles SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['cases.read','cases.write','cases.decide']) p) WHERE key IN ('tenant_admin','manager');
UPDATE roles SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['cases.read','cases.write']) p) WHERE key = 'staff';
UPDATE roles SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['cases.read']) p) WHERE key = 'auditor';
