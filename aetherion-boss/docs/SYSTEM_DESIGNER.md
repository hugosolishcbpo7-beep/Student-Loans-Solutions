# System Designer

All configuration is structured JSON validated by schemas (`server/src/modules/designer/schemas.ts`) and stored in
`config_documents` with `tenant, scope_level, scope_id, kind, key, version, status`.

Kinds: `entity`, `form`, `workflow`, `module`, `workspace`, `dashboard`, `report`, `navigation`, `branding`, `scene`.

Lifecycle:
* **Draft:** every save creates a new version.
* **Validate:** schema check plus dependency checks, e.g. a form's fields must exist on a published entity, and a module's
  entities, forms and workflows must be published.
* **Publish:** at most one published version per scope and key. Warnings that affect data need an explicit acknowledgement.
* **Compare:** field-level diff between versions.
* **Rollback/restore:** copies an earlier version into a new published version, so history is never rewritten.

Data safety: removing a field never deletes stored values; they stay in the record and are reported. Changing a field's type
is blocked once published (add a new field instead). Formulas use a dedicated parser (numbers, field references, + − × ÷,
parentheses) with no `eval`.

Published entities become working modules immediately at `/records/:entity`. The table, form, validation, uniqueness,
formulas, status pipeline and workflows all come from configuration.

Workflows run inside the same transaction as the triggering change, with savepoint retries per step and execution history.
`require_approval` steps pause the run until a human decides.

Security rules (authentication, RLS, permissions, audit) are not configurable by the designer.
