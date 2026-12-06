-- Enrollment payment method and recurring day (owner request 2026-12-06): when a client calls to change how or when they
-- pay, the agent switches the card/bank account and re-dates the remaining payments on the spot.
ALTER TABLE program_enrollments
  ADD COLUMN IF NOT EXISTS payment_card_id uuid REFERENCES client_payment_cards(id),
  ADD COLUMN IF NOT EXISTS payment_bank_id uuid REFERENCES client_bank_accounts(id),
  ADD COLUMN IF NOT EXISTS recurring_day int CHECK (recurring_day BETWEEN 1 AND 31);
ALTER TABLE program_enrollments DROP CONSTRAINT IF EXISTS program_enrollments_one_method;
ALTER TABLE program_enrollments ADD CONSTRAINT program_enrollments_one_method CHECK (payment_card_id IS NULL OR payment_bank_id IS NULL);
