-- Debt validation tracking per debt (Debt Validation files).
-- A validation request starts the collector's 30-day response window; the due date is derived, never typed.
ALTER TABLE client_debts ADD COLUMN validation_status text NOT NULL DEFAULT 'not_requested'
  CHECK (validation_status IN ('not_requested','requested','validated','not_validated','no_response'));
ALTER TABLE client_debts ADD COLUMN validation_requested_on date;
ALTER TABLE client_debts ADD COLUMN validation_due_on date GENERATED ALWAYS AS (validation_requested_on + 30) STORED;
ALTER TABLE client_debts ADD COLUMN validation_response_on date;
ALTER TABLE client_debts ADD COLUMN validation_notes text CHECK (validation_notes IS NULL OR length(validation_notes) <= 2000);
ALTER TABLE client_debts ADD CONSTRAINT client_debts_validation_dates CHECK (
  (validation_status = 'not_requested' OR validation_requested_on IS NOT NULL)
  AND (validation_status NOT IN ('validated','not_validated') OR validation_response_on IS NOT NULL)
  AND (validation_response_on IS NULL OR validation_requested_on IS NULL OR validation_response_on >= validation_requested_on));
CREATE INDEX client_debts_validation_due ON client_debts (validation_due_on) WHERE validation_status = 'requested';
