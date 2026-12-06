-- Customization of built-in modules (System Designer, blueprint section 8):
--   layout: custom fields in sections on built-in modules (leads, accounts), validated by the server on every write;
--   tabs:   sidebar tab labels, order, grouping and visibility (presentation only; permissions are still enforced server-side).
ALTER TABLE config_documents DROP CONSTRAINT IF EXISTS config_documents_kind_check;
ALTER TABLE config_documents ADD CONSTRAINT config_documents_kind_check CHECK (kind IN
  ('workspace','module','entity','form','workflow','branding','navigation','scene','report','dashboard','permission_profile','layout','tabs'));

-- Leads already have custom jsonb (001). Accounts get the same.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';
