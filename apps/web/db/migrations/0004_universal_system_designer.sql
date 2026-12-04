-- Universal Aetherion BOSS configuration model.
-- PostgreSQL 16+. Additive migration; preserves all earlier migration history.
-- Tenant-owned configuration and platform templates share schemas but never ownership.

CREATE TABLE platform.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  business_unit_id uuid,
  workspace_key varchar(100) NOT NULL CHECK (workspace_key ~ '^[a-z][a-z0-9_-]*$'),
  display_name varchar(180) NOT NULL,
  description text,
  status varchar(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','inactive','archived')),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  created_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (business_unit_id, tenant_id)
    REFERENCES platform.business_units(id, tenant_id) ON DELETE RESTRICT,
  CHECK ((tenant_id IS NULL AND business_unit_id IS NULL) OR tenant_id IS NOT NULL)
);
CREATE UNIQUE INDEX workspaces_platform_key_uq ON platform.workspaces(workspace_key) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX workspaces_tenant_key_uq ON platform.workspaces(tenant_id, workspace_key) WHERE tenant_id IS NOT NULL;

CREATE TABLE platform.workspace_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  parent_module_id uuid,
  module_key varchar(100) NOT NULL CHECK (module_key ~ '^[a-z][a-z0-9_-]*$'),
  display_name varchar(180) NOT NULL,
  module_type varchar(20) NOT NULL DEFAULT 'module' CHECK (module_type IN ('module','submodule','navigation')),
  route_path varchar(240),
  sort_order integer NOT NULL DEFAULT 0,
  enabled boolean NOT NULL DEFAULT true,
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(configuration) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_module_id, tenant_id) REFERENCES platform.workspace_modules(id, tenant_id) ON DELETE CASCADE,
  UNIQUE (id, tenant_id),
  UNIQUE (workspace_id, module_key)
);

CREATE TABLE platform.custom_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  entity_key varchar(100) NOT NULL CHECK (entity_key ~ '^[a-z][a-z0-9_]*$'),
  display_name varchar(180) NOT NULL,
  plural_name varchar(180) NOT NULL,
  description text,
  storage_strategy varchar(20) NOT NULL DEFAULT 'jsonb' CHECK (storage_strategy IN ('jsonb','relational')),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, workspace_id, entity_key),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE platform.custom_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  entity_id uuid NOT NULL,
  field_key varchar(100) NOT NULL CHECK (field_key ~ '^[a-z][a-z0-9_]*$'),
  display_name varchar(180) NOT NULL,
  field_type varchar(24) NOT NULL CHECK (field_type IN ('text','long_text','number','currency','percentage','date','datetime','email','phone','address','dropdown','multi_select','checkbox','radio','file','relationship','calculated','sensitive')),
  description text,
  required boolean NOT NULL DEFAULT false,
  default_value jsonb,
  validation_rules jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(validation_rules) = 'object'),
  visibility_rules jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(visibility_rules) = 'object'),
  edit_permission_key varchar(120),
  searchable boolean NOT NULL DEFAULT false,
  reportable boolean NOT NULL DEFAULT false,
  sensitive boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (entity_id, field_key),
  FOREIGN KEY (entity_id, tenant_id) REFERENCES platform.custom_entities(id, tenant_id) ON DELETE CASCADE,
  CHECK (NOT sensitive OR field_type = 'sensitive')
);

CREATE TABLE platform.record_layouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  entity_id uuid,
  layout_key varchar(100) NOT NULL,
  layout_kind varchar(24) NOT NULL CHECK (layout_kind IN ('form','record','list','kanban','detail')),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, workspace_id, layout_key),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, tenant_id) REFERENCES platform.custom_entities(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE platform.pipelines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  pipeline_key varchar(100) NOT NULL,
  display_name varchar(180) NOT NULL,
  entity_id uuid,
  is_default boolean NOT NULL DEFAULT false,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, workspace_id, pipeline_key),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, tenant_id) REFERENCES platform.custom_entities(id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE platform.pipeline_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  pipeline_id uuid NOT NULL,
  stage_key varchar(100) NOT NULL,
  display_name varchar(180) NOT NULL,
  sort_order integer NOT NULL,
  is_terminal boolean NOT NULL DEFAULT false,
  entry_rules jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(entry_rules) = 'object'),
  exit_rules jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(exit_rules) = 'object'),
  required_fields jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(required_fields) = 'array'),
  required_documents jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(required_documents) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (pipeline_id, stage_key),
  FOREIGN KEY (pipeline_id, tenant_id) REFERENCES platform.pipelines(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE platform.pipeline_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  pipeline_id uuid NOT NULL,
  from_stage_id uuid NOT NULL,
  to_stage_id uuid NOT NULL,
  transition_key varchar(100) NOT NULL,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(conditions) = 'object'),
  required_permission_key varchar(120),
  requires_approval boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (pipeline_id, transition_key),
  FOREIGN KEY (pipeline_id, tenant_id) REFERENCES platform.pipelines(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (from_stage_id, tenant_id) REFERENCES platform.pipeline_stages(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (to_stage_id, tenant_id) REFERENCES platform.pipeline_stages(id, tenant_id) ON DELETE CASCADE,
  CHECK (from_stage_id <> to_stage_id)
);

CREATE TABLE platform.workflow_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  workflow_key varchar(100) NOT NULL,
  display_name varchar(180) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','archived')),
  current_version integer NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, workspace_id, workflow_key),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE platform.workflow_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workflow_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  definition_sha256 char(64) NOT NULL CHECK (definition_sha256 ~ '^[a-f0-9]{64}$'),
  published_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (workflow_id, version),
  FOREIGN KEY (workflow_id, tenant_id) REFERENCES platform.workflow_definitions(id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE platform.workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workflow_version_id uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','waiting','succeeded','failed','cancelled')),
  subject_type varchar(100),
  subject_id uuid,
  input jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(input) = 'object'),
  output jsonb,
  error_code varchar(100),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workflow_version_id, tenant_id) REFERENCES platform.workflow_versions(id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE platform.dashboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  dashboard_key varchar(100) NOT NULL,
  display_name varchar(180) NOT NULL,
  audience_scope varchar(20) NOT NULL DEFAULT 'user' CHECK (audience_scope IN ('user','role','department','tenant')),
  audience_id uuid,
  definition jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(definition) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, workspace_id, dashboard_key, audience_scope, audience_id),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE platform.dashboard_widgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  dashboard_id uuid NOT NULL,
  widget_key varchar(100) NOT NULL,
  widget_type varchar(40) NOT NULL,
  data_source varchar(120) NOT NULL,
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(configuration) = 'object'),
  layout jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(layout) = 'object'),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dashboard_id, widget_key),
  FOREIGN KEY (dashboard_id, tenant_id) REFERENCES platform.dashboards(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE platform.saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  entity_id uuid,
  owner_user_id uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  view_key varchar(100) NOT NULL,
  display_name varchar(180) NOT NULL,
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, workspace_id, view_key, owner_user_id),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id, tenant_id) REFERENCES platform.custom_entities(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE platform.report_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL,
  report_key varchar(100) NOT NULL,
  display_name varchar(180) NOT NULL,
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  sensitivity varchar(16) NOT NULL DEFAULT 'standard' CHECK (sensitivity IN ('standard','restricted','financial')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, workspace_id, report_key),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE platform.content_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid,
  template_key varchar(120) NOT NULL,
  template_kind varchar(24) NOT NULL CHECK (template_kind IN ('document','notification','email','sms','communication','report','workspace')),
  display_name varchar(180) NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE,
  CHECK ((tenant_id IS NULL AND workspace_id IS NULL) OR tenant_id IS NOT NULL)
);
CREATE UNIQUE INDEX content_templates_platform_key_uq ON platform.content_templates(template_key, template_kind) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX content_templates_tenant_key_uq ON platform.content_templates(tenant_id, template_key, template_kind) WHERE tenant_id IS NOT NULL;

CREATE TABLE platform.configuration_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid,
  configuration_key varchar(120) NOT NULL,
  configuration_kind varchar(40) NOT NULL,
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  validation jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(validation) = 'object'),
  created_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE,
  CHECK ((tenant_id IS NULL AND workspace_id IS NULL) OR tenant_id IS NOT NULL)
);

CREATE TABLE platform.configuration_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  workspace_id uuid,
  configuration_key varchar(120) NOT NULL,
  configuration_kind varchar(40) NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 char(64) NOT NULL CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  published_by uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  published_at timestamptz NOT NULL DEFAULT now(),
  restored_from_version_id uuid REFERENCES platform.configuration_versions(id) ON DELETE RESTRICT,
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, configuration_key, configuration_kind, version),
  FOREIGN KEY (workspace_id, tenant_id) REFERENCES platform.workspaces(id, tenant_id) ON DELETE CASCADE,
  CHECK ((tenant_id IS NULL AND workspace_id IS NULL) OR tenant_id IS NOT NULL)
);

CREATE TABLE platform.configuration_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES platform.tenants(id) ON DELETE RESTRICT,
  actor_id uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  configuration_key varchar(120) NOT NULL,
  configuration_kind varchar(40) NOT NULL,
  action varchar(24) NOT NULL CHECK (action IN ('drafted','validated','published','restored','cloned','archived')),
  version_id uuid REFERENCES platform.configuration_versions(id) ON DELETE RESTRICT,
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT now()
);

-- Configuration is tenant-scoped. Platform templates are visible to authenticated
-- members but writable only by a platform super administrator. Application-level
-- permission checks remain mandatory for every mutation.
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'workspaces','workspace_modules','custom_entities','custom_fields','record_layouts',
    'pipelines','pipeline_stages','pipeline_transitions','workflow_definitions',
    'workflow_versions','workflow_runs','dashboards','dashboard_widgets','saved_views',
    'report_definitions','content_templates','configuration_drafts','configuration_versions',
    'configuration_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE platform.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE platform.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON platform.%I USING (
        (tenant_id IS NULL AND platform.is_platform_super_admin())
        OR (tenant_id = platform.current_tenant_id()
            AND platform.is_active_tenant_member(tenant_id))
      ) WITH CHECK (
        (tenant_id IS NULL AND platform.is_platform_super_admin())
        OR (tenant_id = platform.current_tenant_id()
            AND platform.is_active_tenant_member(tenant_id))
      )',
      table_name || '_tenant_isolation', table_name
    );
  END LOOP;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      platform.workspaces, platform.workspace_modules, platform.custom_entities,
      platform.custom_fields, platform.record_layouts, platform.pipelines,
      platform.pipeline_stages, platform.pipeline_transitions,
      platform.workflow_definitions, platform.workflow_versions, platform.workflow_runs,
      platform.dashboards, platform.dashboard_widgets, platform.saved_views,
      platform.report_definitions, platform.content_templates,
      platform.configuration_drafts, platform.configuration_versions,
      platform.configuration_audit TO aetherion_runtime;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA platform TO aetherion_runtime;
  END IF;
END $$;

COMMENT ON TABLE platform.configuration_versions IS
  'Immutable published snapshots. Updates and deletes are denied to application roles by policy and repository contract.';
