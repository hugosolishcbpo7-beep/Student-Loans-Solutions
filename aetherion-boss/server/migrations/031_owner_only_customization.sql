-- Customizing the system is for the super admin (the Platform Owner) only — owner decision 2026-12-06: "make sure the
-- system is fully customizable for the super admin that is me and only me". System Designer drafting/publishing and
-- agreement templates (placing fields, choosing what is required, approving) are removed from every tenant role.
-- The Platform Owner holds '*' and keeps everything. Roles keep all their other permissions.
UPDATE roles
   SET permissions = ARRAY(SELECT x FROM unnest(permissions) x WHERE x NOT IN ('designer.write', 'designer.publish', 'agreements.template'))
 WHERE tenant_id IS NOT NULL
   AND NOT ('*' = ANY (permissions))
   AND permissions && ARRAY['designer.write', 'designer.publish', 'agreements.template'];
