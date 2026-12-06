-- The agent a client is assigned to signs the service agreement for the company. That agent may be a platform-level
-- account (e.g. the platform owner working inside the company), whose user row is not visible under the company's
-- row-level security. This narrow lookup returns ONLY the id and display name of the active user a client is assigned
-- to, and only for a client the caller can already see (same tenant, or platform scope). Nothing else about users is exposed.
CREATE OR REPLACE FUNCTION lead_assigned_agent(p_lead uuid)
RETURNS TABLE (id uuid, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.display_name
    FROM leads l JOIN users u ON u.id = l.owner_user_id
   WHERE l.id = p_lead AND u.status = 'active' AND (app_platform() OR l.tenant_id = app_tenant())
$$;
REVOKE ALL ON FUNCTION lead_assigned_agent(uuid) FROM PUBLIC;
