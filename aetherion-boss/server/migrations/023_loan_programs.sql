-- Student Loan Programs on the client file: repayment-plan comparisons (calculated estimates or entered by hand from the
-- official Loan Simulator), one of which can be marked active; the active plan feeds the service agreement's Section 2.
CREATE TABLE client_loan_programs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  plan_key text NOT NULL CHECK (plan_key ~ '^[a-z][a-z0-9_]{1,60}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  source text NOT NULL CHECK (source IN ('calculated','manual')),
  months int NOT NULL CHECK (months BETWEEN 1 AND 600),
  initial_payment_minor bigint NOT NULL CHECK (initial_payment_minor >= 0),
  final_payment_minor bigint NOT NULL CHECK (final_payment_minor >= 0),
  total_paid_minor bigint NOT NULL CHECK (total_paid_minor >= 0),
  interest_minor bigint NOT NULL CHECK (interest_minor >= 0),
  forgiven_minor bigint NOT NULL DEFAULT 0 CHECK (forgiven_minor >= 0),
  assumptions jsonb NOT NULL DEFAULT '{}',
  notes text CHECK (notes IS NULL OR length(notes) <= 500),
  is_active boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX client_loan_programs_key ON client_loan_programs (lead_id, plan_key);
CREATE UNIQUE INDEX client_loan_programs_one_active ON client_loan_programs (lead_id) WHERE is_active;

ALTER TABLE client_loan_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_loan_programs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON client_loan_programs USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant());
