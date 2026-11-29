/// <reference path="../pb_data/types.d.ts" />

// Additive, server-managed System Designer schema.
// Every collection is superuser-only at the PocketBase rule layer. Application
// routes must authenticate the caller and enforce the configured Super Admin
// identity before using the server-side PocketBase admin client.
// The legacy CRM collections and all existing customer/agreement records remain
// untouched. Rollback deliberately retains configuration and execution history.
migrate((app) => {
  const serverOnly = {
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
  };

  const definitions = [
    {
      name: "system_modules",
      fields: [
        { name: "module_key", type: "text", required: true, max: 100 },
        { name: "label", type: "text", required: true, max: 120 },
        { name: "description", type: "text", max: 1000 },
        { name: "icon", type: "text", max: 80 },
        { name: "sort_order", type: "number", min: 0 },
        { name: "enabled", type: "bool" },
        { name: "hidden", type: "bool" },
        { name: "archived", type: "bool" },
        { name: "workspace", type: "text", max: 100 },
        { name: "parent_module", type: "text", max: 100 },
        { name: "allowed_roles", type: "json" },
        { name: "relationships", type: "json" },
        { name: "settings", type: "json" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_modules_key ON system_modules (module_key)"],
    },
    {
      name: "system_custom_fields",
      fields: [
        { name: "field_key", type: "text", required: true, max: 100 },
        { name: "module_key", type: "text", required: true, max: 100 },
        { name: "label", type: "text", required: true, max: 160 },
        { name: "field_type", type: "select", required: true, maxSelect: 1, values: ["text", "long_text", "number", "currency", "percent", "date", "datetime", "email", "phone", "address", "dropdown", "multiselect", "checkbox", "radio", "yes_no", "file", "calculated", "relationship"] },
        { name: "help_text", type: "text", max: 1000 },
        { name: "default_value", type: "json" },
        { name: "validation", type: "json" },
        { name: "visibility", type: "json" },
        { name: "permissions", type: "json" },
        { name: "sensitive", type: "bool" },
        { name: "required", type: "bool" },
        { name: "sort_order", type: "number", min: 0 },
        { name: "section_key", type: "text", max: 100 },
        { name: "options", type: "json" },
        { name: "calculation", type: "json" },
        { name: "relationship", type: "json" },
        { name: "enabled", type: "bool" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_custom_fields_key ON system_custom_fields (module_key, field_key)"],
    },
    {
      name: "system_layouts",
      fields: [
        { name: "layout_key", type: "text", required: true, max: 120 },
        { name: "module_key", type: "text", required: true, max: 100 },
        { name: "label", type: "text", required: true, max: 160 },
        { name: "layout_type", type: "select", required: true, maxSelect: 1, values: ["record", "form", "dashboard"] },
        { name: "role_key", type: "text", max: 100 },
        { name: "layout", type: "json", required: true },
        { name: "enabled", type: "bool" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_layouts_key ON system_layouts (layout_key)"],
    },
    {
      name: "system_pipelines",
      fields: [
        { name: "pipeline_key", type: "text", required: true, max: 100 },
        { name: "label", type: "text", required: true, max: 160 },
        { name: "module_key", type: "text", required: true, max: 100 },
        { name: "stages", type: "json", required: true },
        { name: "transitions", type: "json" },
        { name: "enabled", type: "bool" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_pipelines_key ON system_pipelines (pipeline_key)"],
    },
    {
      name: "system_workflows",
      fields: [
        { name: "workflow_key", type: "text", required: true, max: 120 },
        { name: "label", type: "text", required: true, max: 160 },
        { name: "description", type: "text", max: 1000 },
        { name: "trigger", type: "json", required: true },
        { name: "condition_groups", type: "json" },
        { name: "actions", type: "json", required: true },
        { name: "enabled", type: "bool" },
        { name: "published_version", type: "number", min: 0 },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_workflows_key ON system_workflows (workflow_key)"],
    },
    {
      name: "system_workflow_runs",
      fields: [
        { name: "workflow_key", type: "text", required: true, max: 120 },
        { name: "workflow_version", type: "number", min: 1 },
        { name: "trigger_key", type: "text", required: true, max: 180 },
        { name: "idempotency_key", type: "text", required: true, max: 180 },
        { name: "status", type: "select", required: true, maxSelect: 1, values: ["queued", "running", "completed", "failed", "skipped"] },
        { name: "started_at", type: "date" },
        { name: "finished_at", type: "date" },
        { name: "context", type: "json" },
        { name: "action_results", type: "json" },
        { name: "error", type: "text", max: 4000 },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_system_workflow_runs_idempotency ON system_workflow_runs (idempotency_key)",
        "CREATE INDEX idx_system_workflow_runs_status ON system_workflow_runs (status, created)",
      ],
    },
    {
      name: "system_role_permissions",
      fields: [
        { name: "role_key", type: "text", required: true, max: 100 },
        { name: "module_key", type: "text", required: true, max: 100 },
        { name: "permissions", type: "json", required: true },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_role_permissions_key ON system_role_permissions (role_key, module_key)"],
    },
    {
      name: "system_notifications",
      fields: [
        { name: "notification_key", type: "text", required: true, max: 120 },
        { name: "label", type: "text", required: true, max: 160 },
        { name: "channel", type: "select", required: true, maxSelect: 1, values: ["email", "in_app", "sms"] },
        { name: "trigger", type: "json", required: true },
        { name: "recipients", type: "json" },
        { name: "subject_template", type: "text", max: 300 },
        { name: "body_template", type: "text", max: 12000 },
        { name: "schedule", type: "json" },
        { name: "enabled", type: "bool" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_notifications_key ON system_notifications (notification_key)"],
    },
    {
      name: "system_reports",
      fields: [
        { name: "report_key", type: "text", required: true, max: 120 },
        { name: "label", type: "text", required: true, max: 160 },
        { name: "definition", type: "json", required: true },
        { name: "allowed_roles", type: "json" },
        { name: "enabled", type: "bool" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_reports_key ON system_reports (report_key)"],
    },
    {
      name: "system_document_templates",
      fields: [
        { name: "template_key", type: "text", required: true, max: 120 },
        { name: "label", type: "text", required: true, max: 180 },
        { name: "document_type", type: "text", max: 100 },
        { name: "version", type: "number", min: 1 },
        { name: "source_file_id", type: "text", max: 500 },
        { name: "source_sha256", type: "text", max: 64 },
        { name: "template_content", type: "text", max: 500000 },
        { name: "merge_map", type: "json" },
        { name: "signature_schema", type: "json" },
        { name: "status", type: "select", required: true, maxSelect: 1, values: ["draft", "published", "archived"] },
        { name: "published_at", type: "date" },
      ],
      indexes: ["CREATE INDEX idx_system_document_templates_key_version ON system_document_templates (template_key, version)"],
    },
    {
      name: "system_esign_workflows",
      fields: [
        { name: "workflow_key", type: "text", required: true, max: 120 },
        { name: "label", type: "text", required: true, max: 180 },
        { name: "template_key", type: "text", required: true, max: 120 },
        { name: "template_version", type: "number", min: 1 },
        { name: "signers", type: "json", required: true },
        { name: "field_placements", type: "json", required: true },
        { name: "consent", type: "json", required: true },
        { name: "delivery", type: "json" },
        { name: "reminders", type: "json" },
        { name: "expiration_hours", type: "number", min: 1, max: 8760 },
        { name: "enabled", type: "bool" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_esign_workflows_key ON system_esign_workflows (workflow_key)"],
    },
    {
      name: "system_config_versions",
      fields: [
        { name: "config_key", type: "text", required: true, max: 120 },
        { name: "version", type: "number", required: true, min: 1 },
        { name: "status", type: "select", required: true, maxSelect: 1, values: ["draft", "published", "superseded", "restored"] },
        { name: "snapshot", type: "json", required: true },
        { name: "validation", type: "json" },
        { name: "author_id", type: "text", max: 64 },
        { name: "published_at", type: "date" },
        { name: "restored_from", type: "text", max: 64 },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_system_config_versions_number ON system_config_versions (config_key, version)"],
    },
  ];

  for (const definition of definitions) {
    try {
      app.findCollectionByNameOrId(definition.name);
    } catch (_) {
      app.save(new Collection({
        name: definition.name,
        type: "base",
        ...serverOnly,
        fields: [
          ...definition.fields,
          { name: "created", type: "autodate", onCreate: true, onUpdate: false },
          { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
        ],
        indexes: definition.indexes || [],
      }));
    }
  }
}, (app) => {
  // No destructive rollback: configuration and workflow execution history may
  // be operational records. Archive/export before any separately approved purge.
});
