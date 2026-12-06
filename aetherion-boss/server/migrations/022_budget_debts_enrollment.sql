-- Client file screens: Monthly Budget Analysis form, debt "system fields", enrollment plans and custom payment dates.

-- Budget: the fixed budget form (one row per form line and client); free-form lines keep form_key NULL.
ALTER TABLE budget_items ADD COLUMN form_key text CHECK (form_key IS NULL OR form_key IN (
  'net_income','alimony','child_support','rental_other_income','social_security','retirement_income',
  'housing','transportation','utilities','groceries','medical','miscellaneous'));
CREATE UNIQUE INDEX budget_items_form_line ON budget_items (lead_id, form_key) WHERE form_key IS NOT NULL;

-- Debts: who owes it, last payment, and the litigation / power-of-attorney dates used in debt validation files.
ALTER TABLE client_debts
  ADD COLUMN whose_debt text NOT NULL DEFAULT 'applicant' CHECK (whose_debt IN ('applicant','co_applicant','joint')),
  ADD COLUMN third_party_account_last4 text CHECK (third_party_account_last4 IS NULL OR third_party_account_last4 ~ '^[0-9]{4}$'),
  ADD COLUMN last_payment_date date,
  ADD COLUMN has_summons boolean NOT NULL DEFAULT false,
  ADD COLUMN poa_sent_on date, ADD COLUMN summons_on date, ADD COLUMN court_on date, ADD COLUMN discovery_on date;

-- Enrollment: the base plan it was built from, custodial account, budget inclusion, and whether dates were set by hand.
ALTER TABLE program_enrollments
  ADD COLUMN plan_key text CHECK (plan_key IS NULL OR plan_key ~ '^[a-z][a-z0-9_]{1,60}$'),
  ADD COLUMN plan_name text CHECK (plan_name IS NULL OR length(plan_name) <= 120),
  ADD COLUMN custodial_account text CHECK (custodial_account IS NULL OR length(custodial_account) <= 80),
  ADD COLUMN include_in_budget boolean NOT NULL DEFAULT false,
  ADD COLUMN custom_dates boolean NOT NULL DEFAULT false;

-- System Designer: enrollment plans are configurable per tenant.
ALTER TABLE config_documents DROP CONSTRAINT IF EXISTS config_documents_kind_check;
ALTER TABLE config_documents ADD CONSTRAINT config_documents_kind_check CHECK (kind IN
  ('workspace','module','entity','form','workflow','branding','navigation','scene','report','dashboard','permission_profile','layout','tabs','plans'));
