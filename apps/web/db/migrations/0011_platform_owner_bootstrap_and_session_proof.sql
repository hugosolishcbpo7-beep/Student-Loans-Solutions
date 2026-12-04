-- One-time Aetherion platform-owner bootstrap and challenge-bound session creation.
-- The bootstrap function is executable only by the dedicated migrator login.
-- Runtime sessions can only be created by redeeming a fully verified login challenge.

CREATE TABLE platform.bootstrap_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  initial_owner_user_id uuid REFERENCES identity.users(id) ON DELETE RESTRICT,
  completed_at timestamptz,
  CHECK ((initial_owner_user_id IS NULL) = (completed_at IS NULL))
);

INSERT INTO platform.bootstrap_state (singleton, initial_owner_user_id, completed_at)
VALUES (true, NULL, NULL);

REVOKE ALL ON platform.bootstrap_state FROM PUBLIC;
REVOKE ALL ON platform.bootstrap_state FROM aetherion_runtime;

CREATE OR REPLACE FUNCTION platform.bootstrap_initial_super_admin(
  p_email text,
  p_display_name text,
  p_password_hash text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, platform, identity
AS $$
DECLARE
  owner_id uuid;
  super_admin_role_id uuid;
BEGIN
  IF session_user <> 'aetherion_migrator' THEN
    RAISE EXCEPTION 'Platform owner bootstrap must use the dedicated migrator login'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(410234520002::bigint);

  IF EXISTS (
    SELECT 1
      FROM platform.bootstrap_state
     WHERE singleton = true AND completed_at IS NOT NULL
  ) OR EXISTS (
    SELECT 1
      FROM platform.platform_role_assignments a
      JOIN platform.roles r ON r.id = a.role_id
     WHERE r.role_key = 'super_admin'
       AND r.role_scope = 'platform'
       AND r.tenant_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Initial platform Super Admin has already been provisioned'
      USING ERRCODE = '55000';
  END IF;

  IF p_email IS NULL
     OR length(btrim(p_email)) > 254
     OR lower(btrim(p_email)) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'A valid platform-owner email address is required'
      USING ERRCODE = '22023';
  END IF;
  IF p_display_name IS NULL OR length(btrim(p_display_name)) NOT BETWEEN 2 AND 160 THEN
    RAISE EXCEPTION 'Platform-owner display name must contain 2 to 160 characters'
      USING ERRCODE = '22023';
  END IF;
  IF p_password_hash IS NULL
     OR length(p_password_hash) > 512
     OR p_password_hash NOT LIKE 'aetherion$scrypt$v=1$N=32768,r=8,p=1$%' THEN
    RAISE EXCEPTION 'Password must be encoded with the Aetherion scrypt password hasher'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM identity.users WHERE email = lower(btrim(p_email))) THEN
    RAISE EXCEPTION 'An account already exists for that email; bootstrap will not promote an existing account'
      USING ERRCODE = '23505';
  END IF;

  SELECT id INTO super_admin_role_id
    FROM platform.roles
   WHERE tenant_id IS NULL
     AND role_key = 'super_admin'
     AND role_scope = 'platform'
   FOR UPDATE;
  IF super_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'The platform super_admin role is missing';
  END IF;

  INSERT INTO identity.users (
    email, display_name, account_status, email_verified_at, created_at, updated_at
  )
  VALUES (
    lower(btrim(p_email)), btrim(p_display_name), 'active', now(), now(), now()
  )
  RETURNING id INTO owner_id;

  INSERT INTO identity.password_credentials (
    user_id, password_hash, hash_algorithm, parameters, changed_at
  )
  VALUES (
    owner_id, p_password_hash, 'aetherion_scrypt_v1',
    '{"N":32768,"r":8,"p":1}'::jsonb, now()
  );

  INSERT INTO platform.platform_role_assignments (user_id, role_id, assigned_at, assigned_by)
  VALUES (owner_id, super_admin_role_id, now(), owner_id);

  UPDATE platform.bootstrap_state
     SET initial_owner_user_id = owner_id,
         completed_at = now()
   WHERE singleton = true
     AND completed_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform owner bootstrap state changed concurrently'
      USING ERRCODE = '40001';
  END IF;

  RETURN owner_id;
END;
$$;

REVOKE ALL ON FUNCTION platform.bootstrap_initial_super_admin(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.bootstrap_initial_super_admin(text,text,text) FROM aetherion_runtime;
GRANT EXECUTE ON FUNCTION platform.bootstrap_initial_super_admin(text,text,text) TO aetherion_migrator;

-- Replace the session lookup result shape with a safe platform/tenant role key.
DROP FUNCTION identity.lookup_active_session(char(64));
CREATE FUNCTION identity.lookup_active_session(p_session_hash char(64))
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  active_tenant_id uuid,
  csrf_token_hash char(64),
  expires_at timestamptz,
  last_seen_at timestamptz,
  display_name varchar(160),
  email varchar(254),
  account_status varchar(20),
  role_key varchar(80)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
  SELECT s.id,
         s.user_id,
         s.active_tenant_id,
         s.csrf_token_hash,
         s.expires_at,
         s.last_seen_at,
         u.display_name,
         u.email,
         u.account_status,
         COALESCE(
           (
             SELECT r.role_key
               FROM platform.platform_role_assignments a
               JOIN platform.roles r ON r.id = a.role_id
              WHERE a.user_id = s.user_id
                AND r.role_scope = 'platform'
                AND r.role_key = 'super_admin'
              LIMIT 1
           ),
           (
             SELECT r.role_key
               FROM platform.tenant_membership_roles a
               JOIN platform.roles r ON r.id = a.role_id
              WHERE a.user_id = s.user_id
                AND a.tenant_id = s.active_tenant_id
                AND r.role_scope = 'tenant'
              ORDER BY r.role_key
              LIMIT 1
           ),
           'member'
         )::varchar(80)
    FROM identity.sessions s
    JOIN identity.users u ON u.id = s.user_id
   WHERE s.session_token_hash = p_session_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > now()
     AND s.last_seen_at > now() - interval '30 minutes'
     AND u.account_status = 'active'
   LIMIT 1
$$;

REVOKE ALL ON FUNCTION identity.lookup_active_session(char(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.lookup_active_session(char(64)) TO aetherion_runtime;

-- Drop the older session constructor: it allowed any server caller to create
-- a session from a user ID alone, without proving completion of the login MFA.
DROP FUNCTION identity.create_session(uuid,uuid,char(64),char(64),timestamptz);

CREATE FUNCTION identity.create_session(
  p_user_id uuid,
  p_tenant_id uuid,
  p_session_hash char(64),
  p_csrf_hash char(64),
  p_expires_at timestamptz,
  p_challenge_hash char(64)
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE
  new_session_id uuid;
  challenge_user_id uuid;
  challenge_totp_verified timestamptz;
BEGIN
  IF p_session_hash !~ '^[a-f0-9]{64}$' OR p_csrf_hash !~ '^[a-f0-9]{64}$'
     OR p_challenge_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid session or challenge material';
  END IF;
  IF p_expires_at <= now() OR p_expires_at > now() + interval '12 hours' THEN
    RAISE EXCEPTION 'Session expiry is outside the permitted window';
  END IF;

  SELECT c.user_id, c.totp_verified_at
    INTO challenge_user_id, challenge_totp_verified
    FROM identity.auth_challenges c
   WHERE c.challenge_hash = p_challenge_hash
     AND c.purpose = 'login'
     AND c.verified_at IS NOT NULL
     AND c.consumed_at IS NULL
     AND c.expires_at > now()
     AND c.failed_attempts < 5
   FOR UPDATE;

  IF NOT FOUND OR challenge_user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'A matching, verified, live login challenge is required'
      USING ERRCODE = '28000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM identity.user_mfa_factors f
     WHERE f.user_id = p_user_id
       AND f.factor_type = 'totp'
       AND f.enabled_at IS NOT NULL
  ) AND challenge_totp_verified IS NULL THEN
    RAISE EXCEPTION 'The authenticator verification step is incomplete'
      USING ERRCODE = '28000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM identity.users u
     WHERE u.id = p_user_id AND u.account_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Account is not active';
  END IF;
  IF p_tenant_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM platform.tenant_memberships m
     WHERE m.tenant_id = p_tenant_id
       AND m.user_id = p_user_id
       AND m.membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active tenant membership is required';
  END IF;

  UPDATE identity.auth_challenges
     SET consumed_at = now()
   WHERE challenge_hash = p_challenge_hash
     AND consumed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Login challenge was already redeemed';
  END IF;

  INSERT INTO identity.sessions (
    user_id, active_tenant_id, session_token_hash, csrf_token_hash,
    expires_at, last_seen_at
  )
  VALUES (
    p_user_id, p_tenant_id, p_session_hash, p_csrf_hash, p_expires_at, now()
  )
  RETURNING id INTO new_session_id;

  UPDATE identity.users
     SET last_authenticated_at = now(), updated_at = now()
   WHERE id = p_user_id;

  RETURN new_session_id;
END;
$$;

REVOKE ALL ON FUNCTION identity.create_session(uuid,uuid,char(64),char(64),timestamptz,char(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.create_session(uuid,uuid,char(64),char(64),timestamptz,char(64)) TO aetherion_runtime;

COMMENT ON TABLE platform.bootstrap_state IS
  'One-time platform-owner provisioning state. Accessible only to the schema owner and migrator.';
COMMENT ON FUNCTION identity.create_session(uuid,uuid,char(64),char(64),timestamptz,char(64)) IS
  'Creates a server session only while atomically redeeming its matching, fully verified login challenge.';
