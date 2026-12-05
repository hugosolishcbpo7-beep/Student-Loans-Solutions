-- Integrity corrections: billing ↔ finance ledger, primary bank account rule, SMS confidentiality in history.

-- ───── Billing: a fee is collected only through a real payment record that moves through the finance ledger ─────
ALTER TABLE settlement_offers ADD COLUMN fee_payment_id uuid REFERENCES payments(id);
CREATE UNIQUE INDEX settlement_offers_fee_payment_uq ON settlement_offers (fee_payment_id) WHERE fee_payment_id IS NOT NULL;
ALTER TABLE settlement_offers ADD CONSTRAINT settlement_fee_payment_after_first_payment
  CHECK (fee_payment_id IS NULL OR (status = 'accepted' AND first_payment_made_on IS NOT NULL));
-- fee_collected_at is now set only by the payment workflow (payment settled); it must point at a payment.
ALTER TABLE settlement_offers ADD CONSTRAINT settlement_fee_collected_needs_payment
  CHECK (fee_collected_at IS NULL OR fee_payment_id IS NOT NULL) NOT VALID;   -- rows collected before this migration are kept as-is

-- ───── Bank accounts: whenever a client has active accounts, exactly one is primary (checked at commit) ─────
CREATE FUNCTION check_primary_bank_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lid uuid := coalesce(NEW.lead_id, OLD.lead_id); active int; prim int;
BEGIN
  SELECT count(*) FILTER (WHERE removed_at IS NULL), count(*) FILTER (WHERE removed_at IS NULL AND is_primary)
    INTO active, prim FROM client_bank_accounts WHERE lead_id = lid;
  IF active > 0 AND prim <> 1 THEN
    RAISE EXCEPTION 'client % must have exactly one primary bank account (has % of % active)', lid, prim, active USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER client_bank_accounts_primary AFTER INSERT OR UPDATE OR DELETE ON client_bank_accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_primary_bank_account();
-- Repair any client left without a primary account by an earlier removal: promote the newest active account.
UPDATE client_bank_accounts b SET is_primary = true FROM (
  SELECT DISTINCT ON (lead_id) id FROM client_bank_accounts a WHERE removed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM client_bank_accounts p WHERE p.lead_id = a.lead_id AND p.removed_at IS NULL AND p.is_primary)
  ORDER BY lead_id, created_at DESC) x WHERE b.id = x.id;

-- ───── SMS confidentiality: history keeps references, never message text ─────
-- Earlier SMS history rows embedded the text after "): ". The text is preserved, encrypted, in outbox_messages.
UPDATE activities SET body = substring(body FROM '^(SMS to [^ ]+ \([^)]*\))') || ' — message text is stored encrypted in the outbox'
  WHERE kind = 'sms' AND actor_type = 'user' AND body ~ '^SMS to [^ ]+ \([^)]*\): ';
