-- Loans typed in by hand with only an Amount (no principal or interest) were saved with a $0 balance, so the Loans tab
-- totals showed $0.00 and Retrieve Loans and Programs found no loans (owner report 2026-12-07). The Amount is the balance
-- of those loans: set it once. Only open, hand-entered loans (not from the aid file) whose balance is 0 are touched.
UPDATE client_debts
   SET current_balance_minor = (nslds->>'amount_minor')::bigint, updated_at = now()
 WHERE kind LIKE 'student_loan%'
   AND nslds IS NOT NULL AND nslds_award_id IS NULL
   AND status = 'pending_review' AND current_balance_minor = 0
   AND coalesce((nslds->>'principal_minor')::bigint, 0) + coalesce((nslds->>'interest_minor')::bigint, 0) = 0
   AND coalesce((nslds->>'amount_minor')::bigint, 0) > 0;
