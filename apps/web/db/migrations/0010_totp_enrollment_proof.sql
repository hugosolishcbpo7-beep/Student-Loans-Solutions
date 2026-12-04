-- Close the remaining MFA enrollment and actor-bound phone-verification gaps.
-- Enrollment is not enabled until a valid, unused TOTP time-step is recorded.

CREATE OR REPLACE FUNCTION identity.challenge_requires_totp(p_challenge_hash char(64))
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM identity.auth_challenges c
      JOIN identity.user_mfa_factors f
        ON f.user_id = c.user_id
       AND f.factor_type = 'totp'
       AND f.enabled_at IS NOT NULL
     WHERE c.challenge_hash = p_challenge_hash
       AND c.purpose = 'login'
       AND c.verified_at IS NOT NULL
       AND c.consumed_at IS NULL
       AND c.expires_at > now()
       AND c.failed_attempts < 5
  )
$$;

-- Replace the old, weaker enrollment confirmation API. The caller must first
-- validate the TOTP code in constant time and pass the exact matched 30-second
-- time-step. The database then enforces the actor, time window and replay guard.
REVOKE ALL ON FUNCTION identity.confirm_totp_enrollment(uuid,text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.confirm_totp_enrollment(uuid,text[]) FROM aetherion_runtime;

CREATE OR REPLACE FUNCTION identity.confirm_totp_enrollment(
  p_user_id uuid,
  p_totp_step bigint,
  p_recovery_code_hashes text[]
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
DECLARE factor_identifier uuid;
DECLARE previous_step bigint;
DECLARE current_step bigint;
BEGIN
  IF p_user_id IS DISTINCT FROM platform.current_actor_id() THEN
    RAISE EXCEPTION 'MFA confirmation must target the authenticated user';
  END IF;
  IF p_totp_step < 0 THEN
    RAISE EXCEPTION 'A valid TOTP time-step is required';
  END IF;
  IF p_recovery_code_hashes IS NULL OR cardinality(p_recovery_code_hashes) <> 10
     OR EXISTS (
       SELECT 1 FROM unnest(p_recovery_code_hashes) AS hashes(code_hash)
        WHERE code_hash !~ '^[a-f0-9]{64}$'
     )
     OR (SELECT count(DISTINCT code_hash) FROM unnest(p_recovery_code_hashes) AS hashes(code_hash)) <> 10 THEN
    RAISE EXCEPTION 'Exactly ten unique SHA-256 recovery-code hashes are required';
  END IF;

  SELECT id, last_totp_step
    INTO factor_identifier, previous_step
    FROM identity.user_mfa_factors
   WHERE user_id = p_user_id
     AND factor_type = 'totp'
     AND enabled_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  current_step := floor(extract(epoch FROM clock_timestamp()) / 30)::bigint;
  IF p_totp_step < current_step - 1 OR p_totp_step > current_step + 1
     OR p_totp_step <= previous_step THEN
    RETURN false;
  END IF;

  UPDATE identity.user_mfa_factors
     SET last_totp_step = p_totp_step, enabled_at = now(), updated_at = now()
   WHERE id = factor_identifier
     AND enabled_at IS NULL
     AND last_totp_step = previous_step;
  IF NOT FOUND THEN RETURN false; END IF;

  DELETE FROM identity.recovery_codes WHERE user_id = p_user_id;
  INSERT INTO identity.recovery_codes (user_id, code_hash)
  SELECT p_user_id, hashes.code_hash::char(64)
    FROM unnest(p_recovery_code_hashes) AS hashes(code_hash);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION identity.challenge_requires_totp(char(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.challenge_requires_totp(char(64)) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.confirm_totp_enrollment(uuid,bigint,text[]) TO aetherion_runtime;

COMMENT ON FUNCTION identity.challenge_requires_totp(char(64)) IS
  'Reports only whether a live PIN-verified login challenge requires TOTP; never returns factor material.';
COMMENT ON FUNCTION identity.confirm_totp_enrollment(uuid,bigint,text[]) IS
  'Enables a pending TOTP factor only after an actor-bound, time-window-valid, non-replayed TOTP proof.';
