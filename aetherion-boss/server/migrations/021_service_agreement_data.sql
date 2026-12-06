-- Everything the Student Loans Solutions Service Agreement needs, collected on the client record (CRM), so the agreement
-- is generated from the CRM instead of being typed again.
--   client_service_info: one row per client — loan summary, paperwork information, employer, references, fees/drafts.
--   client_payment_cards: the payment method the client authorizes for the company's fees (card authorization page).
--     Owner decision 2026-12-06: the full card number is kept (AES-256-GCM, bound to the card id, revealed only with
--     crm.pii + reason, audited) and printed on the signed agreement. The CVV is never stored (PCI DSS 3.3.1).

CREATE TABLE client_service_info (
  lead_id uuid PRIMARY KEY REFERENCES leads(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  alternate_phone text CHECK (alternate_phone IS NULL OR alternate_phone ~ '^\+?[0-9 ()\-.]{7,20}$'),
  -- Section 2: estimated summary of current federal student loans
  new_program text CHECK (new_program IS NULL OR length(new_program) <= 120),
  estimated_term text CHECK (estimated_term IS NULL OR length(estimated_term) <= 60),
  estimated_new_payment_minor bigint CHECK (estimated_new_payment_minor IS NULL OR estimated_new_payment_minor >= 0),
  estimated_total_balance_minor bigint CHECK (estimated_total_balance_minor IS NULL OR estimated_total_balance_minor >= 0),
  loan_status text CHECK (loan_status IS NULL OR length(loan_status) <= 60),
  number_of_loans int CHECK (number_of_loans IS NULL OR number_of_loans BETWEEN 0 AND 200),
  -- Section 3: required paperwork information (SSN and date of birth live on the client record)
  id_number_enc text,                                  -- driver's licence / state ID number, encrypted
  id_last4 text CHECK (id_last4 IS NULL OR length(id_last4) BETWEEN 1 AND 4),
  id_state text CHECK (id_state IS NULL OR id_state ~ '^[A-Z]{2}$'),
  fsa_username text CHECK (fsa_username IS NULL OR length(fsa_username) <= 80),   -- the FSA password is never collected
  employer_name text CHECK (employer_name IS NULL OR length(employer_name) <= 120),
  employer_address text CHECK (employer_address IS NULL OR length(employer_address) <= 200),
  employer_phone text CHECK (employer_phone IS NULL OR employer_phone ~ '^\+?[0-9 ()\-.]{7,20}$'),
  family_size int CHECK (family_size IS NULL OR family_size BETWEEN 1 AND 30),
  marital_status text CHECK (marital_status IS NULL OR marital_status IN ('single','married','married_separated','divorced','widowed')),
  tax_filing_status text CHECK (tax_filing_status IS NULL OR tax_filing_status IN ('single','married_joint','married_separate','head_of_household','qualifying_surviving_spouse','not_filed')),
  income_documentation text CHECK (income_documentation IS NULL OR income_documentation IN ('paystubs','tax_return','no_income','other')),
  annual_income_minor bigint CHECK (annual_income_minor IS NULL OR annual_income_minor >= 0),
  pslf_candidate boolean,
  ref1_name text, ref1_phone text, ref1_address text, ref1_relationship text,
  ref2_name text, ref2_phone text, ref2_address text, ref2_relationship text,
  -- Exhibit A / draft schedule
  fee_total_minor bigint CHECK (fee_total_minor IS NULL OR fee_total_minor >= 0),
  monthly_assurance_fee_minor bigint NOT NULL DEFAULT 3000 CHECK (monthly_assurance_fee_minor >= 0),
  draft_schedule jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(draft_schedule) = 'array' AND jsonb_array_length(draft_schedule) <= 24),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((id_number_enc IS NULL) = (id_last4 IS NULL)),
  CHECK (coalesce(length(ref1_name), 0) <= 120 AND coalesce(length(ref2_name), 0) <= 120 AND coalesce(length(ref1_address), 0) <= 200
     AND coalesce(length(ref2_address), 0) <= 200 AND coalesce(length(ref1_relationship), 0) <= 60 AND coalesce(length(ref2_relationship), 0) <= 60
     AND (ref1_phone IS NULL OR ref1_phone ~ '^\+?[0-9 ()\-.]{7,20}$') AND (ref2_phone IS NULL OR ref2_phone ~ '^\+?[0-9 ()\-.]{7,20}$'))
);

CREATE TABLE client_payment_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  funding text NOT NULL CHECK (funding IN ('debit','credit')),
  brand text NOT NULL CHECK (brand IN ('visa','mastercard','amex','discover','other')),
  issuer text CHECK (issuer IS NULL OR length(issuer) <= 80),
  name_on_card text NOT NULL CHECK (length(name_on_card) BETWEEN 2 AND 120),
  pan_enc text NOT NULL,                                -- full card number, encrypted
  last4 text NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
  exp_month int NOT NULL CHECK (exp_month BETWEEN 1 AND 12),
  exp_year int NOT NULL CHECK (exp_year BETWEEN 2000 AND 2100),
  billing_line1 text NOT NULL CHECK (length(billing_line1) BETWEEN 2 AND 120),
  billing_line2 text CHECK (billing_line2 IS NULL OR length(billing_line2) <= 120),
  billing_city text NOT NULL CHECK (length(billing_city) BETWEEN 2 AND 80),
  billing_state text NOT NULL CHECK (billing_state ~ '^[A-Z]{2}$'),
  billing_postal_code text NOT NULL CHECK (billing_postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'),
  processor text, processor_token_ref text,             -- reserved for the payment processor's vault reference
  is_primary boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz, removed_by uuid REFERENCES users(id),
  -- no plain-text column may hold a card number (13–19 consecutive digits); the number lives only in pan_enc
  CHECK (NOT (coalesce(issuer,'') || ' ' || name_on_card || ' ' || billing_line1 || ' ' || coalesce(billing_line2,'') || ' ' || billing_city || ' ' || coalesce(processor_token_ref,'')) ~ '[0-9]{13,19}')
);
CREATE UNIQUE INDEX client_payment_cards_one_primary ON client_payment_cards (lead_id) WHERE is_primary AND removed_at IS NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['client_service_info','client_payment_cards'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;
