-- First-party identity isolation and atomic authentication operations.
-- Applied after 0001/0002; do not edit earlier migration files.

-- A tenant administrator must never assign permissions to themselves or elevate
-- their membership by writing join tables directly.
DELETE FROM platform.role_permissions rp
USING platform.roles r, platform.permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND r.role_key = 'company_admin'
  AND r.tenant_id IS NULL
  AND p.permission_key = 'system_designer.manage';

-- Immutable role/permission catalogs and source mapping are schema-managed.
REVOKE INSERT, UPDATE, DELETE ON platform.roles FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON platform.permissions FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON platform.role_permissions FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON platform.platform_role_assignments FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON platform.legacy_record_map FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON platform.tenant_memberships FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON platform.tenant_membership_roles FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_runtime') THEN
    REVOKE INSERT, UPDATE, DELETE ON platform.roles FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON platform.permissions FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON platform.role_permissions FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON platform.platform_role_assignments FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON platform.legacy_record_map FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON platform.tenant_memberships FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON platform.tenant_membership_roles FROM aetherion_runtime;

    GRANT SELECT ON platform.roles, platform.permissions, platform.role_permissions,
      platform.tenant_memberships, platform.tenant_membership_roles TO aetherion_runtime;
  END IF;
END;
$$;

-- Login and session data are not general-purpose application tables. RLS
-- provides per-user read boundaries; mutation is performed only by the
-- SECURITY DEFINER functions below. The identity table owner is a separate
-- migration role, not the runtime role, and FORCE RLS is deliberately omitted
-- so the owner can execute the narrowly scoped functions.
ALTER TABLE identity.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.password_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.auth_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.user_mfa_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.recovery_codes ENABLE ROW LEVEL SECURITY;

CREATE POLICY user_self_read ON identity.users
  FOR SELECT USING (id = platform.current_actor_id());
CREATE POLICY password_credential_self_read ON identity.password_credentials
  FOR SELECT USING (user_id = platform.current_actor_id());
CREATE POLICY session_self_read ON identity.sessions
  FOR SELECT USING (user_id = platform.current_actor_id());
CREATE POLICY auth_challenge_self_read ON identity.auth_challenges
  FOR SELECT USING (user_id = platform.current_actor_id());
CREATE POLICY mfa_factor_self_read ON identity.user_mfa_factors
  FOR SELECT USING (user_id = platform.current_actor_id());
CREATE POLICY recovery_code_self_read ON identity.recovery_codes
  FOR SELECT USING (user_id = platform.current_actor_id());

-- The API receives only a single login candidate after rate limiting. It does
-- not receive unrestricted identity-table access. The password hash must never
-- be serialized back to the browser or included in logs.
CREATE OR REPLACE FUNCTION identity.lookup_login_candidate(p_email text)
RETURNS TABLE (
  user_id uuid,
  normalized_email varchar(254),
  display_name varchar(160),
  account_status varchar(20),
  password_hash text,
  hash_algorithm varchar(40),
  password_parameters jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  SELECT u.id, u.email, u.display_name, u.account_status,
         c.password_hash, c.hash_algorithm, c.parameters
    FROM identity.users u
    JOIN identity.password_credentials c ON c.user_id = u.id
   WHERE u.email = lower(btrim(p_email))
   LIMIT 1
$$;

-- Only an active user with a selected, active tenant membership can receive a
-- tenant-bound session. Opaque session and CSRF values are supplied as hashes.
CREATE OR REPLACE FUNCTION identity.create_session(
  p_user_id uuid,
  p_tenant_id uuid,
  p_session_hash char(64),
  p_csrf_hash char(64),
  p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE
  new_session_id uuid;
BEGIN
  IF p_session_hash !~ '^[a-f0-9]{64}$' OR p_csrf_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid session material';
  END IF;
  IF p_expires_at <= now() OR p_expires_at > now() + interval '12 hours' THEN
    RAISE EXCEPTION 'Session expiry is outside the permitted window';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM identity.users u
     WHERE u.id = p_user_id AND u.account_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Account is not active';
  END IF;
  IF p_tenant_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM platform.tenant_memberships m
     WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id
       AND m.membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active tenant membership is required';
  END IF;

  INSERT INTO identity.sessions (
    user_id, active_tenant_id, session_token_hash, csrf_token_hash,
    expires_at, last_seen_at
  )
  VALUES (p_user_id, p_tenant_id, p_session_hash, p_csrf_hash, p_expires_at, now())
  RETURNING id INTO new_session_id;

  UPDATE identity.users SET last_authenticated_at = now(), updated_at = now()
   WHERE id = p_user_id;
  RETURN new_session_id;
END;
$$;

CREATE OR REPLACE FUNCTION identity.lookup_active_session(p_session_hash char(64))
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  active_tenant_id uuid,
  csrf_token_hash char(64),
  expires_at timestamptz,
  last_seen_at timestamptz,
  display_name varchar(160),
  email varchar(254),
  account_status varchar(20)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  SELECT s.id, s.user_id, s.active_tenant_id, s.csrf_token_hash,
         s.expires_at, s.last_seen_at, u.display_name, u.email, u.account_status
    FROM identity.sessions s
    JOIN identity.users u ON u.id = s.user_id
   WHERE s.session_token_hash = p_session_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > now()
     AND s.last_seen_at > now() - interval '30 minutes'
     AND u.account_status = 'active'
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION identity.touch_session(p_session_hash char(64))
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE
  changed integer;
BEGIN
  UPDATE identity.sessions
     SET last_seen_at = now()
   WHERE session_token_hash = p_session_hash
     AND revoked_at IS NULL
     AND expires_at > now()
     AND last_seen_at > now() - interval '30 minutes';
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;

CREATE OR REPLACE FUNCTION identity.revoke_session(p_session_hash char(64))
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE
  changed integer;
BEGIN
  UPDATE identity.sessions
     SET revoked_at = now()
   WHERE session_token_hash = p_session_hash
     AND revoked_at IS NULL;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;

-- A wrong PIN increments the counter atomically. A successful PIN sets
-- verified_at atomically. The caller must complete any second factor before
-- consume_verified_challenge() can redeem the challenge.
CREATE OR REPLACE FUNCTION identity.verify_pin_attempt(
  p_challenge_hash char(64),
  p_candidate_pin_hash char(64)
)
RETURNS TABLE (user_id uuid, pin_matches boolean, failed_attempts smallint)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  UPDATE identity.auth_challenges c
     SET failed_attempts = c.failed_attempts + 1,
         verified_at = CASE
           WHEN c.pin_hash = p_candidate_pin_hash THEN now()
           ELSE c.verified_at
         END
   WHERE c.challenge_hash = p_challenge_hash
     AND c.consumed_at IS NULL
     AND c.expires_at > now()
     AND c.failed_attempts < 5
  RETURNING c.user_id, c.pin_hash = p_candidate_pin_hash, c.failed_attempts
$$;

CREATE OR REPLACE FUNCTION identity.consume_verified_challenge(p_challenge_hash char(64))
RETURNS TABLE (user_id uuid, purpose varchar(32), delivery_channel varchar(12))
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  UPDATE identity.auth_challenges c
     SET consumed_at = now()
   WHERE c.challenge_hash = p_challenge_hash
     AND c.verified_at IS NOT NULL
     AND c.consumed_at IS NULL
     AND c.expires_at > now()
     AND c.failed_attempts <= 5
  RETURNING c.user_id, c.purpose, c.delivery_channel
$$;

CREATE OR REPLACE FUNCTION identity.consume_recovery_code(
  p_user_id uuid,
  p_code_hash char(64)
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE
  changed integer;
BEGIN
  UPDATE identity.recovery_codes
     SET consumed_at = now()
   WHERE user_id = p_user_id
     AND code_hash = p_code_hash
     AND consumed_at IS NULL;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;

-- RLS policies alone are not enough for mutations: runtime DML is removed
-- from privileged state and access goes through the narrow functions above.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_runtime') THEN
    REVOKE INSERT, UPDATE, DELETE ON identity.users FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON identity.password_credentials FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON identity.sessions FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON identity.auth_challenges FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON identity.user_mfa_factors FROM aetherion_runtime;
    REVOKE INSERT, UPDATE, DELETE ON identity.recovery_codes FROM aetherion_runtime;
    REVOKE SELECT ON identity.password_credentials, identity.auth_challenges,
      identity.user_mfa_factors, identity.recovery_codes FROM aetherion_runtime;
    GRANT SELECT ON identity.users, identity.sessions TO aetherion_runtime;

    GRANT EXECUTE ON FUNCTION identity.lookup_login_candidate(text) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION identity.create_session(uuid,uuid,char(64),char(64),timestamptz) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION identity.lookup_active_session(char(64)) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION identity.touch_session(char(64)) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION identity.revoke_session(char(64)) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION identity.verify_pin_attempt(char(64),char(64)) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION identity.consume_verified_challenge(char(64)) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION identity.consume_recovery_code(uuid,char(64)) TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION platform.enforce_tenant_membership_role_scope() TO aetherion_runtime;
    GRANT EXECUTE ON FUNCTION platform.enforce_platform_role_assignment_scope() TO aetherion_runtime;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION identity.lookup_login_candidate(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.create_session(uuid,uuid,char(64),char(64),timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.lookup_active_session(char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.touch_session(char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.revoke_session(char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.verify_pin_attempt(char(64),char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.consume_verified_challenge(char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.consume_recovery_code(uuid,char(64)) FROM PUBLIC;
