-- Complete the staged login proof-of-possession and prevent authenticator replay.
-- PIN verification alone must not redeem a login challenge when TOTP is enabled.

ALTER TABLE identity.auth_challenges
  ADD COLUMN IF NOT EXISTS totp_verified_at timestamptz;

ALTER TABLE identity.user_mfa_factors
  ADD COLUMN IF NOT EXISTS last_totp_step bigint NOT NULL DEFAULT -1
  CHECK (last_totp_step >= -1);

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
     AND c.verified_at IS NULL
     AND c.consumed_at IS NULL
     AND c.expires_at > now()
     AND c.failed_attempts < 5
  RETURNING c.user_id, c.pin_hash = p_candidate_pin_hash, c.failed_attempts
$$;

CREATE OR REPLACE FUNCTION identity.mark_totp_verified(
  p_challenge_hash char(64),
  p_totp_step bigint
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE challenge_user_id uuid;
DECLARE factor_identifier uuid;
DECLARE previous_step bigint;
DECLARE current_step bigint;
BEGIN
  IF p_totp_step < 0 THEN RETURN false; END IF;

  SELECT c.user_id
    INTO challenge_user_id
    FROM identity.auth_challenges c
   WHERE c.challenge_hash = p_challenge_hash
     AND c.purpose = 'login'
     AND c.verified_at IS NOT NULL
     AND c.totp_verified_at IS NULL
     AND c.consumed_at IS NULL
     AND c.expires_at > now()
     AND c.failed_attempts <= 5
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT f.id, f.last_totp_step
    INTO factor_identifier, previous_step
    FROM identity.user_mfa_factors f
   WHERE f.user_id = challenge_user_id
     AND f.factor_type = 'totp'
     AND f.enabled_at IS NOT NULL
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  current_step := floor(extract(epoch FROM clock_timestamp()) / 30)::bigint;
  IF p_totp_step < current_step - 1 OR p_totp_step > current_step + 1
     OR p_totp_step <= previous_step THEN
    RETURN false;
  END IF;

  UPDATE identity.user_mfa_factors
     SET last_totp_step = p_totp_step, updated_at = now()
   WHERE id = factor_identifier
     AND last_totp_step = previous_step;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE identity.auth_challenges
     SET totp_verified_at = now()
   WHERE challenge_hash = p_challenge_hash
     AND totp_verified_at IS NULL
     AND consumed_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION identity.consume_recovery_code_for_challenge(
  p_challenge_hash char(64),
  p_code_hash char(64)
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE target_user uuid;
DECLARE challenge_identifier uuid;
DECLARE consumed integer;
BEGIN
  SELECT id, user_id
    INTO challenge_identifier, target_user
    FROM identity.auth_challenges
   WHERE challenge_hash = p_challenge_hash
     AND purpose = 'login'
     AND verified_at IS NOT NULL
     AND totp_verified_at IS NULL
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
  IF consumed <> 1 THEN RETURN false; END IF;

  UPDATE identity.auth_challenges
     SET totp_verified_at = now()
   WHERE id = challenge_identifier
     AND totp_verified_at IS NULL
     AND consumed_at IS NULL;
  RETURN FOUND;
END;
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
     AND (
       c.purpose <> 'login'
       OR c.totp_verified_at IS NOT NULL
       OR NOT EXISTS (
         SELECT 1
           FROM identity.user_mfa_factors f
          WHERE f.user_id = c.user_id
            AND f.factor_type = 'totp'
            AND f.enabled_at IS NOT NULL
       )
     )
  RETURNING c.user_id, c.purpose, c.delivery_channel
$$;

-- The enabled-factor indicator is only available for the authenticated actor.
CREATE OR REPLACE FUNCTION identity.has_enabled_totp(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity, platform
AS $$
  SELECT p_user_id = platform.current_actor_id()
     AND EXISTS (
       SELECT 1 FROM identity.user_mfa_factors
        WHERE user_id = p_user_id
          AND factor_type = 'totp'
          AND enabled_at IS NOT NULL
     )
$$;

REVOKE ALL ON FUNCTION identity.mark_totp_verified(char(64),bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.mark_totp_verified(char(64),bigint) TO aetherion_runtime;

COMMENT ON FUNCTION identity.mark_totp_verified(char(64),bigint) IS
  'Completes the TOTP stage only for a PIN-verified live login challenge, enforcing a one-time time-step.';
COMMENT ON FUNCTION identity.consume_verified_challenge(char(64)) IS
  'Consumes a challenge only after its required factors have been completed.';
