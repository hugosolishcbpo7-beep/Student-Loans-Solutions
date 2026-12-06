-- Invoice PDFs and emailing. The PDF produced at issue is stored (encrypted, hashed) and its reference is locked:
-- the document sent to a customer is exactly the document on file. Documents issued before this migration may have
-- their PDF attached once; after that the reference can never change.
ALTER TABLE invoices ADD COLUMN document_id uuid REFERENCES documents(id), ADD COLUMN document_sha256 text;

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
    IF OLD.document_id IS NOT NULL AND (NEW.document_id, NEW.document_sha256) IS DISTINCT FROM (OLD.document_id, OLD.document_sha256) THEN
      RAISE EXCEPTION 'The PDF of an issued invoice is locked';
    END IF;
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE outbox_messages
  ADD COLUMN invoice_id uuid REFERENCES invoices(id),
  ADD COLUMN attachment_document_id uuid REFERENCES documents(id);
CREATE INDEX outbox_messages_invoice_idx ON outbox_messages (invoice_id) WHERE invoice_id IS NOT NULL;
