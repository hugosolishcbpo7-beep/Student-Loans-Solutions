-- Legal Entity and Portfolio Architecture (blueprint §2.2, §2.3, §5, §7.2).
-- A legal entity is distinct from a business identity/brand (businesses) and from a business unit (departments).
-- Nothing here infers ownership from names: entities, brand→entity links and ownership are configured explicitly.

CREATE TABLE legal_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  legal_name text NOT NULL CHECK (length(trim(legal_name)) BETWEEN 2 AND 200),
  legal_form text NOT NULL CHECK (legal_form IN ('llc','corporation','s_corporation','partnership','sole_proprietorship','nonprofit','trust','other')),
  jurisdiction_country char(2) NOT NULL CHECK (jurisdiction_country ~ '^[A-Z]{2}$'),
  jurisdiction_region text CHECK (jurisdiction_region IS NULL OR length(jurisdiction_region) <= 60),
  registration_number text CHECK (registration_number IS NULL OR length(registration_number) <= 60),
  tax_id_enc text,                 -- AES-256-GCM (AAD taxid:<entity id>); never returned in full by list/detail APIs
  tax_id_last4 text CHECK (tax_id_last4 IS NULL OR tax_id_last4 ~ '^[0-9A-Za-z]{1,4}$'),
  functional_currency char(3) NOT NULL CHECK (functional_currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month int NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX legal_entities_name_uq ON legal_entities (tenant_id, lower(legal_name));
ALTER TABLE legal_entities ENABLE ROW LEVEL SECURITY; ALTER TABLE legal_entities FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON legal_entities USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant());

-- Ownership / control / management between entities of the same tenant, with effective dates.
CREATE TABLE entity_relationships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  parent_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  child_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  kind text NOT NULL CHECK (kind IN ('owns','controls','manages')),
  ownership_pct numeric(7,4) CHECK (ownership_pct IS NULL OR (ownership_pct > 0 AND ownership_pct <= 100)),
  effective_from date NOT NULL DEFAULT current_date,
  effective_to date,
  notes text CHECK (notes IS NULL OR length(notes) <= 1000),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_entity_id <> child_entity_id),
  CHECK ((kind = 'owns') = (ownership_pct IS NOT NULL)),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX entity_relationships_child_idx ON entity_relationships (child_entity_id);
ALTER TABLE entity_relationships ENABLE ROW LEVEL SECURITY; ALTER TABLE entity_relationships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entity_relationships USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant());

-- Both ends in the relationship's tenant; no ownership/control cycles; active ownership of a child never exceeds 100 %.
-- (Plain RAISE = SQLSTATE P0001: the API returns these user-facing messages as 422 rule_violation.)
CREATE OR REPLACE FUNCTION check_entity_relationship() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bad int; total numeric;
BEGIN
  SELECT count(*) INTO bad FROM legal_entities WHERE id IN (NEW.parent_entity_id, NEW.child_entity_id) AND tenant_id = NEW.tenant_id;
  IF bad <> 2 THEN RAISE EXCEPTION 'Both entities must belong to the same tenant'; END IF;
  IF NEW.kind IN ('owns','controls') AND EXISTS (
    WITH RECURSIVE up(id) AS (
      SELECT parent_entity_id FROM entity_relationships
       WHERE child_entity_id = NEW.parent_entity_id AND kind IN ('owns','controls') AND id <> NEW.id AND (effective_to IS NULL OR effective_to >= current_date)
      UNION
      SELECT r.parent_entity_id FROM entity_relationships r JOIN up ON r.child_entity_id = up.id
       WHERE r.kind IN ('owns','controls') AND r.id <> NEW.id AND (r.effective_to IS NULL OR r.effective_to >= current_date))
    SELECT 1 FROM up WHERE id = NEW.child_entity_id)
  THEN RAISE EXCEPTION 'This relationship would create an ownership/control cycle'; END IF;
  IF NEW.kind = 'owns' THEN
    SELECT coalesce(sum(ownership_pct), 0) INTO total FROM entity_relationships
     WHERE child_entity_id = NEW.child_entity_id AND kind = 'owns' AND id <> NEW.id
       AND daterange(effective_from, coalesce(effective_to, 'infinity'::date), '[]') && daterange(NEW.effective_from, coalesce(NEW.effective_to, 'infinity'::date), '[]');
    IF total + NEW.ownership_pct > 100 THEN RAISE EXCEPTION 'Recorded ownership of this entity would exceed 100%% (% %% already recorded)', total; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER entity_relationship_check BEFORE INSERT OR UPDATE ON entity_relationships FOR EACH ROW EXECUTE FUNCTION check_entity_relationship();

-- Brand → operating legal entity (explicit; NULL = not yet assigned).
ALTER TABLE businesses ADD COLUMN legal_entity_id uuid REFERENCES legal_entities(id);

-- Separate books per legal entity. legal_entity_id NULL = the tenant's general book (existing records).
ALTER TABLE ledger_accounts ADD COLUMN legal_entity_id uuid REFERENCES legal_entities(id);
ALTER TABLE ledger_accounts DROP CONSTRAINT ledger_accounts_tenant_id_code_key;
CREATE UNIQUE INDEX ledger_accounts_book_code_uq ON ledger_accounts (tenant_id, coalesce(legal_entity_id, '00000000-0000-0000-0000-000000000000'::uuid), code);
ALTER TABLE journal_entries ADD COLUMN legal_entity_id uuid REFERENCES legal_entities(id);
CREATE INDEX journal_entries_entity_idx ON journal_entries (legal_entity_id);

-- A journal line may only post to an account of its entry's own book.
CREATE OR REPLACE FUNCTION check_line_book() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM journal_entries e JOIN ledger_accounts a ON a.id = NEW.account_id
                  WHERE e.id = NEW.entry_id AND a.legal_entity_id IS NOT DISTINCT FROM e.legal_entity_id) THEN
    RAISE EXCEPTION 'A journal line must post to an account in its entry''s own book (legal entity)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_line_book_check BEFORE INSERT OR UPDATE ON journal_lines FOR EACH ROW EXECUTE FUNCTION check_line_book();

-- Payments belong to a legal entity's book; intercompany payments name the counterparty entity.
ALTER TABLE payments
  ADD COLUMN legal_entity_id uuid REFERENCES legal_entities(id),
  ADD COLUMN business_id uuid REFERENCES businesses(id),
  ADD COLUMN counterparty_entity_id uuid REFERENCES legal_entities(id),
  ADD CONSTRAINT payments_intercompany_distinct CHECK (counterparty_entity_id IS NULL OR counterparty_entity_id IS DISTINCT FROM legal_entity_id);
CREATE INDEX payments_entity_idx ON payments (legal_entity_id);
