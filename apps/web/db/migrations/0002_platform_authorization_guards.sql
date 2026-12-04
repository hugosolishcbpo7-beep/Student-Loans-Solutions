-- Authorization hardening for the first-party platform core.
-- Never edit an applied migration; this file adds guards to 0001.

CREATE OR REPLACE FUNCTION platform.enforce_platform_role_assignment_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  assigned_key varchar(80);
  assigned_scope varchar(16);
  assigned_tenant uuid;
BEGIN
  SELECT role_key, role_scope, tenant_id
    INTO assigned_key, assigned_scope, assigned_tenant
    FROM platform.roles WHERE id = NEW.role_id;
  IF NOT FOUND OR assigned_key <> 'super_admin'
     OR assigned_scope <> 'platform' OR assigned_tenant IS NOT NULL THEN
    RAISE EXCEPTION 'Only the platform super_admin role may be assigned as a platform role';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_role_assignment_scope_guard ON platform.platform_role_assignments;
CREATE TRIGGER platform_role_assignment_scope_guard
BEFORE INSERT OR UPDATE OF role_id ON platform.platform_role_assignments
FOR EACH ROW EXECUTE FUNCTION platform.enforce_platform_role_assignment_scope();

REVOKE ALL ON FUNCTION platform.is_active_tenant_member(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.is_platform_super_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.enforce_tenant_membership_role_scope() FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.enforce_platform_role_assignment_scope() FROM PUBLIC;

-- The production role is provisioned separately. Default privileges in the
-- provisioning script grant these functions to aetherion_runtime before this
-- migration runs; this block also supports a database that is provisioned later.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_runtime') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION platform.is_active_tenant_member(uuid) TO aetherion_runtime';
    EXECUTE 'GRANT EXECUTE ON FUNCTION platform.is_platform_super_admin() TO aetherion_runtime';
  END IF;
END;
$$;

ALTER TABLE platform.platform_role_assignments ENABLE ROW LEVEL SECURITY;
CREATE POLICY platform_assignment_admin_only ON platform.platform_role_assignments
  USING (platform.is_platform_super_admin())
  WITH CHECK (platform.is_platform_super_admin());

-- Trace each legacy PocketBase record to its first-party target. Source data
-- must remain read-only and intact through export, import, and reconciliation.
CREATE TABLE IF NOT EXISTS platform.legacy_record_map (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  source_system varchar(40) NOT NULL,
  source_collection varchar(100) NOT NULL,
  source_record_id varchar(160) NOT NULL,
  target_schema varchar(80) NOT NULL,
  target_table varchar(100) NOT NULL,
  target_record_id uuid NOT NULL,
  source_payload_sha256 char(64) CHECK (
    source_payload_sha256 IS NULL OR source_payload_sha256 ~ '^[a-f0-9]{64}$'
  ),
  imported_at timestamptz NOT NULL DEFAULT now(),
  reconciled_at timestamptz,
  reconciliation_status varchar(20) NOT NULL DEFAULT 'pending'
    CHECK (reconciliation_status IN ('pending','matched','exception','rejected')),
  reconciliation_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_system, source_collection, source_record_id),
  UNIQUE (tenant_id, target_schema, target_table, target_record_id)
);
CREATE INDEX IF NOT EXISTS legacy_record_map_tenant_status_idx
  ON platform.legacy_record_map (tenant_id, reconciliation_status, imported_at);
ALTER TABLE platform.legacy_record_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.legacy_record_map FORCE ROW LEVEL SECURITY;
CREATE POLICY legacy_record_map_tenant_scope ON platform.legacy_record_map
  USING (
    tenant_id = platform.current_tenant_id()
    AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin())
  )
  WITH CHECK (
    tenant_id = platform.current_tenant_id()
    AND (platform.is_active_tenant_member(tenant_id) OR platform.is_platform_super_admin())
  );
COMMENT ON TABLE platform.legacy_record_map IS
  'Auditable source-to-target mapping for legacy record migration. Never delete source data as part of import.';
