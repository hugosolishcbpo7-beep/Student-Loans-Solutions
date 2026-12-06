-- Live signing progress (owner request 2026-12-06): while the client is on the signing page, staff see how far they got —
-- signature adopted, which "Sign Here" / "Initial Here" fields are placed — so they can guide the client to finish.
-- This is guidance only, not evidence: nothing is signed until the client selects Finish Document (agreement_signature_marks).
ALTER TABLE agreement_signers
  ADD COLUMN IF NOT EXISTS progress jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS progress_at timestamptz;
