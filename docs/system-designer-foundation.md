# System Designer foundation

## Architecture and safety

The System Designer is a first-party Aetherion domain. Its UI, server routes, configuration validation, role/permission enforcement, workflow execution, persistence, audit, publishing, version history, and rollback are owned by the platform. Browser clients must never write directly to privileged configuration tables or execute workflow actions.

The earlier PocketBase migration 1795900000 introduced a legacy schema foundation only. Those collections are source data for inventory and controlled migration; they are not the new authoritative configuration store. Existing configurations and version history must be exported, checksummed, mapped, and preserved before cutover.

Application server routes must authenticate the requesting employee, verify an explicitly assigned super_admin or tenant-level configuration permission, validate every configuration payload, and record publication and rollback events. A generic admin role is never equivalent to Super Admin.

Documents and files are stored through a first-party local object-storage boundary with server-side authorization, encryption, content hashes, and audit. Optional external storage connectors are not required for local operation.

## Legacy configuration domains to preserve

The earlier schema foundation introduced system_modules, system_custom_fields, system_layouts, system_pipelines, system_workflows, system_workflow_runs, system_role_permissions, system_notifications, system_reports, system_document_templates, system_esign_workflows, and system_config_versions. These source records remain legacy configuration until a first-party importer and parity tests are complete.

## Required configuration lifecycle

Draft -> validation -> preview -> publish -> immutable version record -> rollback to a prior approved version.

Publishing is an audited privileged action. Validate references, permission impact, tenant scope, workflow cycles, incompatible module settings, and migration requirements before publication. A failed validation must not change the active configuration.

## Implementation status

The earlier migration created only a persistent schema foundation. It did not provide the System Designer UI, first-party authorization routes, workflow execution engine, local document storage, PDF rendering, mail/SMS transport, or signing experience. The new PostgreSQL schema is an initial platform foundation; each component requires its own implementation and tests before it can be called complete.