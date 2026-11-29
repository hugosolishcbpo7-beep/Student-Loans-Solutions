# System Designer foundation

## Architecture and safety

PocketBase remains the sole authoritative application backend. The System Designer collections introduced by migration `1795900000_create_system_designer_foundation.js` are private to PocketBase superusers at the collection-rule layer. Browser clients must never write directly to these collections.

Application server routes must authenticate the requesting employee, verify the configured Super Admin identity, validate every configuration payload, and only then use the server-side PocketBase superuser client. The `admin` role alone is not sufficient authorization to publish system-wide configuration.

Google Drive is reserved for private document storage. A Drive integration must use authenticated server-side access, keep customer files non-public, and persist only file identifiers and content hashes in PocketBase. Apps Script and Sheets are optional integration/export tools, not live CRM stores.

## Collections introduced

- `system_modules`: navigation registry, workspace placement, relationships, and role visibility.
- `system_custom_fields`: field definitions, validation, visibility, permissions, sensitivity, and field-specific configuration.
- `system_layouts`: role-specific record, form, and dashboard layouts.
- `system_pipelines`: pipeline stages and transition rules.
- `system_workflows`: versioned triggers, condition groups, and action definitions.
- `system_workflow_runs`: execution state, idempotency keys, results, and errors.
- `system_role_permissions`: server-enforced module permission definitions.
- `system_notifications`: email, in-app, and approved SMS template definitions.
- `system_reports`: saved report definitions.
- `system_document_templates`: immutable template-version metadata, merge maps, and signature schemas.
- `system_esign_workflows`: signer order, placement, consent, reminders, and delivery settings.
- `system_config_versions`: immutable configuration snapshots and publish/restore history.

All collections are additive and server-only. Existing CRM collections, the legacy `agreements` collection, and customer records are not modified. The migration rollback intentionally does not delete these collections.

## Current implementation boundary

This migration is only the persistent schema foundation. It does not itself provide the System Designer UI, server authorization routes, workflow execution engine, Drive integration, PDF rendering, email delivery, or signing experience. Those components must be implemented and tested before any related acceptance test can be marked complete.
