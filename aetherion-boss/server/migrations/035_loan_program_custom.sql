-- Fields the super admin creates on "Calculated Consolidation Loan Programs" (⚙ Customize → + New field, owner request
-- 2026-12-07): each program row keeps the values typed in them. Recalculating a program never clears them.
ALTER TABLE client_loan_programs ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
