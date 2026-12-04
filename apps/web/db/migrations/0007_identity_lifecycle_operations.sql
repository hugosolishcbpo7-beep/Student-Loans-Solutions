-- Authentication lifecycle completion for the first-party identity service.
-- Every authenticated mutation is bound to app.actor_id set transaction-locally
-- by the server after validating the opaque session cookie.

CREATE UNIQUE INDEX IF NOT EXISTS users_verified_phone_uq
  ON identity.users (phone)
  WHERE phone_verified_at IS NOT NULL AND phone IS NOT NULL;

-- Permit SMS delivery to a new number only for the phone-verification purpose.
-- Normal sign-in by SMS still requires an already verified account number.
CREATE OR REPLACE FUNCTION identity.create_auth_challenge(
  p_user_id uuid,
  p_challenge_hash char(64),
  p_purpose varchar(32),
  p_delivery_channel varchar(12),
  p_delivery_target varchar(254),
  p_pin_hash char(64),
  p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE
  challenge_id uuid;
  account_email varchar(254);
  account_phone varchar(40);
  phone_verified timestamptz;
BEGIN
  IF p_challenge_hash !~ '^[a-f0-9]{64}$'
     OR p_pin_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid authentication challenge material';
  END IF;
  IF p_purpose NOT IN ('login','phone_verification','email_verification','password_reset','account_recovery') THEN
    RAISE EXCEPTION 'Unsupported authentication challenge purpose';
  END IF;
  IF p_delivery_channel NOT IN ('email','sms') THEN
    RAISE EXCEPTION 'Authentication challenges require one delivery channel';
  END IF;
  IF p_delivery_target IS NULL OR length(btrim(p_delivery_target)) = 0 OR length(p_delivery_target) > 254 THEN
    RAISE EXCEPTION 'A valid challenge delivery target is required';
  END IF;
  IF p_expires_at <= now() OR p_expires_at > now() + interval '3 minutes' THEN
    RAISE EXCEPTION 'Authentication challenge expiry must be within three minutes';
  END IF;

  SELECT email, phone, phone_verified_at
    INTO account_email, account_phone, phone_verified
    FROM identity.users
   WHERE id = p_user_id AND account_status = 'active'
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account is not active';
  END IF;

  IF p_delivery_channel = 'email' AND lower(p_delivery_target) <> account_email THEN
    RAISE EXCEPTION 'Challenge email must match the account email';
  END IF;
  IF p_delivery_channel = 'sms' AND p_purpose = 'phone_verification'
     AND account_phone IS DISTINCT FROM p_delivery_target THEN
    RAISE EXCEPTION 'Phone verification target must match the pending account phone';
  END IF;
  IF p_delivery_channel = 'sms' AND p_purpose <> 'phone_verification'
     AND (phone_verified IS NULL OR account_phone IS DISTINCT FROM p_delivery_target) THEN
    RAISE EXCEPTION 'Sign-in SMS target must be a verified account phone';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_purpose, 410234520001));
  UPDATE identity.auth_challenges
     SET consumed_at = now()
   WHERE user_id = p_user_id
     AND purpose = p_purpose
     AND consumed_at IS NULL;

  INSERT INTO identity.auth_challenges (
    user_id, challenge_hash, purpose, delivery_channel, delivery_target,
    pin_hash, failed_attempts, created_at, expires_at
  )
  VALUES (
    p_user_id, p_challenge_hash, p_purpose, p_delivery_channel, p_delivery_target,
    p_pin_hash, 0, now(), p_expires_at
  )
  RETURNING id INTO challenge_id;

  RETURN challenge_id;
END;
$$;

CREATE OR REPLACE FUNCTION identity.set_pending_phone(p_user_id uuid, p_phone varchar(40))
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE changed integer;
BEGIN
  IF p_user_id IS DISTINCT FROM platform.current_actor_id() THEN
    RAISE EXCEPTION 'Phone changes must target the authenticated user';
  END IF;
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Phone must be a valid E.164 number';
  END IF;

  UPDATE identity.users
     SET phone = p_phone, phone_verified_at = NULL, updated_at = now()
   WHERE id = p_user_id AND account_status = 'active';
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;

CREATE OR REPLACE FUNCTION identity.complete_phone_verification(p_challenge_hash char(64))
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE target_user uuid;
DECLARE target_phone varchar(40);
DECLARE challenge_row_id uuid;
BEGIN
  SELECT c.id, c.user_id, c.delivery_target
    INTO challenge_row_id, target_user, target_phone
    FROM identity.auth_challenges c
   WHERE c.challenge_hash = p_challenge_hash
     AND c.purpose = 'phone_verification'
     AND c.delivery_channel = 'sms'
     AND c.verified_at IS NOT NULL
     AND c.consumed_at IS NULL
     AND c.expires_at > now()
     AND c.failed_attempts <= 5
   FOR UPDATE;
  IF NOT FOUND OR target_user IS DISTINCT FROM platform.current_actor_id() THEN
    RETURN false;
  END IF;

  UPDATE identity.users
     SET phone_verified_at = now(), updated_at = now()
   WHERE id = target_user
     AND phone = target_phone
     AND account_status = 'active';
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE identity.auth_challenges SET consumed_at = now() WHERE id = challenge_row_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION identity.has_enabled_totp(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  SELECT EXISTS (
    SELECT 1 FROM identity.user_mfa_factors
     WHERE user_id = p_user_id AND factor_type = 'totp' AND enabled_at IS NOT NULL
  )
$$;

CREATE OR REPLACE FUNCTION identity.lookup_totp_for_user(p_user_id uuid)
RETURNS TABLE (
  factor_id uuid,
  secret_ciphertext bytea,
  secret_nonce bytea,
  secret_auth_tag bytea,
  encryption_key_id varchar(80),
  enabled_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
  SELECT f.id, f.secret_ciphertext, f.secret_nonce, f.secret_auth_tag,
         f.encryption_key_id, f.enabled_at
    FROM identity.user_mfa_factors f
   WHERE f.user_id = p_user_id
     AND f.factor_type = 'totp'
     AND p_user_id = platform.current_actor_id()
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION identity.save_totp_enrollment(
  p_user_id uuid,
  p_secret_ciphertext bytea,
  p_secret_nonce bytea,
  p_secret_auth_tag bytea,
  p_encryption_key_id varchar(80),
  p_factor_label varchar(120)
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE factor_identifier uuid;
BEGIN
  IF p_user_id IS DISTINCT FROM platform.current_actor_id() THEN
    RAISE EXCEPTION 'MFA enrollment must target the authenticated user';
  END IF;
  IF p_secret_ciphertext IS NULL OR octet_length(p_secret_ciphertext) < 1
     OR p_secret_nonce IS NULL OR octet_length(p_secret_nonce) <> 12
     OR p_secret_auth_tag IS NULL OR octet_length(p_secret_auth_tag) <> 16
     OR p_encryption_key_id IS NULL OR length(p_encryption_key_id) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Invalid encrypted TOTP enrollment material';
  END IF;

  INSERT INTO identity.user_mfa_factors (
    user_id, factor_type, factor_label, secret_ciphertext, secret_nonce,
    secret_auth_tag, encryption_key_id, enabled_at, updated_at
  )
  VALUES (
    p_user_id, 'totp', p_factor_label, p_secret_ciphertext, p_secret_nonce,
    p_secret_auth_tag, p_encryption_key_id, NULL, now()
  )
  ON CONFLICT (user_id) WHERE factor_type = 'totp'
  DO UPDATE SET
    factor_label = EXCLUDED.factor_label,
    secret_ciphertext = EXCLUDED.secret_ciphertext,
    secret_nonce = EXCLUDED.secret_nonce,
    secret_auth_tag = EXCLUDED.secret_auth_tag,
    encryption_key_id = EXCLUDED.encryption_key_id,
    enabled_at = NULL,
    updated_at = now()
  WHERE identity.user_mfa_factors.enabled_at IS NULL
  RETURNING id INTO factor_identifier;

  IF factor_identifier IS NULL THEN
    RAISE EXCEPTION 'An authenticator is already enabled; disable it before replacing enrollment';
  END IF;
  DELETE FROM identity.recovery_codes WHERE user_id = p_user_id;
  RETURN factor_identifier;
END;
$$;

CREATE OR REPLACE FUNCTION identity.confirm_totp_enrollment(
  p_user_id uuid,
  p_recovery_code_hashes text[]
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE factor_identifier uuid;
BEGIN
  IF p_user_id IS DISTINCT FROM platform.current_actor_id() THEN
    RAISE EXCEPTION 'MFA confirmation must target the authenticated user';
  END IF;
  IF p_recovery_code_hashes IS NULL OR cardinality(p_recovery_code_hashes) <> 10
     OR EXISTS (
       SELECT 1 FROM unnest(p_recovery_code_hashes) AS hashes(code_hash)
        WHERE code_hash !~ '^[a-f0-9]{64}$'
     )
     OR (SELECT count(DISTINCT code_hash) FROM unnest(p_recovery_code_hashes) AS hashes(code_hash)) <> 10 THEN
    RAISE EXCEPTION 'Exactly ten unique SHA-256 recovery-code hashes are required';
  END IF;

  SELECT id INTO factor_identifier
    FROM identity.user_mfa_factors
   WHERE user_id = p_user_id AND factor_type = 'totp' AND enabled_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE identity.user_mfa_factors SET enabled_at = now(), updated_at = now()
   WHERE id = factor_identifier;
  DELETE FROM identity.recovery_codes WHERE user_id = p_user_id;
  INSERT INTO identity.recovery_codes (user_id, code_hash)
  SELECT p_user_id, code_hash::char(64)
    FROM unnest(p_recovery_code_hashes) AS code_hash;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION identity.consume_recovery_code_for_challenge(
  p_challenge_hash char(64),
  p_code_hash char(64)
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE target_user uuid;
DECLARE consumed integer;
BEGIN
  SELECT user_id INTO target_user
    FROM identity.auth_challenges
   WHERE challenge_hash = p_challenge_hash
     AND purpose = 'login'
     AND verified_at IS NOT NULL
     AND consumed_at IS NULL
     AND expires_at > now()
     AND failed_attempts <= 5
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE identity.recovery_codes
     SET consumed_at = now()
   WHERE user_id = target_user
     AND code_hash = p_code_hash
     AND consumed_at IS NULL;
  GET DIAGNOSTICS consumed = ROW_COUNT;
  RETURN consumed = 1;
END;
$$;

CREATE OR REPLACE FUNCTION identity.revoke_all_user_sessions(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE changed integer;
BEGIN
  IF p_user_id IS DISTINCT FROM platform.current_actor_id() THEN
    RAISE EXCEPTION 'Session revocation must target the authenticated user';
  END IF;
  UPDATE identity.sessions SET revoked_at = now()
   WHERE user_id = p_user_id AND revoked_at IS NULL;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;

CREATE OR REPLACE FUNCTION identity.disable_totp(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
BEGIN
  IF p_user_id IS DISTINCT FROM platform.current_actor_id() THEN
    RAISE EXCEPTION 'MFA changes must target the authenticated user';
  END IF;
  UPDATE identity.user_mfa_factors
     SET enabled_at = NULL, updated_at = now()
   WHERE user_id = p_user_id AND factor_type = 'totp' AND enabled_at IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM identity.recovery_codes WHERE user_id = p_user_id;
  UPDATE identity.sessions SET revoked_at = now()
   WHERE user_id = p_user_id AND revoked_at IS NULL;
  RETURN true;
END;
$$;

-- Keep challenge lifecycle functions private and expose only narrow operations.
REVOKE ALL ON FUNCTION identity.set_pending_phone(uuid,varchar(40)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.complete_phone_verification(char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.has_enabled_totp(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.lookup_totp_for_user(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.save_totp_enrollment(uuid,bytea,bytea,bytea,varchar(80),varchar(120)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.confirm_totp_enrollment(uuid,text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.consume_recovery_code_for_challenge(char(64),char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.revoke_all_user_sessions(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.disable_totp(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.consume_recovery_code(uuid,char(64)) FROM aetherion_runtime;

GRANT EXECUTE ON FUNCTION identity.set_pending_phone(uuid,varchar(40)) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.complete_phone_verification(char(64)) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.has_enabled_totp(uuid) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.lookup_totp_for_user(uuid) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.save_totp_enrollment(uuid,bytea,bytea,bytea,varchar(80),varchar(120)) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.confirm_totp_enrollment(uuid,text[]) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.consume_recovery_code_for_challenge(char(64),char(64)) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.revoke_all_user_sessions(uuid) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.disable_totp(uuid) TO aetherion_runtime;

COMMENT ON FUNCTION identity.consume_recovery_code_for_challenge(char(64),char(64)) IS
  'Atomically redeems one recovery code only after a live login challenge has passed the PIN stage.';
COMMENT ON FUNCTION identity.disable_totp(uuid) IS
  'Disables TOTP, invalidates recovery codes, and revokes all existing sessions in one database operation.';
