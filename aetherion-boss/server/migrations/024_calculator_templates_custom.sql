-- 1. Student Loan Calculator facts on the client record (how the client files taxes, spouse income and federal loan debt,
--    state of residence), used by the repayment estimates.
-- 2. NSLDS loan-file import: the award id keeps a re-import from duplicating a loan; the interest balance is kept apart.
-- 3. Custom fields on more client-file tabs (Agreement Info, Debts/Loans, Budget lines).
-- 4. Agreement templates built in the Agreement Center (upload a PDF, place fields and signatures): language, document
--    type, origin; approved templates can no longer change.

ALTER TABLE client_service_info
  ADD COLUMN spouse_agi_minor bigint CHECK (spouse_agi_minor IS NULL OR spouse_agi_minor >= 0),
  ADD COLUMN spouse_federal_debt_minor bigint CHECK (spouse_federal_debt_minor IS NULL OR spouse_federal_debt_minor >= 0),
  ADD COLUMN residence_state text CHECK (residence_state IS NULL OR residence_state ~ '^[A-Z]{2}$'),
  ADD COLUMN custom jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom) = 'object');

ALTER TABLE client_debts
  ADD COLUMN nslds_award_id text CHECK (nslds_award_id IS NULL OR length(nslds_award_id) BETWEEN 1 AND 60),
  ADD COLUMN interest_balance_minor bigint CHECK (interest_balance_minor IS NULL OR interest_balance_minor >= 0),
  ADD COLUMN custom jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom) = 'object');
CREATE UNIQUE INDEX client_debts_nslds ON client_debts (lead_id, nslds_award_id) WHERE nslds_award_id IS NOT NULL;

-- Budget lines an administrator adds in System Designer are stored as form lines with an x_ key.
ALTER TABLE budget_items DROP CONSTRAINT IF EXISTS budget_items_form_key_check;
ALTER TABLE budget_items ADD CONSTRAINT budget_items_form_key_check CHECK (form_key IS NULL OR form_key IN (
  'net_income','alimony','child_support','rental_other_income','social_security','retirement_income',
  'housing','transportation','utilities','groceries','medical','miscellaneous') OR form_key ~ '^x_[a-z][a-z0-9_]{1,60}$');

ALTER TABLE agreement_templates
  ADD COLUMN language text NOT NULL DEFAULT 'en' CHECK (language IN ('en','es')),
  ADD COLUMN doc_type text NOT NULL DEFAULT 'service_agreement' CHECK (doc_type IN ('service_agreement','other')),
  ADD COLUMN origin text NOT NULL DEFAULT 'file' CHECK (origin IN ('file','builder'));

-- Once approved, a template's document and field map are frozen (packets reference them); only approved → retired and
-- name/language/type corrections are allowed. Drafts stay editable in the template builder.
CREATE OR REPLACE FUNCTION agreement_template_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Drafts, and retired versions no agreement was ever created from (the packet foreign key blocks the rest), may be deleted.
    IF OLD.status = 'approved' THEN RAISE EXCEPTION 'an approved agreement template cannot be deleted; retire it first'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.definition IS DISTINCT FROM OLD.definition OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
      OR NEW.source_sha256 IS DISTINCT FROM OLD.source_sha256 OR NEW.key IS DISTINCT FROM OLD.key OR NEW.version IS DISTINCT FROM OLD.version
      OR NEW.disclosures IS DISTINCT FROM OLD.disclosures) THEN
    RAISE EXCEPTION 'an approved agreement template cannot be changed; create a new version';
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN RAISE EXCEPTION 'a retired agreement template cannot be reactivated'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agreement_template_guard BEFORE UPDATE OR DELETE ON agreement_templates FOR EACH ROW EXECUTE FUNCTION agreement_template_guard();
