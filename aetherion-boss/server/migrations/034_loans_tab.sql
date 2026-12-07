-- Loans tab like Forth's "Retrieve Loans and Programs" (owner request 2026-12-06): every loan from the StudentAid.gov aid
-- file keeps its full NSLDS detail (type, school, dates, amount, disbursed, canceled, principal, interest, rate type, status
-- code and description, consolidation type), shown and editable on the Loans tab.
ALTER TABLE client_debts ADD COLUMN IF NOT EXISTS nslds jsonb CHECK (nslds IS NULL OR jsonb_typeof(nslds) = 'object');

-- "grid" settings: the columns of a client-file table (names, order, hidden) and its dropdown choices, set by the super
-- admin for everyone (System Designer document, versioned like tabs and layouts).
ALTER TABLE config_documents DROP CONSTRAINT IF EXISTS config_documents_kind_check;
ALTER TABLE config_documents ADD CONSTRAINT config_documents_kind_check CHECK (kind IN
  ('workspace','module','entity','form','workflow','branding','navigation','scene','report','dashboard','permission_profile','layout','tabs','plans','grid'));
