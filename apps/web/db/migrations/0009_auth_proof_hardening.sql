-- Authentication hardening after end-to-end identity review.
-- PIN digests are never returned to the application. Incorrect factor proofs
-- are counted atomically against the five-attempt challenge ceiling.

DROP FUNCTION IF EXISTS identity.lookup_auth_challenge(char(64));

CREATE FUNCTION identity.lookup_auth_challenge(p_challenge_hash char(64))
RETURNS TABLE (
  challenge_id uuid,
  user_id uuid,
  purpose varchar(32),
  delivery_channel varchar(12),
  delivery_target varchar(254),
  failed_attempts smallint,
  created_at timestamptz,
  expires_at timestamptz,
  verified_at timestamptz,
  totp_verified_at timestamptz,
  consumed_at timestamptz,
  account_email varchar(254),
  account_display_name varchar(160),
  account_status varchar(20),
  account_phone varchar(40),
  phone_verified_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  SELECT c.id, c.user_id, c.purpose, c.delivery_channel, c.delivery_target,
         c.failed_attempts, c.created_at, c.expires_at, c.verified_at,
         c.totp_verified_at, c.consumed_at, u.email, u.display_name,
         u.account_status, u.phone, u.phone_verified_at
    FROM identity.auth_challenges c
    JOIN identity.users u ON u.id = c.user_id
   WHERE c.challenge_hash = p_challenge_hash
     AND c.expires_at > now()
     AND c.consumed_at IS NULL
     AND u.account_status = 'active'
   LIMIT 1
$$;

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
     SET failed_attempts = CASE
           WHEN c.pin_hash = p_candidate_pin_hash THEN c.failed_attempts
           ELSE c.failed_attempts + 1
         END,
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

CREATE OR REPLACE FUNCTION identity.record_totp_failure(p_challenge_hash char(64))
RETURNS smallint
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE failures smallint;
BEGIN
  UPDATE identity.auth_challenges
     SET failed_attempts = failed_attempts + 1
   WHERE challenge_hash = p_challenge_hash
     AND purpose = 'login'
     AND verified_at IS NOT NULL
     AND totp_verified_at IS NULL
     AND consumed_at IS NULL
     AND expires_at > now()
     AND failed_attempts < 5
  RETURNING failed_attempts INTO failures;
  RETURN failures;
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
     AND failed_attempts < 5
   FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE identity.recovery_codes
     SET consumed_at = now()
   WHERE user_id = target_user
     AND code_hash = p_code_hash
     AND consumed_at IS NULL;
  GET DIAGNOSTICS consumed = ROW_COUNT;
  IF consumed <> 1 THEN
    UPDATE identity.auth_challenges
       SET failed_attempts = failed_attempts + 1
     WHERE id = challenge_identifier AND failed_attempts < 5;
    RETURN false;
  END IF;

  UPDATE identity.auth_challenges
     SET totp_verified_at = now()
   WHERE id = challenge_identifier
     AND totp_verified_at IS NULL
     AND consumed_at IS NULL;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION identity.lookup_auth_challenge(char(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.lookup_auth_challenge(char(64)) TO aetherion_runtime;
REVOKE ALL ON FUNCTION identity.record_totp_failure(char(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.record_totp_failure(char(64)) TO aetherion_runtime;

COMMENT ON FUNCTION identity.lookup_auth_challenge(char(64)) IS
  'Returns non-secret challenge metadata; the stored PIN digest is never returned to application code.';
COMMENT ON FUNCTION identity.record_totp_failure(char(64)) IS
  'Atomically accounts for invalid TOTP proofs against the five-attempt challenge ceiling.';
