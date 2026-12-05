-- CRM modules: Guidelines, Calendar, Billing (fee collection), SMS (outbox link), client bank accounts,
-- plus platform metadata used by the encryption-key guard.

-- ───── Platform metadata (platform scope only) ─────
CREATE TABLE platform_meta (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_meta FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON platform_meta USING (app_platform()) WITH CHECK (app_platform());

-- ───── Guidelines (playbooks per file type) ─────
CREATE TABLE crm_guidelines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  file_type text,                                   -- NULL = applies to every file type
  title text NOT NULL CHECK (length(title) BETWEEN 2 AND 160),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  sort int NOT NULL DEFAULT 100,
  updated_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_guidelines_type ON crm_guidelines (tenant_id, file_type, sort);

-- ───── Calendar ─────
CREATE TABLE client_appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid REFERENCES leads(id),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  kind text NOT NULL DEFAULT 'call' CHECK (kind IN ('call','meeting','follow_up','deadline')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  assigned_user_id uuid REFERENCES users(id),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','cancelled')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '24 hours')
);
CREATE INDEX client_appointments_time ON client_appointments (tenant_id, starts_at);
CREATE INDEX client_appointments_lead ON client_appointments (lead_id);

-- ───── Billing: fees are collectable only after the client's first payment under the settlement ─────
ALTER TABLE settlement_offers ADD COLUMN first_payment_made_on date;
ALTER TABLE settlement_offers ADD COLUMN fee_collected_at timestamptz;
ALTER TABLE settlement_offers ADD COLUMN fee_collected_by uuid REFERENCES users(id);
ALTER TABLE settlement_offers ADD CONSTRAINT settlement_fee_after_first_payment
  CHECK (fee_collected_at IS NULL OR (status = 'accepted' AND first_payment_made_on IS NOT NULL));
ALTER TABLE settlement_offers ADD CONSTRAINT settlement_first_payment_only_when_accepted
  CHECK (first_payment_made_on IS NULL OR status = 'accepted');

-- ───── SMS: link outbox messages to the client file ─────
ALTER TABLE outbox_messages ADD COLUMN lead_id uuid REFERENCES leads(id);
ALTER TABLE outbox_messages ADD COLUMN sent_by uuid REFERENCES users(id);
CREATE INDEX outbox_messages_lead ON outbox_messages (lead_id, created_at DESC) WHERE lead_id IS NOT NULL;

-- ───── Client bank accounts (for program deposits). Account number encrypted; last 4 in clear. ─────
CREATE TABLE client_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  holder_name text NOT NULL CHECK (length(holder_name) BETWEEN 2 AND 120),
  bank_name text NOT NULL CHECK (length(bank_name) BETWEEN 2 AND 120),
  account_type text NOT NULL CHECK (account_type IN ('checking','savings')),
  routing_number text NOT NULL CHECK (routing_number ~ '^[0-9]{9}$'),
  account_enc text NOT NULL,
  account_last4 text NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  is_primary boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz, removed_by uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX client_bank_accounts_one_primary ON client_bank_accounts (lead_id) WHERE is_primary AND removed_at IS NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['crm_guidelines','client_appointments','client_bank_accounts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;
