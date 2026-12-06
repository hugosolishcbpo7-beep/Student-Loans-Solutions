-- Entity-scoped finance access (blueprint §5.1 accountant/auditor access) and brand attribution of journal entries
-- (§5.2 business / vertical profitability).

-- Which brand (business identity) a journal entry belongs to; new payment postings inherit it from the payment.
-- Existing entries are immutable and are NOT updated: reports attribute older payment postings through their payment.
ALTER TABLE journal_entries ADD COLUMN business_id uuid REFERENCES businesses(id);
CREATE INDEX journal_entries_business_idx ON journal_entries (business_id);

-- Explicit, audited grants. A user with at least one active grant is RESTRICTED: finance data they can see or post is
-- limited to the granted entities' books (never the unattributed general book). Users without grants keep the access
-- their role gives them. Grants are revoked, never deleted.
CREATE TABLE entity_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  legal_entity_id uuid NOT NULL REFERENCES legal_entities(id),
  access text NOT NULL CHECK (access IN ('read','post')),        -- post includes read
  purpose text NOT NULL CHECK (length(trim(purpose)) BETWEEN 3 AND 300),
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX entity_access_grants_active_uq ON entity_access_grants (user_id, legal_entity_id) WHERE revoked_at IS NULL;
CREATE INDEX entity_access_grants_user_idx ON entity_access_grants (user_id) WHERE revoked_at IS NULL;
ALTER TABLE entity_access_grants ENABLE ROW LEVEL SECURITY; ALTER TABLE entity_access_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entity_access_grants USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant());
