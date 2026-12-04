-- Tighten universal configuration publication guarantees.
-- Platform templates are readable to authenticated tenant members, but only
-- platform Super Admin may mutate platform-owned records. Published snapshots
-- and configuration audit entries are append-only.

DROP POLICY IF EXISTS content_templates_tenant_isolation ON platform.content_templates;
CREATE POLICY content_templates_read_scope ON platform.content_templates
  FOR SELECT USING (
    (tenant_id IS NULL AND (
      platform.is_platform_super_admin()
      OR (
        platform.current_tenant_id() IS NOT NULL
        AND platform.is_active_tenant_member(platform.current_tenant_id())
      )
    ))
    OR (
      tenant_id = platform.current_tenant_id()
      AND platform.is_active_tenant_member(tenant_id)
    )
  );

CREATE POLICY content_templates_insert_scope ON platform.content_templates
  FOR INSERT WITH CHECK (
    (tenant_id IS NULL AND platform.is_platform_super_admin())
    OR (tenant_id = platform.current_tenant_id() AND platform.is_active_tenant_member(tenant_id))
  );

CREATE POLICY content_templates_update_scope ON platform.content_templates
  FOR UPDATE USING (
    (tenant_id IS NULL AND platform.is_platform_super_admin())
    OR (tenant_id = platform.current_tenant_id() AND platform.is_active_tenant_member(tenant_id))
  ) WITH CHECK (
    (tenant_id IS NULL AND platform.is_platform_super_admin())
    OR (tenant_id = platform.current_tenant_id() AND platform.is_active_tenant_member(tenant_id))
  );

CREATE POLICY content_templates_delete_scope ON platform.content_templates
  FOR DELETE USING (
    (tenant_id IS NULL AND platform.is_platform_super_admin())
    OR (tenant_id = platform.current_tenant_id() AND platform.is_active_tenant_member(tenant_id))
  );

CREATE OR REPLACE FUNCTION platform.reject_immutable_configuration_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; create a new version instead', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS configuration_versions_immutable ON platform.configuration_versions;
CREATE TRIGGER configuration_versions_immutable
BEFORE UPDATE OR DELETE ON platform.configuration_versions
FOR EACH ROW EXECUTE FUNCTION platform.reject_immutable_configuration_change();

DROP TRIGGER IF EXISTS configuration_audit_immutable ON platform.configuration_audit;
CREATE TRIGGER configuration_audit_immutable
BEFORE UPDATE OR DELETE ON platform.configuration_audit
FOR EACH ROW EXECUTE FUNCTION platform.reject_immutable_configuration_change();

REVOKE UPDATE, DELETE ON platform.configuration_versions FROM aetherion_runtime;
REVOKE UPDATE, DELETE ON platform.configuration_audit FROM aetherion_runtime;

COMMENT ON TABLE platform.configuration_versions IS
  'Immutable published snapshots enforced by database trigger and runtime grants.';
COMMENT ON TABLE platform.configuration_audit IS
  'Append-only configuration lifecycle audit evidence enforced by database trigger and runtime grants.';
