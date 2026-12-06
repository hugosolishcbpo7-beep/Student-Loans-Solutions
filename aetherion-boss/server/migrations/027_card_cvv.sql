-- Card security code (CVV), owner decision 2026-12-06: collected on the Credit Card tab with the card, as in Forth CRM.
-- PCI DSS allows sensitive authentication data only BEFORE authorization (3.2.1, strongly encrypted, minimal retention)
-- and never after it (3.3.1). So the CVV is kept encrypted only until the card's first charge is approved, then erased
-- (cvv_enc = NULL) — recurring charges run on the card on file without the CVV. It is never printed on the agreement.
ALTER TABLE client_payment_cards
  ADD COLUMN cvv_enc text,
  ADD COLUMN cvv_erased_at timestamptz,
  ADD COLUMN first_charge_approved_at timestamptz,
  ADD COLUMN first_charge_approved_by uuid REFERENCES users(id);
