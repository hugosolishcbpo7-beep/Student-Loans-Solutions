-- Client File: the complete debt-relief / student-loan client record.
-- Client numbers, protected identity (SSN encrypted, last-4 only in clear), debts & creditors (incl. federal and
-- private student-loan detail), monthly budget, program enrollment with a deposit schedule, settlement offers that
-- require recorded client authorization, alerts and per-user favourites.
-- Fee model follows the advance-fee rule: deposits go to the client's own savings; a program fee is earned ONLY when a
-- debt is settled with the client's authorization, and is computed per settled debt (proportional to its enrolled balance).

-- ───── Client identity on the lead record ─────
ALTER TABLE leads ADD COLUMN client_seq int;
ALTER TABLE leads ADD COLUMN file_type text NOT NULL DEFAULT 'general'
  CHECK (file_type IN ('general','student_loan','debt_settlement','mca_financing','mca_debt_resolution','auto_refinance','medical_bills','personal_loan','debt_validation'));
ALTER TABLE leads ADD COLUMN secondary_owner_user_id uuid REFERENCES users(id);
ALTER TABLE leads ADD COLUMN dob date CHECK (dob IS NULL OR dob BETWEEN DATE '1900-01-01' AND DATE '2100-01-01');
ALTER TABLE leads ADD COLUMN ssn_enc text;
ALTER TABLE leads ADD COLUMN ssn_last4 text CHECK (ssn_last4 IS NULL OR ssn_last4 ~ '^[0-9]{4}$');
ALTER TABLE leads ADD COLUMN address_line1 text, ADD COLUMN address_line2 text, ADD COLUMN city text,
  ADD COLUMN state text CHECK (state IS NULL OR state ~ '^[A-Z]{2}$'), ADD COLUMN postal_code text CHECK (postal_code IS NULL OR postal_code ~ '^[0-9]{5}(-[0-9]{4})?$');
ALTER TABLE leads ADD CONSTRAINT leads_ssn_pair CHECK ((ssn_enc IS NULL) = (ssn_last4 IS NULL));

-- Per-tenant client counter (CL-0001, CL-0002 …). Row lock on the counter serializes concurrent inserts.
CREATE TABLE client_counters (tenant_id uuid PRIMARY KEY REFERENCES tenants(id), last int NOT NULL);
UPDATE leads l SET client_seq = n.rn FROM (SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) rn FROM leads) n WHERE n.id = l.id;
INSERT INTO client_counters (tenant_id, last) SELECT tenant_id, max(client_seq) FROM leads GROUP BY tenant_id;
ALTER TABLE leads ALTER COLUMN client_seq SET NOT NULL;
CREATE UNIQUE INDEX leads_client_seq_uq ON leads (tenant_id, client_seq);
CREATE FUNCTION assign_client_seq() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO client_counters (tenant_id, last) VALUES (NEW.tenant_id, 1)
    ON CONFLICT (tenant_id) DO UPDATE SET last = client_counters.last + 1
    RETURNING last INTO NEW.client_seq;
  RETURN NEW;
END $$;
CREATE TRIGGER leads_client_seq BEFORE INSERT ON leads FOR EACH ROW EXECUTE FUNCTION assign_client_seq();

-- ───── Debts & creditors ─────
CREATE TABLE client_debts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  kind text NOT NULL CHECK (kind IN ('credit_card','medical','personal_loan','student_loan_federal','student_loan_private','auto','collection','mca','other')),
  creditor_name text NOT NULL CHECK (length(creditor_name) BETWEEN 2 AND 120),
  collector_name text CHECK (collector_name IS NULL OR length(collector_name) <= 120),
  account_last4 text CHECK (account_last4 IS NULL OR account_last4 ~ '^[0-9]{4}$'),   -- full account numbers are never stored
  original_balance_minor bigint CHECK (original_balance_minor IS NULL OR original_balance_minor >= 0),
  current_balance_minor bigint NOT NULL CHECK (current_balance_minor >= 0),
  apr_bp int CHECK (apr_bp IS NULL OR apr_bp BETWEEN 0 AND 10000),
  monthly_payment_minor bigint CHECK (monthly_payment_minor IS NULL OR monthly_payment_minor >= 0),
  delinquency_days int CHECK (delinquency_days IS NULL OR delinquency_days >= 0),
  -- student-loan detail (federal or private)
  servicer text CHECK (servicer IS NULL OR length(servicer) <= 120),
  loan_program text CHECK (loan_program IS NULL OR loan_program IN ('direct_subsidized','direct_unsubsidized','direct_plus','direct_consolidation','ffel','perkins','private')),
  repayment_plan text CHECK (repayment_plan IS NULL OR repayment_plan IN ('standard','graduated','extended','income_driven','other')),
  loan_status text CHECK (loan_status IS NULL OR loan_status IN ('in_school','grace','in_repayment','deferment','forbearance','delinquent','default')),
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','enrolled','excluded','in_negotiation','settled','paid_off','withdrawn')),
  enrolled_balance_minor bigint CHECK (enrolled_balance_minor IS NULL OR enrolled_balance_minor >= 0),   -- snapshot at enrollment (fee basis)
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'student_loan_federal' OR loan_program IS NULL OR loan_program <> 'private')
);
CREATE INDEX client_debts_lead ON client_debts (lead_id, status);

-- ───── Monthly budget ─────
CREATE TABLE budget_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  direction text NOT NULL CHECK (direction IN ('income','expense')),
  category text NOT NULL CHECK (category IN ('wages','self_employment','benefits','support','other_income',
    'housing','utilities','food','transportation','insurance','medical','childcare','education','debt_payments','other_expense')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((direction = 'income') = (category IN ('wages','self_employment','benefits','support','other_income')))
);
CREATE INDEX budget_items_lead ON budget_items (lead_id);

-- ───── Program enrollment & deposit schedule ─────
CREATE TABLE program_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  program text NOT NULL CHECK (program IN ('debt_settlement','student_loan','mca_debt_resolution')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','completed','cancelled')),
  term_months int NOT NULL CHECK (term_months BETWEEN 3 AND 84),
  first_deposit_date date NOT NULL,
  monthly_deposit_minor bigint NOT NULL CHECK (monthly_deposit_minor > 0),
  fee_bp int NOT NULL DEFAULT 0 CHECK (fee_bp BETWEEN 0 AND 3500),           -- % of each settled debt's enrolled balance
  enrolled_debt_minor bigint NOT NULL DEFAULT 0 CHECK (enrolled_debt_minor >= 0),
  cancel_reason text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz, cancelled_at timestamptz
);
CREATE UNIQUE INDEX program_enrollments_one_open ON program_enrollments (lead_id) WHERE status IN ('draft','active','paused');

CREATE TABLE program_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  enrollment_id uuid NOT NULL REFERENCES program_enrollments(id),
  seq int NOT NULL CHECK (seq >= 1),
  due_date date NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cleared','returned','skipped','cancelled')),
  status_at timestamptz,
  UNIQUE (enrollment_id, seq)
);

-- ───── Settlement offers ─────
CREATE TABLE settlement_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  debt_id uuid NOT NULL REFERENCES client_debts(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  installments int NOT NULL DEFAULT 1 CHECK (installments BETWEEN 1 AND 60),
  first_payment_date date NOT NULL,
  expires_on date,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','expired','withdrawn')),
  fee_minor bigint CHECK (fee_minor IS NULL OR fee_minor >= 0),          -- fixed at acceptance; earned only on a settled debt
  client_authorized_at timestamptz,
  client_authorization_method text CHECK (client_authorization_method IS NULL OR client_authorization_method IN ('portal','recorded_call','signed_document')),
  client_authorized_by text,
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CHECK (status <> 'accepted' OR (client_authorized_at IS NOT NULL AND client_authorization_method IS NOT NULL AND fee_minor IS NOT NULL))
);
CREATE UNIQUE INDEX settlement_offers_one_accepted ON settlement_offers (debt_id) WHERE status = 'accepted';
CREATE INDEX settlement_offers_lead ON settlement_offers (lead_id, status);

-- ───── Alerts & favourites ─────
CREATE TABLE client_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
  due_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  dismissed_at timestamptz, dismissed_by uuid REFERENCES users(id)
);
CREATE INDEX client_alerts_open ON client_alerts (lead_id) WHERE dismissed_at IS NULL;

CREATE TABLE client_favorites (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, lead_id)
);

-- ───── History kinds for the client timeline ─────
ALTER TABLE activities DROP CONSTRAINT activities_kind_check;
ALTER TABLE activities ADD CONSTRAINT activities_kind_check CHECK (kind IN ('note','call','email','meeting','status_change','system',
  'sms','profile','debt','budget','enrollment','settlement','alert','document'));

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['client_counters','client_debts','budget_items','program_enrollments','program_deposits','settlement_offers','client_alerts','client_favorites'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;

-- Revealing a full SSN is a separate, audited permission.
UPDATE roles SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['crm.pii']) p) WHERE key IN ('tenant_admin','manager');
