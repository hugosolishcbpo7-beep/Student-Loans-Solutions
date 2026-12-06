-- Invoices, credit notes, receipts and AR/AP per legal entity (blueprint §5.1).
-- Every invoice belongs to one legal entity's book and currency. Drafts are editable; issuing assigns a gap-free
-- number per entity and kind, after which amounts, lines, parties and currency are locked by the database.

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  business_id uuid REFERENCES businesses(id),
  direction text NOT NULL CHECK (direction IN ('receivable','payable')),      -- customer invoice / supplier bill
  kind text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice','credit_note')),
  original_invoice_id uuid REFERENCES invoices(id),                           -- credit notes only
  number text,                                                                -- assigned at issue
  counterparty_name text NOT NULL CHECK (length(trim(counterparty_name)) BETWEEN 1 AND 200),
  counterparty_email text CHECK (counterparty_email IS NULL OR length(counterparty_email) <= 254),
  lead_id uuid REFERENCES leads(id),
  account_id uuid REFERENCES accounts(id),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  issue_date date,
  due_date date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','void')),
  subtotal_minor bigint NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  issued_by uuid REFERENCES users(id), issued_at timestamptz,
  voided_by uuid REFERENCES users(id), voided_at timestamptz, void_reason text,
  CHECK (total_minor = subtotal_minor + tax_minor),
  CHECK ((kind = 'credit_note') = (original_invoice_id IS NOT NULL)),
  CHECK (status = 'draft' OR (number IS NOT NULL AND issue_date IS NOT NULL)),
  CHECK (due_date IS NULL OR issue_date IS NULL OR due_date >= issue_date)
);
CREATE UNIQUE INDEX invoices_number_uq ON invoices (legal_entity_id, number) WHERE number IS NOT NULL;
CREATE INDEX invoices_entity_status_idx ON invoices (legal_entity_id, direction, status);
CREATE INDEX invoices_original_idx ON invoices (original_invoice_id) WHERE original_invoice_id IS NOT NULL;

CREATE TABLE invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position int NOT NULL,
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
  quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  tax_label text CHECK (tax_label IS NULL OR length(tax_label) <= 60),
  tax_rate_bp int NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),  -- basis points: 725 = 7.25 %
  line_subtotal_minor bigint NOT NULL CHECK (line_subtotal_minor >= 0),
  line_tax_minor bigint NOT NULL CHECK (line_tax_minor >= 0),
  UNIQUE (invoice_id, position)
);

-- Gap-free numbering per entity and document type (row-locked at issue).
CREATE TABLE invoice_counters (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  series text NOT NULL CHECK (series IN ('INV','CN','BILL','DN')),
  next_number int NOT NULL DEFAULT 1 CHECK (next_number >= 1),
  PRIMARY KEY (legal_entity_id, series)
);

-- Receipts and bill payments are payments linked to the invoice they settle.
ALTER TABLE payments ADD COLUMN invoice_id uuid REFERENCES invoices(id);
CREATE INDEX payments_invoice_idx ON payments (invoice_id) WHERE invoice_id IS NOT NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['invoices','invoice_lines','invoice_counters'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;

-- Issued documents are locked: only the status (issued → void) and the void details may change afterwards.
CREATE OR REPLACE FUNCTION protect_issued_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'An issued invoice cannot be deleted; void it instead'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' THEN
    IF OLD.status = 'void' THEN RAISE EXCEPTION 'A void invoice cannot be changed'; END IF;
    IF (NEW.legal_entity_id, NEW.business_id, NEW.direction, NEW.kind, NEW.original_invoice_id, NEW.number, NEW.counterparty_name, NEW.counterparty_email,
        NEW.lead_id, NEW.account_id, NEW.currency, NEW.issue_date, NEW.due_date, NEW.subtotal_minor, NEW.tax_minor, NEW.total_minor, NEW.issued_by, NEW.issued_at)
       IS DISTINCT FROM
       (OLD.legal_entity_id, OLD.business_id, OLD.direction, OLD.kind, OLD.original_invoice_id, OLD.number, OLD.counterparty_name, OLD.counterparty_email,
        OLD.lead_id, OLD.account_id, OLD.currency, OLD.issue_date, OLD.due_date, OLD.subtotal_minor, OLD.tax_minor, OLD.total_minor, OLD.issued_by, OLD.issued_at)
      OR NEW.status NOT IN ('issued','void') THEN
      RAISE EXCEPTION 'An issued invoice is locked; issue a credit note or void it instead';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_protect_issued BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION protect_issued_invoice();

-- Lines may change only while their invoice is a draft (a cascade from deleting a draft finds no parent and is allowed).
CREATE OR REPLACE FUNCTION protect_issued_invoice_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM invoices WHERE id = coalesce(NEW.invoice_id, OLD.invoice_id);
  IF st IS NOT NULL AND st <> 'draft' THEN RAISE EXCEPTION 'Lines of an issued invoice are locked'; END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER invoice_lines_protect_issued BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION protect_issued_invoice_lines();
