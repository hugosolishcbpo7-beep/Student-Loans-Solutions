-- Sun Studio integration boundary (Blueprint §10, §12).
-- Aetherion must not duplicate Sun Studio. This migration removes the Aetherion-side copies:
--   * chronos_memory  → removed. CHRONOS (existing, D:\AI) owns memory; Aetherion requests it via the gateway.
--   * ai_agents       → becomes sunstudio_agent_grants: Aetherion does not define agents; it grants EXISTING
--                       AI Swarm agents (discovered from Helios) access to specific Aetherion business tools per tenant.
-- Added: integration_tokens — short-lived, per-task capability tokens Helios agents use to call back into Aetherion.

DROP TABLE IF EXISTS chronos_memory;

ALTER TABLE ai_agents RENAME TO sunstudio_agent_grants;
ALTER INDEX ai_agents_key_uq RENAME TO sunstudio_agent_grants_key_uq;
ALTER TABLE sunstudio_agent_grants RENAME COLUMN key TO agent_key;
ALTER TABLE sunstudio_agent_grants RENAME COLUMN name TO agent_name;
ALTER TABLE sunstudio_agent_grants RENAME COLUMN purpose TO agent_role;
ALTER TABLE sunstudio_agent_grants DROP COLUMN memory_policy;
ALTER TABLE sunstudio_agent_grants DROP COLUMN max_output_tokens;
ALTER TABLE sunstudio_agent_grants ADD COLUMN source text NOT NULL DEFAULT 'discovered' CHECK (source IN ('discovered','manual'));
ALTER TABLE sunstudio_agent_grants ADD COLUMN last_seen_at timestamptz;
DELETE FROM sunstudio_agent_grants;  -- earlier builds seeded Aetherion-defined agents; those were duplicates

ALTER TABLE ai_tasks DROP CONSTRAINT ai_tasks_status_check;
ALTER TABLE ai_tasks ADD CONSTRAINT ai_tasks_status_check CHECK (status IN
  ('dispatching','submitted','running','succeeded','failed','denied','pending_approval','unavailable'));
ALTER TABLE ai_tasks ADD COLUMN instruction text;
ALTER TABLE ai_tasks ADD COLUMN helios_task_id text;
ALTER TABLE ai_tasks ADD COLUMN tool_calls jsonb NOT NULL DEFAULT '[]';
ALTER TABLE ai_tasks ALTER COLUMN tool DROP NOT NULL;

CREATE TABLE integration_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  ai_task_id uuid NOT NULL REFERENCES ai_tasks(id),
  token_hash text NOT NULL UNIQUE,
  agent_key text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  user_permissions text[] NOT NULL,      -- snapshot: agents can never exceed the requesting user
  tools text[] NOT NULL,                 -- intersection of agent grant and request
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE integration_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON integration_tokens USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant());

-- Platform-level grants (tenant_id NULL) remain visible to tenants; re-create policy for renamed table name list
DROP POLICY tenant_isolation ON sunstudio_agent_grants;
CREATE POLICY tenant_isolation ON sunstudio_agent_grants USING (app_platform() OR tenant_id = app_tenant() OR tenant_id IS NULL)
  WITH CHECK (app_platform() OR tenant_id = app_tenant());
