-- PocketBase → Aetherion migration bookkeeping.
-- Every imported source record is mapped exactly once (idempotent re-runs), with a fingerprint of the
-- source row so a later verification can prove nothing was lost or altered. Platform-only under RLS.
CREATE TABLE legacy_import_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,                       -- 'pocketbase'
  source_fingerprint text NOT NULL,           -- sha256 of the source database file
  dry_run boolean NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  report jsonb NOT NULL DEFAULT '{}',
  started_by uuid REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE TABLE legacy_import_map (
  source text NOT NULL,
  source_collection text NOT NULL,
  source_id text NOT NULL,
  source_sha256 text NOT NULL,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  outcome text NOT NULL CHECK (outcome IN ('imported','matched_existing')),
  run_id uuid NOT NULL REFERENCES legacy_import_runs(id),
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, source_collection, source_id)
);
ALTER TABLE legacy_import_runs ENABLE ROW LEVEL SECURITY; ALTER TABLE legacy_import_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE legacy_import_map ENABLE ROW LEVEL SECURITY; ALTER TABLE legacy_import_map FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON legacy_import_runs USING (app_platform()) WITH CHECK (app_platform());
CREATE POLICY platform_only ON legacy_import_map USING (app_platform()) WITH CHECK (app_platform());
