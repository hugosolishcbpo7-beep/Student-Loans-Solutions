-- Enrollment plans from 1 payment (paid in full) up to the plan maximum (owner request 2026-12-06: "it can be 1 time
-- payment in full or it can be 2 payments 3 payments and so on up to 24 monthly payments"). Was 3–84.
ALTER TABLE program_enrollments DROP CONSTRAINT IF EXISTS program_enrollments_term_months_check;
ALTER TABLE program_enrollments ADD CONSTRAINT program_enrollments_term_months_check CHECK (term_months BETWEEN 1 AND 84);
