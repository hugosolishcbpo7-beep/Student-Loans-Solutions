-- MFA recovery codes (one-time, HMAC-protected) and verified phone enrollment.
CREATE TABLE mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  code_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX mfa_recovery_user ON mfa_recovery_codes (user_id) WHERE used_at IS NULL;
-- Identity tables are reached only through platform-scoped auth services (same as sessions / pin_challenges).
ALTER TABLE mfa_recovery_codes ENABLE ROW LEVEL SECURITY; ALTER TABLE mfa_recovery_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON mfa_recovery_codes USING (app_platform()) WITH CHECK (app_platform());
ALTER TABLE users ADD COLUMN phone_verified_at timestamptz;
ALTER TABLE pin_challenges ADD COLUMN purpose text NOT NULL DEFAULT 'login' CHECK (purpose IN ('login','phone_enrollment'));
ALTER TABLE pin_challenges ADD COLUMN target_enc text;   -- encrypted new phone number for enrollment challenges
